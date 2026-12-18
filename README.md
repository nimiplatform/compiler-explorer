# Compiler Explorer (Nimi App)

Local-first adaptation of [Compiler Explorer (Godbolt)](https://github.com/compiler-explorer/compiler-explorer) packaged as a standalone Nimi v2 App (`managed-web` + `web`).

- **Upstream Repository**: `https://github.com/compiler-explorer/compiler-explorer` (baseline `8310d78`)
- **License**: BSD-2-Clause (preserved verbatim in `LICENSE`)
- **App ID**: `io.github.nimiplatform.compiler-explorer`
- **Dev Port**: `4493`
- **AI Slot**: `asm_tutor` (`text.generate`, on-demand AI Assembly & Optimization Tutor)
- **Integration**: `io.github.nimiplatform.compiler_explorer.snippets.v1` (`snippets.list`, `snippets.compile`)

## Development Commands

```bash
pnpm install
pnpm exec nimi-app sync
pnpm exec tsc --noEmit
pnpm test
pnpm run build
pnpm run build:web
pnpm exec nimi-app check --json
pnpm exec nimi-app pack --target desktop-universal --json
```
