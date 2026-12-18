import { Network } from 'lucide-react';
import { useState } from 'react';
import type { CfgBlock, CfgEdge, CfgGraph } from '@/core/types';

interface CfgGraphPaneProps {
  readonly cfg: CfgGraph;
  readonly compilerLabel: string;
  readonly flags: string;
  readonly activeSourceLine: number | null;
  readonly onSelectSourceLine: (line: number | null) => void;
}

function edgeColor(kind: CfgEdge['kind']): string {
  switch (kind) {
    case 'branch-true':
      return '#22c55e';
    case 'branch-false':
      return '#ef4444';
    case 'back-edge':
      return '#f59e0b';
    case 'unconditional':
      return '#6366f1';
    case 'fallthrough':
      return '#3b82f6';
  }
}

function buildEdgePath(from: CfgBlock, to: CfgBlock, kind: CfgEdge['kind']): {
  readonly d: string;
  readonly labelX: number;
  readonly labelY: number;
} {
  if (kind === 'back-edge') {
    // Route loop back-edges cleanly along the right flank
    const startX = from.x + from.width;
    const startY = from.y + from.height - 18;
    const endX = to.x + to.width;
    const endY = to.y + 18;
    const bulgeX = Math.max(startX, endX) + 46;
    const d = `M ${startX} ${startY} C ${bulgeX} ${startY}, ${bulgeX} ${endY}, ${endX} ${endY}`;
    return { d, labelX: bulgeX - 4, labelY: (startY + endY) / 2 };
  }

  const startX = from.x + from.width / 2;
  const startY = from.y + from.height;
  const endX = to.x + to.width / 2;
  const endY = to.y;
  const midY = (startY + endY) / 2;
  const d = `M ${startX} ${startY} C ${startX} ${midY}, ${endX} ${midY}, ${endX} ${endY}`;
  return { d, labelX: (startX + endX) / 2 + 8, labelY: midY };
}

export function CfgGraphPane({
  cfg,
  compilerLabel,
  flags,
  activeSourceLine,
  onSelectSourceLine,
}: CfgGraphPaneProps) {
  const [selectedBlockId, setSelectedBlockId] = useState<string | null>(null);
  const blockById = new Map(cfg.blocks.map((b) => [b.id, b]));
  const selectedBlock = selectedBlockId ? blockById.get(selectedBlockId) ?? null : null;

  return (
    <section
      aria-label="Control-Flow Graph"
      className="flex flex-col h-full min-h-0"
      style={{ backgroundColor: 'var(--ce-surface)' }}
    >
      {/* Header + Legend */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 border-b text-xs"
        style={{
          backgroundColor: 'var(--ce-surface-alt)',
          borderColor: 'var(--ce-border)',
        }}
      >
        <div className="flex items-center gap-2 font-semibold">
          <Network className="w-3.5 h-3.5" style={{ color: 'var(--ce-accent)' }} />
          <span>Control-Flow Graph (CFG)</span>
          <span className="ce-mono text-[11px] font-normal" style={{ color: 'var(--ce-ink-muted)' }}>
            {cfg.blocks.length} basic blocks · {cfg.edges.length} edges · {compilerLabel} ({flags})
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-[11px]">
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-full inline-block" style={{ background: '#22c55e' }} />
            branch-true
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-full inline-block" style={{ background: '#ef4444' }} />
            branch-false
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-full inline-block" style={{ background: '#f59e0b' }} />
            loop back-edge
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-full inline-block" style={{ background: '#3b82f6' }} />
            fallthrough
          </span>
        </div>
      </div>

      {/* SVG Canvas */}
      <div className="flex-1 min-h-0 overflow-auto p-4 flex justify-center">
        {cfg.blocks.length === 0 ? (
          <div className="text-xs ce-mono p-8" style={{ color: 'var(--ce-ink-muted)' }}>
            No basic blocks extracted. Compile a valid function to inspect its CFG.
          </div>
        ) : (
          <svg
            width={cfg.width}
            height={cfg.height}
            viewBox={`0 0 ${cfg.width} ${cfg.height}`}
            role="img"
            aria-label="Basic-block control-flow graph"
            className="shrink-0"
          >
            <defs>
              {(['branch-true', 'branch-false', 'back-edge', 'unconditional', 'fallthrough'] as const).map(
                (kind) => (
                  <marker
                    key={kind}
                    id={`arrow-${kind}`}
                    viewBox="0 0 10 10"
                    refX="9"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 1 L 10 5 L 0 9 z" fill={edgeColor(kind)} />
                  </marker>
                ),
              )}
            </defs>

            {/* Directed CFG Edges */}
            {cfg.edges.map((edge) => {
              const from = blockById.get(edge.from);
              const to = blockById.get(edge.to);
              if (!from || !to) return null;
              const { d, labelX, labelY } = buildEdgePath(from, to, edge.kind);
              const color = edgeColor(edge.kind);
              return (
                <g key={edge.id}>
                  <path
                    d={d}
                    fill="none"
                    stroke={color}
                    strokeWidth={2}
                    strokeDasharray={edge.kind === 'back-edge' ? '5 4' : undefined}
                    markerEnd={`url(#arrow-${edge.kind})`}
                  />
                  {edge.label && (
                    <text
                      x={labelX}
                      y={labelY}
                      fill={color}
                      fontSize="10"
                      fontFamily="monospace"
                      fontWeight="700"
                    >
                      {edge.label}
                    </text>
                  )}
                </g>
              );
            })}

            {/* Basic Block Nodes */}
            {cfg.blocks.map((blk) => {
              const isSelected = selectedBlockId === blk.id;
              const matchesSource =
                activeSourceLine !== null && blk.sourceLines.includes(activeSourceLine);
              const stroke = isSelected || matchesSource
                ? 'var(--ce-highlight-outline)'
                : blk.isLoopHeader
                  ? '#f59e0b'
                  : blk.isEntry
                    ? '#67c52a'
                    : 'var(--ce-border-strong)';

              return (
                <g
                  key={blk.id}
                  transform={`translate(${blk.x}, ${blk.y})`}
                  className="cursor-pointer"
                  onClick={() => {
                    setSelectedBlockId(blk.id);
                    onSelectSourceLine(blk.sourceLines[0] ?? null);
                  }}
                >
                  <rect
                    width={blk.width}
                    height={blk.height}
                    rx={8}
                    fill="var(--ce-surface-alt)"
                    stroke={stroke}
                    strokeWidth={isSelected || matchesSource ? 2.5 : 1.5}
                  />
                  {/* Block Header */}
                  <rect
                    width={blk.width}
                    height={26}
                    rx={8}
                    fill="var(--ce-toolbar)"
                  />
                  <text
                    x={10}
                    y={17}
                    fill="var(--ce-syn-label)"
                    fontSize="11"
                    fontFamily="monospace"
                    fontWeight="700"
                  >
                    {blk.label.slice(0, 22)}
                  </text>
                  {(blk.isEntry || blk.isExit || blk.isLoopHeader) && (
                    <text
                      x={blk.width - 10}
                      y={17}
                      textAnchor="end"
                      fill={blk.isLoopHeader ? '#f59e0b' : blk.isEntry ? '#4aa117' : 'var(--ce-ink-muted)'}
                      fontSize="9"
                      fontFamily="monospace"
                      fontWeight="700"
                    >
                      {blk.isLoopHeader ? 'LOOP' : blk.isEntry ? 'ENTRY' : 'EXIT'}
                    </text>
                  )}

                  {/* Instructions preview inside block */}
                  {blk.instructions.slice(0, 8).map((inst, idx) => (
                    <text
                      key={inst.index}
                      x={10}
                      y={42 + idx * 18}
                      fill="var(--ce-ink)"
                      fontSize="11"
                      fontFamily="monospace"
                    >
                      {`${inst.mnemonic ?? ''} ${inst.operands ?? ''}`.trim().slice(0, 31)}
                    </text>
                  ))}
                  {blk.instructions.length > 8 && (
                    <text
                      x={10}
                      y={42 + 8 * 18}
                      fill="var(--ce-ink-subtle)"
                      fontSize="10"
                      fontFamily="monospace"
                    >
                      … +{blk.instructions.length - 8} more instructions
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
        )}
      </div>

      {/* Selected Block Inspector Footer */}
      {selectedBlock && (
        <div
          className="px-3 py-2 border-t text-xs flex flex-wrap items-center justify-between gap-2"
          style={{
            backgroundColor: 'var(--ce-surface-alt)',
            borderColor: 'var(--ce-border)',
          }}
        >
          <div className="ce-mono">
            <strong style={{ color: 'var(--ce-syn-label)' }}>{selectedBlock.label}</strong> ·{' '}
            {selectedBlock.instructions.length} instructions · source lines:{' '}
            {selectedBlock.sourceLines.length > 0
              ? selectedBlock.sourceLines.map((l) => `L${l}`).join(', ')
              : 'prologue/epilogue'}
          </div>
          <button
            type="button"
            onClick={() => setSelectedBlockId(null)}
            className="text-[11px] underline cursor-pointer"
            style={{ color: 'var(--ce-ink-muted)' }}
          >
            Clear selection
          </button>
        </div>
      )}
    </section>
  );
}
