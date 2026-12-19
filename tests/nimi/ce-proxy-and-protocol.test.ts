import { mkdtemp, readFile, rm } from 'node:fs/promises';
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
  CeConnectionStore,
  CeServerOriginAllowlist,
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
        getActiveAuthHeaders: (origin) => reloadedStore.getAuthHeadersForOrigin(origin),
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

  it('fails closed (403, 0 bytes forwarded) on cross-origin 307/308 POST redirects carrying a body and strips Authorization/Cookie on bodyless cross-origin redirects', async () => {
    let targetHitCount = 0;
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

    // 1. Cross-origin 307 POST with compile source body -> 403, 0 hits / 0 bytes forwarded
    const res307 = await handleCeProxyRequest(
      new Request(`${proxyBase}/redirect-307`, {
        method: 'POST',
        headers: {
          authorization: 'Bearer ce_secret_token',
          'content-type': 'application/json',
          cookie: 'ce_session=secret',
          origin: RENDERER_ORIGIN,
        },
        body: JSON.stringify({ source: 'int proprietary_algo() { return 42; }' }),
      }),
      { allowlist, rendererOrigin: RENDERER_ORIGIN },
    );
    expect(res307.status).toBe(403);
    expect(((await res307.json()) as { error: string }).error).toBe(
      'Upstream cross-origin redirect with request body is forbidden.',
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
        },
        body: JSON.stringify({ source: 'int proprietary_algo() { return 42; }' }),
      }),
      { allowlist, rendererOrigin: RENDERER_ORIGIN },
    );
    expect(res308.status).toBe(403);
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
      { allowlist, rendererOrigin: RENDERER_ORIGIN },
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
        allowlist,
        getActiveAuthHeaders: (origin) =>
          origin === sourceOrigin ? { authorization: 'Bearer ce_auto_injected' } : null,
        rendererOrigin: RENDERER_ORIGIN,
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
        },
        body: JSON.stringify({ source: 'do not forward this body' }),
      }),
      { allowlist, rendererOrigin: RENDERER_ORIGIN },
    );
    expect(res303.status).toBe(200);
    expect(targetHitCount).toBe(3);
    expect(lastTargetMethod).toBe('GET');
    expect(lastTargetBody).toBe('');
    expect(seenHeaders.authorization).toBeUndefined();
    expect(seenHeaders.cookie).toBeUndefined();
  });
});
