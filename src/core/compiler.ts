import { buildControlFlowGraph } from './cfg';
import { generateAssembly } from './codegen';
import { estimateInstructionCycles } from './isa-docs';
import { optimizeProgram } from './optimizer';
import { parseSource } from './parser';
import type {
  AsmLine,
  CompileMetrics,
  CompileResult,
  CompilerConfig,
  OptLevel,
  TargetArch,
} from './types';

export interface ArchDescriptor {
  readonly id: TargetArch;
  readonly label: string;
  readonly shortLabel: string;
  readonly compilerName: string;
  readonly isaFamily: 'x86-64' | 'ARM64' | 'WebAssembly';
}

export const TARGET_ARCHS: readonly ArchDescriptor[] = Object.freeze([
  {
    id: 'x86_64-intel',
    label: 'x86-64 GCC 14.2 (Intel)',
    shortLabel: 'x86-64 Intel',
    compilerName: 'x86-64 gcc 14.2',
    isaFamily: 'x86-64',
  },
  {
    id: 'x86_64-att',
    label: 'x86-64 GCC 14.2 (AT&T)',
    shortLabel: 'x86-64 AT&T',
    compilerName: 'x86-64 gcc 14.2',
    isaFamily: 'x86-64',
  },
  {
    id: 'arm64',
    label: 'ARM64 Clang 19.1 (AArch64)',
    shortLabel: 'ARM64 AArch64',
    compilerName: 'ARM64 clang 19.1',
    isaFamily: 'ARM64',
  },
  {
    id: 'wasm32',
    label: 'WebAssembly Clang 19.1 (WAT)',
    shortLabel: 'Wasm32 WAT',
    compilerName: 'wasm32 clang 19.1',
    isaFamily: 'WebAssembly',
  },
]);

export const OPT_LEVELS: readonly {
  readonly id: OptLevel;
  readonly flag: string;
  readonly label: string;
  readonly summary: string;
}[] = Object.freeze([
  {
    id: 'O0',
    flag: '-O0',
    label: '-O0 (Unoptimized)',
    summary: 'Full stack frame spills, zero folding, exact statement-by-statement emission',
  },
  {
    id: 'O2',
    flag: '-O2',
    label: '-O2 (Standard Opt)',
    summary: 'Register allocation, constant folding, strength reduction, DCE, TCO, cmov, Gauss O(1)',
  },
  {
    id: 'O3',
    flag: '-O3',
    label: '-O3 (Aggressive + SIMD)',
    summary: 'All -O2 passes plus hardware popcnt lowering, 4-wide SIMD vectorization, and loop unrolling',
  },
]);

export function getArchDescriptor(arch: TargetArch): ArchDescriptor {
  return TARGET_ARCHS.find((a) => a.id === arch) ?? TARGET_ARCHS[0]!;
}

export function buildCompilerFlags(arch: TargetArch, optLevel: OptLevel): string {
  const base = `-${optLevel} -Wall`;
  if (arch === 'x86_64-intel') return `${base} -masm=intel${optLevel === 'O3' ? ' -msse4.2 -mpopcnt' : ''}`;
  if (arch === 'x86_64-att') return `${base} -masm=att${optLevel === 'O3' ? ' -msse4.2 -mpopcnt' : ''}`;
  if (arch === 'arm64') return `${base} -march=armv8-a${optLevel === 'O3' ? '+simd' : ''}`;
  return `${base} --target=wasm32${optLevel === 'O3' ? ' -msimd128' : ''}`;
}

function isBranchInstruction(mnemonic: string | undefined, arch: TargetArch): boolean {
  if (!mnemonic) return false;
  const m = mnemonic.toLowerCase();
  if (arch === 'x86_64-intel' || arch === 'x86_64-att') {
    return m === 'jmp' || /^j(e|ne|z|nz|l|le|g|ge|a|ae|b|be|s|ns)$/.test(m);
  }
  if (arch === 'arm64') {
    return m === 'b' || m.startsWith('b.') || m === 'cbz' || m === 'cbnz';
  }
  return m === 'br' || m === 'br_if';
}

function isCallInstruction(mnemonic: string | undefined, arch: TargetArch): boolean {
  if (!mnemonic) return false;
  const m = mnemonic.toLowerCase();
  if (arch === 'arm64') return m === 'bl';
  return m === 'call';
}

export function compileSource(source: string, config: CompilerConfig): CompileResult {
  const desc = getArchDescriptor(config.arch);
  const flags = buildCompilerFlags(config.arch, config.optLevel);

  const parsed = parseSource(source);
  const hasErrors = parsed.diagnostics.some((d) => d.severity === 'error');

  if (parsed.program.functions.length === 0) {
    const emptyMetrics: CompileMetrics = {
      instructionCount: 0,
      totalLines: 0,
      stackBytes: 0,
      branchCount: 0,
      callCount: 0,
      basicBlockCount: 0,
      estimatedCycles: 0,
      codeBytes: 0,
    };
    return {
      ok: false,
      arch: config.arch,
      optLevel: config.optLevel,
      compilerLabel: desc.label,
      flags,
      lines: [],
      sourceLineToAsm: {},
      sourceLineColor: {},
      metrics: emptyMetrics,
      cfg: { blocks: [], edges: [], width: 420, height: 220 },
      remarks: [],
      diagnostics: parsed.diagnostics,
      functions: [],
      asmText: '',
    };
  }

  const optimized = optimizeProgram(parsed.program, config.optLevel);
  const codegen = generateAssembly(optimized.program, config.arch, config.optLevel);
  const cfg = buildControlFlowGraph(codegen.lines, config.arch);

  // Stamp blockId onto lines using CFG blocks
  const lineToBlock = new Map<number, string>();
  for (const blk of cfg.blocks) {
    for (const inst of blk.instructions) {
      lineToBlock.set(inst.index, blk.id);
    }
  }

  const lines: AsmLine[] = codegen.lines.map((line) => {
    const blockId = lineToBlock.get(line.index);
    return blockId ? { ...line, blockId } : line;
  });

  let instructionCount = 0;
  let branchCount = 0;
  let callCount = 0;
  let estimatedCycles = 0;
  let codeBytes = 0;

  for (const line of lines) {
    if (line.kind === 'instruction') {
      instructionCount += 1;
      if (isBranchInstruction(line.mnemonic, config.arch)) branchCount += 1;
      if (isCallInstruction(line.mnemonic, config.arch)) callCount += 1;
      estimatedCycles += estimateInstructionCycles(line.mnemonic, config.arch);
      codeBytes += line.bytes ?? 3;
    }
  }

  const metrics: CompileMetrics = {
    instructionCount,
    totalLines: lines.length,
    stackBytes: codegen.stackBytes,
    branchCount,
    callCount,
    basicBlockCount: cfg.blocks.length,
    estimatedCycles,
    codeBytes,
  };

  return {
    ok: !hasErrors,
    arch: config.arch,
    optLevel: config.optLevel,
    compilerLabel: desc.label,
    flags,
    lines,
    sourceLineToAsm: codegen.sourceLineToAsm,
    sourceLineColor: codegen.sourceLineColor,
    metrics,
    cfg,
    remarks: optimized.remarks,
    diagnostics: parsed.diagnostics,
    functions: optimized.program.functions.map((f) => f.name),
    asmText: lines.map((l) => l.text).join('\n'),
  };
}

export interface OptDiffSummary {
  readonly baseline: CompileResult;
  readonly optimized: CompileResult;
  readonly instructionDelta: number;
  readonly instructionPercent: number;
  readonly stackBytesDelta: number;
  readonly branchDelta: number;
  readonly cycleDelta: number;
}

export function computeOptDiff(
  source: string,
  arch: TargetArch,
  baselineOpt: OptLevel,
  compareOpt: OptLevel,
): OptDiffSummary {
  const baseline = compileSource(source, { arch, optLevel: baselineOpt });
  const optimized = compileSource(source, { arch, optLevel: compareOpt });
  const instructionDelta = optimized.metrics.instructionCount - baseline.metrics.instructionCount;
  const instructionPercent =
    baseline.metrics.instructionCount > 0
      ? Math.round((instructionDelta / baseline.metrics.instructionCount) * 100)
      : 0;
  return {
    baseline,
    optimized,
    instructionDelta,
    instructionPercent,
    stackBytesDelta: optimized.metrics.stackBytes - baseline.metrics.stackBytes,
    branchDelta: optimized.metrics.branchCount - baseline.metrics.branchCount,
    cycleDelta: optimized.metrics.estimatedCycles - baseline.metrics.estimatedCycles,
  };
}
