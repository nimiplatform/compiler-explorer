import http from 'node:http';

export interface RecordedCompileCall {
  readonly compilerId: string;
  readonly acceptHeader: string | undefined;
  readonly authHeader: string | undefined;
  readonly body: Record<string, unknown>;
}

export interface TestCeServerHandle {
  readonly origin: string;
  readonly close: () => Promise<void>;
  readonly requestCount: () => number;
  readonly recordedCompileCalls: RecordedCompileCall[];
}

const TEST_LANGUAGES = [
  {
    id: 'c++',
    name: 'C++',
    extensions: ['.cpp', '.cxx', '.h', '.hpp'],
    monaco: 'cppp',
    defaultCompiler: 'g142',
    example:
      '// Type your code here, or load an example.\nint square(int num) {\n    return num * num;\n}\n',
  },
  {
    id: 'c',
    name: 'C',
    extensions: ['.c', '.h'],
    monaco: 'nc',
    defaultCompiler: 'cg142',
    example: 'int square(int num) {\n    return num * num;\n}\n',
  },
  {
    id: 'rust',
    name: 'Rust',
    extensions: ['.rs'],
    monaco: 'rust',
    defaultCompiler: 'r1820',
    example: 'pub fn square(num: i32) -> i32 {\n    num * num\n}\n',
  },
  {
    id: 'go',
    name: 'Go',
    extensions: ['.go'],
    monaco: 'go',
    defaultCompiler: 'gl1230',
    example: 'package main\n\nfunc Square(num int) int {\n\treturn num * num\n}\n',
  },
] as const;

const TEST_COMPILERS = [
  {
    id: 'g142',
    name: 'x86-64 gcc 14.2',
    lang: 'c++',
    compilerType: '',
    semver: '14.2',
    instructionSet: 'amd64',
    groupName: 'x86-64 gcc',
  },
  {
    id: 'clang1910',
    name: 'x86-64 clang 19.1.0',
    lang: 'c++',
    compilerType: '',
    semver: '19.1.0',
    instructionSet: 'amd64',
    groupName: 'x86-64 clang',
  },
  {
    id: 'cg142',
    name: 'x86-64 gcc 14.2',
    lang: 'c',
    compilerType: '',
    semver: '14.2',
    instructionSet: 'amd64',
    groupName: 'x86-64 gcc',
  },
  {
    id: 'r1820',
    name: 'rustc 1.82.0',
    lang: 'rust',
    compilerType: 'rust',
    semver: '1.82.0',
    instructionSet: 'amd64',
    groupName: 'rustc',
  },
  {
    id: 'gl1230',
    name: 'x86-64 gc 1.23.0',
    lang: 'go',
    compilerType: 'golang',
    semver: '1.23.0',
    instructionSet: 'amd64',
    groupName: 'go',
  },
] as const;

const TEST_FORMATS = [
  {
    name: 'clang-format',
    version: '19.1.0',
    styles: ['LLVM', 'Google', 'Chromium', 'Mozilla', 'WebKit'],
    type: 'clangformat',
  },
  {
    name: 'rustfmt',
    version: '1.8.0',
    styles: ['Default'],
    type: 'rustfmt',
  },
] as const;

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(text) as Record<string, unknown>);
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject);
  });
}

/**
 * Test-only loopback HTTP server implementing the official Compiler Explorer
 * REST API (`/api/*`) wire protocol for automated integration verification.
 * Strictly lives under `tests/` and is NEVER imported by app runtime code.
 */
export async function startTestCeServer(options?: {
  readonly requiredAuthHeader?: string;
}): Promise<TestCeServerHandle> {
  let requests = 0;
  const recordedCompileCalls: RecordedCompileCall[] = [];

  const server = http.createServer(async (req, res) => {
    requests += 1;

    if (options?.requiredAuthHeader) {
      if (req.headers.authorization !== options.requiredAuthHeader) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unauthorized' }));
        return;
      }
    }

    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const accept = req.headers.accept ?? '';
    const wantsJson = accept.includes('application/json');

    // GET /api/languages
    if (req.method === 'GET' && url.pathname === '/api/languages') {
      if (!wantsJson) {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Id | Name\nc++ | C++\n');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(TEST_LANGUAGES));
      return;
    }

    // GET /api/compilers
    if (req.method === 'GET' && url.pathname === '/api/compilers') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(TEST_COMPILERS));
      return;
    }

    // GET /api/compilers/{languageId}
    const compilersMatch = url.pathname.match(/^\/api\/compilers\/([^/]+)$/u);
    if (req.method === 'GET' && compilersMatch) {
      const langId = decodeURIComponent(compilersMatch[1] ?? '');
      const matching = TEST_COMPILERS.filter((c) => c.lang === langId);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(matching));
      return;
    }

    // POST /api/compiler/{compilerId}/compile
    const compileMatch = url.pathname.match(/^\/api\/compiler\/([^/]+)\/compile$/u);
    if (req.method === 'POST' && compileMatch) {
      const compilerId = decodeURIComponent(compileMatch[1] ?? '');
      const compiler = TEST_COMPILERS.find((c) => c.id === compilerId);
      if (!compiler) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: `Compiler '${compilerId}' was not found` }));
        return;
      }

      if (!wantsJson) {
        res.writeHead(406, { 'Content-Type': 'text/plain' });
        res.end('Send Accept: application/json for structured assembly output');
        return;
      }

      const body = await readJsonBody(req);
      recordedCompileCalls.push({
        compilerId,
        acceptHeader: req.headers.accept,
        authHeader: req.headers.authorization,
        body,
      });

      const source = typeof body.source === 'string' ? body.source : '';
      const opts =
        body.options && typeof body.options === 'object'
          ? (body.options as Record<string, unknown>)
          : {};
      const userArguments = typeof opts.userArguments === 'string' ? opts.userArguments : '';
      const filters =
        opts.filters && typeof opts.filters === 'object'
          ? (opts.filters as Record<string, unknown>)
          : {};
      const intel = filters.intel !== false;

      if (source.includes('SYNTAX_ERROR')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            code: 1,
            okToCache: true,
            stdout: [],
            stderr: [
              {
                text: "<source>:2:5: error: 'SYNTAX_ERROR' was not declared in this scope",
                tag: {
                  line: 2,
                  column: 5,
                  text: "'SYNTAX_ERROR' was not declared in this scope",
                  severity: 3,
                },
              },
            ],
            asm: [],
            asmSize: 0,
            execTime: 18,
          }),
        );
        return;
      }

      const isO0 = /\B-O0\b/u.test(userArguments);
      const asm = isO0
        ? [
            { text: `${compilerId}_fn:`, source: null, labels: [] },
            {
              text: intel ? '        push    rbp' : '        pushq   %rbp',
              source: { file: null, line: 1, column: 1, mainsource: true },
              labels: [],
            },
            {
              text: intel ? '        mov     rbp, rsp' : '        movq    %rsp, %rbp',
              source: { file: null, line: 1, column: 1, mainsource: true },
              labels: [],
            },
            {
              text: intel ? '        mov     DWORD PTR [rbp-4], edi' : '        movl    %edi, -4(%rbp)',
              source: { file: null, line: 2, column: 5, mainsource: true },
              labels: [],
            },
            {
              text: intel ? '        imul    eax, DWORD PTR [rbp-4]' : '        imull   -4(%rbp), %eax',
              source: { file: null, line: 2, column: 12, mainsource: true },
              labels: [],
            },
            {
              text: '        pop     rbp',
              source: { file: null, line: 3, column: 1, mainsource: true },
              labels: [],
            },
            {
              text: '        ret',
              source: { file: null, line: 3, column: 1, mainsource: true },
              labels: [],
            },
          ]
        : [
            { text: 'square(int):', source: null, labels: [] },
            {
              text: intel ? '        mov     eax, edi' : '        movl    %edi, %eax',
              source: { file: null, line: 2, column: 5, mainsource: true },
              labels: [],
            },
            {
              text: intel ? '        imul    eax, edi' : '        imull   %edi, %eax',
              source: { file: null, line: 2, column: 16, mainsource: true },
              labels: [],
            },
            {
              text: '        ret',
              source: { file: null, line: 3, column: 1, mainsource: true },
              labels: [],
            },
          ];

      const stderr = /\B-Wall\b/u.test(userArguments)
        ? [
            {
              text: '<source>:2:12: warning: test diagnostic enabled by -Wall',
              tag: {
                line: 2,
                column: 12,
                text: 'test diagnostic enabled by -Wall',
                severity: 2,
              },
            },
          ]
        : [];

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          code: 0,
          okToCache: true,
          stdout: [],
          stderr,
          asm,
          asmSize: asm.reduce((sum, item) => sum + item.text.length, 0),
          execTime: 42,
        }),
      );
      return;
    }

    // GET /api/formats
    if (req.method === 'GET' && url.pathname === '/api/formats') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(TEST_FORMATS));
      return;
    }

    // POST /api/format/{formatterName}
    const formatMatch = url.pathname.match(/^\/api\/format\/([^/]+)$/u);
    if (req.method === 'POST' && formatMatch) {
      const body = await readJsonBody(req);
      const rawSource = typeof body.source === 'string' ? body.source : '';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          exit: 0,
          answer: `${rawSource.trim()}\n`,
        }),
      );
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: `Not found: ${url.pathname}` }));
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address() as { port: number };
  const origin = `http://127.0.0.1:${address.port}`;

  return {
    origin,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
    requestCount: () => requests,
    recordedCompileCalls,
  };
}
