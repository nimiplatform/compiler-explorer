import {
  getNimiShell,
  requireNimiRuntime,
  waitForNimiShell,
  type NimiAppScope,
  type NimiRequireRuntimeOptions,
  type NimiRequireRuntimeResult,
  type NimiShellElement,
} from '@nimiplatform/app-shell';
import type {
  NimiAppIntegrationProvider,
  NimiIntegrationProviderOperation,
} from '@nimiplatform/sdk/app';
import { compileSource } from '@/core/compiler';
import { loadWorkspace } from '@/core/storage';
import type {
  CodeSnippet,
  CompileMetrics,
  OptLevel,
  SourceLanguage,
  TargetArch,
  WorkspaceState,
} from '@/core/types';

export const CE_SNIPPETS_INTEGRATION_ID =
  'io.github.nimiplatform.compiler_explorer.snippets.v1';
export const CE_SNIPPETS_DISPLAY_NAME =
  'Compiler Explorer · Snippets & Assembly Compiler';
export const CE_SNIPPETS_LIST_OP = 'snippets.list';
export const CE_SNIPPETS_COMPILE_OP = 'snippets.compile';

export interface SnippetsListInput {
  readonly language?: SourceLanguage;
  readonly query?: string;
  readonly limit?: number;
}

export interface SnippetSummaryRecord {
  readonly id: string;
  readonly title: string;
  readonly language: SourceLanguage;
  readonly description: string;
  readonly builtin: boolean;
  readonly lineCount: number;
  readonly updatedAt: string;
}

export interface SnippetsListOutput {
  readonly activeSnippetId: string;
  readonly arch: TargetArch;
  readonly optLevel: OptLevel;
  readonly totalSnippets: number;
  readonly snippets: readonly SnippetSummaryRecord[];
}

export interface SnippetsCompileInput {
  readonly snippetId?: string;
  readonly source?: string;
  readonly arch?: TargetArch;
  readonly optLevel?: OptLevel;
}

export interface SnippetsCompileOutput {
  readonly ok: boolean;
  readonly snippetId: string | null;
  readonly arch: TargetArch;
  readonly optLevel: OptLevel;
  readonly compilerLabel: string;
  readonly flags: string;
  readonly functions: readonly string[];
  readonly metrics: CompileMetrics;
  readonly remarks: readonly { readonly pass: string; readonly line: number; readonly summary: string }[];
  readonly diagnostics: readonly { readonly severity: string; readonly line: number; readonly message: string }[];
  readonly asmText: string;
}

export interface CeSnippetsStoreBridge {
  readonly readWorkspace: () => WorkspaceState;
}

const VALID_ARCHS = new Set<TargetArch>(['x86_64-intel', 'x86_64-att', 'arm64', 'wasm32']);
const VALID_OPTS = new Set<OptLevel>(['O0', 'O2', 'O3']);

const SNIPPETS_LIST_INPUT_SCHEMA = JSON.stringify({
  type: 'object',
  additionalProperties: false,
  properties: {
    language: { type: 'string', enum: ['c', 'cpp', 'rust'] },
    query: { type: 'string', maxLength: 160 },
    limit: { type: 'integer', minimum: 1, maximum: 100 },
  },
});

const SNIPPET_SUMMARY_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    title: { type: 'string' },
    language: { type: 'string', enum: ['c', 'cpp', 'rust'] },
    description: { type: 'string' },
    builtin: { type: 'boolean' },
    lineCount: { type: 'integer' },
    updatedAt: { type: 'string' },
  },
  required: ['id', 'title', 'language', 'description', 'builtin', 'lineCount', 'updatedAt'],
};

const SNIPPETS_LIST_OUTPUT_SCHEMA = JSON.stringify({
  type: 'object',
  additionalProperties: false,
  properties: {
    activeSnippetId: { type: 'string' },
    arch: { type: 'string', enum: ['x86_64-intel', 'x86_64-att', 'arm64', 'wasm32'] },
    optLevel: { type: 'string', enum: ['O0', 'O2', 'O3'] },
    totalSnippets: { type: 'integer' },
    snippets: { type: 'array', items: SNIPPET_SUMMARY_SCHEMA },
  },
  required: ['activeSnippetId', 'arch', 'optLevel', 'totalSnippets', 'snippets'],
});

const SNIPPETS_COMPILE_INPUT_SCHEMA = JSON.stringify({
  type: 'object',
  additionalProperties: false,
  properties: {
    snippetId: { type: 'string', maxLength: 120 },
    source: { type: 'string', maxLength: 32000 },
    arch: { type: 'string', enum: ['x86_64-intel', 'x86_64-att', 'arm64', 'wasm32'] },
    optLevel: { type: 'string', enum: ['O0', 'O2', 'O3'] },
  },
});

const SNIPPETS_COMPILE_OUTPUT_SCHEMA = JSON.stringify({
  type: 'object',
  additionalProperties: false,
  properties: {
    ok: { type: 'boolean' },
    snippetId: { type: ['string', 'null'] },
    arch: { type: 'string' },
    optLevel: { type: 'string' },
    compilerLabel: { type: 'string' },
    flags: { type: 'string' },
    functions: { type: 'array', items: { type: 'string' } },
    metrics: {
      type: 'object',
      properties: {
        instructionCount: { type: 'integer' },
        totalLines: { type: 'integer' },
        stackBytes: { type: 'integer' },
        branchCount: { type: 'integer' },
        callCount: { type: 'integer' },
        basicBlockCount: { type: 'integer' },
        estimatedCycles: { type: 'integer' },
        codeBytes: { type: 'integer' },
      },
      required: [
        'instructionCount',
        'totalLines',
        'stackBytes',
        'branchCount',
        'callCount',
        'basicBlockCount',
        'estimatedCycles',
        'codeBytes',
      ],
    },
    remarks: { type: 'array', items: { type: 'object' } },
    diagnostics: { type: 'array', items: { type: 'object' } },
    asmText: { type: 'string' },
  },
  required: [
    'ok',
    'snippetId',
    'arch',
    'optLevel',
    'compilerLabel',
    'flags',
    'functions',
    'metrics',
    'remarks',
    'diagnostics',
    'asmText',
  ],
});

export const CE_SNIPPETS_OPERATIONS: readonly NimiIntegrationProviderOperation[] = Object.freeze([
  {
    name: CE_SNIPPETS_LIST_OP,
    displayName: 'List Compiler Explorer snippets',
    description:
      'List built-in benchmark and user-saved code snippets in the local Compiler Explorer workbench with optional language or keyword filtering.',
    inputSchemaJson: SNIPPETS_LIST_INPUT_SCHEMA,
    outputSchemaJson: SNIPPETS_LIST_OUTPUT_SCHEMA,
    effect: 'read',
    supportsCancel: false,
    retryPolicy: 'none',
  },
  {
    name: CE_SNIPPETS_COMPILE_OP,
    displayName: 'Compile snippet or source to assembly',
    description:
      'Compile a saved Compiler Explorer snippet (by snippetId) or raw C/C++/Rust-like source string to x86-64 (Intel/AT&T), ARM64, or WebAssembly WAT at -O0/-O2/-O3.',
    inputSchemaJson: SNIPPETS_COMPILE_INPUT_SCHEMA,
    outputSchemaJson: SNIPPETS_COMPILE_OUTPUT_SCHEMA,
    effect: 'read',
    supportsCancel: false,
    retryPolicy: 'none',
  },
]);

function toSummary(s: CodeSnippet): SnippetSummaryRecord {
  return {
    id: s.id,
    title: s.title,
    language: s.language,
    description: s.description,
    builtin: Boolean(s.builtin),
    lineCount: s.code.split('\n').length,
    updatedAt: s.updatedAt,
  };
}

export function selectSnippetsListSnapshot(
  workspace: WorkspaceState,
  input: SnippetsListInput = {},
): SnippetsListOutput {
  const queryNeedle = input.query?.trim().toLowerCase() ?? '';
  const limit =
    typeof input.limit === 'number' && Number.isFinite(input.limit)
      ? Math.max(1, Math.min(100, Math.floor(input.limit)))
      : 50;

  const filtered = workspace.snippets.filter((s) => {
    if (input.language && s.language !== input.language) return false;
    if (queryNeedle) {
      const hay = `${s.title}\n${s.description}\n${s.code}`.toLowerCase();
      if (!hay.includes(queryNeedle)) return false;
    }
    return true;
  });

  return {
    activeSnippetId: workspace.activeSnippetId,
    arch: workspace.arch,
    optLevel: workspace.optLevel,
    totalSnippets: workspace.snippets.length,
    snippets: filtered.slice(0, limit).map(toSummary),
  };
}

export function executeSnippetsCompile(
  workspace: WorkspaceState,
  input: SnippetsCompileInput = {},
): SnippetsCompileOutput {
  const arch: TargetArch =
    input.arch && VALID_ARCHS.has(input.arch) ? input.arch : workspace.arch;
  const optLevel: OptLevel =
    input.optLevel && VALID_OPTS.has(input.optLevel) ? input.optLevel : workspace.optLevel;

  let sourceText = '';
  let resolvedSnippetId: string | null = null;

  if (typeof input.source === 'string' && input.source.trim()) {
    sourceText = input.source;
  } else {
    const targetId = input.snippetId?.trim() || workspace.activeSnippetId;
    const found = workspace.snippets.find((s) => s.id === targetId);
    if (!found) {
      throw new Error('CE_SNIPPET_NOT_FOUND');
    }
    sourceText = found.code;
    resolvedSnippetId = found.id;
  }

  const compiled = compileSource(sourceText, { arch, optLevel });
  return {
    ok: compiled.ok,
    snippetId: resolvedSnippetId,
    arch: compiled.arch,
    optLevel: compiled.optLevel,
    compilerLabel: compiled.compilerLabel,
    flags: compiled.flags,
    functions: compiled.functions,
    metrics: compiled.metrics,
    remarks: compiled.remarks.map((r) => ({
      pass: r.pass,
      line: r.line,
      summary: r.summary,
    })),
    diagnostics: compiled.diagnostics.map((d) => ({
      severity: d.severity,
      line: d.line,
      message: d.message,
    })),
    asmText: compiled.asmText,
  };
}

export function createDefaultCeSnippetsStore(): CeSnippetsStoreBridge {
  return {
    readWorkspace: () => loadWorkspace(),
  };
}

export function dispatchCeSnippetsOperation(
  store: CeSnippetsStoreBridge,
  operation: string,
  inputJson: string,
): unknown {
  let parsed: unknown = {};
  if (inputJson && inputJson.trim()) {
    try {
      parsed = JSON.parse(inputJson);
    } catch {
      throw new Error('CE_INVALID_INPUT');
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('CE_INVALID_INPUT');
  }
  const obj = parsed as Record<string, unknown>;

  if (operation === CE_SNIPPETS_LIST_OP) {
    const rawLang = obj.language;
    const language =
      rawLang === 'c' || rawLang === 'cpp' || rawLang === 'rust' ? rawLang : undefined;
    return selectSnippetsListSnapshot(store.readWorkspace(), {
      language,
      query: typeof obj.query === 'string' ? obj.query : undefined,
      limit: typeof obj.limit === 'number' ? obj.limit : undefined,
    });
  }

  if (operation === CE_SNIPPETS_COMPILE_OP) {
    const rawArch = obj.arch;
    const arch =
      typeof rawArch === 'string' && VALID_ARCHS.has(rawArch as TargetArch)
        ? (rawArch as TargetArch)
        : undefined;
    const rawOpt = obj.optLevel;
    const optLevel =
      typeof rawOpt === 'string' && VALID_OPTS.has(rawOpt as OptLevel)
        ? (rawOpt as OptLevel)
        : undefined;
    return executeSnippetsCompile(store.readWorkspace(), {
      snippetId: typeof obj.snippetId === 'string' ? obj.snippetId : undefined,
      source: typeof obj.source === 'string' ? obj.source : undefined,
      arch,
      optLevel,
    });
  }

  throw new Error('CE_UNSUPPORTED_OPERATION');
}

export async function serveCeSnippetsIntegrationScope(
  provider: NimiAppIntegrationProvider,
  store: CeSnippetsStoreBridge,
  signal: AbortSignal,
): Promise<void> {
  const target = await provider.registerProvider({
    integrationId: CE_SNIPPETS_INTEGRATION_ID,
    displayName: CE_SNIPPETS_DISPLAY_NAME,
    skill:
      'List saved Compiler Explorer snippets and deterministically compile C/C++/Rust-like source code into line-mapped x86-64, ARM64, or WebAssembly WAT assembly.',
    operations: [...CE_SNIPPETS_OPERATIONS],
  });

  try {
    while (!signal.aborted) {
      let batch;
      try {
        batch = await provider.pollProvider({ waitMs: 25000 });
      } catch {
        if (signal.aborted) break;
        await new Promise((resolve) => setTimeout(resolve, 1500));
        continue;
      }

      for (const call of batch.calls) {
        if (signal.aborted) return;
        let resultJson = '';
        let errorCode = '';
        try {
          if (call.targetRef !== target.targetRef) {
            throw new Error('CE_TARGET_MISMATCH');
          }
          const payload = dispatchCeSnippetsOperation(store, call.operation, call.inputJson);
          resultJson = JSON.stringify(payload);
        } catch (cause) {
          resultJson = '';
          errorCode =
            cause instanceof Error && /^CE_[A-Z_]+$/.test(cause.message)
              ? cause.message
              : 'CE_OPERATION_FAILED';
        }
        if (!signal.aborted) {
          await provider
            .completeProvider({
              callId: call.callId,
              resultJson,
              errorCode,
            })
            .catch(() => undefined);
        }
      }
    }
  } finally {
    await provider
      .unregisterProvider({ targetRef: target.targetRef })
      .catch(() => undefined);
  }
}

/**
 * Resolves the integration provider directly from `scope.client.integration`
 * without importing runtime code from `@nimiplatform/sdk/app`.
 */
export function resolveIntegrationProviderFromScope(
  scope: NimiAppScope,
): NimiAppIntegrationProvider | null {
  const candidate = (
    scope.client as { integration?: Partial<NimiAppIntegrationProvider> }
  ).integration;
  if (
    candidate &&
    typeof candidate.registerProvider === 'function' &&
    typeof candidate.unregisterProvider === 'function' &&
    typeof candidate.pollProvider === 'function' &&
    typeof candidate.completeProvider === 'function'
  ) {
    return candidate as NimiAppIntegrationProvider;
  }
  return null;
}

/**
 * On-demand runtime helper for integration operations.
 * Intentionally omits `action` when calling `requireNimiRuntime` per Nimi integration contract.
 */
export async function requestCeIntegrationRuntime(
  options: {
    readonly feature?: string;
    readonly silent?: boolean;
    readonly signal?: AbortSignal;
    readonly requireRuntimeFn?: (
      opts?: NimiRequireRuntimeOptions,
    ) => Promise<NimiRequireRuntimeResult>;
  } = {},
): Promise<NimiRequireRuntimeResult> {
  const requireFn = options.requireRuntimeFn ?? requireNimiRuntime;
  return requireFn({
    feature: options.feature ?? 'Compiler Explorer Snippets Integration',
    ...(options.silent !== undefined ? { silent: options.silent } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  });
}

/**
 * Passively attaches to `<nimi-shell>` and serves
 * `io.github.nimiplatform.compiler_explorer.snippets.v1` whenever a connected
 * Runtime scope exposes `scope.client.integration`.
 */
export function attachCeSnippetsIntegrationProvider(
  options: {
    readonly shell?: NimiShellElement | null;
    readonly store?: CeSnippetsStoreBridge;
  } = {},
): () => void {
  const store = options.store ?? createDefaultCeSnippetsStore();

  let disposed = false;
  let activeController: AbortController | null = null;
  let activeScopeRef: NimiAppScope | null = null;
  let boundShell: NimiShellElement | null = null;

  const stopCurrent = (): void => {
    activeController?.abort();
    activeController = null;
    activeScopeRef = null;
  };

  const startForScope = (scope: NimiAppScope | null | undefined): void => {
    if (disposed) return;
    if (!scope || scope.signal.aborted) {
      stopCurrent();
      return;
    }
    if (activeScopeRef === scope) return;
    stopCurrent();

    const provider = resolveIntegrationProviderFromScope(scope);
    if (!provider) return;

    const controller = new AbortController();
    activeController = controller;
    activeScopeRef = scope;

    const onScopeAbort = () => controller.abort();
    scope.signal.addEventListener('abort', onScopeAbort, { once: true });

    void serveCeSnippetsIntegrationScope(provider, store, controller.signal)
      .catch(() => undefined)
      .finally(() => {
        scope.signal.removeEventListener('abort', onScopeAbort);
        if (activeController === controller) {
          activeController = null;
          activeScopeRef = null;
        }
      });
  };

  const onScopeChange = (event: Event): void => {
    const detail = (event as CustomEvent<{ scope?: NimiAppScope | null }>).detail;
    startForScope(detail?.scope ?? null);
  };

  const onDisconnected = (): void => {
    stopCurrent();
  };

  const onRevoked = (): void => {
    stopCurrent();
  };

  const bind = (shell: NimiShellElement): void => {
    if (disposed || boundShell === shell) return;
    boundShell = shell;
    shell.addEventListener('nimi:scope-change', onScopeChange);
    shell.addEventListener('nimi:disconnected', onDisconnected);
    shell.addEventListener('nimi:revoked', onRevoked);
    startForScope(shell.scope);
  };

  const immediate = options.shell ?? getNimiShell();
  if (immediate) {
    bind(immediate);
  } else if (typeof document !== 'undefined') {
    void waitForNimiShell({ timeoutMs: 15_000 })
      .then((shell) => bind(shell))
      .catch(() => undefined);
  }

  return () => {
    disposed = true;
    stopCurrent();
    if (boundShell) {
      boundShell.removeEventListener('nimi:scope-change', onScopeChange);
      boundShell.removeEventListener('nimi:disconnected', onDisconnected);
      boundShell.removeEventListener('nimi:revoked', onRevoked);
      boundShell = null;
    }
  };
}
