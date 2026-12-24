> **Independent Nimi adaptation** of [compiler-explorer/compiler-explorer](https://github.com/compiler-explorer/compiler-explorer)
>
> Nimi maintains this unofficial fork. No upstream endorsement is implied. [Report issues with this version to Nimi](https://github.com/nimiplatform/compiler-explorer/issues).
>
> Upstream maintainers are welcome to take over the integration. We honor requests to remove it even when the license allows continued use. [Adaptation policy](https://github.com/nimiplatform/nimi/blob/main/OPEN_SOURCE_ADAPTATIONS.md) · [ecosystem@nimi.ai](mailto:ecosystem@nimi.ai)

# Compiler Explorer Companion (Nimi Desktop App)

Native Nimi v2 Desktop Companion for [Compiler Explorer (Godbolt)](https://github.com/compiler-explorer/compiler-explorer) connecting directly to `https://godbolt.org` or your own self-hosted Compiler Explorer server over the official REST API (`/api/*`).

- **Upstream Repository**: `https://github.com/compiler-explorer/compiler-explorer` (baseline `8310d78`)
- **License**: BSD-2-Clause (preserved verbatim in `LICENSE`)
- **App ID**: `io.github.nimiplatform.compiler-explorer`
- **Carrier**: `native` (Electron main-process scoped proxy + React/Vite renderer)
- **Dev Port**: `4493`
- **AI Slot**: `analyst` (`text.generate`, required — on-demand Assembly & Optimization Copilot, `Alt+A`)
- **Integration**: `io.github.nimiplatform.compiler-explorer.compiler.v1` (`compiler.list_compilers`, `compiler.compile_snippet`)

## Development & Verification Commands

```bash
pnpm install
pnpm run typecheck
pnpm run build
pnpm run build:electron
pnpm run test:app
pnpm exec nimi-app sync
pnpm exec nimi-app check --json
```
