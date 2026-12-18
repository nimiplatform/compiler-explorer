import type { AsmLine, CfgBlock, CfgEdge, CfgGraph, TargetArch } from './types';

function isCondBranch(mnemonic: string | undefined, arch: TargetArch): boolean {
  if (!mnemonic) return false;
  const m = mnemonic.toLowerCase();
  if (arch === 'x86_64-intel' || arch === 'x86_64-att') {
    return /^j(e|ne|z|nz|l|le|g|ge|a|ae|b|be|s|ns)$/.test(m);
  }
  if (arch === 'arm64') {
    return m.startsWith('b.') || m === 'cbz' || m === 'cbnz';
  }
  return m === 'br_if';
}

function isUncondJump(mnemonic: string | undefined, arch: TargetArch): boolean {
  if (!mnemonic) return false;
  const m = mnemonic.toLowerCase();
  if (arch === 'x86_64-intel' || arch === 'x86_64-att') return m === 'jmp';
  if (arch === 'arm64') return m === 'b';
  return m === 'br';
}

function isReturnInst(mnemonic: string | undefined): boolean {
  if (!mnemonic) return false;
  const m = mnemonic.toLowerCase();
  return m === 'ret' || m === 'return';
}

function extractBranchTarget(line: AsmLine, arch: TargetArch): string | null {
  const ops = line.operands?.trim();
  if (!ops) return null;
  if (arch === 'arm64' && (line.mnemonic === 'cbz' || line.mnemonic === 'cbnz')) {
    const parts = ops.split(',');
    return parts[parts.length - 1]?.trim() ?? null;
  }
  return ops.split(/\s+/)[0]?.trim() ?? null;
}

function extractLabelName(line: AsmLine, arch: TargetArch): string {
  const raw = line.text.trim();
  if (arch === 'wasm32') {
    const funcMatch = raw.match(/\(func\s+(\$[A-Za-z0-9_]+)/);
    if (funcMatch) return funcMatch[1]!;
    const loopMatch = raw.match(/\((?:loop|block)\s+(\$[A-Za-z0-9_]+)/);
    if (loopMatch) return loopMatch[1]!;
    return raw.replace(/[()]/g, '').trim() || 'bb';
  }
  return raw.endsWith(':') ? raw.slice(0, -1) : raw;
}

interface DraftBlock {
  readonly id: string;
  readonly label: string;
  readonly functionName: string;
  readonly instructions: AsmLine[];
  readonly isEntry: boolean;
  isExit: boolean;
  isLoopHeader: boolean;
}

export function buildControlFlowGraph(
  lines: readonly AsmLine[],
  arch: TargetArch,
): CfgGraph {
  const blocks: DraftBlock[] = [];
  const labelToBlockId = new Map<string, string>();

  let currentFn = 'main';
  let current: DraftBlock | null = null;
  let seq = 0;

  const startBlock = (label: string, isEntry: boolean): DraftBlock => {
    seq += 1;
    const id = `bb_${seq}`;
    const blk: DraftBlock = {
      id,
      label,
      functionName: currentFn,
      instructions: [],
      isEntry,
      isExit: false,
      isLoopHeader: false,
    };
    blocks.push(blk);
    labelToBlockId.set(label, id);
    return blk;
  };

  for (const line of lines) {
    if (line.kind === 'label') {
      const name = extractLabelName(line, arch);
      const isFnEntry =
        arch === 'wasm32'
          ? line.text.includes('(func ')
          : !name.startsWith('.');
      if (isFnEntry) {
        currentFn = name.replace(/^\$/, '');
      }
      // If current block has no instructions yet and isn't entry, reuse or start fresh
      if (current && current.instructions.length === 0 && !current.isEntry && !isFnEntry) {
        labelToBlockId.set(name, current.id);
      } else {
        current = startBlock(name, isFnEntry);
      }
      continue;
    }

    if (line.kind === 'instruction') {
      if (!current) {
        current = startBlock(`${currentFn}_entry`, true);
      }
      current.instructions.push(line);

      if (
        isCondBranch(line.mnemonic, arch) ||
        isUncondJump(line.mnemonic, arch) ||
        isReturnInst(line.mnemonic)
      ) {
        if (isReturnInst(line.mnemonic)) {
          current.isExit = true;
        }
        // Close block after terminator so subsequent instructions form a new block
        current = null;
      }
    }
  }

  // Remove trailing empty blocks that have no instructions and aren't targets
  const nonEmptyBlocks = blocks.filter((b) => b.instructions.length > 0);
  if (nonEmptyBlocks.length === 0) {
    return { blocks: [], edges: [], width: 420, height: 220 };
  }

  // Re-map any empty-block label aliases to the immediately following non-empty block
  const idIndex = new Map<string, number>();
  nonEmptyBlocks.forEach((b, idx) => idIndex.set(b.id, idx));

  const resolvedLabelToBlock = new Map<string, string>();
  for (let i = 0; i < blocks.length; i += 1) {
    const b = blocks[i]!;
    let targetId: string | null = idIndex.has(b.id) ? b.id : null;
    if (!targetId) {
      for (let j = i + 1; j < blocks.length; j += 1) {
        if (idIndex.has(blocks[j]!.id)) {
          targetId = blocks[j]!.id;
          break;
        }
      }
    }
    if (targetId) {
      for (const [lbl, mappedId] of labelToBlockId.entries()) {
        if (mappedId === b.id) resolvedLabelToBlock.set(lbl, targetId);
      }
      resolvedLabelToBlock.set(b.label, targetId);
    }
  }

  // Build edges
  const edges: CfgEdge[] = [];
  let edgeSeq = 0;

  for (let i = 0; i < nonEmptyBlocks.length; i += 1) {
    const blk = nonEmptyBlocks[i]!;
    const last = blk.instructions[blk.instructions.length - 1];
    const nextBlk = nonEmptyBlocks[i + 1];
    const sameFnNext = nextBlk && nextBlk.functionName === blk.functionName ? nextBlk : null;

    if (!last || isReturnInst(last.mnemonic)) {
      blk.isExit = true;
      continue;
    }

    if (isCondBranch(last.mnemonic, arch)) {
      const targetLbl = extractBranchTarget(last, arch);
      const targetId = targetLbl ? resolvedLabelToBlock.get(targetLbl) : undefined;
      if (targetId) {
        const targetIdx = idIndex.get(targetId) ?? i;
        const isBack = targetIdx <= i;
        if (isBack) nonEmptyBlocks[targetIdx]!.isLoopHeader = true;
        edgeSeq += 1;
        edges.push({
          id: `e_${edgeSeq}`,
          from: blk.id,
          to: targetId,
          kind: isBack ? 'back-edge' : 'branch-true',
          label: last.mnemonic,
        });
      }
      if (sameFnNext) {
        edgeSeq += 1;
        edges.push({
          id: `e_${edgeSeq}`,
          from: blk.id,
          to: sameFnNext.id,
          kind: 'branch-false',
          label: 'fallthrough',
        });
      }
    } else if (isUncondJump(last.mnemonic, arch)) {
      const targetLbl = extractBranchTarget(last, arch);
      const targetId = targetLbl ? resolvedLabelToBlock.get(targetLbl) : undefined;
      if (targetId) {
        const targetIdx = idIndex.get(targetId) ?? i;
        const isBack = targetIdx <= i;
        if (isBack) nonEmptyBlocks[targetIdx]!.isLoopHeader = true;
        edgeSeq += 1;
        edges.push({
          id: `e_${edgeSeq}`,
          from: blk.id,
          to: targetId,
          kind: isBack ? 'back-edge' : 'unconditional',
          label: isBack ? 'loop' : last.mnemonic,
        });
      }
    } else if (sameFnNext) {
      edgeSeq += 1;
      edges.push({
        id: `e_${edgeSeq}`,
        from: blk.id,
        to: sameFnNext.id,
        kind: 'fallthrough',
      });
    } else {
      blk.isExit = true;
    }
  }

  // Deterministic BFS layering for clean top-down SVG layout
  const layerOf = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const e of edges) {
    if (e.kind === 'back-edge') continue;
    const list = adj.get(e.from) ?? [];
    list.push(e.to);
    adj.set(e.from, list);
  }

  for (let i = 0; i < nonEmptyBlocks.length; i += 1) {
    const b = nonEmptyBlocks[i]!;
    if (b.isEntry || !layerOf.has(b.id)) {
      const startLayer = layerOf.get(b.id) ?? (b.isEntry ? 0 : Math.max(0, i));
      layerOf.set(b.id, startLayer);
      const queue: string[] = [b.id];
      while (queue.length > 0) {
        const curr = queue.shift()!;
        const currLayer = layerOf.get(curr) ?? 0;
        for (const nxt of adj.get(curr) ?? []) {
          const prev = layerOf.get(nxt);
          if (prev === undefined || prev < currLayer + 1) {
            layerOf.set(nxt, Math.min(currLayer + 1, nonEmptyBlocks.length + 2));
            queue.push(nxt);
          }
        }
      }
    }
  }

  // Group blocks by layer
  const layers = new Map<number, DraftBlock[]>();
  for (const b of nonEmptyBlocks) {
    const lyr = layerOf.get(b.id) ?? 0;
    const arr = layers.get(lyr) ?? [];
    arr.push(b);
    layers.set(lyr, arr);
  }

  const sortedLayerNums = [...layers.keys()].sort((a, b) => a - b);
  const blockW = 248;
  const hGap = 44;
  const vGap = 48;
  const padX = 48;
  const padY = 28;

  const maxCols = Math.max(1, ...sortedLayerNums.map((l) => layers.get(l)!.length));
  const totalWidth = Math.max(520, padX * 2 + maxCols * blockW + (maxCols - 1) * hGap + 36);

  const placedBlocks: CfgBlock[] = [];
  let cursorY = padY;

  for (const lyr of sortedLayerNums) {
    const row = layers.get(lyr)!;
    const rowW = row.length * blockW + (row.length - 1) * hGap;
    const startX = Math.max(padX, Math.round((totalWidth - rowW) / 2));
    let maxRowH = 0;

    row.forEach((b, colIdx) => {
      const shownInsts = Math.min(b.instructions.length, 8);
      const hasOverflow = b.instructions.length > 8 ? 1 : 0;
      const height = 34 + (shownInsts + hasOverflow) * 18 + 12;
      if (height > maxRowH) maxRowH = height;

      const srcLines = Array.from(
        new Set(
          b.instructions
            .map((inst) => inst.sourceLine)
            .filter((n): n is number => n !== null),
        ),
      );

      placedBlocks.push({
        id: b.id,
        label: b.label,
        functionName: b.functionName,
        instructions: b.instructions,
        sourceLines: srcLines,
        isEntry: b.isEntry,
        isExit: b.isExit,
        isLoopHeader: b.isLoopHeader,
        x: startX + colIdx * (blockW + hGap),
        y: cursorY,
        width: blockW,
        height,
        layer: lyr,
      });
    });

    cursorY += maxRowH + vGap;
  }

  return {
    blocks: placedBlocks,
    edges,
    width: totalWidth,
    height: Math.max(240, cursorY + padY),
  };
}
