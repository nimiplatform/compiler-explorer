import { ArrowRight, GitCompareArrows, TrendingDown } from 'lucide-react';
import { useMemo } from 'react';
import { computeOptDiff, OPT_LEVELS } from '@/core/compiler';
import type { OptLevel, TargetArch } from '@/core/types';

interface OptDiffPaneProps {
  readonly source: string;
  readonly arch: TargetArch;
  readonly baselineOpt: OptLevel;
  readonly compareOpt: OptLevel;
  readonly onChangeBaseline: (opt: OptLevel) => void;
  readonly onChangeCompare: (opt: OptLevel) => void;
}

function formatDelta(delta: number, unit = ''): string {
  if (delta === 0) return `0${unit}`;
  return delta > 0 ? `+${delta}${unit}` : `${delta}${unit}`;
}

export function OptDiffPane({
  source,
  arch,
  baselineOpt,
  compareOpt,
  onChangeBaseline,
  onChangeCompare,
}: OptDiffPaneProps) {
  const diff = useMemo(
    () => computeOptDiff(source, arch, baselineOpt, compareOpt),
    [source, arch, baselineOpt, compareOpt],
  );

  const cards = [
    {
      label: 'Instructions',
      before: diff.baseline.metrics.instructionCount,
      after: diff.optimized.metrics.instructionCount,
      delta: `${formatDelta(diff.instructionDelta)} (${formatDelta(diff.instructionPercent, '%')})`,
      improved: diff.instructionDelta <= 0,
    },
    {
      label: 'Stack Frame',
      before: `${diff.baseline.metrics.stackBytes}B`,
      after: `${diff.optimized.metrics.stackBytes}B`,
      delta: formatDelta(diff.stackBytesDelta, 'B'),
      improved: diff.stackBytesDelta <= 0,
    },
    {
      label: 'Branches',
      before: diff.baseline.metrics.branchCount,
      after: diff.optimized.metrics.branchCount,
      delta: formatDelta(diff.branchDelta),
      improved: diff.branchDelta <= 0,
    },
    {
      label: 'Static Cycles',
      before: `~${diff.baseline.metrics.estimatedCycles}`,
      after: `~${diff.optimized.metrics.estimatedCycles}`,
      delta: formatDelta(diff.cycleDelta, ' cyc'),
      improved: diff.cycleDelta <= 0,
    },
  ];

  return (
    <section
      aria-label="Optimization Diff Comparison"
      className="flex flex-col h-full min-h-0"
      style={{ backgroundColor: 'var(--ce-surface)' }}
    >
      {/* Controls & Metric Delta Cards */}
      <div
        className="p-3 border-b space-y-3"
        style={{
          backgroundColor: 'var(--ce-surface-alt)',
          borderColor: 'var(--ce-border)',
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold">
            <GitCompareArrows className="w-4 h-4" style={{ color: 'var(--ce-accent)' }} />
            <span>Optimization Pass Comparison</span>
            <span className="ce-mono text-[11px]" style={{ color: 'var(--ce-ink-muted)' }}>
              ({diff.baseline.compilerLabel})
            </span>
          </div>

          <div className="flex items-center gap-2 text-xs">
            <select
              aria-label="Baseline optimization level"
              value={baselineOpt}
              onChange={(e) => onChangeBaseline(e.target.value as OptLevel)}
              className="ce-mono px-2 py-1 rounded border cursor-pointer"
              style={{
                backgroundColor: 'var(--ce-surface)',
                borderColor: 'var(--ce-border-strong)',
                color: 'var(--ce-ink)',
              }}
            >
              {OPT_LEVELS.map((o) => (
                <option key={o.id} value={o.id}>
                  Baseline: {o.flag}
                </option>
              ))}
            </select>
            <ArrowRight className="w-3.5 h-3.5" style={{ color: 'var(--ce-ink-muted)' }} />
            <select
              aria-label="Comparison optimization level"
              value={compareOpt}
              onChange={(e) => onChangeCompare(e.target.value as OptLevel)}
              className="ce-mono px-2 py-1 rounded border cursor-pointer"
              style={{
                backgroundColor: 'var(--ce-surface)',
                borderColor: 'var(--ce-border-strong)',
                color: 'var(--ce-ink)',
              }}
            >
              {OPT_LEVELS.map((o) => (
                <option key={o.id} value={o.id}>
                  Compare: {o.flag}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
          {cards.map((c) => (
            <div
              key={c.label}
              className="rounded-md border px-3 py-2 flex flex-col gap-0.5"
              style={{
                backgroundColor: 'var(--ce-surface)',
                borderColor: 'var(--ce-border)',
              }}
            >
              <span className="text-[11px] uppercase tracking-wider font-semibold" style={{ color: 'var(--ce-ink-muted)' }}>
                {c.label}
              </span>
              <div className="flex items-baseline justify-between gap-2 ce-mono">
                <span className="text-xs">
                  {c.before} → <strong>{c.after}</strong>
                </span>
                <span
                  className="text-[11px] font-bold px-1.5 py-0.5 rounded inline-flex items-center gap-0.5"
                  style={{
                    backgroundColor: c.improved ? 'var(--ce-good-soft)' : 'var(--ce-warn-soft)',
                    color: c.improved ? 'var(--ce-good)' : 'var(--ce-warn)',
                  }}
                >
                  {c.improved && <TrendingDown className="w-3 h-3" />}
                  {c.delta}
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Side-by-Side Diff Columns */}
      <div className="flex-1 min-h-0 grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x overflow-hidden" style={{ borderColor: 'var(--ce-border)' }}>
        {[
          { title: `Baseline (-${baselineOpt})`, res: diff.baseline },
          { title: `Compared (-${compareOpt})`, res: diff.optimized },
        ].map(({ title, res }) => (
          <div key={title} className="flex flex-col min-h-0 overflow-hidden">
            <div
              className="px-3 py-1.5 border-b text-xs font-semibold flex items-center justify-between ce-mono"
              style={{
                backgroundColor: 'var(--ce-toolbar)',
                borderColor: 'var(--ce-border)',
              }}
            >
              <span>{title}</span>
              <span style={{ color: 'var(--ce-ink-muted)' }}>
                {res.metrics.instructionCount} insns · {res.metrics.stackBytes}B stack ·{' '}
                {res.metrics.branchCount} br
              </span>
            </div>
            <div className="flex-1 overflow-auto py-1.5">
              {res.lines.map((line) => (
                <div
                  key={line.index}
                  className={`flex items-center ce-mono text-[12px] leading-[20px] px-2 whitespace-pre ${
                    line.colorIndex !== null ? `ce-rb-${line.colorIndex}` : ''
                  }`}
                >
                  <span
                    className="w-8 shrink-0 text-right pr-2 text-[10px] select-none"
                    style={{ color: 'var(--ce-ink-subtle)' }}
                  >
                    {line.sourceLine ?? ''}
                  </span>
                  <span
                    style={{
                      color:
                        line.kind === 'label'
                          ? 'var(--ce-syn-label)'
                          : line.kind === 'comment'
                            ? 'var(--ce-syn-comment)'
                            : 'var(--ce-ink)',
                      fontWeight: line.kind === 'label' ? 700 : 400,
                    }}
                  >
                    {line.text || ' '}
                  </span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
