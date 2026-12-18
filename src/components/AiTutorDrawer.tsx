import {
  AlertTriangle,
  ArrowDownRight,
  CheckCircle2,
  Loader2,
  Sparkles,
  Square,
  Wand2,
  X,
} from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { compileSource } from '@/core/compiler';
import type { CodeSnippet, CompileResult, OptLevel, TargetArch } from '@/core/types';
import { CE_AI_MAX_TOKENS, SLOT_ASM_TUTOR, streamAsmTutorTurn } from '@/nimi/runtime';
import {
  buildAsmTutorMessages,
  parseAsmTutorResponse,
  SAMPLE_TUTOR_FOCUS,
  type AsmTutorSuggestion,
} from '@/nimi/tutor';

interface AiTutorDrawerProps {
  readonly open: boolean;
  readonly snippet: CodeSnippet;
  readonly compiled: CompileResult;
  readonly arch: TargetArch;
  readonly optLevel: OptLevel;
  readonly onClose: () => void;
  readonly onApplySuggestion: (suggestion: AsmTutorSuggestion) => void;
}

export function AiTutorDrawer({
  open,
  snippet,
  compiled,
  arch,
  optLevel,
  onClose,
  onApplySuggestion,
}: AiTutorDrawerProps) {
  const [focusPrompt, setFocusPrompt] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamPreview, setStreamPreview] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [suggestion, setSuggestion] = useState<AsmTutorSuggestion | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Live local verification of the AI's proposed optimized rewrite!
  const previewCompiled = useMemo(() => {
    if (!suggestion) return null;
    return compileSource(suggestion.optimizedCode, {
      arch,
      optLevel: suggestion.recommendedOpt ?? optLevel,
    });
  }, [suggestion, arch, optLevel]);

  if (!open) return null;

  const handleAnalyze = async () => {
    setErrorMessage(null);
    setSuggestion(null);
    setStreamPreview('');
    setIsStreaming(true);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const messages = buildAsmTutorMessages({
        snippet,
        compiled,
        arch,
        optLevel,
        userFocus: focusPrompt.trim() || SAMPLE_TUTOR_FOCUS,
      });

      const res = await streamAsmTutorTurn({
        feature: 'AI Assembly Tutor',
        messages,
        maxTokens: CE_AI_MAX_TOKENS,
        signal: controller.signal,
        onDelta: (_chunk, fullText) => {
          setStreamPreview(fullText);
        },
      });

      if (res.status === 'connection-required') {
        // `<nimi-shell>` slides open Nimi Center cleanly; cancel silently without noise.
        return;
      }
      if (res.status === 'canceled') {
        return;
      }
      if (res.status === 'failed') {
        setErrorMessage(res.message);
        return;
      }

      const parsed = parseAsmTutorResponse(res.text);
      if (!parsed.valid || !parsed.suggestion) {
        setErrorMessage(
          parsed.errorSummary ?? 'Failed to parse AI Assembly Tutor response.',
        );
        return;
      }
      setSuggestion(parsed.suggestion);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      abortRef.current = null;
      setIsStreaming(false);
    }
  };

  const handleStop = () => {
    abortRef.current?.abort();
  };

  const handleApply = () => {
    if (!suggestion) return;
    onApplySuggestion(suggestion);
  };

  return (
    <aside
      data-testid="ce-ai-drawer"
      aria-label="AI Assembly & Optimization Tutor"
      className="w-[380px] max-w-full shrink-0 flex flex-col border-l h-full overflow-hidden shadow-lg"
      style={{
        backgroundColor: 'var(--ce-surface)',
        borderColor: 'var(--ce-border)',
      }}
    >
      {/* Drawer Header with On-Demand Model Pill */}
      <div
        className="px-3.5 py-2.5 border-b space-y-2"
        style={{
          backgroundColor: 'var(--ce-surface-alt)',
          borderColor: 'var(--ce-border)',
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4" style={{ color: 'var(--ce-accent)' }} />
            <h2 className="text-xs font-bold uppercase tracking-wider">
              AI Assembly Tutor
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close AI Assembly Tutor"
            className="p-1 rounded hover:opacity-80 cursor-pointer"
            style={{ color: 'var(--ce-ink-muted)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px]" style={{ color: 'var(--ce-ink-muted)' }}>
            Model slot:
          </span>
          <nimi-model-pill slot-id={SLOT_ASM_TUTOR}></nimi-model-pill>
        </div>
      </div>

      {/* Drawer Body */}
      <div className="flex-1 overflow-y-auto p-3.5 space-y-3 text-xs">
        {/* Active Context Summary */}
        <div
          className="rounded-md border p-2.5 space-y-1"
          style={{
            backgroundColor: 'var(--ce-surface-alt)',
            borderColor: 'var(--ce-border)',
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold truncate">{snippet.title}</span>
            <span className="ce-mono text-[10px]" style={{ color: 'var(--ce-accent)' }}>
              {compiled.flags}
            </span>
          </div>
          <div className="ce-mono text-[11px]" style={{ color: 'var(--ce-ink-muted)' }}>
            {compiled.metrics.instructionCount} insns · {compiled.metrics.stackBytes}B stack ·{' '}
            {compiled.metrics.branchCount} branches · ~{compiled.metrics.estimatedCycles} cyc
          </div>
        </div>

        {/* Prompt Input & Sample Focus */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <label htmlFor="ce-ai-focus-input" className="font-semibold text-[11px]">
              Explain Emitted Assembly &amp; Suggest Faster Code
            </label>
            <button
              type="button"
              data-testid="ce-ai-sample-btn"
              onClick={() => setFocusPrompt(SAMPLE_TUTOR_FOCUS)}
              className="inline-flex items-center gap-1 text-[11px] font-medium hover:underline cursor-pointer"
              style={{ color: 'var(--ce-accent)' }}
            >
              <Wand2 className="w-3 h-3" />
              <span>Sample Focus</span>
            </button>
          </div>
          <textarea
            id="ce-ai-focus-input"
            data-testid="ce-ai-input"
            rows={4}
            value={focusPrompt}
            onChange={(e) => setFocusPrompt(e.target.value)}
            placeholder="Ask about branch mispredictions, stack spills, vectorization, or how to rewrite this function for fewer instructions..."
            className="w-full rounded-md border p-2 text-xs leading-relaxed resize-y"
            style={{
              backgroundColor: 'var(--ce-surface-alt)',
              borderColor: 'var(--ce-border-strong)',
              color: 'var(--ce-ink)',
            }}
          />
        </div>

        {/* Action Button */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            data-testid="ce-ai-generate-btn"
            disabled={isStreaming}
            onClick={() => void handleAnalyze()}
            className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-md text-xs font-bold transition-opacity cursor-pointer disabled:opacity-60"
            style={{
              backgroundColor: 'var(--ce-accent)',
              color: '#0e1908',
            }}
          >
            {isStreaming ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Analyzing Assembly...</span>
              </>
            ) : (
              <>
                <Sparkles className="w-3.5 h-3.5" />
                <span>Analyze &amp; Optimize</span>
              </>
            )}
          </button>

          {isStreaming && (
            <button
              type="button"
              onClick={handleStop}
              aria-label="Cancel analysis"
              className="inline-flex items-center gap-1 px-2.5 py-2 rounded-md border text-xs cursor-pointer"
              style={{
                borderColor: 'var(--ce-danger)',
                color: 'var(--ce-danger)',
              }}
            >
              <Square className="w-3 h-3" />
              <span>Stop</span>
            </button>
          )}
        </div>

        {/* Error Display */}
        {errorMessage && (
          <div
            data-testid="ce-ai-error"
            role="alert"
            className="rounded-md border p-2.5 flex items-start gap-2 text-xs"
            style={{
              backgroundColor: 'var(--ce-danger-soft)',
              borderColor: 'var(--ce-danger)',
              color: 'var(--ce-danger)',
            }}
          >
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{errorMessage}</span>
          </div>
        )}

        {/* Streaming Preview */}
        {isStreaming && streamPreview && (
          <pre
            className="ce-mono text-[11px] rounded-md border p-2.5 overflow-x-auto max-h-40 whitespace-pre-wrap"
            style={{
              backgroundColor: 'var(--ce-surface-alt)',
              borderColor: 'var(--ce-border)',
              color: 'var(--ce-ink-muted)',
            }}
          >
            {streamPreview}
          </pre>
        )}

        {/* Parsed Suggestion Card */}
        {suggestion && (
          <div
            className="rounded-md border p-3 space-y-2.5"
            style={{
              backgroundColor: 'var(--ce-surface-alt)',
              borderColor: 'var(--ce-accent)',
            }}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="font-bold text-xs">{suggestion.title}</div>
              <span
                className="text-[10px] font-bold px-1.5 py-0.5 rounded shrink-0"
                style={{
                  backgroundColor: 'var(--ce-good-soft)',
                  color: 'var(--ce-good)',
                }}
              >
                {suggestion.predictedInstructionReduction}
              </span>
            </div>

            <p className="text-[12px] leading-relaxed" style={{ color: 'var(--ce-ink)' }}>
              {suggestion.explanation}
            </p>

            {suggestion.bottlenecks.length > 0 && (
              <div className="space-y-1">
                <div
                  className="text-[10px] font-bold uppercase tracking-wider"
                  style={{ color: 'var(--ce-ink-muted)' }}
                >
                  Identified Micro-Arch Bottlenecks
                </div>
                <ul className="space-y-1 list-disc pl-4 text-[11px]">
                  {suggestion.bottlenecks.map((b, i) => (
                    <li key={i}>{b}</li>
                  ))}
                </ul>
              </div>
            )}

            {/* Proposed Rewrite + Live Local Compile Check */}
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[10px] ce-mono">
                <span style={{ color: 'var(--ce-ink-muted)' }}>Proposed Rewrite</span>
                {previewCompiled && previewCompiled.ok && (
                  <span
                    className="inline-flex items-center gap-1 font-semibold"
                    style={{ color: 'var(--ce-good)' }}
                  >
                    <CheckCircle2 className="w-3 h-3" />
                    Compiles: {previewCompiled.metrics.instructionCount} insns (
                    {previewCompiled.metrics.instructionCount - compiled.metrics.instructionCount >= 0
                      ? `+${previewCompiled.metrics.instructionCount - compiled.metrics.instructionCount}`
                      : previewCompiled.metrics.instructionCount - compiled.metrics.instructionCount}
                    )
                  </span>
                )}
              </div>
              <pre
                className="ce-mono text-[11px] rounded border p-2 overflow-x-auto max-h-48"
                style={{
                  backgroundColor: 'var(--ce-surface)',
                  borderColor: 'var(--ce-border)',
                  color: 'var(--ce-ink)',
                }}
              >
                {suggestion.optimizedCode.trim()}
              </pre>
            </div>

            <button
              type="button"
              data-testid="ce-ai-apply-btn"
              onClick={handleApply}
              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-md text-xs font-bold border cursor-pointer"
              style={{
                backgroundColor: 'var(--ce-accent)',
                borderColor: 'var(--ce-accent)',
                color: '#0e1908',
              }}
            >
              <ArrowDownRight className="w-3.5 h-3.5" />
              <span>Load Optimized Snippet into Editor</span>
            </button>
          </div>
        )}
      </div>

      {/* Subtle AI Notice */}
      <div
        className="px-3.5 py-2 border-t text-[10px]"
        style={{
          borderColor: 'var(--ce-border)',
          color: 'var(--ce-ink-subtle)',
        }}
      >
        AI-generated assembly explanations and rewrites are verified locally by the deterministic
        in-browser compiler. Review behavior before production use.
      </div>
    </aside>
  );
}
