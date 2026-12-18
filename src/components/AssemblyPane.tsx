import { Cpu, Info, Layers, Zap } from 'lucide-react';
import { useState } from 'react';
import { lookupInstructionDoc, type InstructionDoc } from '@/core/isa-docs';
import type { AsmLine, CompileResult, TargetArch } from '@/core/types';

interface AssemblyPaneProps {
  readonly result: CompileResult;
  readonly activeSourceLine: number | null;
  readonly onHoverSourceLine: (line: number | null) => void;
  readonly onClickSourceLine: (line: number) => void;
}

function renderOperands(operands: string, arch: TargetArch) {
  const parts = operands.split(
    /(%[a-z0-9]+|\b(?:rax|rbx|rcx|rdx|rsi|rdi|rbp|rsp|eax|ebx|ecx|edx|esi|edi|ebp|esp|al|cl|r[89]d?|r1[0-5]d?|xmm[0-7]|w[0-9]{1,2}|wzr|x[0-9]{1,2}|sp|v[0-9]+\.[0-9a-z]+|s[0-9]+|b[0-9]+)\b|\$-?\d+|#-?\d+|\b-?\d+\b|\.[A-Za-z0-9_]+|\$[A-Za-z0-9_]+)/g,
  );
  return parts.map((part, i) => {
    if (!part) return null;
    if (
      part.startsWith('%') ||
      (arch !== 'wasm32' &&
        /^(?:rax|rbx|rcx|rdx|rsi|rdi|rbp|rsp|eax|ebx|ecx|edx|esi|edi|ebp|esp|al|cl|r[89]d?|r1[0-5]d?|xmm[0-7]|w[0-9]{1,2}|wzr|x[0-9]{1,2}|sp|v[0-9]+\.[0-9a-z]+|s[0-9]+|b[0-9]+)$/.test(
          part,
        ))
    ) {
      return (
        <span key={i} style={{ color: 'var(--ce-syn-reg)', fontWeight: 500 }}>
          {part}
        </span>
      );
    }
    if (part.startsWith('$') && arch === 'wasm32') {
      return (
        <span key={i} style={{ color: 'var(--ce-syn-reg)' }}>
          {part}
        </span>
      );
    }
    if (/^(?:\$|#)?-?\d+$/.test(part)) {
      return (
        <span key={i} style={{ color: 'var(--ce-syn-num)' }}>
          {part}
        </span>
      );
    }
    if (part.startsWith('.L')) {
      return (
        <span key={i} style={{ color: 'var(--ce-syn-label)', fontWeight: 600 }}>
          {part}
        </span>
      );
    }
    return <span key={i}>{part}</span>;
  });
}

export function AssemblyPane({
  result,
  activeSourceLine,
  onHoverSourceLine,
  onClickSourceLine,
}: AssemblyPaneProps) {
  const [inspectedDoc, setInspectedDoc] = useState<InstructionDoc | null>(null);
  const [pinnedDoc, setPinnedDoc] = useState<InstructionDoc | null>(null);

  const visibleDoc = pinnedDoc ?? inspectedDoc;

  const handleInspectMnemonic = (line: AsmLine, pin = false) => {
    const doc = lookupInstructionDoc(line.mnemonic, result.arch);
    if (!doc) return;
    if (pin) {
      setPinnedDoc((prev) => (prev?.mnemonic === doc.mnemonic ? null : doc));
    } else {
      setInspectedDoc(doc);
    }
  };

  return (
    <section
      data-testid="ce-asm-pane"
      aria-label="Emitted Assembly Output"
      className="flex flex-col h-full min-h-0 min-w-0 relative"
      style={{ backgroundColor: 'var(--ce-surface)' }}
    >
      {/* Compiler & Metrics Header */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 border-b text-xs"
        style={{
          backgroundColor: 'var(--ce-surface-alt)',
          borderColor: 'var(--ce-border)',
        }}
      >
        <div className="flex items-center gap-2 min-w-0">
          <Cpu className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--ce-accent)' }} />
          <span className="font-semibold truncate">{result.compilerLabel}</span>
          <code
            className="ce-mono text-[11px] px-1.5 py-0.5 rounded truncate hidden sm:inline"
            style={{
              backgroundColor: 'var(--ce-toolbar)',
              color: 'var(--ce-ink-muted)',
            }}
          >
            {result.flags}
          </code>
        </div>

        <div className="flex flex-wrap items-center gap-2 ce-mono text-[11px]">
          <span
            className="px-1.5 py-0.5 rounded font-semibold"
            style={{ backgroundColor: 'var(--ce-toolbar)', color: 'var(--ce-ink)' }}
            title="Emitted machine instructions"
          >
            {result.metrics.instructionCount} insns
          </span>
          <span
            className="px-1.5 py-0.5 rounded"
            style={{
              backgroundColor:
                result.metrics.stackBytes === 0 ? 'var(--ce-good-soft)' : 'var(--ce-warn-soft)',
              color: result.metrics.stackBytes === 0 ? 'var(--ce-good)' : 'var(--ce-warn)',
            }}
            title="Allocated stack frame bytes"
          >
            {result.metrics.stackBytes}B stack
          </span>
          <span
            className="px-1.5 py-0.5 rounded"
            style={{ backgroundColor: 'var(--ce-toolbar)', color: 'var(--ce-ink-muted)' }}
            title="Branches / jumps"
          >
            {result.metrics.branchCount} br
          </span>
          <span
            className="px-1.5 py-0.5 rounded hidden md:inline"
            style={{ backgroundColor: 'var(--ce-toolbar)', color: 'var(--ce-ink-muted)' }}
            title="Estimated static latency cycles"
          >
            ~{result.metrics.estimatedCycles} cyc
          </span>
        </div>
      </div>

      {/* Optimization Remarks Strip */}
      {result.remarks.length > 0 && (
        <div
          className="flex items-center gap-1.5 px-3 py-1 border-b overflow-x-auto text-[11px]"
          style={{
            backgroundColor: 'var(--ce-accent-soft)',
            borderColor: 'var(--ce-border)',
          }}
        >
          <Zap className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--ce-accent)' }} />
          <span className="font-semibold shrink-0" style={{ color: 'var(--ce-accent)' }}>
            Opt passes:
          </span>
          {result.remarks.slice(0, 6).map((r, i) => (
            <button
              key={i}
              type="button"
              onMouseEnter={() => onHoverSourceLine(r.line)}
              onMouseLeave={() => onHoverSourceLine(null)}
              onClick={() => onClickSourceLine(r.line)}
              title={r.summary}
              className="px-1.5 py-0.5 rounded ce-mono text-[10px] font-semibold shrink-0 cursor-pointer border"
              style={{
                backgroundColor: 'var(--ce-surface)',
                borderColor: 'var(--ce-accent)',
                color: 'var(--ce-syn-tag-ink)',
              }}
            >
              {r.pass} (L{r.line})
            </button>
          ))}
        </div>
      )}

      {/* Assembly Listing */}
      <div className="flex-1 min-h-0 overflow-auto py-2">
        {result.lines.length === 0 ? (
          <div
            className="p-6 text-center text-xs ce-mono"
            style={{ color: 'var(--ce-ink-muted)' }}
          >
            No assembly output. Fix syntax errors in the source pane to compile.
          </div>
        ) : (
          <div className="min-w-max">
            {result.lines.map((line) => {
              const isHighlighted =
                activeSourceLine !== null && line.sourceLine === activeSourceLine;
              const rbClass =
                line.colorIndex !== null ? `ce-rb-${line.colorIndex}` : '';
              const doc = line.mnemonic
                ? lookupInstructionDoc(line.mnemonic, result.arch)
                : null;

              return (
                <div
                  key={line.index}
                  data-source-line={line.sourceLine ?? undefined}
                  onMouseEnter={() => {
                    if (line.sourceLine !== null) onHoverSourceLine(line.sourceLine);
                  }}
                  onMouseLeave={() => {
                    onHoverSourceLine(null);
                    setInspectedDoc(null);
                  }}
                  onClick={() => {
                    if (line.sourceLine !== null) onClickSourceLine(line.sourceLine);
                  }}
                  className={`flex items-center ce-mono text-[13px] leading-[22px] min-h-[22px] px-2 transition-colors ${rbClass} ${
                    isHighlighted ? 'ce-rb-active' : ''
                  }`}
                >
                  {/* Origin Source Line Badge */}
                  <span
                    className="w-10 shrink-0 text-right pr-2.5 text-[11px] select-none"
                    style={{ color: 'var(--ce-ink-subtle)' }}
                    title={line.sourceLine ? `Source line ${line.sourceLine}` : undefined}
                  >
                    {line.sourceLine ?? ''}
                  </span>

                  {/* Line Content */}
                  {line.kind === 'blank' ? (
                    <span>&nbsp;</span>
                  ) : line.kind === 'comment' ? (
                    <span style={{ color: 'var(--ce-syn-comment)', fontStyle: 'italic' }}>
                      {line.text}
                    </span>
                  ) : line.kind === 'directive' ? (
                    <span style={{ color: 'var(--ce-syn-dir)' }}>{line.text}</span>
                  ) : line.kind === 'label' ? (
                    <span style={{ color: 'var(--ce-syn-label)', fontWeight: 700 }}>
                      {line.text}
                    </span>
                  ) : (
                    <div className="flex items-center gap-2 whitespace-pre">
                      <span className="inline-block w-4 shrink-0" />
                      <button
                        type="button"
                        onMouseEnter={() => handleInspectMnemonic(line, false)}
                        onFocus={() => handleInspectMnemonic(line, false)}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (line.sourceLine !== null) onClickSourceLine(line.sourceLine);
                          handleInspectMnemonic(line, true);
                        }}
                        className="font-bold text-left cursor-help underline-offset-2 hover:underline"
                        style={{
                          color: 'var(--ce-syn-mnem)',
                          minWidth: result.arch === 'wasm32' ? '92px' : '58px',
                        }}
                        title={doc ? `${doc.mnemonic}: ${doc.summary}` : line.mnemonic}
                      >
                        {line.mnemonic}
                      </button>

                      {line.operands && (
                        <span>{renderOperands(line.operands, result.arch)}</span>
                      )}

                      {line.optTag && (
                        <span
                          className="text-[10px] font-semibold px-1.5 py-0 rounded"
                          style={{
                            backgroundColor: 'var(--ce-syn-tag-bg)',
                            color: 'var(--ce-syn-tag-ink)',
                          }}
                        >
                          {line.optTag}
                        </span>
                      )}

                      {line.comment && (
                        <span
                          className="text-[12px] pl-2"
                          style={{ color: 'var(--ce-syn-comment)', fontStyle: 'italic' }}
                        >
                          {line.comment}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Instruction Micro-Op & Cycle Static Analysis Footer Card */}
      <div
        className="border-t px-3 py-2 text-xs min-h-[76px]"
        style={{
          backgroundColor: 'var(--ce-surface-alt)',
          borderColor: 'var(--ce-border)',
        }}
      >
        {visibleDoc ? (
          <div className="space-y-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span
                  className="ce-mono font-bold text-sm"
                  style={{ color: 'var(--ce-syn-mnem)' }}
                >
                  {visibleDoc.mnemonic}
                </span>
                <span
                  className="text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded"
                  style={{
                    backgroundColor: 'var(--ce-accent-soft)',
                    color: 'var(--ce-accent)',
                  }}
                >
                  {visibleDoc.isa} · {visibleDoc.category}
                </span>
                {pinnedDoc && (
                  <button
                    type="button"
                    onClick={() => setPinnedDoc(null)}
                    className="text-[10px] underline cursor-pointer"
                    style={{ color: 'var(--ce-ink-muted)' }}
                  >
                    unpin
                  </button>
                )}
              </div>
              <div className="flex items-center gap-3 ce-mono text-[11px]">
                <span>
                  <strong style={{ color: 'var(--ce-ink-muted)' }}>Lat:</strong>{' '}
                  {visibleDoc.latency}
                </span>
                <span>
                  <strong style={{ color: 'var(--ce-ink-muted)' }}>TP:</strong>{' '}
                  {visibleDoc.throughput}
                </span>
                <span>
                  <strong style={{ color: 'var(--ce-ink-muted)' }}>µops:</strong>{' '}
                  {visibleDoc.uops}
                </span>
              </div>
            </div>
            <p className="text-[11px] leading-snug" style={{ color: 'var(--ce-ink)' }}>
              {visibleDoc.summary}
            </p>
            <p className="text-[11px] ce-mono" style={{ color: 'var(--ce-ink-muted)' }}>
              Effect: {visibleDoc.registerEffect}
            </p>
          </div>
        ) : (
          <div
            className="flex items-center justify-between h-full text-[11px]"
            style={{ color: 'var(--ce-ink-muted)' }}
          >
            <div className="flex items-center gap-2">
              <Info className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--ce-accent)' }} />
              <span>
                Hover or click any instruction mnemonic (e.g. <code>lea</code>, <code>imul</code>,{' '}
                <code>cmovl</code>, <code>madd</code>, <code>i32.mul</code>) for latency,
                throughput, µops, and register effects.
              </span>
            </div>
            <div className="hidden md:flex items-center gap-2 ce-mono shrink-0">
              <Layers className="w-3.5 h-3.5" />
              <span>
                {result.metrics.basicBlockCount} BBs · ~{result.metrics.codeBytes}B code
              </span>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
