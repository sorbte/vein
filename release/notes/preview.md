# Vein `0.2.0-preview.14` · Preview

This is a **preview build** for development and evaluation. Vein publishes preview builds only; there is no production or stable release. Features, data formats, interfaces and performance may change. Actual publication status, files and checksums are listed on [GitHub Releases](https://github.com/sorbte/vein/releases).

## What changed

This release delivers the approved graph experience in the desktop app: two graph modes, an immersive fullscreen view, revised ambient dust, and synchronized fullscreen icons.

- **图谱模式 · 经典星团 / 无界漫游.** 设置 → 图谱 now offers a graph mode control with the neutral helper “图谱的浏览与缩放方式。”. **经典星团** is the default and preserves the original bounded constellation: a 420-unit culling sphere, clamped camera panning and scene-wide zoom. **无界漫游** uses the viewport window as the cull boundary, allows unbounded panning, and zooms only node/link/label positions. Both modes layout only the real loaded notes, obey the configured node limit (default 200, range 1–5000), and never create synthetic/demo nodes.
- **全屏图谱与同步图标.** A fullscreen button sits above `− / ＋` in the bottom-right control cluster. The button uses the design system's Tabler icons: outward arrows when entering, inward arrows when active. Entering fullscreen fills the window with the canvas and hides the titlebar, library, tabs, graph header/search/options, hint, inspector, empty state and toasts; only the bottom-right cluster remains (exit fullscreen + zoom). `Escape` or clicking the exit button restores the previous layout. The control cluster keeps 25px from the window's right/bottom edges before, during and after fullscreen. The desktop icon sprite now carries all icons used by the design catalog.
- **81 camera-relative dust motes.** The decorative dust count is 81 in both graph modes; it moves with camera rotation/zoom, stays non-clickable, and never becomes part of the node set. In 无界漫游 each mote adds a gentle drift/breath animation, disabled when the system requests reduced motion; 经典星团 keeps its original appearance.

## Compatibility and known limits

- **Settings compatibility.** The persisted key is `[ui] graph_mode` with values `"classic"` (default) or `"wander"`. Existing settings files without the key load as 经典星团; an invalid persisted value is normalized to 经典星团 and repaired on load like the existing invalid node-limit repair. No notes, links, Markdown files, folders, note data or encrypted content are migrated or rewritten.
- **No new graph data.** Graph layouts derive only from real notes in the current vault (plus unresolved-reference ghosts when enabled).
- **Preview only.** Production/stable releases are disabled during development. Linux and macOS assets are built by their native GitHub Actions runners; local validation was performed on Windows x64.
- **Not signed or notarized.** Windows SmartScreen or macOS Gatekeeper may block the first launch. In-app updates use official GitHub Releases and verify `SHA256SUMS.txt` after download, but that is not code signing, notarization or a signed update manifest. Installation and restart always require confirmation.
- **Back up first.** Back up your vault (Markdown files, attachments and `.vein/config.toml`) and local desktop configuration before upgrading. Export an `.veinkey` recovery backup from 设置 → 加密密钥 if you rely on encrypted contents.

## Verification

- Frontend: `pnpm typecheck` and `pnpm build` passed. Graph pure-logic tests: `node --test src/graph/graph.test.ts` — **25/25 passed**. All 16 frontend `.test.ts` files — **119/119 passed**.
- Desktop UI regression: `pnpm test:ui` — **49/49 passed, 0 failed** (about 90 seconds). The fullscreen regression asserts the icon references (`/icons.svg#ic-tabler-arrows-maximize-outline` when entering, `/icons.svg#ic-tabler-arrows-minimize-outline` when active), icon visibility, settings copy and radio state, fullscreen canvas fill, hidden chrome, 25px control-cluster margins, and Escape restoration.
- Rust: `cargo fmt --all -- --check` passed. `cargo clippy -p vein-runtime -p vein-desktop --all-targets --locked -- -D warnings` passed. `cargo test -p vein-runtime --lib --locked -- --test-threads=1` — **65 passed, 0 failed**. `cargo test -p vein-desktop --all-targets --locked -- --test-threads=1` — **98 passed, 1 failed, 1 ignored**; the single failure is the pre-existing Windows environment-privilege limitation in `vault_location::tests::failed_copy_removes_partial_target_and_leaves_source` (removal requires privileges not available in this environment, OS error 1314), unchanged by this release. The updated targeted desktop settings roundtrip test passed separately.
- CI: [CI run 52941067467](https://github.com/sorbte/vein/actions/runs/52941067467) passed for commit `cc75801` (Rust MSRV + stable Linux/Windows/macOS, Frontend, three-platform CLI packages). [Capabilities QA run 52941067405](https://github.com/sorbte/vein/actions/runs/52941067405) also passed on all three platforms.
- Release: [Preview release run 52942846690](https://github.com/sorbte/vein/actions/runs/52942846690) succeeded on attempt 2 (the first attempt's macOS CLI runner was cancelled before any step started; the rerun built and smoke-tested the package). It produced and published the Windows, Linux and macOS desktop installers plus the three CLI packages. All six downloaded assets matched `SHA256SUMS.txt`; the Windows installer reports `FileVersion`/`ProductVersion` `0.2.0-preview.14` and the Windows CLI archive reports `vein 0.2.0-preview.14`.
- Formal design prototype: `editor.js` and `icons.svg` remain the source of the graph interaction/icon behavior; the desktop sprite contains every symbol used by the design icon catalog.

## Downloads

Published at [Vein 0.2.0-preview.14 · Preview](https://github.com/sorbte/vein/releases/tag/v0.2.0-preview.14) as a **Pre-release**. Download assets from that page and verify them against `SHA256SUMS.txt`. Release names and asset filenames use English ASCII naming.

| Platform | Expected asset | Notes |
|---|---|---|
| Windows x64 | `vein-0.2.0-preview.14-windows-x64-setup.exe` | NSIS installer; requires the Microsoft Edge WebView2 Runtime (usually present on Windows 11) |
| Linux x64 | `vein-0.2.0-preview.14-linux-x64.deb` | Debian/Ubuntu package; requires the system WebKitGTK runtime and matching desktop dependencies |
| macOS (Intel and Apple Silicon) | `vein-0.2.0-preview.14-macos-universal.dmg` | Universal app image; unsigned and not notarized |
| CLI (Windows/Linux/macOS) | `vein-cli-0.2.0-preview.14-*` | Lightweight packages; no desktop binaries or runtime |

## Documentation

Release channels and version rules are documented in `docs/RELEASE.md`; setup and MCP connection details are in `docs/MCP_CLIENT_SETUP.md`. Issues and support guidance are in `SUPPORT.md`; report security vulnerabilities privately according to `SECURITY.md`.
