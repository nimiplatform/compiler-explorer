import type { NimiElectronAppBusinessServices } from '@nimiplatform/kit/shell/electron/main';
import type { NimiIntegrationProviderCall } from '@nimiplatform/sdk/app';
import {
  CE_PROXY_CONNECTION_ID_HEADER,
  encodeCeProxyBaseUrl,
  handleCeProxyRequest,
  INTERNAL_CE_COMPANION_ORIGIN,
  type CeConnectionStore,
  type CeServerOriginAllowlist,
} from './ce-proxy.js';

export type CeCompilerIntegrationClient = Pick<
  NimiElectronAppBusinessServices['integration'],
  'registerProvider' | 'pollProvider' | 'completeProvider' | 'unregisterProvider'
>;

export const CE_COMPILER_INTEGRATION_ID =
  'io.github.nimiplatform.compiler-explorer.compiler.v1';
export const CE_COMPILER_INTEGRATION_DISPLAY_NAME =
  'Compiler Explorer · Connected Compiler Server';
export const COMPILER_LIST_OP = 'compiler.list_compilers';
export const COMPILER_COMPILE_SNIPPET_OP = 'compiler.compile_snippet';

export const CE_COMPILER_OPERATIONS = [
  {
    name: COMPILER_LIST_OP,
    displayName: 'List Compiler Explorer compilers',
    description:
      'Reads live available compilers from your connected Compiler Explorer server (GET /api/compilers or GET /api/compilers/{languageId}) with optional language, search, and limit filters.',
    effect: 'read' as const,
    supportsCancel: false,
    retryPolicy: 'none' as const,
    inputSchemaJson: JSON.stringify({
      type: 'object',
      properties: {
        languageId: { type: 'string', minLength: 1, maxLength: 64 },
        search: { type: 'string', minLength: 1, maxLength: 120 },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
      },
      required: [],
      additionalProperties: false,
    }),
    outputSchemaJson: JSON.stringify({ type: 'object' }),
  },
  {
    name: COMPILER_COMPILE_SNIPPET_OP,
    displayName: 'Compile snippet on Compiler Explorer',
    description:
      'Compiles a source code snippet live on your connected Compiler Explorer server (POST /api/compiler/{compilerId}/compile) and returns real emitted assembly, source-line mappings, stdout, stderr diagnostics, and exit code.',
    effect: 'read' as const,
    supportsCancel: false,
    retryPolicy: 'none' as const,
    inputSchemaJson: JSON.stringify({
      type: 'object',
      properties: {
        compilerId: { type: 'string', minLength: 1, maxLength: 128 },
        source: { type: 'string', minLength: 1, maxLength: 65536 },
        userArguments: { type: 'string', maxLength: 1024 },
        languageId: { type: 'string', minLength: 1, maxLength: 64 },
        intel: { type: 'boolean' },
        demangle: { type: 'boolean' },
        directives: { type: 'boolean' },
        commentOnly: { type: 'boolean' },
        labels: { type: 'boolean' },
      },
      required: ['compilerId', 'source'],
      additionalProperties: false,
    }),
    outputSchemaJson: JSON.stringify({ type: 'object' }),
  },
] as const;

export type CeCompilerOperationName = (typeof CE_COMPILER_OPERATIONS)[number]['name'];
const OPERATION_NAMES = new Set<string>(CE_COMPILER_OPERATIONS.map((op) => op.name));

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function parseJsonObjectInput(rawInputJson: string): Record<string, unknown> {
  const trimmed = rawInputJson.trim();
  if (!trimmed) {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error('CE_INVALID_INPUT');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('CE_INVALID_INPUT');
  }
  return parsed as Record<string, unknown>;
}

function assertOnlyAllowedKeys(input: Record<string, unknown>, allowed: readonly string[]): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(input)) {
    if (!allowedSet.has(key)) {
      throw new Error('CE_INVALID_INPUT');
    }
  }
}

function parseSafeIdentifier(raw: unknown, maxLength: number): string {
  if (typeof raw !== 'string') {
    throw new Error('CE_INVALID_INPUT');
  }
  const trimmed = raw.trim();
  if (
    !trimmed
    || trimmed.length > maxLength
    || hasControlChars(trimmed)
    || trimmed.includes('/')
    || trimmed.includes('\\')
    || trimmed.includes('..')
    || trimmed.includes('?')
    || trimmed.includes('#')
  ) {
    throw new Error('CE_INVALID_INPUT');
  }
  return trimmed;
}

function parseOptionalSafeIdentifier(raw: unknown, maxLength: number): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  return parseSafeIdentifier(raw, maxLength);
}

function parseOptionalBoolean(raw: unknown, fallback: boolean): boolean {
  if (raw === undefined) {
    return fallback;
  }
  if (typeof raw !== 'boolean') {
    throw new Error('CE_INVALID_INPUT');
  }
  return raw;
}

function parseOptionalLimit(raw: unknown, defaultLimit: number): number {
  if (raw === undefined) {
    return defaultLimit;
  }
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 1 || raw > 100) {
    throw new Error('CE_INVALID_INPUT');
  }
  return raw;
}

function normalizeCompilerSummary(raw: unknown): {
  readonly id: string;
  readonly name: string;
  readonly lang: string | null;
  readonly semver: string | null;
  readonly instructionSet: string | null;
  readonly groupName: string | null;
} | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const item = raw as Record<string, unknown>;
  const id = typeof item.id === 'string' ? item.id.trim() : '';
  const name = typeof item.name === 'string' ? item.name.trim() : '';
  if (!id || !name) {
    return null;
  }
  return {
    id,
    name,
    lang: typeof item.lang === 'string' && item.lang.trim() ? item.lang.trim() : null,
    semver: typeof item.semver === 'string' && item.semver.trim() ? item.semver.trim() : null,
    instructionSet:
      typeof item.instructionSet === 'string' && item.instructionSet.trim()
        ? item.instructionSet.trim()
        : null,
    groupName:
      typeof item.groupName === 'string' && item.groupName.trim()
        ? item.groupName.trim()
        : null,
  };
}

function normalizeDiagnosticLines(raw: unknown): Array<{
  readonly text: string;
  readonly line: number | null;
  readonly column: number | null;
  readonly severity: number | null;
}> {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: Array<{
    readonly text: string;
    readonly line: number | null;
    readonly column: number | null;
    readonly severity: number | null;
  }> = [];
  for (const item of raw.slice(0, 500)) {
    if (!item || typeof item !== 'object') {
      continue;
    }
    const rec = item as Record<string, unknown>;
    const text = typeof rec.text === 'string' ? rec.text : '';
    const tag =
      rec.tag && typeof rec.tag === 'object' && !Array.isArray(rec.tag)
        ? (rec.tag as Record<string, unknown>)
        : null;
    out.push({
      text,
      line: typeof tag?.line === 'number' && Number.isFinite(tag.line) ? tag.line : null,
      column: typeof tag?.column === 'number' && Number.isFinite(tag.column) ? tag.column : null,
      severity:
        typeof tag?.severity === 'number' && Number.isFinite(tag.severity) ? tag.severity : null,
    });
  }
  return out;
}

function normalizeAsmLines(raw: unknown): Array<{
  readonly text: string;
  readonly sourceLine: number | null;
  readonly sourceColumn: number | null;
}> {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: Array<{
    readonly text: string;
    readonly sourceLine: number | null;
    readonly sourceColumn: number | null;
  }> = [];
  for (const item of raw.slice(0, 2500)) {
    if (!item || typeof item !== 'object') {
      continue;
    }
    const rec = item as Record<string, unknown>;
    const text = typeof rec.text === 'string' ? rec.text : '';
    const source =
      rec.source && typeof rec.source === 'object' && !Array.isArray(rec.source)
        ? (rec.source as Record<string, unknown>)
        : null;
    out.push({
      text,
      sourceLine:
        typeof source?.line === 'number' && Number.isFinite(source.line) ? source.line : null,
      sourceColumn:
        typeof source?.column === 'number' && Number.isFinite(source.column)
          ? source.column
          : null,
    });
  }
  return out;
}

export class CeCompilerCompanion {
  private readonly lifetime = new AbortController();
  private target?: string;
  private readonly active = new Map<string, AbortController>();

  constructor(
    private readonly integration: CeCompilerIntegrationClient,
    private readonly connectionStore: CeConnectionStore,
    private readonly allowlist: CeServerOriginAllowlist,
    private readonly fetchImpl?: typeof fetch,
  ) {}

  getTargetRef(): string | undefined {
    return this.target;
  }

  async serve(): Promise<void> {
    const registration = await this.integration.registerProvider({
      integrationId: CE_COMPILER_INTEGRATION_ID,
      displayName: CE_COMPILER_INTEGRATION_DISPLAY_NAME,
      operations: [...CE_COMPILER_OPERATIONS],
      skill:
        'List available real compilers and compile source snippets live against your connected Compiler Explorer server (Godbolt or self-hosted). Fails closed when disconnected or given invalid inputs.',
    });
    this.target = registration.targetRef;

    try {
      while (!this.lifetime.signal.aborted) {
        const batch = await this.integration.pollProvider({ waitMs: 25_000 });
        if (this.lifetime.signal.aborted) {
          break;
        }
        for (const canceledCallId of batch.canceledCallIds) {
          this.active.get(canceledCallId)?.abort();
        }
        for (const call of batch.calls) {
          void this.handleCall(call).catch(() => {
            // Invalidated sessions cannot deliver completions.
          });
        }
      }
    } finally {
      this.stop();
      if (this.target) {
        try {
          await this.integration.unregisterProvider({ targetRef: this.target });
        } catch {
          // Ignore unregister failure after session invalidation or shutdown.
        }
      }
    }
  }

  stop(): void {
    this.lifetime.abort();
    for (const controller of this.active.values()) {
      controller.abort();
    }
  }

  private async requestConnectedCe<T>(options: {
    readonly apiPath: string;
    readonly method: 'GET' | 'POST';
    readonly body?: Record<string, unknown>;
    readonly signal: AbortSignal;
  }): Promise<{
    readonly serverLabel: string;
    readonly data: T;
  }> {
    const profile = this.connectionStore.get();
    if (!profile) {
      throw new Error('CE_NOT_CONNECTED');
    }

    const proxyBase = encodeCeProxyBaseUrl(profile.serverUrl, INTERNAL_CE_COMPANION_ORIGIN);
    const normalizedPath = options.apiPath.startsWith('/')
      ? options.apiPath
      : `/${options.apiPath}`;
    const requestUrl = `${proxyBase}${normalizedPath}`;

    const headers: Record<string, string> = {
      accept: 'application/json',
      origin: INTERNAL_CE_COMPANION_ORIGIN,
    };
    if (options.method !== 'GET') {
      headers[CE_PROXY_CONNECTION_ID_HEADER] = profile.connectionId;
    }
    let serializedBody: string | undefined;
    if (options.body !== undefined) {
      headers['content-type'] = 'application/json';
      serializedBody = JSON.stringify(options.body);
    }

    const req = new Request(requestUrl, {
      method: options.method,
      headers,
      ...(serializedBody !== undefined ? { body: serializedBody } : {}),
      signal: options.signal,
    });

    const resp = await handleCeProxyRequest(req, {
      allowlist: this.allowlist,
      fetchImpl: this.fetchImpl,
      getActiveAuthHeaders: (origin, expectedConnectionId) =>
        this.connectionStore.getAuthHeadersForOrigin(origin, expectedConnectionId),
      getActiveConnectionId: () => this.connectionStore.get()?.connectionId ?? null,
      rendererOrigin: INTERNAL_CE_COMPANION_ORIGIN,
      signal: options.signal,
      timeoutMs: 25_000,
    });

    if (!resp.ok) {
      throw new Error(`CE_UPSTREAM_${resp.status}`);
    }

    let data: T;
    try {
      data = (await resp.json()) as T;
    } catch {
      throw new Error('CE_UPSTREAM_INVALID_RESPONSE');
    }

    return {
      serverLabel: profile.serverLabel,
      data,
    };
  }

  async executeOperation(
    operation: CeCompilerOperationName,
    rawInputJson: string,
    signal: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const input = parseJsonObjectInput(rawInputJson);
    signal.throwIfAborted();

    const profile = this.connectionStore.get();
    if (!profile) {
      throw new Error('CE_NOT_CONNECTED');
    }

    switch (operation) {
      case COMPILER_LIST_OP: {
        assertOnlyAllowedKeys(input, ['languageId', 'search', 'limit']);
        const languageId = parseOptionalSafeIdentifier(input.languageId, 64);
        const limit = parseOptionalLimit(input.limit, 50);

        let searchNeedle = '';
        if (input.search !== undefined) {
          if (typeof input.search !== 'string' || hasControlChars(input.search)) {
            throw new Error('CE_INVALID_INPUT');
          }
          const trimmed = input.search.trim();
          if (!trimmed || trimmed.length > 120) {
            throw new Error('CE_INVALID_INPUT');
          }
          searchNeedle = trimmed.toLowerCase();
        }

        const apiPath = languageId
          ? `/api/compilers/${encodeURIComponent(languageId)}`
          : '/api/compilers';

        const { serverLabel, data } = await this.requestConnectedCe<unknown>({
          apiPath,
          method: 'GET',
          signal,
        });

        if (!Array.isArray(data)) {
          throw new Error('CE_UPSTREAM_INVALID_RESPONSE');
        }

        let compilers = data
          .map(normalizeCompilerSummary)
          .filter((entry): entry is NonNullable<typeof entry> => entry !== null);

        if (searchNeedle) {
          compilers = compilers.filter(
            (c) =>
              c.id.toLowerCase().includes(searchNeedle)
              || c.name.toLowerCase().includes(searchNeedle)
              || (c.instructionSet?.toLowerCase().includes(searchNeedle) ?? false)
              || (c.semver?.toLowerCase().includes(searchNeedle) ?? false),
          );
        }

        const totalMatched = compilers.length;
        const sliced = compilers.slice(0, limit);

        return {
          serverLabel,
          languageId: languageId ?? null,
          totalMatched,
          totalReturned: sliced.length,
          compilers: sliced,
        };
      }

      case COMPILER_COMPILE_SNIPPET_OP: {
        assertOnlyAllowedKeys(input, [
          'compilerId',
          'source',
          'userArguments',
          'languageId',
          'intel',
          'demangle',
          'directives',
          'commentOnly',
          'labels',
        ]);
        const compilerId = parseSafeIdentifier(input.compilerId, 128);
        if (typeof input.source !== 'string') {
          throw new Error('CE_INVALID_INPUT');
        }
        if (!input.source.trim() || input.source.length > 65_536) {
          throw new Error('CE_INVALID_INPUT');
        }
        let userArguments = '';
        if (input.userArguments !== undefined) {
          if (
            typeof input.userArguments !== 'string'
            || input.userArguments.length > 1024
            || hasControlChars(input.userArguments)
          ) {
            throw new Error('CE_INVALID_INPUT');
          }
          userArguments = input.userArguments.trim();
        }
        const languageId = parseOptionalSafeIdentifier(input.languageId, 64);

        const intel = parseOptionalBoolean(input.intel, true);
        const demangle = parseOptionalBoolean(input.demangle, true);
        const directives = parseOptionalBoolean(input.directives, true);
        const commentOnly = parseOptionalBoolean(input.commentOnly, true);
        const labels = parseOptionalBoolean(input.labels, true);

        const payload: Record<string, unknown> = {
          source: input.source,
          compiler: compilerId,
          options: {
            userArguments,
            compilerOptions: {
              skipAsm: false,
              executorRequest: false,
            },
            filters: {
              binary: false,
              binaryObject: false,
              commentOnly,
              demangle,
              directives,
              execute: false,
              intel,
              labels,
              libraryCode: false,
              trim: false,
              debugCalls: false,
            },
            tools: [],
            libraries: [],
          },
          ...(languageId ? { lang: languageId } : {}),
          allowStoreCodeDebug: false,
        };

        const { serverLabel, data } = await this.requestConnectedCe<Record<string, unknown>>({
          apiPath: `/api/compiler/${encodeURIComponent(compilerId)}/compile`,
          method: 'POST',
          body: payload,
          signal,
        });

        if (
          !data
          || typeof data !== 'object'
          || Array.isArray(data)
          || (typeof data.code !== 'number' && !Array.isArray(data.asm))
        ) {
          throw new Error('CE_UPSTREAM_INVALID_RESPONSE');
        }

        const exitCode =
          typeof data.code === 'number' && Number.isFinite(data.code) ? data.code : -1;
        const asm = normalizeAsmLines(data.asm);
        const stdout = normalizeDiagnosticLines(data.stdout);
        const stderr = normalizeDiagnosticLines(data.stderr);
        const execTime =
          typeof data.execTime === 'number' && Number.isFinite(data.execTime)
            ? data.execTime
            : typeof data.execTime === 'string' && /^\d+(?:\.\d+)?$/u.test(data.execTime)
              ? Number(data.execTime)
              : null;

        return {
          serverLabel,
          compilerId,
          languageId: languageId ?? null,
          userArguments,
          code: exitCode,
          okToCache: Boolean(data.okToCache),
          execTime,
          asmSize:
            typeof data.asmSize === 'number' && Number.isFinite(data.asmSize)
              ? data.asmSize
              : null,
          asm,
          stdout,
          stderr,
        };
      }
    }
  }

  private async dispatch(
    call: NimiIntegrationProviderCall,
    signal: AbortSignal,
  ): Promise<Record<string, unknown>> {
    if (
      call.targetRef !== this.target
      || !call.consumerRef
      || !OPERATION_NAMES.has(call.operation)
    ) {
      throw new Error('CE_OPERATION_UNAVAILABLE');
    }
    return this.executeOperation(
      call.operation as CeCompilerOperationName,
      call.inputJson,
      signal,
    );
  }

  private async handleCall(call: NimiIntegrationProviderCall): Promise<void> {
    const controller = new AbortController();
    this.active.set(call.callId, controller);
    try {
      let resultJson = '';
      let errorCode = '';
      try {
        resultJson = JSON.stringify(await this.dispatch(call, controller.signal));
      } catch (error) {
        errorCode =
          error instanceof Error && /^CE_[A-Z0-9_]+$/u.test(error.message)
            ? error.message
            : 'CE_REQUEST_FAILED';
      }
      if (controller.signal.aborted || this.lifetime.signal.aborted) {
        return;
      }
      await this.integration.completeProvider({
        callId: call.callId,
        resultJson,
        errorCode,
      });
    } finally {
      this.active.delete(call.callId);
    }
  }
}
