import {
  BookOpen,
  Code2,
  Download,
  GitCompareArrows,
  Monitor,
  Moon,
  Network,
  Sparkles,
  Sun,
  Upload,
} from 'lucide-react';
import { OPT_LEVELS, TARGET_ARCHS } from '@/core/compiler';
import type {
  OptLevel,
  TargetArch,
  ThemePreference,
  WorkbenchView,
} from '@/core/types';
import { CeLogo } from './CeLogo';

interface TopToolbarProps {
  readonly snippetCount: number;
  readonly activeSnippetTitle: string;
  readonly arch: TargetArch;
  readonly optLevel: OptLevel;
  readonly activeView: WorkbenchView;
  readonly theme: ThemePreference;
  readonly resolvedDark: boolean;
  readonly sidebarOpen: boolean;
  readonly aiOpen: boolean;
  readonly onToggleSidebar: () => void;
  readonly onChangeArch: (arch: TargetArch) => void;
  readonly onChangeOpt: (opt: OptLevel) => void;
  readonly onChangeView: (view: WorkbenchView) => void;
  readonly onCycleTheme: () => void;
  readonly onExportAsm: () => void;
  readonly onExportJson: () => void;
  readonly onTriggerImport: () => void;
  readonly onToggleAi: () => void;
}

export function TopToolbar({
  snippetCount,
  activeSnippetTitle,
  arch,
  optLevel,
  activeView,
  theme,
  resolvedDark,
  sidebarOpen,
  aiOpen,
  onToggleSidebar,
  onChangeArch,
  onChangeOpt,
  onChangeView,
  onCycleTheme,
  onExportAsm,
  onExportJson,
  onTriggerImport,
  onToggleAi,
}: TopToolbarProps) {
  const themeLabel =
    theme === 'auto'
      ? `Auto (${resolvedDark ? 'Midnight' : 'Cream'})`
      : theme === 'dark'
        ? 'Midnight Slate'
        : 'Warm Cream';

  return (
    <header
      className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b select-none"
      style={{
        backgroundColor: 'var(--ce-toolbar)',
        borderColor: 'var(--ce-border)',
      }}
    >
      {/* Left: Brand & Snippets Drawer Toggle */}
      <div className="flex items-center gap-2.5 min-w-0">
        <div className="flex items-center gap-2">
          <CeLogo size={24} />
          <div className="leading-tight">
            <div className="font-bold text-sm tracking-tight flex items-center gap-1.5">
              <span>Compiler Explorer</span>
              <span
                className="text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded"
                style={{
                  backgroundColor: 'var(--ce-accent-soft)',
                  color: 'var(--ce-accent)',
                }}
              >
                Godbolt
              </span>
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={onToggleSidebar}
          aria-pressed={sidebarOpen}
          title="Toggle Snippets Library"
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-medium border transition-colors cursor-pointer"
          style={{
            backgroundColor: sidebarOpen ? 'var(--ce-accent-soft)' : 'var(--ce-surface)',
            borderColor: sidebarOpen ? 'var(--ce-accent)' : 'var(--ce-border)',
            color: 'var(--ce-ink)',
          }}
        >
          <BookOpen className="w-3.5 h-3.5" />
          <span className="max-w-[160px] truncate hidden sm:inline">{activeSnippetTitle}</span>
          <span
            data-testid="ce-snippet-count"
            className="px-1.5 py-0.2 rounded-full text-[11px] font-bold ce-mono"
            style={{
              backgroundColor: 'var(--ce-accent)',
              color: '#0f170a',
            }}
          >
            {snippetCount}
          </span>
        </button>
      </div>

      {/* Center: Target ISA, Opt Level & Workbench View Switcher */}
      <div className="flex flex-wrap items-center gap-2">
        <label className="inline-flex items-center gap-1.5 text-xs">
          <span className="sr-only">Target Architecture</span>
          <select
            data-testid="ce-arch-select"
            aria-label="Target Architecture"
            value={arch}
            onChange={(e) => onChangeArch(e.target.value as TargetArch)}
            className="ce-mono text-xs px-2 py-1 rounded border cursor-pointer"
            style={{
              backgroundColor: 'var(--ce-surface)',
              borderColor: 'var(--ce-border-strong)',
              color: 'var(--ce-ink)',
            }}
          >
            {TARGET_ARCHS.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label}
              </option>
            ))}
          </select>
        </label>

        <label className="inline-flex items-center gap-1.5 text-xs">
          <span className="sr-only">Optimization Level</span>
          <select
            data-testid="ce-opt-select"
            aria-label="Optimization Level"
            value={optLevel}
            onChange={(e) => onChangeOpt(e.target.value as OptLevel)}
            className="ce-mono text-xs font-semibold px-2 py-1 rounded border cursor-pointer"
            style={{
              backgroundColor: 'var(--ce-surface)',
              borderColor: 'var(--ce-border-strong)',
              color: 'var(--ce-ink)',
            }}
          >
            {OPT_LEVELS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>

        <div
          className="inline-flex rounded border p-0.5"
          style={{
            backgroundColor: 'var(--ce-surface-alt)',
            borderColor: 'var(--ce-border)',
          }}
          role="tablist"
          aria-label="Workbench view"
        >
          {(
            [
              { id: 'workbench', label: 'Source ↔ Asm', icon: Code2 },
              { id: 'diff', label: 'Opt Diff', icon: GitCompareArrows },
              { id: 'cfg', label: 'CFG Graph', icon: Network },
            ] as const
          ).map(({ id, label, icon: Icon }) => {
            const active = activeView === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => onChangeView(id)}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium transition-colors cursor-pointer"
                style={{
                  backgroundColor: active ? 'var(--ce-surface)' : 'transparent',
                  color: active ? 'var(--ce-ink)' : 'var(--ce-ink-muted)',
                  boxShadow: active ? '0 1px 2px rgba(0,0,0,0.08)' : 'none',
                }}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Right: Export/Import, Theme & On-Demand AI Assembly Tutor */}
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={onExportAsm}
          title="Export assembly (.s)"
          className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs border cursor-pointer"
          style={{
            backgroundColor: 'var(--ce-surface)',
            borderColor: 'var(--ce-border)',
            color: 'var(--ce-ink-muted)',
          }}
        >
          <Download className="w-3.5 h-3.5" />
          <span className="hidden md:inline">.s</span>
        </button>

        <button
          type="button"
          onClick={onExportJson}
          title="Export workspace (.ce.json)"
          className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs border cursor-pointer"
          style={{
            backgroundColor: 'var(--ce-surface)',
            borderColor: 'var(--ce-border)',
            color: 'var(--ce-ink-muted)',
          }}
        >
          <Download className="w-3.5 h-3.5" />
          <span className="hidden lg:inline">.ce.json</span>
        </button>

        <button
          type="button"
          onClick={onTriggerImport}
          title="Import workspace (.ce.json)"
          className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs border cursor-pointer"
          style={{
            backgroundColor: 'var(--ce-surface)',
            borderColor: 'var(--ce-border)',
            color: 'var(--ce-ink-muted)',
          }}
        >
          <Upload className="w-3.5 h-3.5" />
          <span className="hidden lg:inline">Import</span>
        </button>

        <button
          type="button"
          onClick={onCycleTheme}
          title={`Theme: ${themeLabel} (click to switch)`}
          aria-label={`Switch theme, current: ${themeLabel}`}
          className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs border cursor-pointer"
          style={{
            backgroundColor: 'var(--ce-surface)',
            borderColor: 'var(--ce-border)',
            color: 'var(--ce-ink-muted)',
          }}
        >
          {theme === 'auto' ? (
            <Monitor className="w-3.5 h-3.5" />
          ) : theme === 'dark' ? (
            <Moon className="w-3.5 h-3.5" />
          ) : (
            <Sun className="w-3.5 h-3.5" />
          )}
        </button>

        <button
          type="button"
          data-testid="ce-open-ai-btn"
          aria-expanded={aiOpen}
          onClick={onToggleAi}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-semibold border transition-colors cursor-pointer"
          style={{
            backgroundColor: aiOpen ? 'var(--ce-accent)' : 'var(--ce-accent-soft)',
            borderColor: 'var(--ce-accent)',
            color: aiOpen ? '#0d1707' : 'var(--ce-accent)',
          }}
        >
          <Sparkles className="w-3.5 h-3.5" />
          <span>AI Tutor</span>
        </button>
      </div>
    </header>
  );
}
