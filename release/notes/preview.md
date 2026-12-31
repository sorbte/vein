# Vein `0.2.0-preview.13` · Preview

This is a **preview build** for development and evaluation. Vein currently publishes preview builds only; there is no production or stable release. The project is still under active development, so features, data formats, interfaces and performance may change. Actual publication status, files and checksums are listed on [GitHub Releases](https://github.com/sorbte/vein/releases); repository version bumps and local builds do not by themselves publish a release.

## What changed since `0.2.0-preview.12`

This build synchronizes the approved graph design into the desktop app: two graph modes, an immersive fullscreen view, and revised ambient dust. It keeps the real-note-only graph and the configured node cap.

- **图谱模式 · 经典星团 / 无界漫游.** 设置 → 图谱 now offers a two-way graph mode control with the neutral helper “图谱的浏览与缩放方式。”. **经典星团** is the default and preserves the original bounded constellation: a 420-unit local culling sphere, clamped camera panning and scene-wide zoom. **无界漫游** uses the viewport window as the cull boundary, allows unbounded panning (nodes leave the window instead of wrapping into synthetic copies), and zooms only node/link/label positions. Both modes layout the actual loaded notes and respect the configured node limit (default 200, 1–5000).
- **全屏图谱.** A fullscreen button sits above `− / ＋` in the bottom-right control cluster. Entering immersive mode fills the window with the canvas and hides the titlebar, library, tabs, graph header/search/options, hint, inspector, empty state and toasts; only the bottom-right cluster remains (exit fullscreen + zoom). `Escape` or clicking the exit button restores the previous layout. The control cluster keeps 25px from the window's right/bottom edges before, during and after fullscreen. Native Windows fullscreen is driven by the new `window_set_fullscreen` command; switching tabs or opening a modal exits fullscreen.
- **81 camera-relative dust motes.** The decorative dust count is now 81 in both graph modes; it moves with camera rotation/zoom and remains non-clickable. In 无界漫游 each mote adds a gentle drift/breath animation, disabled when the system requests reduced motion; 经典星团 keeps its original appearance.

## Compatibility and known limits

- **Settings compatibility.** The new persisted key is `[ui] graph_mode` with values `"classic"` (default) or `"wander"`. Existing settings files without the key load as 经典星团; an invalid persisted value is normalized to 经典星团 and repaired on load like the existing invalid node-limit repair. No notes, links, Markdown files, folders, notes data or encrypted content are migrated or rewritten.
- **No new graph data.** This build does not add synthetic/demo nodes. Graph layouts still derive only from real notes in the current vault (plus unresolved-reference ghosts when enabled).
- **Preview only.** This is a local build; production/stable releases are disabled during development. This `0.2.0-preview.13` build is prepared for local installation and is not published to GitHub Releases.
- **Not signed or notarized.** Windows SmartScreen or macOS Gatekeeper may block the first launch. In-app updates use official GitHub Releases and verify `SHA256SUMS.txt` after download, but that is not code signing, notarization or a signed update manifest. Installation and restart always require confirmation.
- **Back up first.** Back up your vault (Markdown files, attachments and `.vein/config.toml`) and local desktop configuration before installing or upgrading. Export an `.veinkey` recovery backup from 设置 → 加密密钥 if you rely on encrypted contents.
- **Platform validation.** The local installer was built and checked on this Windows x64 host. Linux/macOS desktop packages require their own native runners and are not built or verified by this local delivery.

## Verification

- Frontend: `pnpm typecheck` and `pnpm build` passed. Graph pure-logic tests: `node --test src/graph/graph.test.ts` — **25/25 passed**. All 16 frontend `.test.ts` files — **119/119 passed**. Mode coverage verifies classic culling/clamped panning vs window-clipped unbounded panning, priority/limit behavior, 81 dust motes and normalized `graph_mode` defaults.
- Desktop UI regression: `pnpm test:ui` — **49/49 passed, 0 failed** (about 90 seconds), including the new case `graph mode setting and immersive fullscreen stay in sync with the control cluster`: it asserts the graph settings helper text/radio states, that switching modes updates `aria-checked`, that fullscreen expands the canvas to 1440×900 while hiding chrome, that the bottom-right control cluster stays 25px from the right/bottom, and that `Escape` restores the card layout and button label.
- Rust: `cargo fmt --all -- --check` passed. `cargo clippy -p vein-runtime -p vein-desktop --all-targets --locked -- -D warnings` passed. `cargo test -p vein-runtime --lib --locked -- --test-threads=1` — **65 passed, 0 failed**, including the new graph-mode default/validation/persistence test. `cargo test -p vein-desktop --all-targets --locked -- --test-threads=1` — **98 passed, 1 failed, 1 ignored**; the single failure is the pre-existing Windows environment-privilege inability in `vault_location::tests::failed_copy_removes_partial_target_and_leaves_source` (remove step requires privileges not available in this sandbox, OS error 1314), unchanged by this build. The targeted updated desktop test `ui_settings_roundtrip_and_export_writes_safe_html_into_exports` passed separately.
- Local Windows installer: built with `node scripts/build-release.mjs` as `vein-0.2.0-preview.13-windows-x64-setup.exe` (17,832,148 bytes). Installer SHA-256: `A3578CA3D45544D75C241FC209F9F1F7AC720D3C6FD10C6B4BABFB395AD9005F`. It was installed silently on this host (`/S`, exit code 0) over the previously installed `0.2.0-preview.12`; the installed `vein-desktop.exe` reports `FileVersion`/`ProductVersion` `0.2.0-preview.13` (SHA-256 `F4010D2F3F2E0217AC71E5B824A8EECA3F6415DE4D42CC709151F19C83A40541`), and the user uninstall registration shows `DisplayVersion` `0.2.0-preview.13`.

## Downloads

Use assets from the official GitHub Release page and verify them against `SHA256SUMS.txt`. Release names and asset filenames use English ASCII naming. No `0.2.0-preview.13` assets have been published to GitHub Releases; the local Windows installer built for this version is for the current machine's evaluation only.

| Platform | Expected asset | Notes |
|---|---|---|
| Windows x64 | `vein-0.2.0-preview.13-windows-x64-setup.exe` | NSIS installer; requires the Microsoft Edge WebView2 Runtime (usually present on Windows 11) |
| Linux x64 | `vein-0.2.0-preview.13-linux-x64.deb` | Debian/Ubuntu package built on Ubuntu 22.04; requires the system WebKitGTK runtime and matching desktop dependencies |
| macOS (Intel and Apple Silicon) | `vein-0.2.0-preview.13-macos-universal.dmg` | Universal app image; unsigned and not notarized |

## Documentation

Release channels and version rules are documented in `docs/RELEASE.md`; setup and MCP connection details are in `docs/MCP_CLIENT_SETUP.md`. Issues and support guidance are in `SUPPORT.md`; report security vulnerabilities privately according to `SECURITY.md`.
