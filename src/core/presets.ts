import type { CodeSnippet, WorkspaceState } from './types';

const SEED_TS = '2026-01-15T00:00:00.000Z';

export const BUILTIN_SNIPPETS: readonly CodeSnippet[] = Object.freeze([
  {
    id: 'builtin-sum-gauss',
    title: 'Sum 1..N Closed-Form Optimization',
    language: 'c',
    description:
      'The signature Godbolt demo: watch GCC/Clang collapse an O(n) induction loop into O(1) Gauss closed-form arithmetic at -O2/-O3.',
    recommendedArch: 'x86_64-intel',
    recommendedOpt: 'O2',
    builtin: true,
    createdAt: SEED_TS,
    updatedAt: SEED_TS,
    code: `// Sum 1..N — Classic Godbolt Closed-Form Optimization
// Switch between -O0 and -O2 to see the loop vanish into O(1) math!
int sum_to(int n) {
    int total = 0;
    for (int i = 1; i <= n; i++) {
        total += i;
    }
    return total;
}
`,
  },
  {
    id: 'builtin-popcount',
    title: 'Popcount Bitwise Loop',
    language: 'c',
    description:
      "Brian Kernighan's bit-clearing loop: compare -O0 stack spills, -O2 tight register loop, and -O3 hardware popcnt / NEON cnt lowering.",
    recommendedArch: 'x86_64-intel',
    recommendedOpt: 'O3',
    builtin: true,
    createdAt: SEED_TS,
    updatedAt: SEED_TS,
    code: `// Popcount Bitwise Loop (Brian Kernighan's Algorithm)
// Compare -O0 (stack), -O2 (register loop), and -O3 (hardware popcnt)!
int popcount(unsigned int x) {
    int count = 0;
    while (x != 0) {
        x &= x - 1;
        count += 1;
    }
    return count;
}
`,
  },
  {
    id: 'builtin-binary-search',
    title: 'Binary Search Branchless',
    language: 'cpp',
    description:
      'Classic binary search over a sorted int array: watch -O2/-O3 convert inner index updates into branchless cmov / csel instructions.',
    recommendedArch: 'x86_64-intel',
    recommendedOpt: 'O2',
    builtin: true,
    createdAt: SEED_TS,
    updatedAt: SEED_TS,
    code: `// Binary Search — Branchless Conditional Select (cmov / csel)
// Compare branch density between -O0 and -O2 in Opt Diff & CFG!
int binary_search(const int* arr, int n, int target) {
    int lo = 0;
    int hi = n - 1;
    while (lo <= hi) {
        int mid = lo + ((hi - lo) >> 1);
        int val = arr[mid];
        if (val == target) {
            return mid;
        }
        if (val < target) {
            lo = mid + 1;
        } else {
            hi = mid - 1;
        }
    }
    return -1;
}
`,
  },
  {
    id: 'builtin-dot-product',
    title: 'Matrix Dot Product',
    language: 'c',
    description:
      'Dense multiply-accumulate kernel: compare -O0 stack loads, -O2 tight scalar MAC (ARM64 madd), and -O3 4-wide SIMD vectorization.',
    recommendedArch: 'x86_64-intel',
    recommendedOpt: 'O3',
    builtin: true,
    createdAt: SEED_TS,
    updatedAt: SEED_TS,
    code: `// Matrix / Vector Dot Product Kernel
// Try ARM64 -O2 (fused madd) and x86-64/ARM64/WAT -O3 (4-wide SIMD)!
int dot_product(const int* a, const int* b, int n) {
    int acc = 0;
    for (int i = 0; i < n; i++) {
        acc += a[i] * b[i];
    }
    return acc;
}
`,
  },
  {
    id: 'builtin-fib-tail',
    title: 'Fibonacci Tail Recursion',
    language: 'c',
    description:
      'Tail-recursive Fibonacci accumulator: compare -O0 recursive stack calls against -O2/-O3 Tail-Call Elimination (zero stack growth).',
    recommendedArch: 'x86_64-intel',
    recommendedOpt: 'O2',
    builtin: true,
    createdAt: SEED_TS,
    updatedAt: SEED_TS,
    code: `// Fibonacci Tail Recursion — Tail-Call Elimination (TCO)
// Watch -O0 emit recursive \`call fib_tail\` vs -O2 zero-stack loop!
int fib_tail(int n, int a, int b) {
    if (n <= 0) {
        return a;
    }
    return fib_tail(n - 1, b, a + b);
}
`,
  },
]);

export function createInitialWorkspace(): WorkspaceState {
  return {
    snippets: BUILTIN_SNIPPETS.map((s) => ({ ...s })),
    activeSnippetId: BUILTIN_SNIPPETS[0]!.id,
    arch: 'x86_64-intel',
    optLevel: 'O2',
    diffBaselineOpt: 'O0',
    diffCompareOpt: 'O2',
    theme: 'auto',
    activeView: 'workbench',
    showOpcodes: true,
  };
}
