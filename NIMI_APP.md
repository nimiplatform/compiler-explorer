# Compiler Explorer — Source-to-Assembly Workbench

Compiler Explorer is a local-first interactive Source-to-Assembly workbench inspired by Godbolt. Edit C, C++, or Rust-like functions directly in your browser and inspect real-time, line-mapped assembly across **x86-64 (Intel and AT&T)**, **ARM64 (AArch64)**, and **WebAssembly (WAT)** at **`-O0`**, **`-O2`**, and **`-O3`** optimization levels—with rainbow line highlighting, instruction latency and micro-op tooltips, side-by-side optimization diffs, an interactive SVG Control-Flow Graph, and an optional on-demand **AI Assembly & Optimization Tutor**.

## First Steps

1. **Explore preloaded benchmarks right away** — Compiler Explorer opens with five classic compilation benchmarks (*Sum 1..N Closed-Form Optimization*, *Popcount Bitwise Loop*, *Binary Search Branchless*, *Matrix Dot Product*, and *Fibonacci Tail Recursion*). No account sign-in or external compiler backend is required.
2. **Switch targets and optimization flags** — Change the target architecture (`x86-64 Intel`, `x86-64 AT&T`, `ARM64 AArch64`, or `WebAssembly WAT`) and optimization level (`-O0`, `-O2`, `-O3`) in the top bar to watch stack frames collapse into register code, loops fold into closed-form math or unrolled SIMD pipelines, and tail recursion compile into zero-stack jumps.
3. **Trace source lines to machine instructions** — Hover or click any line in the Source pane or Assembly pane to highlight its matching lines in Godbolt's signature rainbow palette. Hover or click any instruction mnemonic (such as `lea`, `imul`, `cmovg`, `madd`, or `i32.mul`) to inspect its cycle latency, reciprocal throughput, micro-op count, and register effects.
4. **Compare passes and inspect control flow** — Switch between **Workbench**, **Opt Diff** (`-O0` vs `-O2` / `-O3` instruction count, stack bytes, and branch density comparison), and **CFG Graph** (clickable basic-block SVG control-flow graph).
5. **Save and export your snippets** — Save custom functions locally in your snippet library, export clean `.s` assembly listings, or export and re-import `.ce.json` snippet bundles at any time.

## Optional AI Assembly & Optimization Tutor (Nimi Runtime)

Click **AI Tutor** in the toolbar whenever you want on-demand assembly explanations and optimization rewrites powered by your connected Nimi PC (`asm_tutor` text generation slot):

- Enter a performance question or optimization focus (or click **Sample Focus** to test with a ready-made micro-architecture prompt) and click **Analyze & Suggest**.
- Review the grounded breakdown of your emitted instructions, predicted instruction count reduction, and proposed rewrite, then click **Load Optimized Snippet into Editor** to save the optimized variant into your snippet library and compile it immediately.

If Nimi is not connected or the `asm_tutor` slot is not configured yet, requesting an analysis opens Nimi Center to guide setup while keeping your local source code, compiler settings, and saved snippets untouched.

## Cross-App Snippets Integration

When connected to Nimi Runtime, Compiler Explorer passively registers a local integration (`io.github.nimiplatform.compiler_explorer.snippets.v1`) exposing two read operations for approved Nimi Apps: `snippets.list` (list saved benchmark and custom snippets) and `snippets.compile` (compile a saved snippet or custom source string for a requested target ISA and optimization level).

## Data & Privacy

- All source snippets, custom libraries, and compiler/theme preferences are stored locally in your browser's `localStorage` on this device.
- Compilation, disassembly annotation, optimization diffing, and CFG layout run 100% deterministically in your browser with zero external compiler requests, zero telemetry, and no third-party accounts.
- Only the source code, emitted assembly, and focus prompt you explicitly submit in **AI Assembly Tutor** are sent to your configured Nimi Runtime model slot.

## Limitations

- This standalone local-first edition runs an in-browser deterministic TypeScript mini-compiler supporting a practical subset of C/C++/Rust-like scalar and array functions (integers, loops, conditionals, bitwise/shift operators, recursion, and calls) rather than invoking remote GCC, Clang, or MSVC server farms; full C++ templates, standard library headers, arbitrary macros, and runtime binary execution are not included.
- Instruction latency, throughput, and micro-op figures are representative reference estimates for modern out-of-order cores rather than cycle-exact hardware counter measurements.

## Help & Upstream Project

- Compiler Explorer Nimi adaptation & issue tracker: https://github.com/nimiplatform/compiler-explorer/issues
- Upstream Compiler Explorer project (BSD-2-Clause License): https://github.com/compiler-explorer/compiler-explorer
- Upstream Compiler Explorer website: https://godbolt.org/
