import { describe, expect, it } from 'vitest';
import { compileSource, computeOptDiff } from '@/core/compiler';
import { lookupInstructionDoc } from '@/core/isa-docs';
import { tokenize } from '@/core/lexer';
import { parseSource } from '@/core/parser';
import { BUILTIN_SNIPPETS, createInitialWorkspace } from '@/core/presets';
import {
  parseCeJsonImport,
  serializeAssemblyFile,
  serializeCeJson,
} from '@/core/storage';
import type { OptLevel, TargetArch } from '@/core/types';

describe('Lexer & Parser', () => {
  it('tokenizes C/C++/Rust constructs with exact 1-based line numbers', () => {
    const src = `// comment\nint foo(int x) {\n  return (x << 2) + 0x10;\n}`;
    const tokens = tokenize(src);
    const fooTok = tokens.find((t) => t.value === 'foo');
    const hexTok = tokens.find((t) => t.value === '16');
    expect(fooTok?.line).toBe(2);
    expect(hexTok?.line).toBe(3);
  });

  it('parses C and Rust-style functions with implicit trailing return', () => {
    const rustSrc = `pub fn scale_add(a: i32, b: i32) -> i32 {\n  let mut tmp = a * 8;\n  tmp + b\n}`;
    const parsed = parseSource(rustSrc);
    expect(parsed.diagnostics).toHaveLength(0);
    expect(parsed.program.functions).toHaveLength(1);
    expect(parsed.program.functions[0]!.name).toBe('scale_add');
    expect(parsed.program.functions[0]!.body[1]?.kind).toBe('return');
  });

  it('reports line-mapped diagnostics on invalid top-level input', () => {
    const res = compileSource('12345 ???', { arch: 'x86_64-intel', optLevel: 'O2' });
    expect(res.ok).toBe(false);
    expect(res.diagnostics.length).toBeGreaterThan(0);
    expect(res.diagnostics[0]!.line).toBe(1);
  });
});

describe('Multi-ISA Codegen & Optimization Passes', () => {
  it('applies constant folding, strength reduction, and DCE from -O0 to -O2 with lower instruction count', () => {
    const src = `int compute(int x) {
    int unused = 999;
    int k = 3 + 4 * 5;
    if (0) {
        return 42;
    }
    return x * 8 + k;
    int dead = x + 1;
}`;
    const o0 = compileSource(src, { arch: 'x86_64-intel', optLevel: 'O0' });
    const o2 = compileSource(src, { arch: 'x86_64-intel', optLevel: 'O2' });

    expect(o0.ok).toBe(true);
    expect(o2.ok).toBe(true);
    expect(o2.metrics.instructionCount).toBeLessThan(o0.metrics.instructionCount);
    expect(o0.metrics.stackBytes).toBeGreaterThan(0);
    expect(o2.metrics.stackBytes).toBe(0);

    // Strength reduction * 8 -> shl 3, constant fold 3 + 4*5 -> 23
    expect(o2.asmText).toContain('shl');
    expect(o2.asmText).toContain('23');
    expect(o2.asmText).not.toContain('999');
    expect(o2.asmText).not.toContain('42');
    expect(o2.remarks.some((r) => r.pass === 'const-fold')).toBe(true);
    expect(o2.remarks.some((r) => r.pass === 'strength-red')).toBe(true);
    expect(o2.remarks.some((r) => r.pass === 'dce')).toBe(true);
  });

  it('emits authentic x86-64 Intel, x86-64 AT&T, ARM64, and WebAssembly WAT assembly', () => {
    const src = `int mix(int a, int b) {\n    return a * 4 + b;\n}`;
    const intel = compileSource(src, { arch: 'x86_64-intel', optLevel: 'O2' });
    const att = compileSource(src, { arch: 'x86_64-att', optLevel: 'O2' });
    const arm64 = compileSource(src, { arch: 'arm64', optLevel: 'O2' });
    const wat = compileSource(src, { arch: 'wasm32', optLevel: 'O2' });

    expect(intel.asmText).toContain('shl');
    expect(intel.asmText).not.toContain('%edi');
    expect(att.asmText).toContain('%edi');
    expect(att.asmText).toContain('$2');
    expect(arm64.asmText).toContain('lsl');
    expect(arm64.asmText).toContain('ret');
    expect(wat.asmText).toContain('(func $mix');
    expect(wat.asmText).toContain('i32.shl');
    expect(wat.asmText).toContain('i32.add');
  });

  it('compiles all 5 classic Godbolt benchmarks with authentic optimization progressions', () => {
    const byId = new Map(BUILTIN_SNIPPETS.map((s) => [s.id, s]));

    // 1. Sum 1..N: Gauss O(1) collapse at -O2
    const sumSnippet = byId.get('builtin-sum-gauss')!;
    const sumDiff = computeOptDiff(sumSnippet.code, 'x86_64-intel', 'O0', 'O2');
    expect(sumDiff.instructionDelta).toBeLessThan(0);
    expect(sumDiff.optimized.remarks.some((r) => r.pass === 'gauss-o1')).toBe(true);
    expect(sumDiff.optimized.metrics.stackBytes).toBe(0);

    // 2. Popcount: hardware popcnt at -O3
    const popSnippet = byId.get('builtin-popcount')!;
    const popO2 = compileSource(popSnippet.code, { arch: 'x86_64-intel', optLevel: 'O2' });
    const popO3 = compileSource(popSnippet.code, { arch: 'x86_64-intel', optLevel: 'O3' });
    expect(popO3.asmText).toContain('popcnt');
    expect(popO3.metrics.instructionCount).toBeLessThan(popO2.metrics.instructionCount);

    // 3. Binary Search: branchless cmov/csel at -O2
    const bsSnippet = byId.get('builtin-binary-search')!;
    const bsX86 = compileSource(bsSnippet.code, { arch: 'x86_64-intel', optLevel: 'O2' });
    const bsArm = compileSource(bsSnippet.code, { arch: 'arm64', optLevel: 'O2' });
    expect(bsX86.asmText).toMatch(/cmov[a-z]+/);
    expect(bsArm.asmText).toContain('csel');

    // 4. Matrix Dot Product: -O2 ARM64 madd + -O3 4-wide SIMD across all ISAs
    const dotSnippet = byId.get('builtin-dot-product')!;
    const dotArmO2 = compileSource(dotSnippet.code, { arch: 'arm64', optLevel: 'O2' });
    const dotX86O3 = compileSource(dotSnippet.code, { arch: 'x86_64-intel', optLevel: 'O3' });
    const dotArmO3 = compileSource(dotSnippet.code, { arch: 'arm64', optLevel: 'O3' });
    const dotWatO3 = compileSource(dotSnippet.code, { arch: 'wasm32', optLevel: 'O3' });
    expect(dotArmO2.asmText).toContain('madd');
    expect(dotX86O3.asmText).toContain('pmulld');
    expect(dotX86O3.asmText).toContain('paddd');
    expect(dotArmO3.asmText).toContain('mla');
    expect(dotWatO3.asmText).toContain('i32x4.mul');

    // 5. Fibonacci Tail Recursion: -O0 recursive call -> -O2 zero-call tail-call loop
    const fibSnippet = byId.get('builtin-fib-tail')!;
    const fibO0 = compileSource(fibSnippet.code, { arch: 'x86_64-intel', optLevel: 'O0' });
    const fibO2 = compileSource(fibSnippet.code, { arch: 'x86_64-intel', optLevel: 'O2' });
    expect(fibO0.metrics.callCount).toBe(1);
    expect(fibO2.metrics.callCount).toBe(0);
    expect(fibO2.remarks.some((r) => r.pass === 'tco')).toBe(true);
  });

  it('compiles every preset cleanly across every ISA and optimization level', () => {
    const archs: TargetArch[] = ['x86_64-intel', 'x86_64-att', 'arm64', 'wasm32'];
    const opts: OptLevel[] = ['O0', 'O2', 'O3'];

    for (const snippet of BUILTIN_SNIPPETS) {
      for (const arch of archs) {
        for (const optLevel of opts) {
          const res = compileSource(snippet.code, { arch, optLevel });
          expect(res.ok).toBe(true);
          expect(res.metrics.instructionCount).toBeGreaterThan(0);
          expect(res.cfg.blocks.length).toBeGreaterThan(0);
        }
      }
    }
  });
});

describe('Source Mapping, CFG Extraction, ISA Docs & Storage', () => {
  it('maps source lines bidirectionally to rainbow-colored assembly indices', () => {
    const src = `int add_mul(int a, int b) {\n    int s = a + b;\n    return s * 3;\n}`;
    const res = compileSource(src, { arch: 'x86_64-intel', optLevel: 'O2' });
    expect(Object.keys(res.sourceLineToAsm).length).toBeGreaterThan(0);
    for (const [lineStr, asmIndices] of Object.entries(res.sourceLineToAsm)) {
      const lineNum = Number(lineStr);
      const color = res.sourceLineColor[lineNum];
      expect(color).toBeGreaterThanOrEqual(0);
      expect(color).toBeLessThan(12);
      for (const idx of asmIndices) {
        expect(res.lines[idx]?.sourceLine).toBe(lineNum);
        expect(res.lines[idx]?.colorIndex).toBe(color);
      }
    }
  });

  it('extracts CFG basic blocks, loop headers, and back-edges for loop functions', () => {
    const popSnippet = BUILTIN_SNIPPETS.find((s) => s.id === 'builtin-popcount')!;
    const res = compileSource(popSnippet.code, { arch: 'x86_64-intel', optLevel: 'O2' });
    expect(res.cfg.blocks.length).toBeGreaterThanOrEqual(3);
    expect(res.cfg.edges.some((e) => e.kind === 'back-edge')).toBe(true);
    expect(res.cfg.blocks.some((b) => b.isLoopHeader)).toBe(true);
    expect(res.cfg.blocks.some((b) => b.isEntry)).toBe(true);
    expect(res.cfg.blocks.some((b) => b.isExit)).toBe(true);
  });

  it('provides micro-op and cycle tooltips across x86-64 Intel/AT&T, ARM64, and WAT', () => {
    expect(lookupInstructionDoc('lea', 'x86_64-intel')?.latency).toContain('cyc');
    expect(lookupInstructionDoc('movl', 'x86_64-att')?.mnemonic).toBe('movl');
    expect(lookupInstructionDoc('cmovgl', 'x86_64-att')?.category).toBe('Compare & Select');
    expect(lookupInstructionDoc('madd', 'arm64')?.summary).toContain('Multiply-Add');
    expect(lookupInstructionDoc('i32.mul', 'wasm32')?.isa).toBe('WebAssembly');
  });

  it('round-trips .ce.json export/import and formats .s assembly exports', () => {
    const ws = createInitialWorkspace();
    const json = serializeCeJson(ws);
    const imported = parseCeJsonImport(json, ws);
    expect(imported.ok).toBe(true);
    if (imported.ok) {
      expect(imported.importedCount).toBe(5);
      expect(imported.next.snippets).toHaveLength(5);
    }

    const compiled = compileSource(ws.snippets[0]!.code, {
      arch: 'x86_64-intel',
      optLevel: 'O2',
    });
    const asmFile = serializeAssemblyFile(ws.snippets[0]!, compiled);
    expect(asmFile).toContain('Compiler Explorer');
    expect(asmFile).toContain('sum_to:');
  });
});
