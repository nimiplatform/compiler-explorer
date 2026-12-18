import { AlertCircle, BookmarkPlus, FileCode2 } from 'lucide-react';
import { useMemo, useRef } from 'react';
import type { CodeSnippet, CompileDiagnostic, SourceLanguage } from '@/core/types';

interface SourceEditorPaneProps {
  readonly snippet: CodeSnippet;
  readonly allSnippets: readonly CodeSnippet[];
  readonly sourceLineColor: Readonly<Record<number, number>>;
  readonly activeSourceLine: number | null;
  readonly diagnostics: readonly CompileDiagnostic[];
  readonly onChangeCode: (code: string) => void;
  readonly onChangeLanguage: (lang: SourceLanguage) => void;
  readonly onSelectSnippet: (id: string) => void;
  readonly onSaveAsCustom: () => void;
  readonly onHoverLine: (line: number | null) => void;
  readonly onClickLine: (line: number) => void;
}

const C_KEYWORDS = new Set([
  'int', 'unsigned', 'signed', 'long', 'short', 'char', 'void', 'bool', 'auto',
  'const', 'static', 'inline', 'constexpr', 'extern', 'uint32_t', 'int32_t',
  'uint64_t', 'int64_t', 'size_t', 'for', 'while', 'if', 'else', 'return',
  'break', 'continue', 'fn', 'pub', 'let', 'mut', 'i32', 'u32', 'i64', 'u64',
  'usize', 'true', 'false',
]);

const TYPE_WORDS = new Set([
  'int', 'unsigned', 'signed', 'long', 'short', 'char', 'void', 'bool', 'auto',
  'uint32_t', 'int32_t', 'uint64_t', 'int64_t', 'size_t', 'i32', 'u32', 'i64', 'u64', 'usize',
]);

function renderHighlightedLine(lineText: string) {
  // Split out single-line comment first
  const commentIdx = lineText.indexOf('//');
  const codePart = commentIdx >= 0 ? lineText.slice(0, commentIdx) : lineText;
  const commentPart = commentIdx >= 0 ? lineText.slice(commentIdx) : '';

  const tokens = codePart.split(/(\b[A-Za-z_][A-Za-z0-9_]*\b|\b0x[0-9a-fA-F]+\b|\b\d+\b)/g);

  return (
    <>
      {tokens.map((tok, i) => {
        if (!tok) return null;
        if (TYPE_WORDS.has(tok)) {
          return (
            <span key={i} style={{ color: 'var(--ce-syn-type)', fontWeight: 600 }}>
              {tok}
            </span>
          );
        }
        if (C_KEYWORDS.has(tok)) {
          return (
            <span key={i} style={{ color: 'var(--ce-syn-kw)', fontWeight: 600 }}>
              {tok}
            </span>
          );
        }
        if (/^(?:0x[0-9a-fA-F]+|\d+)$/.test(tok)) {
          return (
            <span key={i} style={{ color: 'var(--ce-syn-num)' }}>
              {tok}
            </span>
          );
        }
        return <span key={i}>{tok}</span>;
      })}
      {commentPart && (
        <span style={{ color: 'var(--ce-syn-comment)', fontStyle: 'italic' }}>
          {commentPart}
        </span>
      )}
    </>
  );
}

export function SourceEditorPane({
  snippet,
  allSnippets,
  sourceLineColor,
  activeSourceLine,
  diagnostics,
  onChangeCode,
  onChangeLanguage,
  onSelectSnippet,
  onSaveAsCustom,
  onHoverLine,
  onClickLine,
}: SourceEditorPaneProps) {
  const backdropRef = useRef<HTMLDivElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const lines = useMemo(() => snippet.code.split('\n'), [snippet.code]);
  const diagByLine = useMemo(() => {
    const map = new Map<number, CompileDiagnostic>();
    for (const d of diagnostics) {
      if (!map.has(d.line)) map.set(d.line, d);
    }
    return map;
  }, [diagnostics]);

  const handleScroll = () => {
    const ta = textareaRef.current;
    if (!ta) return;
    if (backdropRef.current) {
      backdropRef.current.scrollTop = ta.scrollTop;
      backdropRef.current.scrollLeft = ta.scrollLeft;
    }
    if (gutterRef.current) {
      gutterRef.current.scrollTop = ta.scrollTop;
    }
  };

  const updateCursorLine = () => {
    const ta = textareaRef.current;
    if (!ta) return;
    const before = ta.value.slice(0, ta.selectionStart ?? 0);
    const lineNum = before.split('\n').length;
    onClickLine(lineNum);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      const ta = e.currentTarget;
      const start = ta.selectionStart;
      const end = ta.selectionEnd;
      const next = `${ta.value.slice(0, start)}    ${ta.value.slice(end)}`;
      onChangeCode(next);
      requestAnimationFrame(() => {
        ta.selectionStart = start + 4;
        ta.selectionEnd = start + 4;
      });
    }
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLTextAreaElement>) => {
    const ta = textareaRef.current;
    if (!ta) return;
    const rect = ta.getBoundingClientRect();
    const y = e.clientY - rect.top + ta.scrollTop - 10;
    const lineNum = Math.floor(y / 22) + 1;
    if (lineNum >= 1 && lineNum <= lines.length) {
      onHoverLine(lineNum);
    } else {
      onHoverLine(null);
    }
  };

  return (
    <section
      aria-label="Source Code Editor"
      className="flex flex-col h-full min-h-0 min-w-0 border-r"
      style={{
        backgroundColor: 'var(--ce-surface)',
        borderColor: 'var(--ce-border)',
      }}
    >
      {/* Pane Header */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 border-b text-xs"
        style={{
          backgroundColor: 'var(--ce-surface-alt)',
          borderColor: 'var(--ce-border)',
        }}
      >
        <div className="flex items-center gap-2 min-w-0">
          <FileCode2 className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--ce-accent)' }} />
          <select
            aria-label="Select code snippet"
            value={snippet.id}
            onChange={(e) => onSelectSnippet(e.target.value)}
            className="font-semibold text-xs px-1.5 py-0.5 rounded border max-w-[230px] truncate cursor-pointer"
            style={{
              backgroundColor: 'var(--ce-surface)',
              borderColor: 'var(--ce-border-strong)',
              color: 'var(--ce-ink)',
            }}
          >
            {allSnippets.map((s) => (
              <option key={s.id} value={s.id}>
                {s.title}
              </option>
            ))}
          </select>
          <select
            aria-label="Source language"
            value={snippet.language}
            onChange={(e) => onChangeLanguage(e.target.value as SourceLanguage)}
            className="ce-mono text-[11px] px-1.5 py-0.5 rounded border uppercase cursor-pointer"
            style={{
              backgroundColor: 'var(--ce-surface)',
              borderColor: 'var(--ce-border)',
              color: 'var(--ce-ink-muted)',
            }}
          >
            <option value="c">C</option>
            <option value="cpp">C++</option>
            <option value="rust">Rust</option>
          </select>
        </div>

        <div className="flex items-center gap-2">
          <span className="ce-mono text-[11px]" style={{ color: 'var(--ce-ink-subtle)' }}>
            {lines.length} lines
          </span>
          <button
            type="button"
            onClick={onSaveAsCustom}
            title="Save a copy to Snippets Library"
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] font-medium cursor-pointer"
            style={{
              backgroundColor: 'var(--ce-surface)',
              borderColor: 'var(--ce-border)',
              color: 'var(--ce-ink)',
            }}
          >
            <BookmarkPlus className="w-3 h-3" />
            <span>Save Copy</span>
          </button>
        </div>
      </div>

      {/* Synchronized Editor Body */}
      <div className="relative flex-1 min-h-0 flex overflow-hidden">
        {/* Interactive Rainbow Line Number Gutter */}
        <div
          ref={gutterRef}
          aria-hidden="true"
          className="w-12 shrink-0 overflow-hidden select-none border-r py-[10px]"
          style={{
            backgroundColor: 'var(--ce-surface-alt)',
            borderColor: 'var(--ce-border)',
          }}
        >
          {lines.map((_, idx) => {
            const lineNum = idx + 1;
            const colorIdx = sourceLineColor[lineNum];
            const isActive = activeSourceLine === lineNum;
            const diag = diagByLine.get(lineNum);
            return (
              <div
                key={lineNum}
                onMouseEnter={() => onHoverLine(lineNum)}
                onMouseLeave={() => onHoverLine(null)}
                onClick={() => onClickLine(lineNum)}
                className={`ce-mono text-[12px] leading-[22px] h-[22px] px-2 flex items-center justify-end gap-1 cursor-pointer ${
                  colorIdx !== undefined ? `ce-rb-${colorIdx}` : ''
                } ${isActive ? 'ce-rb-active font-bold' : ''}`}
                style={{
                  color: diag
                    ? 'var(--ce-danger)'
                    : isActive
                      ? 'var(--ce-ink)'
                      : 'var(--ce-ink-subtle)',
                }}
              >
                {diag && <AlertCircle className="w-3 h-3 shrink-0" />}
                <span>{lineNum}</span>
              </div>
            );
          })}
        </div>

        {/* Overlayed Syntax/Rainbow Backdrop + Real Editable Textarea */}
        <div className="relative flex-1 min-w-0 h-full overflow-hidden">
          <div
            ref={backdropRef}
            aria-hidden="true"
            className="absolute inset-0 overflow-hidden pointer-events-none py-[10px]"
          >
            {lines.map((lineText, idx) => {
              const lineNum = idx + 1;
              const colorIdx = sourceLineColor[lineNum];
              const isActive = activeSourceLine === lineNum;
              return (
                <div
                  key={lineNum}
                  className={`ce-mono text-[13px] leading-[22px] h-[22px] px-3 whitespace-pre ${
                    colorIdx !== undefined ? `ce-rb-${colorIdx}` : ''
                  } ${isActive ? 'ce-rb-active' : ''}`}
                >
                  {lineText.length > 0 ? renderHighlightedLine(lineText) : ' '}
                </div>
              );
            })}
          </div>

          <textarea
            ref={textareaRef}
            data-testid="ce-source-editor"
            aria-label="Source code editor"
            spellCheck={false}
            autoCapitalize="off"
            autoComplete="off"
            autoCorrect="off"
            value={snippet.code}
            onChange={(e) => onChangeCode(e.target.value)}
            onScroll={handleScroll}
            onKeyDown={handleKeyDown}
            onClick={updateCursorLine}
            onKeyUp={updateCursorLine}
            onMouseMove={handleMouseMove}
            onMouseLeave={() => onHoverLine(null)}
            className="ce-editor-textarea ce-mono absolute inset-0 w-full h-full text-[13px] leading-[22px] py-[10px] px-3 overflow-auto"
          />
        </div>
      </div>

      {/* Diagnostics Strip (only when diagnostics exist) */}
      {diagnostics.length > 0 && (
        <div
          className="px-3 py-1.5 border-t text-xs space-y-1 max-h-28 overflow-y-auto"
          style={{
            backgroundColor: 'var(--ce-danger-soft)',
            borderColor: 'var(--ce-danger)',
            color: 'var(--ce-danger)',
          }}
        >
          {diagnostics.map((d, i) => (
            <div key={i} className="flex items-start gap-1.5 ce-mono text-[11px]">
              <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>
                line {d.line}: {d.message}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
