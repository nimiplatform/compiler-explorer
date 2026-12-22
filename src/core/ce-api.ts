import {
  DEFAULT_CE_FILTERS,
  type CeAsmLabelRef,
  type CeAsmLine,
  type CeCompileFilters,
  type CeCompileResponse,
  type CeCompiler,
  type CeFormatter,
  type CeFormatResponse,
  type CeHostBridge,
  type CeLanguage,
  type CeOutputLine,
  type ConnectedCeSession,
} from './ce-types';

export const DEFAULT_GODBOLT_SERVER_URL = 'https://godbolt.org';
export const CE_PROXY_CONNECTION_ID_HEADER = 'x-ce-connection-id';

export function getCeHostBridge(): CeHostBridge | null {
  if (typeof window === 'undefined') {
    return null;
  }
  return window.ceNimiHost ?? null;
}

async function parseCeJsonResponse<T>(response: Response, endpointLabel: string): Promise<T> {
  if (!response.ok) {
    let detail = '';
    try {
      const contentType = response.headers.get('content-type') ?? '';
      if (contentType.includes('application/json')) {
        const errBody = (await response.json()) as { error?: unknown; message?: unknown };
        const msg =
          typeof errBody?.error === 'string'
            ? errBody.error
            : typeof errBody?.message === 'string'
              ? errBody.message
              : '';
        if (msg.trim()) {
          detail = `: ${msg.trim()}`;
        }
      } else {
        const text = (await response.text()).trim();
        if (text) {
          detail = `: ${text.slice(0, 240)}`;
        }
      }
    } catch {
      // Ignore secondary read failure.
    }
    throw new Error(`${endpointLabel} failed (HTTP ${response.status})${detail}`);
  }

  try {
    return (await response.json()) as T;
  } catch {
    throw new Error(`${endpointLabel} returned invalid JSON.`);
  }
}

export async function fetchLanguages(
  session: Pick<ConnectedCeSession, 'proxyBaseUrl'>,
  fetchImpl: typeof fetch = globalThis.fetch,
  signal?: AbortSignal,
): Promise<readonly CeLanguage[]> {
  const response = await fetchImpl(`${session.proxyBaseUrl}/api/languages`, {
    method: 'GET',
    headers: {
      accept: 'application/json',
    },
    ...(signal ? { signal } : {}),
  });

  const raw = await parseCeJsonResponse<unknown>(response, 'GET /api/languages');
  if (!Array.isArray(raw)) {
    throw new Error('GET /api/languages returned a non-array payload.');
  }

  const languages: CeLanguage[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      continue;
    }
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id.trim() : '';
    const name = typeof rec.name === 'string' ? rec.name.trim() : '';
    if (!id || !name) {
      continue;
    }
    languages.push({
      id,
      name,
      extensions: Array.isArray(rec.extensions)
        ? rec.extensions.filter((e): e is string => typeof e === 'string')
        : [],
      defaultCompiler:
        typeof rec.defaultCompiler === 'string' && rec.defaultCompiler.trim()
          ? rec.defaultCompiler.trim()
          : null,
      example: typeof rec.example === 'string' ? rec.example : '',
      monaco: typeof rec.monaco === 'string' && rec.monaco.trim() ? rec.monaco.trim() : null,
    });
  }

  return languages;
}

export async function fetchCompilersForLanguage(
  session: Pick<ConnectedCeSession, 'proxyBaseUrl'>,
  languageId: string,
  fetchImpl: typeof fetch = globalThis.fetch,
  signal?: AbortSignal,
): Promise<readonly CeCompiler[]> {
  const encodedLang = encodeURIComponent(languageId);
  const response = await fetchImpl(`${session.proxyBaseUrl}/api/compilers/${encodedLang}`, {
    method: 'GET',
    headers: {
      accept: 'application/json',
    },
    ...(signal ? { signal } : {}),
  });

  const raw = await parseCeJsonResponse<unknown>(
    response,
    `GET /api/compilers/${languageId}`,
  );
  if (!Array.isArray(raw)) {
    throw new Error(`GET /api/compilers/${languageId} returned a non-array payload.`);
  }

  const compilers: CeCompiler[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      continue;
    }
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id.trim() : '';
    const name = typeof rec.name === 'string' ? rec.name.trim() : '';
    if (!id || !name) {
      continue;
    }
    compilers.push({
      id,
      name,
      lang: typeof rec.lang === 'string' && rec.lang.trim() ? rec.lang.trim() : languageId,
      semver: typeof rec.semver === 'string' && rec.semver.trim() ? rec.semver.trim() : null,
      instructionSet:
        typeof rec.instructionSet === 'string' && rec.instructionSet.trim()
          ? rec.instructionSet.trim()
          : null,
      groupName:
        typeof rec.groupName === 'string' && rec.groupName.trim() ? rec.groupName.trim() : null,
      compilerType:
        typeof rec.compilerType === 'string' && rec.compilerType.trim()
          ? rec.compilerType.trim()
          : null,
    });
  }

  return compilers;
}

function normalizeOutputLines(raw: unknown): CeOutputLine[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const lines: CeOutputLine[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') {
      continue;
    }
    const rec = entry as Record<string, unknown>;
    const text = typeof rec.text === 'string' ? rec.text : '';
    const rawTag =
      rec.tag && typeof rec.tag === 'object' && !Array.isArray(rec.tag)
        ? (rec.tag as Record<string, unknown>)
        : null;
    lines.push({
      text,
      tag: rawTag
        ? {
            line:
              typeof rawTag.line === 'number' && Number.isFinite(rawTag.line)
                ? rawTag.line
                : null,
            column:
              typeof rawTag.column === 'number' && Number.isFinite(rawTag.column)
                ? rawTag.column
                : null,
            text: typeof rawTag.text === 'string' ? rawTag.text : null,
            severity:
              typeof rawTag.severity === 'number' && Number.isFinite(rawTag.severity)
                ? rawTag.severity
                : null,
          }
        : null,
    });
  }
  return lines;
}

function normalizeAsmLines(raw: unknown): CeAsmLine[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const lines: CeAsmLine[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') {
      continue;
    }
    const rec = entry as Record<string, unknown>;
    const text = typeof rec.text === 'string' ? rec.text : '';
    const rawSource =
      rec.source && typeof rec.source === 'object' && !Array.isArray(rec.source)
        ? (rec.source as Record<string, unknown>)
        : null;
    const labels: CeAsmLabelRef[] = Array.isArray(rec.labels)
      ? rec.labels
          .filter((l): l is Record<string, unknown> => Boolean(l) && typeof l === 'object')
          .map((l) => {
            const range =
              l.range && typeof l.range === 'object' && !Array.isArray(l.range)
                ? (l.range as Record<string, unknown>)
                : null;
            return {
              name: typeof l.name === 'string' ? l.name : '',
              startCol:
                typeof range?.startCol === 'number' && Number.isFinite(range.startCol)
                  ? range.startCol
                  : null,
              endCol:
                typeof range?.endCol === 'number' && Number.isFinite(range.endCol)
                  ? range.endCol
                  : null,
            };
          })
          .filter((l) => Boolean(l.name))
      : [];

    lines.push({
      text,
      source: rawSource
        ? {
            file: typeof rawSource.file === 'string' ? rawSource.file : null,
            line:
              typeof rawSource.line === 'number' && Number.isFinite(rawSource.line)
                ? rawSource.line
                : null,
            column:
              typeof rawSource.column === 'number' && Number.isFinite(rawSource.column)
                ? rawSource.column
                : null,
            mainsource: rawSource.mainsource !== false,
          }
        : null,
      labels,
      address:
        typeof rec.address === 'number' && Number.isFinite(rec.address) ? rec.address : null,
    });
  }
  return lines;
}

export async function compileSource(
  session: Pick<ConnectedCeSession, 'proxyBaseUrl' | 'connectionId'>,
  request: {
    readonly compilerId: string;
    readonly source: string;
    readonly userArguments: string;
    readonly languageId?: string;
    readonly filters?: Partial<CeCompileFilters>;
  },
  fetchImpl: typeof fetch = globalThis.fetch,
  signal?: AbortSignal,
): Promise<CeCompileResponse> {
  const filters: CeCompileFilters = {
    ...DEFAULT_CE_FILTERS,
    ...request.filters,
  };

  const payload = {
    source: request.source,
    compiler: request.compilerId,
    options: {
      userArguments: request.userArguments,
      compilerOptions: {
        skipAsm: false,
        executorRequest: false,
      },
      filters: {
        binary: false,
        binaryObject: false,
        commentOnly: filters.commentOnly,
        demangle: filters.demangle,
        directives: filters.directives,
        execute: false,
        intel: filters.intel,
        labels: filters.labels,
        libraryCode: filters.libraryCode,
        trim: filters.trim,
        debugCalls: false,
      },
      tools: [],
      libraries: [],
    },
    ...(request.languageId ? { lang: request.languageId } : {}),
    allowStoreCodeDebug: false,
  };

  const encodedCompiler = encodeURIComponent(request.compilerId);
  const response = await fetchImpl(
    `${session.proxyBaseUrl}/api/compiler/${encodedCompiler}/compile`,
    {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        [CE_PROXY_CONNECTION_ID_HEADER]: session.connectionId,
      },
      body: JSON.stringify(payload),
      ...(signal ? { signal } : {}),
    },
  );

  const data = await parseCeJsonResponse<Record<string, unknown>>(
    response,
    `POST /api/compiler/${request.compilerId}/compile`,
  );

  if (
    !data
    || typeof data !== 'object'
    || Array.isArray(data)
    || (typeof data.code !== 'number' && !Array.isArray(data.asm))
  ) {
    throw new Error('Compiler Explorer returned an invalid compile response object.');
  }

  const execTime =
    typeof data.execTime === 'number' && Number.isFinite(data.execTime)
      ? data.execTime
      : typeof data.execTime === 'string' && /^\d+(?:\.\d+)?$/u.test(data.execTime)
        ? Number(data.execTime)
        : null;

  return {
    code: typeof data.code === 'number' && Number.isFinite(data.code) ? data.code : -1,
    okToCache: Boolean(data.okToCache),
    asm: normalizeAsmLines(data.asm),
    stdout: normalizeOutputLines(data.stdout),
    stderr: normalizeOutputLines(data.stderr),
    execTime,
    asmSize:
      typeof data.asmSize === 'number' && Number.isFinite(data.asmSize) ? data.asmSize : null,
  };
}

export async function fetchFormats(
  session: Pick<ConnectedCeSession, 'proxyBaseUrl'>,
  fetchImpl: typeof fetch = globalThis.fetch,
  signal?: AbortSignal,
): Promise<readonly CeFormatter[]> {
  const response = await fetchImpl(`${session.proxyBaseUrl}/api/formats`, {
    method: 'GET',
    headers: {
      accept: 'application/json',
    },
    ...(signal ? { signal } : {}),
  });

  if (response.status === 404) {
    return [];
  }

  const raw = await parseCeJsonResponse<unknown>(response, 'GET /api/formats');
  if (!Array.isArray(raw)) {
    return [];
  }

  const formats: CeFormatter[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      continue;
    }
    const rec = item as Record<string, unknown>;
    const name = typeof rec.name === 'string' ? rec.name.trim() : '';
    if (!name) {
      continue;
    }
    formats.push({
      name,
      version: typeof rec.version === 'string' && rec.version.trim() ? rec.version.trim() : null,
      styles: Array.isArray(rec.styles)
        ? rec.styles.filter((s): s is string => typeof s === 'string' && Boolean(s.trim()))
        : [],
      type: typeof rec.type === 'string' && rec.type.trim() ? rec.type.trim() : null,
    });
  }

  return formats;
}

export async function formatSource(
  session: Pick<ConnectedCeSession, 'proxyBaseUrl' | 'connectionId'>,
  formatterName: string,
  request: {
    readonly source: string;
    readonly base?: string;
    readonly useSpaces?: boolean;
    readonly tabWidth?: number;
  },
  fetchImpl: typeof fetch = globalThis.fetch,
  signal?: AbortSignal,
): Promise<CeFormatResponse> {
  const response = await fetchImpl(
    `${session.proxyBaseUrl}/api/format/${encodeURIComponent(formatterName)}`,
    {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        [CE_PROXY_CONNECTION_ID_HEADER]: session.connectionId,
      },
      body: JSON.stringify({
        source: request.source,
        base: request.base ?? 'LLVM',
        useSpaces: request.useSpaces ?? true,
        tabWidth: request.tabWidth ?? 4,
      }),
      ...(signal ? { signal } : {}),
    },
  );

  const data = await parseCeJsonResponse<Record<string, unknown>>(
    response,
    `POST /api/format/${formatterName}`,
  );

  return {
    exit: typeof data.exit === 'number' && Number.isFinite(data.exit) ? data.exit : -1,
    answer: typeof data.answer === 'string' ? data.answer : '',
  };
}
