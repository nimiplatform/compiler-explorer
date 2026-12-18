import { Copy, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import type { CodeSnippet, SourceLanguage } from '@/core/types';

interface SnippetSidebarProps {
  readonly snippets: readonly CodeSnippet[];
  readonly activeSnippetId: string;
  readonly onSelect: (id: string) => void;
  readonly onCreateNew: (title: string, language: SourceLanguage) => void;
  readonly onDuplicate: (id: string) => void;
  readonly onDelete: (id: string) => void;
  readonly onResetBuiltins: () => void;
  readonly onClose: () => void;
}

export function SnippetSidebar({
  snippets,
  activeSnippetId,
  onSelect,
  onCreateNew,
  onDuplicate,
  onDelete,
  onResetBuiltins,
  onClose,
}: SnippetSidebarProps) {
  const [newTitle, setNewTitle] = useState('');
  const [newLang, setNewLang] = useState<SourceLanguage>('c');

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    const title = newTitle.trim() || `Custom Snippet ${snippets.length + 1}`;
    onCreateNew(title, newLang);
    setNewTitle('');
  };

  return (
    <aside
      aria-label="Snippet Library"
      className="w-72 shrink-0 flex flex-col border-r h-full overflow-hidden"
      style={{
        backgroundColor: 'var(--ce-surface-alt)',
        borderColor: 'var(--ce-border)',
      }}
    >
      <div
        className="flex items-center justify-between px-3 py-2 border-b"
        style={{ borderColor: 'var(--ce-border)' }}
      >
        <div>
          <h2 className="text-xs font-bold uppercase tracking-wider">Snippets Library</h2>
          <p className="text-[11px]" style={{ color: 'var(--ce-ink-muted)' }}>
            5 classic benchmarks + saved variants
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close snippets sidebar"
          className="p-1 rounded hover:opacity-80 cursor-pointer"
          style={{ color: 'var(--ce-ink-muted)' }}
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Quick Create Form */}
      <form
        onSubmit={handleAdd}
        className="p-2.5 border-b flex flex-col gap-1.5"
        style={{ borderColor: 'var(--ce-border)' }}
      >
        <div className="flex gap-1.5">
          <input
            type="text"
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            placeholder="New snippet title..."
            className="flex-1 min-w-0 px-2 py-1 rounded text-xs border"
            style={{
              backgroundColor: 'var(--ce-surface)',
              borderColor: 'var(--ce-border-strong)',
              color: 'var(--ce-ink)',
            }}
          />
          <select
            aria-label="New snippet language"
            value={newLang}
            onChange={(e) => setNewLang(e.target.value as SourceLanguage)}
            className="px-1.5 py-1 rounded text-xs border ce-mono"
            style={{
              backgroundColor: 'var(--ce-surface)',
              borderColor: 'var(--ce-border-strong)',
              color: 'var(--ce-ink)',
            }}
          >
            <option value="c">C</option>
            <option value="cpp">C++</option>
            <option value="rust">Rust</option>
          </select>
        </div>
        <button
          type="submit"
          className="w-full inline-flex items-center justify-center gap-1 px-2 py-1 rounded text-xs font-semibold border cursor-pointer"
          style={{
            backgroundColor: 'var(--ce-accent-soft)',
            borderColor: 'var(--ce-accent)',
            color: 'var(--ce-accent)',
          }}
        >
          <Plus className="w-3.5 h-3.5" />
          <span>New Snippet</span>
        </button>
      </form>

      {/* Snippet List */}
      <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
        {snippets.map((snippet) => {
          const active = snippet.id === activeSnippetId;
          return (
            <div
              key={snippet.id}
              className="rounded-md border p-2 transition-colors"
              style={{
                backgroundColor: active ? 'var(--ce-surface)' : 'transparent',
                borderColor: active ? 'var(--ce-accent)' : 'var(--ce-border)',
              }}
            >
              <button
                type="button"
                onClick={() => onSelect(snippet.id)}
                className="w-full text-left cursor-pointer"
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="text-xs font-semibold truncate">{snippet.title}</span>
                  <span
                    className="text-[10px] uppercase font-bold ce-mono px-1.5 py-0.5 rounded shrink-0"
                    style={{
                      backgroundColor: 'var(--ce-toolbar)',
                      color: 'var(--ce-ink-muted)',
                    }}
                  >
                    {snippet.language}
                  </span>
                </div>
                {snippet.description && (
                  <p
                    className="text-[11px] mt-1 line-clamp-2 leading-snug"
                    style={{ color: 'var(--ce-ink-muted)' }}
                  >
                    {snippet.description}
                  </p>
                )}
              </button>

              <div className="flex items-center justify-between mt-1.5 pt-1.5 border-t" style={{ borderColor: 'var(--ce-border)' }}>
                <span className="text-[10px] ce-mono" style={{ color: 'var(--ce-ink-subtle)' }}>
                  {snippet.builtin ? 'Benchmark' : 'Saved'} · {snippet.code.split('\n').length} lines
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => onDuplicate(snippet.id)}
                    title="Duplicate snippet"
                    className="p-1 rounded hover:opacity-80 cursor-pointer"
                    style={{ color: 'var(--ce-ink-muted)' }}
                  >
                    <Copy className="w-3 h-3" />
                  </button>
                  {snippets.length > 1 && (
                    <button
                      type="button"
                      onClick={() => onDelete(snippet.id)}
                      title="Delete snippet"
                      className="p-1 rounded hover:opacity-80 cursor-pointer"
                      style={{ color: 'var(--ce-danger)' }}
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Footer Reset */}
      <div
        className="px-3 py-2 border-t flex items-center justify-between"
        style={{ borderColor: 'var(--ce-border)' }}
      >
        <button
          type="button"
          onClick={onResetBuiltins}
          className="inline-flex items-center gap-1 text-[11px] hover:underline cursor-pointer"
          style={{ color: 'var(--ce-ink-muted)' }}
        >
          <RotateCcw className="w-3 h-3" />
          <span>Restore 5 defaults</span>
        </button>
      </div>
    </aside>
  );
}
