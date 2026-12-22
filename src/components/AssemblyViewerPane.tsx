import React, { useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Cpu,
  Loader2,
  Terminal,
} from 'lucide-react';
import type { CeCompileFilters, CeCompileResponse } from '@/core/ce-types';
import { getRainbowSlot } from './SourceEditorPane';

interface AssemblyViewerPaneProps {
  readonly compilerName: string;
  readonly compilerId: string;
  readonly compileResult: CeCompileResponse | null;
  readonly compiling: boolean;
  readonly compileError: string | null;
  readonly filters: CeCompileFilters;
  readonly activeSourceLine: number | null;
  readonly onToggleFilter: (key: keyof CeCompileFilters) => void;
  readonly onHoverSourceLine: (line: number | null) => void;
  readonly onToggleLockSourceLine: (line: number) => void;
}

const FILTER_TOGGLES: ReadonlyArray<{
  readonly key: keyof CeCompileFilters;
  readonly label: string;
  readonly title: string;
}> = [
  { key: 'intel', label: 'Intel', title: 'Emit Intel assembly syntax (unchecked = AT&T)' },
  { key: 'demangle', label: 'Demangle', title: 'Demangle C++/Rust symbol names' },
  { key: 'directives', label: 'Directives', title: 'Hide assembler directives' },
  { key: 'commentOnly', label: 'Comments', title: 'Hide comment-only lines' },
  { key: 'labels', label: 'Labels', title: 'Hide unused labels' },
];

export const AssemblyViewerPane: React.FC<AssemblyViewerPaneProps> = ({
  compilerName,
  compilerId,
  compileResult,
  compiling,
  compileError,
  filters,
  activeSourceLine,
  onToggleFilter,
  onHoverSourceLine,
  onToggleLockSourceLine,
}) => {
  const [copied, setCopied] = useState(false);
  const [diagnosticsCollapsed, setDiagnosticsCollapsed] = useState(false);

  const stderrLines = compileResult?.stderr ?? [];
  const stdoutLines = compileResult?.stdout ?? [];
  const hasDiagnostics = stderrLines.length > 0 || stdoutLines.length > 0 || (compileResult && compileResult.code !== 0);

  const handleCopyAsm = async () => {
    if (!compileResult || compileResult.asm.length === 0) return;
    const text = compileResult.asm.map((line) => line.text).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
  };

  return (
    <section
      aria-label="Assembly Output Viewer"
      className="flex min-h-0 flex-1 flex-col bg-[var(--ce-bg)]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--ce-border)] bg-[var(--ce-surface)] px-3 py-2">
        <div className="flex min-w-0 items-center gap-2 text-xs font-semibold text-[var(--ce-text)]">
          <Cpu className="h-3.5 w-3.5 shrink-0 text-[var(--ce-accent)]" />
          <span className="truncate">{compilerName || compilerId || 'Assembly'}</span>
          {compileResult && (
            <span
              className={`inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-semibold ${
                compileResult.code === 0
                  ? 'bg-[var(--ce-accent-soft)] text-[var(--ce-accent)]'
                  : 'bg-[var(--ce-rose-soft)] text-[var(--ce-rose)]'
              }`}
            >
              {compileResult.code === 0 ? (
                <CheckCircle2 className="h-3 w-3" />
              ) : (
                <AlertTriangle className="h-3 w-3" />
              )}
              exit {compileResult.code}
            </span>
          )}
          {compileResult && (
            <span className="shrink-0 text-[11px] font-normal text-[var(--ce-text-muted)]">
              {compileResult.asm.length} lines
              {compileResult.execTime !== null ? ` · ${compileResult.execTime} ms` : ''}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {FILTER_TOGGLES.map((toggle) => {
            const enabled = filters[toggle.key];
            return (
              <button
                key={toggle.key}
                type="button"
                title={toggle.title}
                onClick={() => onToggleFilter(toggle.key)}
                className={`rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                  enabled
                    ? 'border-[var(--ce-accent-border)] bg-[var(--ce-accent-soft)] text-[var(--ce-accent)]'
                    : 'border-[var(--ce-border)] bg-[var(--ce-surface-muted)] text-[var(--ce-text-muted)] hover:text-[var(--ce-text)]'
                }`}
              >
                {toggle.label}
              </button>
            );
          })}

          {compileResult && compileResult.asm.length > 0 && (
            <button
              type="button"
              onClick={handleCopyAsm}
              title="Copy emitted assembly to clipboard"
              className="ml-1 inline-flex items-center gap-1 rounded-md border border-[var(--ce-border)] bg-[var(--ce-surface-muted)] px-2 py-0.5 text-[11px] font-medium text-[var(--ce-text-muted)] hover:bg-[var(--ce-surface-hover)] hover:text-[var(--ce-text)]"
            >
              {copied ? <Check className="h-3 w-3 text-[var(--ce-accent)]" /> : <Copy className="h-3 w-3" />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          )}
        </div>
      </div>

      {compileError && (
        <div
          role="alert"
          className="border-b border-rose-500/35 bg-[var(--ce-rose-soft)] px-4 py-2.5 text-xs text-[var(--ce-rose)]"
        >
          {compileError}
        </div>
      )}

      <div className="relative min-h-0 flex-1 overflow-auto">
        {compiling && (
          <div className="sticky top-0 z-10 flex items-center gap-2 border-b border-[var(--ce-border)] bg-[var(--ce-surface)]/95 px-4 py-1.5 text-xs text-[var(--ce-text-muted)] backdrop-blur-sm">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--ce-accent)]" />
            Compiling on connected Compiler Explorer server...
          </div>
        )}

        {!compileResult && !compiling && compileError && (
          <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center text-sm text-[var(--ce-rose)]">
            <AlertTriangle className="h-5 w-5" />
            <div className="font-semibold">Compilation failed or server unreachable</div>
            <p className="m-0 max-w-md text-xs text-[var(--ce-text-muted)]">
              No assembly output is shown because the connected Compiler Explorer server did not
              return a valid compilation result. Check the error banner above or switch servers.
            </p>
          </div>
        )}

        {!compileResult && !compiling && !compileError && (
          <div className="flex h-full items-center justify-center p-8 text-center text-sm text-[var(--ce-text-muted)]">
            Click <strong>Compile</strong> (or press <code>Ctrl+Enter</code>) to request real
            assembly from your connected Compiler Explorer server.
          </div>
        )}

        {compileResult && compileResult.asm.length === 0 && !compiling && (
          <div className="flex h-full items-center justify-center p-8 text-center text-sm text-[var(--ce-text-muted)]">
            {compileResult.code !== 0
              ? 'Compilation failed with non-zero exit code. Inspect the compiler diagnostics below.'
              : 'Compiler returned 0 assembly lines for this source and flag configuration.'}
          </div>
        )}

        {compileResult && compileResult.asm.length > 0 && (
          <div className="ce-mono py-2 text-xs leading-6">
            {compileResult.asm.map((line, index) => {
              const srcLine =
                line.source?.line && line.source.mainsource !== false ? line.source.line : null;
              const isFocused = srcLine !== null && activeSourceLine === srcLine;
              const slot = srcLine !== null ? getRainbowSlot(srcLine) : null;
              const bgColor =
                slot !== null
                  ? isFocused
                    ? `var(--ce-rainbow-strong-${slot})`
                    : `var(--ce-rainbow-${slot})`
                  : 'transparent';

              const trimmed = line.text.trim();
              const isLabel = trimmed.endsWith(':') && !trimmed.startsWith('#') && !trimmed.startsWith(';');
              const isComment = trimmed.startsWith('#') || trimmed.startsWith(';') || trimmed.startsWith('//');

              return (
                <div
                  key={`${index}-${srcLine ?? 'n'}`}
                  onMouseEnter={() => onHoverSourceLine(srcLine)}
                  onMouseLeave={() => onHoverSourceLine(null)}
                  onClick={() => {
                    if (srcLine !== null) {
                      onToggleLockSourceLine(srcLine);
                    }
                  }}
                  style={{ backgroundColor: bgColor }}
                  className={`flex items-baseline gap-2 px-3 whitespace-pre transition-colors ${
                    srcLine !== null ? 'cursor-pointer' : ''
                  } ${isFocused ? 'ring-1 ring-inset ring-[var(--ce-accent-border)]' : ''}`}
                >
                  <span className="w-10 shrink-0 select-none text-right text-[11px] text-[var(--ce-text-muted)]">
                    {srcLine !== null ? `L${srcLine}` : ''}
                  </span>
                  <span
                    className={
                      isLabel
                        ? 'font-semibold text-[var(--ce-asm-label)]'
                        : isComment
                          ? 'text-[var(--ce-asm-comment)]'
                          : 'text-[var(--ce-text)]'
                    }
                  >
                    {line.text || ' '}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="shrink-0 border-t border-[var(--ce-border)] bg-[var(--ce-surface)]">
        <button
          type="button"
          onClick={() => setDiagnosticsCollapsed((prev) => !prev)}
          className="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs font-semibold text-[var(--ce-text-muted)] hover:bg-[var(--ce-surface-hover)] hover:text-[var(--ce-text)]"
        >
          <span className="inline-flex items-center gap-2">
            <Terminal className="h-3.5 w-3.5" />
            Compiler Output &amp; Diagnostics
            {stderrLines.length > 0 && (
              <span className="rounded-full bg-[var(--ce-rose-soft)] px-2 py-0.5 text-[10px] font-bold text-[var(--ce-rose)]">
                {stderrLines.length} stderr
              </span>
            )}
            {stdoutLines.length > 0 && (
              <span className="rounded-full bg-[var(--ce-sky-soft)] px-2 py-0.5 text-[10px] font-bold text-[var(--ce-sky)]">
                {stdoutLines.length} stdout
              </span>
            )}
          </span>
          {diagnosticsCollapsed ? (
            <ChevronUp className="h-3.5 w-3.5" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5" />
          )}
        </button>

        {!diagnosticsCollapsed && (
          <div className="ce-mono max-h-44 overflow-y-auto border-t border-[var(--ce-border)] bg-[var(--ce-bg-elevated)] px-3 py-2 text-xs leading-5">
            {!hasDiagnostics ? (
              <div className="text-[var(--ce-text-muted)]">
                Compiler exited cleanly with no stderr or stdout messages.
              </div>
            ) : (
              <div className="flex flex-col gap-0.5">
                {stderrLines.map((entry, idx) => {
                  const tagLine = entry.tag?.line ?? null;
                  const isError =
                    (entry.tag?.severity ?? 0) >= 3 || /\berror:/iu.test(entry.text);
                  const isWarning = !isError && /\bwarning:/iu.test(entry.text);
                  return (
                    <div
                      key={`stderr-${idx}`}
                      onClick={() => {
                        if (tagLine !== null) {
                          onToggleLockSourceLine(tagLine);
                        }
                      }}
                      className={`whitespace-pre-wrap break-words rounded px-1.5 py-0.5 ${
                        tagLine !== null ? 'cursor-pointer hover:bg-[var(--ce-surface-hover)]' : ''
                      } ${
                        isError
                          ? 'text-[var(--ce-rose)]'
                          : isWarning
                            ? 'text-[var(--ce-amber)]'
                            : 'text-[var(--ce-text)]'
                      }`}
                    >
                      {entry.text}
                    </div>
                  );
                })}
                {stdoutLines.map((entry, idx) => (
                  <div
                    key={`stdout-${idx}`}
                    className="whitespace-pre-wrap break-words px-1.5 py-0.5 text-[var(--ce-sky)]"
                  >
                    {entry.text}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
};
