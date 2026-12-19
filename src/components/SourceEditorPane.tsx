import React, { useMemo, useRef } from 'react';
import { Code2, RotateCcw, Wand2 } from 'lucide-react';
import type { CeFormatter, CeLanguage } from '@/core/ce-types';

interface SourceEditorPaneProps {
  readonly language: CeLanguage | null;
  readonly source: string;
  readonly mappedSourceLines: ReadonlySet<number>;
  readonly activeSourceLine: number | null;
  readonly lockedSourceLine: number | null;
  readonly formatters: readonly CeFormatter[];
  readonly formatting: boolean;
  readonly onChangeSource: (next: string) => void;
  readonly onHoverSourceLine: (line: number | null) => void;
  readonly onToggleLockSourceLine: (line: number) => void;
  readonly onResetExample: () => void;
  readonly onFormatSource: (formatter: CeFormatter) => void;
  readonly onCompileShortcut: () => void;
}

export function getRainbowSlot(sourceLine: number): number {
  return Math.abs(sourceLine - 1) % 8;
}

export const SourceEditorPane: React.FC<SourceEditorPaneProps> = ({
  language,
  source,
  mappedSourceLines,
  activeSourceLine,
  lockedSourceLine,
  formatters,
  formatting,
  onChangeSource,
  onHoverSourceLine,
  onToggleLockSourceLine,
  onResetExample,
  onFormatSource,
  onCompileShortcut,
}) => {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);

  const lineCount = useMemo(() => {
    const split = source.split('\n');
    return Math.max(split.length, 1);
  }, [source]);

  const matchingFormatter = useMemo(() => {
    if (formatters.length === 0) return null;
    const langId = (language?.id ?? '').toLowerCase();
    if (langId === 'rust') {
      return formatters.find((f) => f.name.toLowerCase().includes('rustfmt')) ?? null;
    }
    if (langId === 'go') {
      return formatters.find((f) => f.name.toLowerCase().includes('gofmt')) ?? null;
    }
    if (langId === 'c++' || langId === 'c' || langId === 'cuda' || langId === 'objc++') {
      return formatters.find((f) => f.name.toLowerCase().includes('clang')) ?? formatters[0] ?? null;
    }
    return formatters[0] ?? null;
  }, [formatters, language]);

  const handleScroll = () => {
    if (textareaRef.current && gutterRef.current) {
      gutterRef.current.scrollTop = textareaRef.current.scrollTop;
    }
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      onCompileShortcut();
      return;
    }
    if (event.key === 'Tab') {
      event.preventDefault();
      const el = event.currentTarget;
      const start = el.selectionStart;
      const end = el.selectionEnd;
      const next = `${source.slice(0, start)}    ${source.slice(end)}`;
      onChangeSource(next);
      requestAnimationFrame(() => {
        el.selectionStart = start + 4;
        el.selectionEnd = start + 4;
      });
    }
  };

  const updateCursorLine = (el: HTMLTextAreaElement) => {
    const caret = el.selectionStart ?? 0;
    const lineNum = el.value.slice(0, caret).split('\n').length;
    onHoverSourceLine(lineNum);
  };

  return (
    <section
      aria-label="Source Code Editor"
      className="flex min-h-0 flex-1 flex-col border-r border-[var(--ce-border)] bg-[var(--ce-bg-elevated)]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--ce-border)] bg-[var(--ce-surface)] px-3 py-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-[var(--ce-text)]">
          <Code2 className="h-3.5 w-3.5 text-[var(--ce-accent)]" />
          <span>Source</span>
          {language && (
            <span className="rounded-md border border-[var(--ce-border)] bg-[var(--ce-surface-muted)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--ce-text-muted)]">
              {language.name}
              {language.extensions[0] ? ` (${language.extensions[0]})` : ''}
            </span>
          )}
          {lockedSourceLine !== null && (
            <button
              type="button"
              onClick={() => onToggleLockSourceLine(lockedSourceLine)}
              className="rounded-md border border-[var(--ce-accent-border)] bg-[var(--ce-accent-soft)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--ce-accent)]"
              title="Click to unlock source line highlight"
            >
              Pinned L{lockedSourceLine} ×
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {matchingFormatter && (
            <button
              type="button"
              onClick={() => onFormatSource(matchingFormatter)}
              disabled={formatting}
              title={`Format code with ${matchingFormatter.name} via connected server`}
              className="inline-flex items-center gap-1 rounded-md border border-[var(--ce-border)] bg-[var(--ce-surface-muted)] px-2 py-1 text-[11px] font-medium text-[var(--ce-text-muted)] hover:bg-[var(--ce-surface-hover)] hover:text-[var(--ce-text)] disabled:opacity-50"
            >
              <Wand2 className="h-3 w-3" />
              {formatting ? 'Formatting...' : matchingFormatter.name}
            </button>
          )}
          {language?.example && (
            <button
              type="button"
              onClick={onResetExample}
              title="Reset buffer to this server's language example"
              className="inline-flex items-center gap-1 rounded-md border border-[var(--ce-border)] bg-[var(--ce-surface-muted)] px-2 py-1 text-[11px] font-medium text-[var(--ce-text-muted)] hover:bg-[var(--ce-surface-hover)] hover:text-[var(--ce-text)]"
            >
              <RotateCcw className="h-3 w-3" />
              Server Example
            </button>
          )}
        </div>
      </div>

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <div
          ref={gutterRef}
          aria-hidden="false"
          className="ce-mono w-12 shrink-0 select-none overflow-hidden border-r border-[var(--ce-border)] bg-[var(--ce-surface)] py-3 text-right text-xs leading-6 text-[var(--ce-text-muted)]"
        >
          {Array.from({ length: lineCount }, (_, index) => {
            const lineNum = index + 1;
            const isMapped = mappedSourceLines.has(lineNum);
            const isFocused = activeSourceLine === lineNum;
            const slot = getRainbowSlot(lineNum);
            const bgColor = isFocused
              ? `var(--ce-rainbow-strong-${slot})`
              : isMapped
                ? `var(--ce-rainbow-${slot})`
                : 'transparent';
            return (
              <button
                key={lineNum}
                type="button"
                onMouseEnter={() => onHoverSourceLine(lineNum)}
                onMouseLeave={() => onHoverSourceLine(null)}
                onClick={() => onToggleLockSourceLine(lineNum)}
                style={{ backgroundColor: bgColor }}
                className={`block h-6 w-full cursor-pointer border-0 px-2 text-right font-mono text-xs leading-6 transition-colors ${
                  isFocused
                    ? 'font-bold text-[var(--ce-text)]'
                    : 'text-[var(--ce-text-muted)] hover:text-[var(--ce-text)]'
                }`}
                title={
                  isMapped
                    ? `Line ${lineNum} — click to pin linked assembly lines`
                    : `Line ${lineNum}`
                }
              >
                {lineNum}
              </button>
            );
          })}
        </div>

        <textarea
          ref={textareaRef}
          aria-label="Source code"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          value={source}
          onChange={(e) => onChangeSource(e.target.value)}
          onScroll={handleScroll}
          onKeyDown={handleKeyDown}
          onClick={(e) => updateCursorLine(e.currentTarget)}
          onKeyUp={(e) => updateCursorLine(e.currentTarget)}
          placeholder="Write or paste source code, then press Ctrl+Enter or click Compile..."
          className="ce-mono h-full w-full flex-1 resize-none border-0 bg-transparent px-3 py-3 text-xs leading-6 text-[var(--ce-text)] placeholder:text-[var(--ce-text-muted)]/50 focus:outline-none"
        />
      </div>
    </section>
  );
};
