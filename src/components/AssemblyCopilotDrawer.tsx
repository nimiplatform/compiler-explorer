import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Gauge,
  Loader2,
  SlidersHorizontal,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import {
  runAssemblyCopilotStream,
  type AssemblyCopilotContext,
  type AssemblyCopilotMode,
} from '@/nimi/assembly-copilot';

interface AssemblyCopilotDrawerProps {
  readonly open: boolean;
  readonly context: AssemblyCopilotContext;
  readonly onClose: () => void;
}

const MODE_META: Record<
  AssemblyCopilotMode,
  {
    readonly label: string;
    readonly icon: React.ReactNode;
    readonly placeholder: string;
    readonly presets: readonly string[];
  }
> = {
  'explain-asm': {
    label: 'Explain Asm',
    icon: <BookOpen className="h-3.5 w-3.5" />,
    placeholder:
      'Ask for a line-by-line assembly walkthrough, calling convention breakdown, or explanation of a specific instruction...',
    presets: [
      'Walk through the emitted assembly line by line',
      'Explain register allocation and calling convention here',
      'Why did the compiler emit these exact instructions for the focused line?',
    ],
  },
  'opt-review': {
    label: 'Opt Review',
    icon: <Gauge className="h-3.5 w-3.5" />,
    placeholder:
      'Ask to audit vectorization, inlining, branch elimination, or stack spills in the live compiler output...',
    presets: [
      'Audit vectorization, inlining, and branch elimination',
      'Identify stack spills, redundant loads, or missed SIMD',
      'Explain how to make the hot loop branchless without UB',
    ],
  },
  'flag-tuning': {
    label: 'Flag Tuning',
    icon: <SlidersHorizontal className="h-3.5 w-3.5" />,
    placeholder:
      'Ask for concrete compiler flags for this exact compiler and what assembly changes to verify...',
    presets: [
      'Suggest optimization flags for this compiler and explain trade-offs',
      'What flags unlock AVX2 / NEON auto-vectorization here?',
      'Which diagnostic or sanitizer flags should I test on this code?',
    ],
  },
};

export const AssemblyCopilotDrawer: React.FC<AssemblyCopilotDrawerProps> = ({
  open,
  context,
  onClose,
}) => {
  const [mode, setMode] = useState<AssemblyCopilotMode>('explain-asm');
  const [prompt, setPrompt] = useState('');
  const [output, setOutput] = useState('');
  const [running, setRunning] = useState(false);
  const [notice, setNotice] = useState<{ readonly text: string; readonly isError: boolean } | null>(
    null,
  );
  const abortRef = useRef<AbortController | null>(null);
  const outputRef = useRef<HTMLPreElement | null>(null);

  useEffect(() => {
    if (!open) {
      abortRef.current?.abort();
      abortRef.current = null;
      setRunning(false);
    }
  }, [open]);

  useEffect(() => {
    if (outputRef.current) {
      outputRef.current.scrollTop = outputRef.current.scrollHeight;
    }
  }, [output]);

  if (!open) {
    return null;
  }

  const activeMeta = MODE_META[mode];
  const asmCount = context.compileResult?.asm.length ?? 0;

  const handleGenerate = async () => {
    if (running) return;
    setNotice(null);
    setOutput('');
    setRunning(true);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const outcome = await runAssemblyCopilotStream({
        mode,
        prompt,
        context,
        signal: controller.signal,
        onDelta: (_delta, accumulated) => {
          setOutput(accumulated);
        },
      });

      if (outcome.status === 'completed') {
        setOutput(outcome.text);
      } else if (outcome.status === 'connection-required') {
        setNotice({
          text: 'Connect to Nimi Runtime and configure the Assembly & Optimization Copilot (analyst) model in Nimi Center to run AI analysis. Your Compiler Explorer server connection stays active.',
          isError: false,
        });
      } else if (outcome.status === 'cancelled') {
        setNotice({ text: 'Analysis stopped.', isError: false });
      } else {
        setNotice({ text: outcome.message, isError: true });
      }
    } catch (error) {
      setNotice({
        text:
          error instanceof Error
            ? error.message
            : 'Assembly & Optimization Copilot request failed.',
        isError: true,
      });
    } finally {
      abortRef.current = null;
      setRunning(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="ce-copilot-title"
      className="fixed inset-0 z-50 flex justify-end bg-black/55 backdrop-blur-[2px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <aside className="flex h-full w-full max-w-lg flex-col border-l border-[var(--ce-border)] bg-[var(--ce-surface)] shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-[var(--ce-border)] px-5 py-4">
          <div>
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-[var(--ce-accent)]" />
              <h2 id="ce-copilot-title" className="m-0 text-base font-bold text-[var(--ce-text)]">
                Assembly &amp; Optimization Copilot
              </h2>
              <kbd className="rounded border border-[var(--ce-border-strong)] bg-[var(--ce-surface-muted)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--ce-text-muted)]">
                Alt+A
              </kbd>
            </div>
            <p className="mt-1 mb-0 text-xs text-[var(--ce-text-muted)]">
              AI-generated analysis grounded strictly in live output from{' '}
              <strong className="text-[var(--ce-text)]">{context.serverLabel}</strong>.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Assembly & Optimization Copilot"
            className="rounded-lg p-1.5 text-[var(--ce-text-muted)] hover:bg-[var(--ce-surface-hover)] hover:text-[var(--ce-text)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-5">
          <div className="grid grid-cols-3 gap-1.5 rounded-xl bg-[var(--ce-surface-muted)] p-1">
            {(Object.keys(MODE_META) as AssemblyCopilotMode[]).map((key) => {
              const entry = MODE_META[key];
              const active = mode === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setMode(key)}
                  className={`flex items-center justify-center gap-1.5 rounded-lg px-2 py-2 text-xs font-semibold transition-colors ${
                    active
                      ? 'bg-[var(--ce-surface)] text-[var(--ce-text)] shadow-sm'
                      : 'text-[var(--ce-text-muted)] hover:text-[var(--ce-text)]'
                  }`}
                >
                  {entry.icon}
                  <span className="truncate">{entry.label}</span>
                </button>
              );
            })}
          </div>

          <div className="rounded-xl border border-[var(--ce-border)] bg-[var(--ce-bg-elevated)] px-3.5 py-2.5 text-xs text-[var(--ce-text-muted)]">
            <div className="truncate">
              Compiler:{' '}
              <span className="font-semibold text-[var(--ce-text)]">
                {context.compilerName || context.compilerId || '(none selected)'}
              </span>{' '}
              (<code>{context.compilerId || 'n/a'}</code>)
            </div>
            <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px]">
              <span>Flags: {context.userArguments.trim() || '(none)'}</span>
              <span>Asm: {asmCount} lines</span>
              {context.focusedSourceLine ? (
                <span>Focused: Line {context.focusedSourceLine}</span>
              ) : null}
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {activeMeta.presets.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => setPrompt(preset)}
                className="rounded-full border border-[var(--ce-border-strong)] bg-[var(--ce-bg-elevated)] px-2.5 py-1 text-left text-xs text-[var(--ce-text-muted)] hover:border-[var(--ce-accent)] hover:text-[var(--ce-text)]"
              >
                {preset}
              </button>
            ))}
          </div>

          <div className="flex flex-col gap-2">
            <label htmlFor="ce-copilot-prompt" className="sr-only">
              Assembly &amp; Optimization Copilot prompt
            </label>
            <textarea
              id="ce-copilot-prompt"
              rows={3}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder={activeMeta.placeholder}
              className="w-full resize-y rounded-xl border border-[var(--ce-border-strong)] bg-[var(--ce-bg-elevated)] p-3 text-sm text-[var(--ce-text)] placeholder:text-[var(--ce-text-muted)]/60 focus:border-[var(--ce-accent)] focus:outline-none"
            />
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleGenerate}
                disabled={running}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--ce-accent)] px-4 py-2 text-sm font-semibold text-[var(--ce-accent-ink)] shadow hover:bg-[var(--ce-accent-hover)] disabled:opacity-50"
              >
                {running ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Sparkles className="h-4 w-4" />
                )}
                {running ? 'Analyzing...' : `Run ${activeMeta.label}`}
              </button>
              {running && (
                <button
                  type="button"
                  onClick={() => abortRef.current?.abort()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--ce-border-strong)] px-3 py-2 text-xs font-medium text-[var(--ce-text)] hover:bg-[var(--ce-surface-hover)]"
                >
                  <Square className="h-3.5 w-3.5" />
                  Stop
                </button>
              )}
            </div>
          </div>

          {notice && (
            <div
              role="status"
              className={`flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${
                notice.isError
                  ? 'border-rose-500/35 bg-[var(--ce-rose-soft)] text-[var(--ce-rose)]'
                  : 'border-amber-500/35 bg-[var(--ce-amber-soft)] text-[var(--ce-amber)]'
              }`}
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{notice.text}</span>
            </div>
          )}

          {(output || running) && (
            <div className="flex flex-col gap-2">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ce-text-muted)]">
                AI Output · Grounded in {context.serverLabel} ({context.compilerId})
              </div>
              <pre
                ref={outputRef}
                className="ce-copilot-output m-0 rounded-xl border border-[var(--ce-border)] bg-[var(--ce-bg-elevated)] p-3.5 font-sans text-sm leading-relaxed text-[var(--ce-text)]"
              >
                {output || 'Querying Nimi Runtime...'}
              </pre>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
};
