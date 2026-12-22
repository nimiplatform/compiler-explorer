import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  compileSource,
  fetchCompilersForLanguage,
  fetchFormats,
  fetchLanguages,
  formatSource,
} from '../../src/core/ce-api';
import {
  CE_PROXY_CONNECTION_ID_HEADER,
  CeConnectionStore,
  CeServerOriginAllowlist,
  createCeConnectionCoordinator,
  encodeCeProxyBaseUrl,
  handleCeProxyRequest,
  normalizeCeServerUrl,
  parseCeProxyRequestUrl,
  validateCeServerOrigin,
  verifyCeServerConnection,
  type CeSecretCipher,
} from '../../src-electron/ce-proxy';
import { startTestCeServer } from './ce-test-server';

const RENDERER_ORIGIN = 'https://compiler-explorer.invalid';

describe('Compiler Explorer scoped main-process proxy & official /api/* wire protocol', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) {
        await fn();
      }
    }
  });

  it('validates Compiler Explorer server origins and blocks non-HTTP schemes, cloud metadata, link-local, credentials, and control chars', () => {
    expect(validateCeServerOrigin('https://godbolt.org')).toBe('https://godbolt.org');
    expect(validateCeServerOrigin('http://127.0.0.1:10240')).toBe('http://127.0.0.1:10240');
    expect(validateCeServerOrigin('http://192.168.1.50:10240/ce/')).toBe(
      'http://192.168.1.50:10240',
    );
    expect(validateCeServerOrigin('http://[::1]:10240')).toBe('http://[::1]:10240');

    expect(normalizeCeServerUrl('https://godbolt.org/api/')).toBe('https://godbolt.org');
    expect(normalizeCeServerUrl('http://192.168.1.50:10240/ce/')).toBe(
      'http://192.168.1.50:10240/ce',
    );

    expect(() => validateCeServerOrigin('file:///C:/Windows/win.ini')).toThrow();
    expect(() => validateCeServerOrigin('ftp://192.168.1.10:21')).toThrow();
    expect(() =>
      validateCeServerOrigin('http://169.254.169.254/latest/meta-data'),
    ).toThrow(/blocked/i);
    expect(() =>
      validateCeServerOrigin('http://169.254.170.2/v2/credentials'),
    ).toThrow(/blocked/i);
    expect(() => validateCeServerOrigin('http://100.100.100.200/latest/')).toThrow(/blocked/i);
    expect(() => validateCeServerOrigin('http://[fd00:ec2::254]/latest')).toThrow(/blocked/i);
    expect(() =>
      validateCeServerOrigin('http://metadata.google.internal/computeMetadata/v1/'),
    ).toThrow(/blocked/i);
    expect(() => validateCeServerOrigin('http://[fe80::1]:10240')).toThrow(/blocked/i);
    expect(() => validateCeServerOrigin('http://user:pass@127.0.0.1:10240')).toThrow(
      /credentials/i,
    );
    expect(() => validateCeServerOrigin('http://127.0.0.1:10240/\u0000evil')).toThrow();
    expect(() => validateCeServerOrigin('https://compiler-explorer.invalid/')).toThrow(
      /blocked/i,
    );
  });

  it('round-trips encoded proxy URLs including subpaths, URL-encoded c%2B%2B, and IPv6 loopback', () => {
    const encoded = encodeCeProxyBaseUrl('http://192.168.1.50:10240/ce/', RENDERER_ORIGIN);
    expect(encoded).toBe(
      'https://compiler-explorer.invalid/_ce_proxy/http/192.168.1.50:10240/ce',
    );
    expect(encodeCeProxyBaseUrl(encoded, RENDERER_ORIGIN)).toBe(encoded);

    const parsed = parseCeProxyRequestUrl(new URL(`${encoded}/api/compilers/c%2B%2B`));
    expect(parsed.targetOrigin).toBe('http://192.168.1.50:10240');
    expect(parsed.targetUrl.href).toBe('http://192.168.1.50:10240/ce/api/compilers/c%2B%2B');

    const ipv6Encoded = encodeCeProxyBaseUrl('http://[::1]:10240', RENDERER_ORIGIN);
    const ipv6Parsed = parseCeProxyRequestUrl(new URL(`${ipv6Encoded}/api/languages`));
    expect(ipv6Parsed.targetOrigin).toBe('http://[::1]:10240');
    expect(ipv6Parsed.targetUrl.href).toBe('http://[::1]:10240/api/languages');
  });

  it('exercises full Compiler Explorer /api/* wire protocol through scoped proxy: /api/languages, /api/compilers/{lang}, POST /api/compiler/{id}/compile, /api/formats, and persistence', async () => {
    const ceServer = await startTestCeServer();
    cleanups.push(() => ceServer.close());

    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'ce-companion-test-'));
    cleanups.push(() => rm(tempDir, { force: true, recursive: true }));

    const allowlistPath = path.join(
      tempDir,
      'compiler-explorer-companion',
      'proxy-allowlist.json',
    );
    const connectionPath = path.join(tempDir, 'compiler-explorer-companion', 'connection.json');
    const allowlist = new CeServerOriginAllowlist(allowlistPath);
    const store = new CeConnectionStore(connectionPath, allowlist);

    // 1. Live Test Connection against GET /api/languages
    const verified = await verifyCeServerConnection({ serverUrl: ceServer.origin });
    expect(verified.serverOrigin).toBe(ceServer.origin);
    expect(verified.languageCount).toBe(4);
    expect(verified.sampleLanguages).toContain('C++');
    expect(verified.authMode).toBe('none');

    // 2. Persist connection under userData/compiler-explorer-companion/ and verify reload
    await store.save({
      serverUrl: verified.serverUrl,
      serverLabel: verified.serverLabel,
      authHeader: verified.authHeader,
      languageCount: verified.languageCount,
      connectedAt: '2026-12-19T16:30:00Z',
    });

    const rawSaved = JSON.parse(await readFile(connectionPath, 'utf8')) as {
      serverUrl: string;
      languageCount: number;
    };
    expect(rawSaved.serverUrl).toBe(ceServer.origin);
    expect(rawSaved.languageCount).toBe(4);

    const reloadedAllowlist = new CeServerOriginAllowlist(allowlistPath);
    const reloadedStore = new CeConnectionStore(connectionPath, reloadedAllowlist);
    await reloadedStore.load();
    const publicProfile = reloadedStore.getPublicProfile()!;
    expect('authHeader' in publicProfile).toBe(false);
    expect(reloadedAllowlist.isAllowed(ceServer.origin)).toBe(true);

    const proxyBaseUrl = encodeCeProxyBaseUrl(ceServer.origin, RENDERER_ORIGIN);
    const session = { ...publicProfile, proxyBaseUrl };
    const proxyFetch: typeof fetch = (input, init) => {
      const req = new Request(input, init);
      return handleCeProxyRequest(req, {
        allowlist: reloadedAllowlist,
        getActiveAuthHeaders: (origin, expectedConnectionId) =>
          reloadedStore.getAuthHeadersForOrigin(origin, expectedConnectionId),
        getActiveConnectionId: () => reloadedStore.get()?.connectionId ?? null,
        rendererOrigin: RENDERER_ORIGIN,
      });
    };

    // 3. GET /api/languages
    const languages = await fetchLanguages(session, proxyFetch);
    expect(languages.map((l) => l.id)).toEqual(['c++', 'c', 'rust', 'go']);
    expect(languages[0]?.defaultCompiler).toBe('g142');
    expect(languages[0]?.example).toContain('int square');

    // 4. GET /api/compilers/c%2B%2B and /api/compilers/rust
    const cppCompilers = await fetchCompilersForLanguage(session, 'c++', proxyFetch);
    expect(cppCompilers.map((c) => c.id)).toEqual(['g142', 'clang1910']);
    const rustCompilers = await fetchCompilersForLanguage(session, 'rust', proxyFetch);
    expect(rustCompilers.map((c) => c.id)).toEqual(['r1820']);

    // 5. POST /api/compiler/{compilerId}/compile with -O2 -Wall (Intel syntax)
    const o2Result = await compileSource(
      session,
      {
        compilerId: 'g142',
        languageId: 'c++',
        source: 'int square(int num) {\n    return num * num;\n}\n',
        userArguments: '-O2 -Wall',
        filters: { intel: true },
      },
      proxyFetch,
    );
    expect(o2Result.code).toBe(0);
    expect(o2Result.execTime).toBe(42);
    expect(o2Result.asm.map((a) => a.text)).toContain('        imul    eax, edi');
    expect(o2Result.asm[1]?.source?.line).toBe(2);
    expect(o2Result.stderr).toHaveLength(1);
    expect(o2Result.stderr[0]?.tag?.line).toBe(2);
    expect(ceServer.recordedCompileCalls[0]?.acceptHeader).toBe('application/json');

    // 6. POST /api/compiler/{compilerId}/compile with -O0 and AT&T syntax (intel: false)
    const o0Result = await compileSource(
      session,
      {
        compilerId: 'g142',
        languageId: 'c++',
        source: 'int square(int num) {\n    return num * num;\n}\n',
        userArguments: '-O0',
        filters: { intel: false },
      },
      proxyFetch,
    );
    expect(o0Result.code).toBe(0);
    expect(o0Result.asm.map((a) => a.text)).toContain('        pushq   %rbp');
    expect(
      o0Result.asm
        .filter((line) => line.source !== null && line.source.mainsource !== false && line.source.line !== null)
        .map((line) => line.source?.line),
    ).toEqual([1, 1, 2, 2, 3, 3]);

    // 6b. Switching compiler selection (clang1910 & Rust r1820) forwards exact compilerId, flags, and preserves source-line mapping
    const rustResult = await compileSource(
      session,
      {
        compilerId: 'r1820',
        languageId: 'rust',
        source: 'pub fn square(num: i32) -> i32 {\n    num * num\n}\n',
        userArguments: '-C opt-level=2',
        filters: { intel: true },
      },
      proxyFetch,
    );
    expect(rustResult.code).toBe(0);
    expect(rustResult.asm.map((a) => a.source?.line ?? null)).toEqual([null, 2, 2, 3]);
    expect(ceServer.recordedCompileCalls.at(-1)?.compilerId).toBe('r1820');
    expect(
      (
        ceServer.recordedCompileCalls.at(-1)?.body.options as
          | { userArguments?: string }
          | undefined
      )?.userArguments,
    ).toBe('-C opt-level=2');

    // 7. Real compiler syntax error returns non-zero code + structured stderr diagnostics
    const errResult = await compileSource(
      session,
      {
        compilerId: 'g142',
        languageId: 'c++',
        source: 'int bad() {\n    return SYNTAX_ERROR;\n}\n',
        userArguments: '-O2',
      },
      proxyFetch,
    );
    expect(errResult.code).toBe(1);
    expect(errResult.asm).toHaveLength(0);
    expect(errResult.stderr[0]?.text).toContain('SYNTAX_ERROR');
    expect(errResult.stderr[0]?.tag?.severity).toBe(3);

    // 8. Optional formatters: GET /api/formats + POST /api/format/clang-format
    const formats = await fetchFormats(session, proxyFetch);
    expect(formats.map((f) => f.name)).toEqual(['clang-format', 'rustfmt']);
    const formatted = await formatSource(
      session,
      'clang-format',
      { source: '  int x = 1;  ' },
      proxyFetch,
    );
    expect(formatted.exit).toBe(0);
    expect(formatted.answer).toBe('int x = 1;\n');

    // 9. Disconnect clears connection.json and revokes allowlist -> 403
    await reloadedStore.clear();
    expect(reloadedAllowlist.isAllowed(ceServer.origin)).toBe(false);
    const afterDisconnect = await proxyFetch(`${proxyBaseUrl}/api/languages`);
    expect(afterDisconnect.status).toBe(403);
  });

  it('supports optional Bearer auth for private self-hosted Compiler Explorer instances with encrypted disk storage and zero leak to public profile', async () => {
    const privateServer = await startTestCeServer({
      requiredAuthHeader: 'Bearer private-ce-token-999',
    });
    cleanups.push(() => privateServer.close());

    // Fails when unauthenticated
    await expect(verifyCeServerConnection({ serverUrl: privateServer.origin })).rejects.toThrow(
      /HTTP 401/i,
    );

    // Succeeds with Bearer token
    const verified = await verifyCeServerConnection({
      serverUrl: privateServer.origin,
      auth: { mode: 'bearer', token: 'private-ce-token-999' },
    });
    expect(verified.authMode).toBe('bearer');
    expect(verified.authHeader).toBe('Bearer private-ce-token-999');

    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'ce-private-test-'));
    cleanups.push(() => rm(tempDir, { force: true, recursive: true }));

    const fakeCipher: CeSecretCipher = {
      isAvailable: () => true,
      encrypt: (plain) => Buffer.from(`enc:${plain}`, 'utf8').toString('base64'),
      decrypt: (cipher) => {
        const decoded = Buffer.from(cipher, 'base64').toString('utf8');
        if (!decoded.startsWith('enc:')) throw new Error('bad cipher');
        return decoded.slice(4);
      },
    };

    const allowlist = new CeServerOriginAllowlist(path.join(tempDir, 'proxy-allowlist.json'));
    const connectionPath = path.join(tempDir, 'connection.json');
    const store = new CeConnectionStore(connectionPath, allowlist, fakeCipher);
    await store.save({
      serverUrl: verified.serverUrl,
      serverLabel: verified.serverLabel,
      authHeader: verified.authHeader,
      languageCount: verified.languageCount,
    });

    const onDisk = await readFile(connectionPath, 'utf8');
    expect(onDisk).not.toContain('private-ce-token-999');
    expect(onDisk).toContain('authHeaderEncrypted');

    const reloadedStore = new CeConnectionStore(connectionPath, allowlist, fakeCipher);
    await reloadedStore.load();
    expect(reloadedStore.getPublicProfile()?.authMode).toBe('bearer');
    expect('authHeader' in (reloadedStore.getPublicProfile() ?? {})).toBe(false);

    const proxyBaseUrl = encodeCeProxyBaseUrl(privateServer.origin, RENDERER_ORIGIN);
    const res = await handleCeProxyRequest(
      new Request(`${proxyBaseUrl}/api/languages`, {
        method: 'GET',
        headers: { accept: 'application/json' },
      }),
      {
        allowlist,
        getActiveAuthHeaders: (origin) => reloadedStore.getAuthHeadersForOrigin(origin),
        rendererOrigin: RENDERER_ORIGIN,
      },
    );
    expect(res.status).toBe(200);

    // Also verify optional Basic Auth against a Basic-protected self-hosted CE instance
    const expectedBasic = `Basic ${Buffer.from('compiler:s3cr3t', 'utf8').toString('base64')}`;
    const basicServer = await startTestCeServer({ requiredAuthHeader: expectedBasic });
    cleanups.push(() => basicServer.close());

    await expect(
      verifyCeServerConnection({
        serverUrl: basicServer.origin,
        auth: { mode: 'basic', username: 'compiler', password: 'wrong' },
      }),
    ).rejects.toThrow(/HTTP 401/i);

    const basicVerified = await verifyCeServerConnection({
      serverUrl: basicServer.origin,
      auth: { mode: 'basic', username: 'compiler', password: 's3cr3t' },
    });
    expect(basicVerified.authMode).toBe('basic');
    expect(basicVerified.authHeader).toBe(expectedBasic);
  });

  it('rejects arbitrary unconfigured hosts, cross-site requests, and SSRF redirects with 403', async () => {
    const allowlist = new CeServerOriginAllowlist(null, ['http://127.0.0.1:10240']);

    const unconfiguredRes = await handleCeProxyRequest(
      new Request(
        'https://compiler-explorer.invalid/_ce_proxy/http/127.0.0.1:9999/api/languages',
      ),
      { allowlist, rendererOrigin: RENDERER_ORIGIN },
    );
    expect(unconfiguredRes.status).toBe(403);

    const crossSiteRes = await handleCeProxyRequest(
      new Request(
        'https://compiler-explorer.invalid/_ce_proxy/http/127.0.0.1:10240/api/languages',
        {
          headers: {
            origin: 'https://evil.example',
            'sec-fetch-site': 'cross-site',
          },
        },
      ),
      { allowlist, rendererOrigin: RENDERER_ORIGIN },
    );
    expect(crossSiteRes.status).toBe(403);

    const redirector = http.createServer((req, res) => {
      if (req.url === '/to-metadata') {
        res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
        res.end();
        return;
      }
      if (req.url === '/to-unconfigured') {
        res.writeHead(302, { Location: 'http://127.0.0.1:65432/secret' });
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => redirector.listen(0, '127.0.0.1', () => resolve()));
    cleanups.push(() => new Promise<void>((resolve) => redirector.close(() => resolve())));
    const port = (redirector.address() as { port: number }).port;
    const redirOrigin = `http://127.0.0.1:${port}`;
    const localAllowlist = new CeServerOriginAllowlist(null, [redirOrigin]);
    const proxyBase = encodeCeProxyBaseUrl(redirOrigin, RENDERER_ORIGIN);

    const metaRes = await handleCeProxyRequest(new Request(`${proxyBase}/to-metadata`), {
      allowlist: localAllowlist,
      rendererOrigin: RENDERER_ORIGIN,
    });
    expect(metaRes.status).toBe(403);

    const unconfRedirRes = await handleCeProxyRequest(
      new Request(`${proxyBase}/to-unconfigured`),
      { allowlist: localAllowlist, rendererOrigin: RENDERER_ORIGIN },
    );
    expect(unconfRedirRes.status).toBe(403);
  });

  it('unconditionally rejects 307/308 redirects (same-origin and cross-origin, GET and POST), blocks cross-origin body redirects, and strips credentials on bodyless cross-origin redirects', async () => {
    let targetHitCount = 0;
    let sameOriginTargetHits = 0;
    let lastTargetMethod: string | undefined;
    let lastTargetBody = '';
    let seenHeaders: Record<string, string | undefined> = {};

    const targetServer = http.createServer((req, res) => {
      targetHitCount += 1;
      lastTargetMethod = req.method;
      seenHeaders = {
        authorization: req.headers.authorization,
        cookie: req.headers.cookie,
      };
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        lastTargetBody = Buffer.concat(chunks).toString('utf8');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
    });
    await new Promise<void>((resolve) => targetServer.listen(0, '127.0.0.1', () => resolve()));
    cleanups.push(() => new Promise<void>((resolve) => targetServer.close(() => resolve())));
    const targetPort = (targetServer.address() as { port: number }).port;
    const targetOrigin = `http://127.0.0.1:${targetPort}`;

    const sourceServer = http.createServer((req, res) => {
      if (req.url === '/same-origin-target') {
        sameOriginTargetHits += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.url === '/redirect-307-same') {
        res.writeHead(307, { Location: '/same-origin-target' });
        res.end();
        return;
      }
      if (req.url === '/redirect-308-same') {
        res.writeHead(308, { Location: '/same-origin-target' });
        res.end();
        return;
      }
      if (req.url === '/redirect-307') {
        res.writeHead(307, { Location: `${targetOrigin}/api/compiler/g142/compile` });
        res.end();
        return;
      }
      if (req.url === '/redirect-308') {
        res.writeHead(308, { Location: `${targetOrigin}/api/compiler/g142/compile` });
        res.end();
        return;
      }
      if (req.url === '/redirect-302-put') {
        res.writeHead(302, { Location: `${targetOrigin}/api/compiler/g142/compile` });
        res.end();
        return;
      }
      if (req.url === '/redirect-302-get') {
        res.writeHead(302, { Location: `${targetOrigin}/api/languages` });
        res.end();
        return;
      }
      if (req.url === '/redirect-303-post') {
        res.writeHead(303, { Location: `${targetOrigin}/api/languages` });
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => sourceServer.listen(0, '127.0.0.1', () => resolve()));
    cleanups.push(() => new Promise<void>((resolve) => sourceServer.close(() => resolve())));
    const sourcePort = (sourceServer.address() as { port: number }).port;
    const sourceOrigin = `http://127.0.0.1:${sourcePort}`;

    const allowlist = new CeServerOriginAllowlist(null, [sourceOrigin, targetOrigin]);
    const proxyBase = encodeCeProxyBaseUrl(sourceOrigin, RENDERER_ORIGIN);
    const activeConnId = 'conn-redirect-test-1';
    const baseOpts = {
      allowlist,
      getActiveConnectionId: () => activeConnId,
      rendererOrigin: RENDERER_ORIGIN,
    };

    // 0. Same-origin 307 GET & 308 POST are ALSO unconditionally rejected (403, 0 hits on target)
    const res307Same = await handleCeProxyRequest(
      new Request(`${proxyBase}/redirect-307-same`, { method: 'GET' }),
      baseOpts,
    );
    expect(res307Same.status).toBe(403);
    expect(((await res307Same.json()) as { error: string }).error).toMatch(/307\/308/i);
    expect(sameOriginTargetHits).toBe(0);

    const res308Same = await handleCeProxyRequest(
      new Request(`${proxyBase}/redirect-308-same`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: RENDERER_ORIGIN,
          [CE_PROXY_CONNECTION_ID_HEADER]: activeConnId,
        },
        body: JSON.stringify({ source: 'int same_origin() { return 1; }' }),
      }),
      baseOpts,
    );
    expect(res308Same.status).toBe(403);
    expect(sameOriginTargetHits).toBe(0);

    // 1. Cross-origin 307 POST with compile source body -> 403, 0 hits / 0 bytes forwarded
    const res307 = await handleCeProxyRequest(
      new Request(`${proxyBase}/redirect-307`, {
        method: 'POST',
        headers: {
          authorization: 'Bearer ce_secret_token',
          'content-type': 'application/json',
          cookie: 'ce_session=secret',
          origin: RENDERER_ORIGIN,
          [CE_PROXY_CONNECTION_ID_HEADER]: activeConnId,
        },
        body: JSON.stringify({ source: 'int proprietary_algo() { return 42; }' }),
      }),
      baseOpts,
    );
    expect(res307.status).toBe(403);
    expect(((await res307.json()) as { error: string }).error).toBe(
      'Upstream 307/308 redirect is forbidden.',
    );
    expect(targetHitCount).toBe(0);

    // 2. Cross-origin 308 POST with compile source body -> 403, 0 hits / 0 bytes forwarded
    const res308 = await handleCeProxyRequest(
      new Request(`${proxyBase}/redirect-308`, {
        method: 'POST',
        headers: {
          authorization: 'Bearer ce_secret_token',
          'content-type': 'application/json',
          origin: RENDERER_ORIGIN,
          [CE_PROXY_CONNECTION_ID_HEADER]: activeConnId,
        },
        body: JSON.stringify({ source: 'int proprietary_algo() { return 42; }' }),
      }),
      baseOpts,
    );
    expect(res308.status).toBe(403);
    expect(targetHitCount).toBe(0);

    // 2b. Cross-origin 302 PUT with request body -> 403, 0 hits / 0 bytes forwarded
    const res302Put = await handleCeProxyRequest(
      new Request(`${proxyBase}/redirect-302-put`, {
        method: 'PUT',
        headers: {
          'content-type': 'application/json',
          origin: RENDERER_ORIGIN,
          [CE_PROXY_CONNECTION_ID_HEADER]: activeConnId,
        },
        body: JSON.stringify({ source: 'int secret_put() { return 7; }' }),
      }),
      baseOpts,
    );
    expect(res302Put.status).toBe(403);
    expect(((await res302Put.json()) as { error: string }).error).toBe(
      'Upstream cross-origin redirect with request body is forbidden.',
    );
    expect(targetHitCount).toBe(0);

    // 3. Bodyless cross-origin 302 GET -> strips explicit Authorization & Cookie
    const res302 = await handleCeProxyRequest(
      new Request(`${proxyBase}/redirect-302-get`, {
        method: 'GET',
        headers: {
          authorization: 'Bearer ce_secret_token',
          cookie: 'ce_session=secret',
        },
      }),
      baseOpts,
    );
    expect(res302.status).toBe(200);
    expect(targetHitCount).toBe(1);
    expect(lastTargetMethod).toBe('GET');
    expect(seenHeaders.authorization).toBeUndefined();
    expect(seenHeaders.cookie).toBeUndefined();

    // 3b. Auto-injected Authorization from getActiveAuthHeaders is ALSO stripped on cross-origin 302
    const res302Injected = await handleCeProxyRequest(
      new Request(`${proxyBase}/redirect-302-get`, { method: 'GET' }),
      {
        ...baseOpts,
        getActiveAuthHeaders: (origin) =>
          origin === sourceOrigin ? { authorization: 'Bearer ce_auto_injected' } : null,
      },
    );
    expect(res302Injected.status).toBe(200);
    expect(targetHitCount).toBe(2);
    expect(seenHeaders.authorization).toBeUndefined();

    // 4. Cross-origin 303 POST converts to bodyless GET and strips auth headers + body
    const res303 = await handleCeProxyRequest(
      new Request(`${proxyBase}/redirect-303-post`, {
        method: 'POST',
        headers: {
          authorization: 'Bearer ce_secret_token',
          'content-type': 'application/json',
          cookie: 'ce_session=secret',
          origin: RENDERER_ORIGIN,
          [CE_PROXY_CONNECTION_ID_HEADER]: activeConnId,
        },
        body: JSON.stringify({ source: 'do not forward this body' }),
      }),
      baseOpts,
    );
    expect(res303.status).toBe(200);
    expect(targetHitCount).toBe(3);
    expect(lastTargetMethod).toBe('GET');
    expect(lastTargetBody).toBe('');
    expect(seenHeaders.authorization).toBeUndefined();
    expect(seenHeaders.cookie).toBeUndefined();
  });

  it('rejects bodyless cross-origin 307/308 redirects, strips x-api-key/x-auth-token headers and credential query params on cross-origin redirects, rejects embedded-credential redirects, and strips WWW-Authenticate', async () => {
    let targetHitCount = 0;
    let lastTargetUrl = '';
    let lastTargetHeaders: http.IncomingHttpHeaders = {};

    const targetServer = http.createServer((req, res) => {
      targetHitCount += 1;
      lastTargetUrl = req.url ?? '';
      lastTargetHeaders = req.headers;
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'WWW-Authenticate': 'Basic realm="Private CE"',
      });
      res.end(JSON.stringify({ ok: true }));
    });
    await new Promise<void>((resolve) => targetServer.listen(0, '127.0.0.1', () => resolve()));
    cleanups.push(() => new Promise<void>((resolve) => targetServer.close(() => resolve())));
    const targetOrigin = `http://127.0.0.1:${(targetServer.address() as { port: number }).port}`;

    const sourceServer = http.createServer((req, res) => {
      if (req.url === '/redirect-307-get') {
        res.writeHead(307, { Location: `${targetOrigin}/api/languages` });
        res.end();
        return;
      }
      if (req.url === '/redirect-308-get') {
        res.writeHead(308, { Location: `${targetOrigin}/api/languages` });
        res.end();
        return;
      }
      if (req.url === '/redirect-302-creds') {
        res.writeHead(302, {
          Location: `${targetOrigin}/api/compilers?lang=cpp&token=secret1&api_key=secret2&access_token=secret3&secret=secret4&password=secret5&session_id=secret6&fields=id,name`,
        });
        res.end();
        return;
      }
      if (req.url === '/redirect-userinfo') {
        const targetHost = new URL(targetOrigin).host;
        res.writeHead(302, { Location: `http://admin:hunter2@${targetHost}/api/languages` });
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => sourceServer.listen(0, '127.0.0.1', () => resolve()));
    cleanups.push(() => new Promise<void>((resolve) => sourceServer.close(() => resolve())));
    const sourceOrigin = `http://127.0.0.1:${(sourceServer.address() as { port: number }).port}`;

    const allowlist = new CeServerOriginAllowlist(null, [sourceOrigin, targetOrigin]);
    const proxyBase = encodeCeProxyBaseUrl(sourceOrigin, RENDERER_ORIGIN);

    // Bodyless GET 307 cross-origin redirect -> 403, 0 hits on target
    const res307Get = await handleCeProxyRequest(
      new Request(`${proxyBase}/redirect-307-get`, { method: 'GET' }),
      { allowlist, rendererOrigin: RENDERER_ORIGIN },
    );
    expect(res307Get.status).toBe(403);
    expect(targetHitCount).toBe(0);

    // Bodyless GET 308 cross-origin redirect -> 403, 0 hits on target
    const res308Get = await handleCeProxyRequest(
      new Request(`${proxyBase}/redirect-308-get`, { method: 'GET' }),
      { allowlist, rendererOrigin: RENDERER_ORIGIN },
    );
    expect(res308Get.status).toBe(403);
    expect(targetHitCount).toBe(0);

    // Embedded credentials in Location -> 403, 0 hits on target
    const resUserinfo = await handleCeProxyRequest(
      new Request(`${proxyBase}/redirect-userinfo`, { method: 'GET' }),
      { allowlist, rendererOrigin: RENDERER_ORIGIN },
    );
    expect(resUserinfo.status).toBe(403);
    expect(targetHitCount).toBe(0);

    // Cross-origin 302 strips auth headers (Authorization, Cookie, x-api-key, x-auth-token) + credential query params
    const res302Creds = await handleCeProxyRequest(
      new Request(`${proxyBase}/redirect-302-creds`, {
        method: 'GET',
        headers: {
          authorization: 'Bearer top-secret',
          cookie: 'ce_sid=top-secret',
          'x-api-key': 'ce-api-key-secret',
          'x-auth-token': 'ce-auth-token-secret',
        },
      }),
      { allowlist, rendererOrigin: RENDERER_ORIGIN },
    );
    expect(res302Creds.status).toBe(200);
    expect(res302Creds.headers.get('www-authenticate')).toBeNull();
    expect(targetHitCount).toBe(1);
    expect(lastTargetHeaders.authorization).toBeUndefined();
    expect(lastTargetHeaders.cookie).toBeUndefined();
    expect(lastTargetHeaders['x-api-key']).toBeUndefined();
    expect(lastTargetHeaders['x-auth-token']).toBeUndefined();
    expect(lastTargetUrl).toBe('/api/compilers?lang=cpp&fields=id%2Cname');
  });

  it('fails closed to session-only memory when safeStorage is unavailable, purges legacy plaintext secrets on load, serializes concurrent same-ms atomic writes, and clears prior origin on server switch', async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'ce-hardening-test-'));
    cleanups.push(() => rm(tempDir, { force: true, recursive: true }));

    const storageDir = path.join(tempDir, 'compiler-explorer-companion');
    const allowlistPath = path.join(storageDir, 'proxy-allowlist.json');
    const connectionPath = path.join(storageDir, 'connection.json');

    const unavailableCipher: CeSecretCipher = {
      isAvailable: () => false,
      encrypt: () => {
        throw new Error('safeStorage unavailable');
      },
      decrypt: () => {
        throw new Error('safeStorage unavailable');
      },
    };

    const availableCipher: CeSecretCipher = {
      isAvailable: () => true,
      encrypt: (plain) => Buffer.from(`enc:${plain}`, 'utf8').toString('base64'),
      decrypt: (cipher) => {
        const decoded = Buffer.from(cipher, 'base64').toString('utf8');
        if (!decoded.startsWith('enc:')) throw new Error('corrupt cipher');
        return decoded.slice(4);
      },
    };

    // 1. safeStorage unavailable -> session-only memory, ZERO plaintext written to disk
    const allowlist = new CeServerOriginAllowlist(allowlistPath);
    const storeNoEnc = new CeConnectionStore(connectionPath, allowlist, unavailableCipher);
    const saved = await storeNoEnc.save({
      serverUrl: 'http://127.0.0.1:10240',
      serverLabel: '127.0.0.1:10240',
      authHeader: 'Bearer session-only-secret-42',
      languageCount: 4,
    });
    expect(saved.credentialsSessionOnly).toBe(true);
    expect(storeNoEnc.getPublicProfile()?.credentialsSessionOnly).toBe(true);
    expect(storeNoEnc.getAuthHeadersForOrigin('http://127.0.0.1:10240')).toEqual({
      authorization: 'Bearer session-only-secret-42',
    });
    expect(storeNoEnc.getAuthHeadersForOrigin('http://127.0.0.1:10241')).toBeNull();

    const rawOnDisk = await readFile(connectionPath, 'utf8');
    expect(rawOnDisk).not.toContain('session-only-secret-42');
    expect(rawOnDisk).not.toContain('authHeader');
    expect(rawOnDisk).not.toContain('authHeaderEncrypted');

    // Restarting store without safeStorage loads server URL only, zero leaked credential
    const restarted = new CeConnectionStore(
      connectionPath,
      new CeServerOriginAllowlist(allowlistPath),
      unavailableCipher,
    );
    await restarted.load();
    expect(restarted.get()?.serverUrl).toBe('http://127.0.0.1:10240');
    expect(restarted.get()?.authMode).toBe('none');
    expect(restarted.get()?.authHeader).toBeNull();

    // 2. Legacy plaintext authHeader on disk is purged immediately on load (never trusted)
    await writeFile(
      connectionPath,
      JSON.stringify(
        {
          serverUrl: 'http://127.0.0.1:10240',
          serverLabel: '127.0.0.1:10240',
          authHeader: 'Bearer legacy-plaintext-secret-999',
          languageCount: 4,
          connectedAt: '2026-12-19T00:00:00Z',
        },
        null,
        2,
      ),
      'utf8',
    );
    const purgeStore = new CeConnectionStore(
      connectionPath,
      new CeServerOriginAllowlist(allowlistPath),
      availableCipher,
    );
    const loadedPurged = await purgeStore.load();
    expect(loadedPurged?.authMode).toBe('none');
    expect(loadedPurged?.authHeader).toBeNull();
    const afterPurgeDisk = await readFile(connectionPath, 'utf8');
    expect(afterPurgeDisk).not.toContain('legacy-plaintext-secret-999');
    expect(afterPurgeDisk).not.toContain('authHeader');

    // 2b. Legacy plaintext alongside authHeaderEncrypted -> keeps encrypted secret and purges plaintext field
    await writeFile(
      connectionPath,
      JSON.stringify(
        {
          serverUrl: 'http://127.0.0.1:10240',
          serverLabel: '127.0.0.1:10240',
          authHeader: 'Bearer stale-plaintext-secret',
          authHeaderEncrypted: availableCipher.encrypt('Bearer encrypted-valid-secret'),
          languageCount: 4,
          connectedAt: '2026-12-19T00:00:00Z',
        },
        null,
        2,
      ),
      'utf8',
    );
    const mixedStore = new CeConnectionStore(
      connectionPath,
      new CeServerOriginAllowlist(allowlistPath),
      availableCipher,
    );
    const loadedMixed = await mixedStore.load();
    expect(loadedMixed?.authMode).toBe('bearer');
    expect(loadedMixed?.authHeader).toBe('Bearer encrypted-valid-secret');
    const afterMixedDisk = await readFile(connectionPath, 'utf8');
    expect(afterMixedDisk).not.toContain('stale-plaintext-secret');
    expect(afterMixedDisk).toContain('authHeaderEncrypted');

    // 2c. Encrypted connection on disk when safeStorage becomes unavailable -> fails closed + clears allowlist
    const lockedAllowlist = new CeServerOriginAllowlist(allowlistPath, ['http://127.0.0.1:10240']);
    const lockedStore = new CeConnectionStore(connectionPath, lockedAllowlist, unavailableCipher);
    expect(await lockedStore.load()).toBeNull();
    expect(lockedAllowlist.list()).toEqual([]);

    // 3. Concurrent same-ms atomic writes never collide or leave temp files behind
    const concurrentAllowlist = new CeServerOriginAllowlist(allowlistPath);
    const concurrentStore = new CeConnectionStore(
      connectionPath,
      concurrentAllowlist,
      availableCipher,
    );
    await Promise.all(
      Array.from({ length: 12 }, (_, idx) =>
        concurrentStore.save({
          serverUrl: `http://127.0.0.1:${11000 + idx}`,
          serverLabel: `server-${idx}`,
          authHeader: `Bearer token-${idx}`,
          languageCount: idx + 1,
        }),
      ),
    );
    const finalDisk = JSON.parse(await readFile(connectionPath, 'utf8')) as {
      serverUrl: string;
      serverLabel: string;
      authHeaderEncrypted?: string;
    };
    expect(finalDisk.serverUrl).toBe('http://127.0.0.1:11011');
    expect(finalDisk.serverLabel).toBe('server-11');
    expect(typeof finalDisk.authHeaderEncrypted).toBe('string');
    // Previous origins revoked, only latest server origin bound in allowlist + auth
    expect(concurrentAllowlist.list()).toEqual(['http://127.0.0.1:11011']);
    expect(concurrentStore.getAuthHeadersForOrigin('http://127.0.0.1:11000')).toBeNull();
    expect(concurrentStore.getAuthHeadersForOrigin('http://127.0.0.1:11011')).toEqual({
      authorization: 'Bearer token-11',
    });
    const dirEntries = await readdir(storageDir);
    expect(dirEntries.filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it('surfaces truthful errors with zero fabricated assembly when the compiler server fails, returns malformed payloads, or is unreachable', async () => {
    const failingServer = http.createServer((req, res) => {
      if (req.url === '/api/compiler/g142/compile') {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Compiler sandbox crashed (exit 139)' }));
        return;
      }
      if (req.url === '/api/compiler/clang1910/compile') {
        res.writeHead(502, { 'Content-Type': 'text/html' });
        res.end('<html><body>502 Bad Gateway</body></html>');
        return;
      }
      if (req.url === '/api/compiler/r1820/compile') {
        // Malformed 200 payload missing both numeric `code` and `asm[]`
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'upstream-maintenance' }));
        return;
      }
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Service Unavailable' }));
    });
    await new Promise<void>((resolve) => failingServer.listen(0, '127.0.0.1', () => resolve()));
    const failingOrigin = `http://127.0.0.1:${(failingServer.address() as { port: number }).port}`;
    let closed = false;
    const closeFailingServer = async () => {
      if (!closed) {
        closed = true;
        await new Promise<void>((resolve) => failingServer.close(() => resolve()));
      }
    };
    cleanups.push(closeFailingServer);

    const allowlist = new CeServerOriginAllowlist(null, [failingOrigin]);
    const proxyBaseUrl = encodeCeProxyBaseUrl(failingOrigin, RENDERER_ORIGIN);
    const activeConnId = 'conn-failing-test-1';
    const proxyFetch: typeof fetch = (input, init) =>
      handleCeProxyRequest(new Request(input, init), {
        allowlist,
        getActiveConnectionId: () => activeConnId,
        rendererOrigin: RENDERER_ORIGIN,
      });

    // HTTP 500 -> truthful error, never fabricated assembly
    await expect(
      compileSource(
        { proxyBaseUrl, connectionId: activeConnId },
        { compilerId: 'g142', source: 'int f() { return 1; }', userArguments: '-O2' },
        proxyFetch,
      ),
    ).rejects.toThrow(/HTTP 500.*Compiler sandbox crashed/i);

    // HTTP 502 HTML -> truthful error
    await expect(
      compileSource(
        { proxyBaseUrl, connectionId: activeConnId },
        { compilerId: 'clang1910', source: 'int f() { return 1; }', userArguments: '-O2' },
        proxyFetch,
      ),
    ).rejects.toThrow(/HTTP 502/i);

    // Malformed 200 JSON missing code/asm -> truthful invalid response error
    await expect(
      compileSource(
        { proxyBaseUrl, connectionId: activeConnId },
        { compilerId: 'r1820', source: 'pub fn f() -> i32 { 1 }', userArguments: '' },
        proxyFetch,
      ),
    ).rejects.toThrow(/invalid compile response/i);

    // Unreachable / stopped server -> proxy returns 502 and compileSource throws truthful error
    await closeFailingServer();
    await expect(
      compileSource(
        { proxyBaseUrl, connectionId: activeConnId },
        { compilerId: 'g142', source: 'int f() { return 1; }', userArguments: '-O2' },
        proxyFetch,
      ),
    ).rejects.toThrow(/HTTP 502|Unable to reach Compiler Explorer server/i);
  });

  it('enforces mutating request connection-id guard (fail-closed 403/409, zero upstream bytes, never leaks internal header)', async () => {
    let upstreamHits = 0;
    let lastHeaders: http.IncomingHttpHeaders = {};
    const server = http.createServer((req, res) => {
      upstreamHits += 1;
      lastHeaders = req.headers;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ code: 0, asm: [], stdout: [], stderr: [] }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    const allowlist = new CeServerOriginAllowlist(null);
    const store = new CeConnectionStore(null, allowlist);
    const conn1 = await store.save({
      serverUrl: origin,
      serverLabel: 'ce-1',
      authHeader: 'Bearer token-conn-1',
      languageCount: 1,
    });
    const proxyBase = encodeCeProxyBaseUrl(origin, RENDERER_ORIGIN);

    // 1. Missing x-ce-connection-id header -> 403, 0 upstream hits
    const missingHeaderRes = await handleCeProxyRequest(
      new Request(`${proxyBase}/api/compiler/g142/compile`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: RENDERER_ORIGIN },
        body: JSON.stringify({ source: 'int a;' }),
      }),
      {
        allowlist,
        getActiveAuthHeaders: (o, cid) => store.getAuthHeadersForOrigin(o, cid),
        getActiveConnectionId: () => store.get()?.connectionId ?? null,
        rendererOrigin: RENDERER_ORIGIN,
      },
    );
    expect(missingHeaderRes.status).toBe(403);
    expect(upstreamHits).toBe(0);

    // 2. Omitted getActiveConnectionId callback -> fail-closed 403, 0 upstream hits
    const omittedGuardRes = await handleCeProxyRequest(
      new Request(`${proxyBase}/api/compiler/g142/compile`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: RENDERER_ORIGIN,
          [CE_PROXY_CONNECTION_ID_HEADER]: conn1.connectionId,
        },
        body: JSON.stringify({ source: 'int a;' }),
      }),
      {
        allowlist,
        rendererOrigin: RENDERER_ORIGIN,
      },
    );
    expect(omittedGuardRes.status).toBe(403);
    expect(upstreamHits).toBe(0);

    // 3. Valid connectionId succeeds, injects matching auth, and NEVER forwards x-ce-connection-id upstream
    const okRes = await handleCeProxyRequest(
      new Request(`${proxyBase}/api/compiler/g142/compile`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: RENDERER_ORIGIN,
          [CE_PROXY_CONNECTION_ID_HEADER]: conn1.connectionId,
        },
        body: JSON.stringify({ source: 'int a;' }),
      }),
      {
        allowlist,
        getActiveAuthHeaders: (o, cid) => store.getAuthHeadersForOrigin(o, cid),
        getActiveConnectionId: () => store.get()?.connectionId ?? null,
        rendererOrigin: RENDERER_ORIGIN,
      },
    );
    expect(okRes.status).toBe(200);
    expect(upstreamHits).toBe(1);
    expect(lastHeaders.authorization).toBe('Bearer token-conn-1');
    expect(lastHeaders[CE_PROXY_CONNECTION_ID_HEADER]).toBeUndefined();

    // 4. Reconnecting to the SAME origin rotates connectionId; stale conn1 header MUST fail closed with 409
    const conn2 = await store.save({
      serverUrl: origin,
      serverLabel: 'ce-1-rotated',
      authHeader: 'Bearer token-conn-2',
      languageCount: 1,
    });
    expect(conn2.connectionId).not.toBe(conn1.connectionId);
    expect(store.getAuthHeadersForOrigin(origin, conn1.connectionId)).toBeNull();
    expect(store.getAuthHeadersForOrigin(origin, conn2.connectionId)).toEqual({
      authorization: 'Bearer token-conn-2',
    });

    const staleRes = await handleCeProxyRequest(
      new Request(`${proxyBase}/api/compiler/g142/compile`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: RENDERER_ORIGIN,
          [CE_PROXY_CONNECTION_ID_HEADER]: conn1.connectionId,
        },
        body: JSON.stringify({ source: 'int stale;' }),
      }),
      {
        allowlist,
        getActiveAuthHeaders: (o, cid) => store.getAuthHeadersForOrigin(o, cid),
        getActiveConnectionId: () => store.get()?.connectionId ?? null,
        rendererOrigin: RENDERER_ORIGIN,
      },
    );
    expect(staleRes.status).toBe(409);
    expect(upstreamHits).toBe(1);

    // 5. After clear(), active connectionId is null -> 403, 0 upstream hits
    await store.clear();
    const afterClearRes = await handleCeProxyRequest(
      new Request(`${proxyBase}/api/compiler/g142/compile`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: RENDERER_ORIGIN,
          [CE_PROXY_CONNECTION_ID_HEADER]: conn2.connectionId,
        },
        body: JSON.stringify({ source: 'int after_clear;' }),
      }),
      {
        allowlist: new CeServerOriginAllowlist(null, [origin]),
        getActiveConnectionId: () => store.get()?.connectionId ?? null,
        rendererOrigin: RENDERER_ORIGIN,
      },
    );
    expect(afterClearRes.status).toBe(403);
    expect(upstreamHits).toBe(1);
  });

  it('prevents concurrent save/clear race resurrection and serializes cross-instance canonical-path disk writes on Windows', async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'ce-concurrency-test-'));
    cleanups.push(() => rm(tempDir, { force: true, recursive: true }));

    const storageDir = path.join(tempDir, 'compiler-explorer-companion');
    const allowlistPath = path.join(storageDir, 'proxy-allowlist.json');
    const connectionPath = path.join(storageDir, 'connection.json');

    const cipher: CeSecretCipher = {
      isAvailable: () => true,
      encrypt: (plain) => Buffer.from(`enc:${plain}`, 'utf8').toString('base64'),
      decrypt: (ct) => {
        const decoded = Buffer.from(ct, 'base64').toString('utf8');
        if (!decoded.startsWith('enc:')) throw new Error('corrupt');
        return decoded.slice(4);
      },
    };

    // 1. Interleaved save() followed by clear() on the same store: FIFO mutex prevents resurrection
    const allowlist1 = new CeServerOriginAllowlist(allowlistPath);
    const store1 = new CeConnectionStore(connectionPath, allowlist1, cipher);
    await Promise.all([
      store1.save({
        serverUrl: 'http://127.0.0.1:12001',
        serverLabel: 's1',
        authHeader: 'Bearer tok-1',
      }),
      store1.save({
        serverUrl: 'http://127.0.0.1:12002',
        serverLabel: 's2',
        authHeader: 'Bearer tok-2',
      }),
      store1.clear(),
    ]);
    expect(store1.get()).toBeNull();
    expect(allowlist1.list()).toEqual([]);

    const verifyEmpty = new CeConnectionStore(
      connectionPath,
      new CeServerOriginAllowlist(allowlistPath),
      cipher,
    );
    expect(await verifyEmpty.load()).toBeNull();

    // 2. Concurrent writes across TWO separate store/allowlist instances sharing the SAME canonical path
    //    (including alternate slash/case path spelling on Windows) -> zero EPERM, zero leftover .tmp files
    const altConnectionPath =
      process.platform === 'win32'
        ? connectionPath.replace(/connection\.json$/u, 'CONNECTION.JSON')
        : connectionPath;
    const altAllowlistPath =
      process.platform === 'win32'
        ? allowlistPath.replace(/proxy-allowlist\.json$/u, 'PROXY-ALLOWLIST.JSON')
        : allowlistPath;
    const storeA = new CeConnectionStore(
      connectionPath,
      new CeServerOriginAllowlist(allowlistPath),
      cipher,
    );
    const storeB = new CeConnectionStore(
      altConnectionPath,
      new CeServerOriginAllowlist(altAllowlistPath),
      cipher,
    );

    const ops: Array<Promise<unknown>> = [];
    for (let i = 0; i < 16; i += 1) {
      const targetStore = i % 2 === 0 ? storeA : storeB;
      ops.push(
        targetStore.save({
          serverUrl: `http://127.0.0.1:${13000 + i}`,
          serverLabel: `multi-${i}`,
          authHeader: `Bearer multi-tok-${i}`,
          languageCount: i,
        }),
      );
      if (i % 5 === 0) {
        ops.push(targetStore.load());
      }
    }
    await Promise.all(ops);

    // Final file on disk must be valid JSON with zero plaintext secret and zero .tmp leftovers
    const rawFinal = await readFile(connectionPath, 'utf8');
    const parsedFinal = JSON.parse(rawFinal) as { serverUrl?: string; authHeaderEncrypted?: string };
    expect(parsedFinal.serverUrl).toMatch(/^http:\/\/127\.0\.0\.1:130\d\d$/u);
    expect(rawFinal).not.toContain('Bearer multi-tok-');
    expect(typeof parsedFinal.authHeaderEncrypted).toBe('string');

    const entries = await readdir(storageDir);
    expect(entries.filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it('enforces connectionMutationEpoch so stale/concurrent connect attempts cannot resurrect cleared state or bind wrong credentials', async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'ce-epoch-test-'));
    cleanups.push(() => rm(tempDir, { force: true, recursive: true }));

    const allowlist = new CeServerOriginAllowlist(path.join(tempDir, 'allowlist.json'));
    const store = new CeConnectionStore(path.join(tempDir, 'connection.json'), allowlist);

    let clearedAuthCacheCount = 0;
    let epoch = 0;

    let resolveSlowVerify!: () => void;
    let slowVerifyStarted!: () => void;
    const slowVerifyStartedPromise = new Promise<void>((resolve) => {
      slowVerifyStarted = resolve;
    });

    const coordinator = createCeConnectionCoordinator({
      store,
      getMutationEpoch: () => epoch,
      bumpMutationEpoch: () => {
        epoch += 1;
        return epoch;
      },
      onClearAuthCache: async () => {
        clearedAuthCacheCount += 1;
      },
      verifyConnection: async ({ serverUrl, auth, signal }) => {
        const origin = new URL(serverUrl).origin;
        const authHeader =
          auth?.mode === 'bearer' ? `Bearer ${auth.token}` : null;
        if (origin === 'http://127.0.0.1:14001') {
          slowVerifyStarted();
          await new Promise<void>((resolve) => {
            resolveSlowVerify = resolve;
          });
          // Intentionally resolve even if aborted to prove epoch check still rejects stale commit!
          void signal;
        }
        return {
          serverUrl,
          serverOrigin: origin,
          serverLabel: new URL(origin).host,
          authMode: auth?.mode ?? 'none',
          authHeader,
          languageCount: 3,
          sampleLanguages: ['C++'],
        };
      },
    });

    // 1. Slow connect(Server A) races with disconnect() -> disconnect wins, slow connect CANNOT resurrect cleared state
    const slowConnectPromise = coordinator.connect({
      serverUrl: 'http://127.0.0.1:14001',
      auth: { mode: 'bearer', token: 'token-server-a' },
    });
    await slowVerifyStartedPromise;
    await coordinator.disconnect();
    resolveSlowVerify();

    await expect(slowConnectPromise).rejects.toThrow(/superseded/i);
    expect(store.get()).toBeNull();
    expect(allowlist.list()).toEqual([]);
    expect(store.getAuthHeadersForOrigin('http://127.0.0.1:14001')).toBeNull();

    // 2. Slow connect(Server A, token-a) races with fast connect(Server B, token-b) -> Server B wins, zero wrong creds
    const slowStarted2 = new Promise<void>((resolve) => {
      slowVerifyStarted = resolve;
    });
    const slowConnectA = coordinator.connect({
      serverUrl: 'http://127.0.0.1:14001',
      auth: { mode: 'bearer', token: 'stale-token-a' },
    });
    await slowStarted2;

    const fastConnectB = await coordinator.connect({
      serverUrl: 'http://127.0.0.1:14002',
      auth: { mode: 'bearer', token: 'fresh-token-b' },
    });
    resolveSlowVerify();

    await expect(slowConnectA).rejects.toThrow(/superseded/i);
    expect(store.get()?.serverOrigin).toBe('http://127.0.0.1:14002');
    expect(store.get()?.connectionId).toBe(fastConnectB.connectionId);
    expect(allowlist.list()).toEqual(['http://127.0.0.1:14002']);
    expect(store.getAuthHeadersForOrigin('http://127.0.0.1:14001')).toBeNull();
    expect(store.getAuthHeadersForOrigin('http://127.0.0.1:14002')).toEqual({
      authorization: 'Bearer fresh-token-b',
    });

    // 3. Invalid URL fails synchronously BEFORE bumping epoch and preserves Server B
    const epochBeforeInvalid = coordinator.getMutationEpoch();
    await expect(
      coordinator.connect({ serverUrl: 'file:///etc/passwd', auth: { mode: 'none' } }),
    ).rejects.toThrow();
    expect(coordinator.getMutationEpoch()).toBe(epochBeforeInvalid);
    expect(store.get()?.serverOrigin).toBe('http://127.0.0.1:14002');

    // 4. Same-origin credential rotation rotates connectionId and clears auth cache
    const beforeCacheClears = clearedAuthCacheCount;
    const rotatedB = await coordinator.connect({
      serverUrl: 'http://127.0.0.1:14002',
      auth: { mode: 'bearer', token: 'rotated-token-b2' },
    });
    expect(rotatedB.connectionId).not.toBe(fastConnectB.connectionId);
    expect(clearedAuthCacheCount).toBe(beforeCacheClears + 1);
    expect(store.getAuthHeadersForOrigin('http://127.0.0.1:14002', fastConnectB.connectionId)).toBeNull();
    expect(store.getAuthHeadersForOrigin('http://127.0.0.1:14002', rotatedB.connectionId)).toEqual({
      authorization: 'Bearer rotated-token-b2',
    });
  });
});
