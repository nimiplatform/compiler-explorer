# Compiler Explorer — Real Compiler Explorer (Godbolt) Companion

Compiler Explorer for Nimi Desktop is a **Real Compiler Explorer Companion** that connects directly to your configured Compiler Explorer server—such as the public **`https://godbolt.org`** instance or your own self-hosted Compiler Explorer LAN/HTTPS server—via the official Compiler Explorer REST API (`/api/*`). It does **not** bundle a local Linux compiler fleet and ships **zero fake or simulated compiler outputs**: every language, compiler version, assembly line, source-line mapping, and diagnostic comes live from the connected Compiler Explorer server.

## First Steps

1. **Connect to a Compiler Explorer Server** — On first launch, choose the one-click **`https://godbolt.org`** preset or enter your own self-hosted Compiler Explorer URL (for example, `http://192.168.1.50:10240` or `https://ce.internal.example.com`). If your private self-hosted instance sits behind an authenticating reverse proxy, optionally expand **Private Server Authentication** and provide a Bearer token or Basic credentials.
2. **Verify Live Languages (`GET /api/languages`)** — Click **Test Connection** to verify live connectivity against `/api/languages`, then click **Connect & Save** to persist your server origin and open the workbench.
3. **Select Language, Compiler & Flags** — Pick any language returned by your server (C++, C, Rust, Go, Zig, and more), search and select a real compiler version populated live from `GET /api/compilers/{languageId}`, and type compiler flags such as `-O2`, `-O3 -march=native`, or `--emit=asm`.
4. **Compile & Inspect Real Assembly** — Click **Compile** (or press **`Ctrl+Enter`** / **`Cmd+Enter`**) to send your source code to `POST /api/compiler/{compilerId}/compile`. Hover or click any source line or assembly instruction to trace live source-line mappings, toggle official Compiler Explorer assembly filters (Intel syntax, demangling, directives, comment-only lines, unused labels), inspect real compiler `stderr` diagnostics and exit codes, or format code if your connected server exposes `/api/formats`.
5. **Switch Server or Disconnect Anytime** — Click **Switch Server** or **Disconnect** in the toolbar to erase saved connection settings and immediately revoke the proxy origin allowlist.

## On-Demand Assembly & Optimization Copilot (`Alt+A`)

Press **`Alt+A`** or click **Copilot** while connected to open the on-demand Nimi AI assistant powered by the required `analyst` (`text.generate`) model slot:

- **Explain Assembly** — Walks through emitted instructions line by line, linking real source lines from your connected Compiler Explorer response to registers, calling conventions, and control flow.
- **Optimization Review** — Audits vectorization, inlining, register allocation, stack spills, and branch elimination strictly from the real source code, compiler ID, flags, and assembly returned by your server.
- **Flag Tuning** — Recommends concrete compiler flags and micro-architectural checks tailored to your active compiler version and current output without inventing instructions or passes.

If Nimi Runtime is not connected or `analyst` is not configured yet, requesting an analysis guides you to Nimi Center while leaving your connected Compiler Explorer session, source buffer, and live compilation workflow unaffected.

## Cross-App Compiler Integration

When connected to Nimi Runtime, Compiler Explorer Companion registers `io.github.nimiplatform.compiler-explorer.compiler.v1` backed live by your connected Compiler Explorer server:

- `compiler.list_compilers` (`read`) — Lists live compilers from your connected Compiler Explorer server (`GET /api/compilers` or `GET /api/compilers/{languageId}`) with optional `languageId`, `search`, and `limit` filters.
- `compiler.compile_snippet` (`read`) — Compiles a real source snippet against a specified `compilerId` on your connected Compiler Explorer server (`POST /api/compiler/{compilerId}/compile`) with optional `userArguments`, `languageId`, and filter flags, returning real structured `asm[]`, `stdout`, `stderr`, and exit `code`.

All operations fail closed when no Compiler Explorer server is connected or when inputs are invalid.

## Data Handling, Network & Storage

- **Direct Server Traffic via Scoped Main-Process Proxy** — All Compiler Explorer API requests flow through an Electron main-process proxy restricted strictly to your single configured Compiler Explorer server origin, with mutating requests bound to the active connection ID so stale/switched requests fail closed. Optional private-instance `Authorization` headers are injected in the main process and never re-exposed to renderer storage. Unconfigured origins, cloud metadata or link-local hosts, redirects with embedded credentials, all `307`/`308` redirects, and cross-origin body-carrying redirects fail closed (`403`, zero bytes forwarded); auth headers (`Authorization`, `Cookie`, `x-api-key`, etc.) and credential query parameters are stripped on any bodyless cross-origin redirect.
- **Local App Storage** — Connection settings and the proxy origin allowlist are stored under your Nimi Host Electron `userData` directory in `compiler-explorer-companion/connection.json` (optional private-instance credentials are encrypted via Electron `safeStorage`, failing closed to session-only memory with zero plaintext disk persistence when OS encryption is unavailable, and legacy plaintext secrets are purged automatically) and `compiler-explorer-companion/proxy-allowlist.json` (`0600` atomic writes).
- **Source Code Transmission & Zero Telemetry** — When you click **Compile** (or invoke `compiler.compile_snippet`), your source code and flags are sent directly to the Compiler Explorer server you configured (`https://godbolt.org` or your own self-hosted server). Compiler Explorer Companion collects zero telemetry. Only explicit, user-triggered **Assembly & Optimization Copilot** prompts send grounded source, flags, diagnostics, and assembly to your configured Nimi Runtime `analyst` model.

## Limitations

- This app is a native desktop companion client and **does not bundle GCC, Clang, rustc, Go, or a local Compiler Explorer server**; compilation requires network reachability to `https://godbolt.org` or your own self-hosted Compiler Explorer instance.
- Code execution sandboxes, binary disassembly dumps, and compiler-specific tools depend on what your configured Compiler Explorer server enables.
- Always verify AI-generated assembly explanations and flag recommendations against compiler documentation and real benchmarks.

## Help & Upstream Project

- Compiler Explorer Nimi Companion issues: https://github.com/nimiplatform/compiler-explorer/issues
- Upstream Compiler Explorer project (BSD-2-Clause License): https://github.com/compiler-explorer/compiler-explorer
- Public Compiler Explorer instance & REST API: https://godbolt.org/
