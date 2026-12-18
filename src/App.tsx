import { useEffect, useMemo, useRef, useState } from 'react';
import { AiTutorDrawer } from '@/components/AiTutorDrawer';
import { AssemblyPane } from '@/components/AssemblyPane';
import { CfgGraphPane } from '@/components/CfgGraphPane';
import { OptDiffPane } from '@/components/OptDiffPane';
import { SnippetSidebar } from '@/components/SnippetSidebar';
import { SourceEditorPane } from '@/components/SourceEditorPane';
import { TopToolbar } from '@/components/TopToolbar';
import { compileSource } from '@/core/compiler';
import { BUILTIN_SNIPPETS } from '@/core/presets';
import {
  loadWorkspace,
  parseCeJsonImport,
  saveWorkspace,
  serializeAssemblyFile,
  serializeCeJson,
} from '@/core/storage';
import type {
  CodeSnippet,
  OptLevel,
  SourceLanguage,
  TargetArch,
  ThemePreference,
  WorkbenchView,
  WorkspaceState,
} from '@/core/types';
import { attachPassiveNimiLifecycle } from '@/nimi/runtime';
import { attachCeSnippetsIntegrationProvider } from '@/nimi/snippets-provider';
import {
  createSnippetFromTutorSuggestion,
  type AsmTutorSuggestion,
} from '@/nimi/tutor';

function downloadTextFile(filename: string, content: string, mime = 'text/plain;charset=utf-8'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function detectSystemDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function starterTemplate(title: string, lang: SourceLanguage): string {
  const safeName =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'custom_fn';

  if (lang === 'rust') {
    return `// ${title}
pub fn ${safeName}(x: i32, y: i32) -> i32 {
    let scaled = x * 8;
    let sum = scaled + y + (3 + 4);
    sum
}
`;
  }
  return `// ${title}
int ${safeName}(int x, int y) {
    int scaled = x * 8;
    int sum = scaled + y + (3 + 4);
    return sum;
}
`;
}

export function App() {
  const [workspace, setWorkspace] = useState<WorkspaceState>(() => loadWorkspace());
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [hoveredLine, setHoveredLine] = useState<number | null>(null);
  const [pinnedLine, setPinnedLine] = useState<number | null>(null);
  const [systemDark, setSystemDark] = useState<boolean>(() => detectSystemDark());
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  const importInputRef = useRef<HTMLInputElement>(null);
  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;

  // Persist workspace locally on every update
  useEffect(() => {
    saveWorkspace(workspace);
  }, [workspace]);

  // Respect system surface_tone: auto
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  const resolvedDark =
    workspace.theme === 'dark' || (workspace.theme === 'auto' && systemDark);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', resolvedDark ? 'dark' : 'light');
  }, [resolvedDark]);

  // Passively wire Nimi lifecycle (retains local state on transient disconnect)
  // and `io.github.nimiplatform.compiler_explorer.snippets.v1` integration provider.
  useEffect(() => {
    const detachLifecycle = attachPassiveNimiLifecycle({
      onTransientDisconnect: () => {
        // Local code, snippets, and compiler settings are preserved intact.
      },
    });
    const detachIntegration = attachCeSnippetsIntegrationProvider({
      store: {
        readWorkspace: () => workspaceRef.current,
      },
    });
    return () => {
      detachLifecycle();
      detachIntegration();
    };
  }, []);

  // Auto-dismiss transient export/import notice
  useEffect(() => {
    if (!statusNotice) return;
    const timer = window.setTimeout(() => setStatusNotice(null), 3200);
    return () => window.clearTimeout(timer);
  }, [statusNotice]);

  const activeSnippet: CodeSnippet = useMemo(() => {
    return (
      workspace.snippets.find((s) => s.id === workspace.activeSnippetId) ??
      workspace.snippets[0] ??
      BUILTIN_SNIPPETS[0]!
    );
  }, [workspace.snippets, workspace.activeSnippetId]);

  const compiled = useMemo(
    () =>
      compileSource(activeSnippet.code, {
        arch: workspace.arch,
        optLevel: workspace.optLevel,
      }),
    [activeSnippet.code, workspace.arch, workspace.optLevel],
  );

  const activeSourceLine = hoveredLine ?? pinnedLine;

  const updateActiveSnippet = (patch: Partial<CodeSnippet>) => {
    const now = new Date().toISOString();
    setWorkspace((prev) => ({
      ...prev,
      snippets: prev.snippets.map((s) =>
        s.id === activeSnippet.id ? { ...s, ...patch, updatedAt: now } : s,
      ),
    }));
  };

  const handleSelectSnippet = (id: string) => {
    setPinnedLine(null);
    setHoveredLine(null);
    setWorkspace((prev) => ({
      ...prev,
      activeSnippetId: id,
    }));
  };

  const handleCreateSnippet = (title: string, language: SourceLanguage) => {
    const now = new Date().toISOString();
    const created: CodeSnippet = {
      id: `snippet-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      title,
      language,
      description: 'Custom local snippet',
      code: starterTemplate(title, language),
      builtin: false,
      createdAt: now,
      updatedAt: now,
    };
    setWorkspace((prev) => ({
      ...prev,
      snippets: [created, ...prev.snippets],
      activeSnippetId: created.id,
    }));
    setStatusNotice(`Created snippet "${title}"`);
  };

  const handleDuplicateSnippet = (id: string) => {
    const src = workspace.snippets.find((s) => s.id === id);
    if (!src) return;
    const now = new Date().toISOString();
    const copy: CodeSnippet = {
      ...src,
      id: `snippet-copy-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      title: `${src.title} (Copy)`,
      builtin: false,
      createdAt: now,
      updatedAt: now,
    };
    setWorkspace((prev) => ({
      ...prev,
      snippets: [copy, ...prev.snippets],
      activeSnippetId: copy.id,
    }));
    setStatusNotice(`Saved copy "${copy.title}"`);
  };

  const handleDeleteSnippet = (id: string) => {
    setWorkspace((prev) => {
      if (prev.snippets.length <= 1) return prev;
      const remaining = prev.snippets.filter((s) => s.id !== id);
      const nextActive =
        prev.activeSnippetId === id ? remaining[0]!.id : prev.activeSnippetId;
      return {
        ...prev,
        snippets: remaining,
        activeSnippetId: nextActive,
      };
    });
  };

  const handleResetBuiltins = () => {
    setWorkspace((prev) => {
      const customOnly = prev.snippets.filter((s) => !s.builtin);
      const restored = [...BUILTIN_SNIPPETS.map((s) => ({ ...s })), ...customOnly];
      return {
        ...prev,
        snippets: restored,
        activeSnippetId: restored[0]!.id,
      };
    });
    setStatusNotice('Restored all 5 default Godbolt benchmarks');
  };

  const handleCycleTheme = () => {
    const order: ThemePreference[] = ['auto', 'light', 'dark'];
    setWorkspace((prev) => ({
      ...prev,
      theme: order[(order.indexOf(prev.theme) + 1) % order.length]!,
    }));
  };

  const handleExportAsm = () => {
    const slug = activeSnippet.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'output';
    const ext = workspace.arch === 'wasm32' ? 'wat' : 's';
    downloadTextFile(
      `${slug}-${workspace.arch}-${workspace.optLevel}.${ext}`,
      serializeAssemblyFile(activeSnippet, compiled),
    );
    setStatusNotice(`Exported assembly (.${ext})`);
  };

  const handleExportJson = () => {
    downloadTextFile(
      'compiler-explorer-snippets.ce.json',
      serializeCeJson(workspace),
      'application/json;charset=utf-8',
    );
    setStatusNotice('Exported .ce.json workspace bundle');
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const text = await file.text();
    const res = parseCeJsonImport(text, workspace);
    if (!res.ok) {
      setStatusNotice(res.error);
      return;
    }
    setWorkspace(res.next);
    setStatusNotice(`Imported ${res.importedCount} snippet(s) from ${file.name}`);
  };

  const handleApplyAiSuggestion = (suggestion: AsmTutorSuggestion) => {
    const created = createSnippetFromTutorSuggestion(suggestion, activeSnippet);
    setWorkspace((prev) => ({
      ...prev,
      snippets: [created, ...prev.snippets],
      activeSnippetId: created.id,
      optLevel: suggestion.recommendedOpt ?? prev.optLevel,
      activeView: 'workbench',
    }));
    setPinnedLine(null);
    setStatusNotice(`Loaded optimized snippet "${created.title}"`);
  };

  return (
    <div
      className="h-full flex flex-col overflow-hidden"
      style={{ backgroundColor: 'var(--ce-bg)', color: 'var(--ce-ink)' }}
    >
      <TopToolbar
        snippetCount={workspace.snippets.length}
        activeSnippetTitle={activeSnippet.title}
        arch={workspace.arch}
        optLevel={workspace.optLevel}
        activeView={workspace.activeView}
        theme={workspace.theme}
        resolvedDark={resolvedDark}
        sidebarOpen={sidebarOpen}
        aiOpen={aiOpen}
        onToggleSidebar={() => setSidebarOpen((v) => !v)}
        onChangeArch={(arch: TargetArch) => setWorkspace((p) => ({ ...p, arch }))}
        onChangeOpt={(optLevel: OptLevel) =>
          setWorkspace((p) => ({
            ...p,
            optLevel,
            diffCompareOpt: optLevel === 'O0' ? p.diffCompareOpt : optLevel,
          }))
        }
        onChangeView={(activeView: WorkbenchView) =>
          setWorkspace((p) => ({ ...p, activeView }))
        }
        onCycleTheme={handleCycleTheme}
        onExportAsm={handleExportAsm}
        onExportJson={handleExportJson}
        onTriggerImport={() => importInputRef.current?.click()}
        onToggleAi={() => setAiOpen((v) => !v)}
      />

      <input
        ref={importInputRef}
        type="file"
        accept=".json,.ce.json,application/json"
        className="hidden"
        aria-hidden="true"
        onChange={(e) => void handleImportFile(e)}
      />

      {/* Main Workbench Area */}
      <div className="flex-1 min-h-0 flex overflow-hidden relative">
        {sidebarOpen && (
          <SnippetSidebar
            snippets={workspace.snippets}
            activeSnippetId={activeSnippet.id}
            onSelect={handleSelectSnippet}
            onCreateNew={handleCreateSnippet}
            onDuplicate={handleDuplicateSnippet}
            onDelete={handleDeleteSnippet}
            onResetBuiltins={handleResetBuiltins}
            onClose={() => setSidebarOpen(false)}
          />
        )}

        <main className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">
          {workspace.activeView === 'workbench' && (
            <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-2 overflow-hidden">
              <SourceEditorPane
                snippet={activeSnippet}
                allSnippets={workspace.snippets}
                sourceLineColor={compiled.sourceLineColor}
                activeSourceLine={activeSourceLine}
                diagnostics={compiled.diagnostics}
                onChangeCode={(code) => updateActiveSnippet({ code })}
                onChangeLanguage={(language) => updateActiveSnippet({ language })}
                onSelectSnippet={handleSelectSnippet}
                onSaveAsCustom={() => handleDuplicateSnippet(activeSnippet.id)}
                onHoverLine={setHoveredLine}
                onClickLine={(line) =>
                  setPinnedLine((prev) => (prev === line ? null : line))
                }
              />

              <AssemblyPane
                result={compiled}
                activeSourceLine={activeSourceLine}
                onHoverSourceLine={setHoveredLine}
                onClickSourceLine={(line) =>
                  setPinnedLine((prev) => (prev === line ? null : line))
                }
              />
            </div>
          )}

          {workspace.activeView === 'diff' && (
            <OptDiffPane
              source={activeSnippet.code}
              arch={workspace.arch}
              baselineOpt={workspace.diffBaselineOpt}
              compareOpt={workspace.diffCompareOpt}
              onChangeBaseline={(diffBaselineOpt) =>
                setWorkspace((p) => ({ ...p, diffBaselineOpt }))
              }
              onChangeCompare={(diffCompareOpt) =>
                setWorkspace((p) => ({ ...p, diffCompareOpt }))
              }
            />
          )}

          {workspace.activeView === 'cfg' && (
            <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12 overflow-hidden">
              <div className="lg:col-span-5 min-h-0 overflow-hidden">
                <SourceEditorPane
                  snippet={activeSnippet}
                  allSnippets={workspace.snippets}
                  sourceLineColor={compiled.sourceLineColor}
                  activeSourceLine={activeSourceLine}
                  diagnostics={compiled.diagnostics}
                  onChangeCode={(code) => updateActiveSnippet({ code })}
                  onChangeLanguage={(language) => updateActiveSnippet({ language })}
                  onSelectSnippet={handleSelectSnippet}
                  onSaveAsCustom={() => handleDuplicateSnippet(activeSnippet.id)}
                  onHoverLine={setHoveredLine}
                  onClickLine={(line) =>
                    setPinnedLine((prev) => (prev === line ? null : line))
                  }
                />
              </div>
              <div className="lg:col-span-7 min-h-0 overflow-hidden">
                <CfgGraphPane
                  cfg={compiled.cfg}
                  compilerLabel={compiled.compilerLabel}
                  flags={compiled.flags}
                  activeSourceLine={activeSourceLine}
                  onSelectSourceLine={setPinnedLine}
                />
              </div>
            </div>
          )}
        </main>

        <AiTutorDrawer
          open={aiOpen}
          snippet={activeSnippet}
          compiled={compiled}
          arch={workspace.arch}
          optLevel={workspace.optLevel}
          onClose={() => setAiOpen(false)}
          onApplySuggestion={handleApplyAiSuggestion}
        />

        {/* Subtle transient toast for local export/import/save actions */}
        {statusNotice && (
          <div
            role="status"
            aria-live="polite"
            className="fixed bottom-4 left-1/2 -translate-x-1/2 px-3.5 py-1.5 rounded-full text-xs font-medium shadow-lg border z-40"
            style={{
              backgroundColor: 'var(--ce-toolbar)',
              borderColor: 'var(--ce-accent)',
              color: 'var(--ce-ink)',
            }}
          >
            {statusNotice}
          </div>
        )}
      </div>
    </div>
  );
}
