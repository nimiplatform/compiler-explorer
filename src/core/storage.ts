import { BUILTIN_SNIPPETS, createInitialWorkspace } from './presets';
import type {
  CodeSnippet,
  CompileResult,
  OptLevel,
  SourceLanguage,
  TargetArch,
  ThemePreference,
  WorkbenchView,
  WorkspaceState,
} from './types';

export const CE_STORAGE_KEY = 'nimi.compiler_explorer.workspace.v1';

const VALID_ARCHS = new Set<TargetArch>(['x86_64-intel', 'x86_64-att', 'arm64', 'wasm32']);
const VALID_OPTS = new Set<OptLevel>(['O0', 'O2', 'O3']);
const VALID_LANGS = new Set<SourceLanguage>(['c', 'cpp', 'rust']);
const VALID_THEMES = new Set<ThemePreference>(['auto', 'light', 'dark']);
const VALID_VIEWS = new Set<WorkbenchView>(['workbench', 'diff', 'cfg']);

function normalizeSnippet(raw: unknown, idx: number): CodeSnippet | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : `snippet-${idx}`;
  const title = typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : `Snippet ${idx + 1}`;
  const code = typeof obj.code === 'string' ? obj.code : '';
  if (!code.trim()) return null;
  const language: SourceLanguage =
    typeof obj.language === 'string' && VALID_LANGS.has(obj.language as SourceLanguage)
      ? (obj.language as SourceLanguage)
      : 'c';
  const now = new Date().toISOString();
  return {
    id,
    title,
    language,
    description: typeof obj.description === 'string' ? obj.description : '',
    code,
    recommendedArch:
      typeof obj.recommendedArch === 'string' && VALID_ARCHS.has(obj.recommendedArch as TargetArch)
        ? (obj.recommendedArch as TargetArch)
        : undefined,
    recommendedOpt:
      typeof obj.recommendedOpt === 'string' && VALID_OPTS.has(obj.recommendedOpt as OptLevel)
        ? (obj.recommendedOpt as OptLevel)
        : undefined,
    builtin: Boolean(obj.builtin),
    createdAt: typeof obj.createdAt === 'string' ? obj.createdAt : now,
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : now,
  };
}

export function loadWorkspace(storage?: Storage): WorkspaceState {
  const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
  if (!store) return createInitialWorkspace();
  try {
    const raw = store.getItem(CE_STORAGE_KEY);
    if (!raw) return createInitialWorkspace();
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return createInitialWorkspace();
    }
    const obj = parsed as Record<string, unknown>;
    const rawSnippets = Array.isArray(obj.snippets) ? obj.snippets : [];
    const snippets = rawSnippets
      .map((item, idx) => normalizeSnippet(item, idx))
      .filter((s): s is CodeSnippet => s !== null);

    const finalSnippets =
      snippets.length > 0 ? snippets : BUILTIN_SNIPPETS.map((s) => ({ ...s }));
    const activeSnippetId =
      typeof obj.activeSnippetId === 'string' &&
      finalSnippets.some((s) => s.id === obj.activeSnippetId)
        ? obj.activeSnippetId
        : finalSnippets[0]!.id;

    return {
      snippets: finalSnippets,
      activeSnippetId,
      arch:
        typeof obj.arch === 'string' && VALID_ARCHS.has(obj.arch as TargetArch)
          ? (obj.arch as TargetArch)
          : 'x86_64-intel',
      optLevel:
        typeof obj.optLevel === 'string' && VALID_OPTS.has(obj.optLevel as OptLevel)
          ? (obj.optLevel as OptLevel)
          : 'O2',
      diffBaselineOpt:
        typeof obj.diffBaselineOpt === 'string' && VALID_OPTS.has(obj.diffBaselineOpt as OptLevel)
          ? (obj.diffBaselineOpt as OptLevel)
          : 'O0',
      diffCompareOpt:
        typeof obj.diffCompareOpt === 'string' && VALID_OPTS.has(obj.diffCompareOpt as OptLevel)
          ? (obj.diffCompareOpt as OptLevel)
          : 'O2',
      theme:
        typeof obj.theme === 'string' && VALID_THEMES.has(obj.theme as ThemePreference)
          ? (obj.theme as ThemePreference)
          : 'auto',
      activeView:
        typeof obj.activeView === 'string' && VALID_VIEWS.has(obj.activeView as WorkbenchView)
          ? (obj.activeView as WorkbenchView)
          : 'workbench',
      showOpcodes: typeof obj.showOpcodes === 'boolean' ? obj.showOpcodes : true,
    };
  } catch {
    return createInitialWorkspace();
  }
}

export function saveWorkspace(state: WorkspaceState, storage?: Storage): void {
  const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
  if (!store) return;
  try {
    store.setItem(CE_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota issues in constrained environments
  }
}

export interface CeExportBundle {
  readonly format: 'compiler-explorer-nimi-v1';
  readonly exportedAt: string;
  readonly arch: TargetArch;
  readonly optLevel: OptLevel;
  readonly activeSnippetId: string;
  readonly snippets: readonly CodeSnippet[];
}

export function serializeCeJson(state: WorkspaceState): string {
  const bundle: CeExportBundle = {
    format: 'compiler-explorer-nimi-v1',
    exportedAt: new Date().toISOString(),
    arch: state.arch,
    optLevel: state.optLevel,
    activeSnippetId: state.activeSnippetId,
    snippets: state.snippets,
  };
  return JSON.stringify(bundle, null, 2);
}

export function parseCeJsonImport(
  rawJson: string,
  existing: WorkspaceState,
): { readonly ok: true; readonly next: WorkspaceState; readonly importedCount: number } | { readonly ok: false; readonly error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { ok: false, error: 'Invalid JSON file. Expected a valid `.ce.json` snippet bundle.' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'Imported `.ce.json` root must be a JSON object.' };
  }
  const obj = parsed as Record<string, unknown>;
  const listRaw = Array.isArray(obj.snippets)
    ? obj.snippets
    : typeof obj.code === 'string'
      ? [obj]
      : [];

  const imported = listRaw
    .map((item, idx) => normalizeSnippet(item, idx))
    .filter((s): s is CodeSnippet => s !== null);

  if (imported.length === 0) {
    return { ok: false, error: 'No valid code snippets found in the imported `.ce.json` file.' };
  }

  const byId = new Map<string, CodeSnippet>();
  for (const s of existing.snippets) byId.set(s.id, s);
  for (const s of imported) {
    byId.set(s.id, { ...s, updatedAt: new Date().toISOString() });
  }

  const merged = [...byId.values()];
  const nextActive =
    typeof obj.activeSnippetId === 'string' && byId.has(obj.activeSnippetId)
      ? obj.activeSnippetId
      : imported[0]!.id;

  return {
    ok: true,
    importedCount: imported.length,
    next: {
      ...existing,
      snippets: merged,
      activeSnippetId: nextActive,
      arch:
        typeof obj.arch === 'string' && VALID_ARCHS.has(obj.arch as TargetArch)
          ? (obj.arch as TargetArch)
          : existing.arch,
      optLevel:
        typeof obj.optLevel === 'string' && VALID_OPTS.has(obj.optLevel as OptLevel)
          ? (obj.optLevel as OptLevel)
          : existing.optLevel,
    },
  };
}

export function serializeAssemblyFile(snippet: CodeSnippet, result: CompileResult): string {
  const commentPrefix =
    result.arch === 'wasm32'
      ? ';;'
      : result.arch === 'arm64'
        ? '//'
        : result.arch === 'x86_64-att'
          ? '#'
          : ';';

  return [
    `${commentPrefix} Compiler Explorer (Nimi Local-First Edition)`,
    `${commentPrefix} Snippet: ${snippet.title} (${snippet.language})`,
    `${commentPrefix} Target:  ${result.compilerLabel}`,
    `${commentPrefix} Flags:   ${result.flags}`,
    `${commentPrefix} Metrics: ${result.metrics.instructionCount} instructions, ${result.metrics.stackBytes}B stack, ${result.metrics.branchCount} branches`,
    '',
    result.asmText,
    '',
  ].join('\n');
}
