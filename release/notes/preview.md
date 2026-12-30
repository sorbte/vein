# Vein `0.2.0-preview.8` · Preview

This is a **preview build** for development and evaluation. Vein currently publishes preview builds only; there is no production or stable release. The project is still under active development, so features, data formats, interfaces and performance may change. Actual publication status, files and checksums are listed on [GitHub Releases](https://github.com/sorbte/vein/releases); repository version bumps and local builds do not by themselves publish a release.

## What changed since `0.2.0-preview.7`

This build fixes the placement of block drag handles in the wide editor layout. It keeps the visual, brand, loading, settings-feedback, compatibility and patrol-notification changes delivered through `0.2.0-preview.7`.

- **Wide-mode body copy keeps equal whitespace on both sides.** The wide paper previously let text fill the space up to the paper's 32px safe gutter while the block drag handle sat 32px to the left of the text, so the handle reached or crossed the paper's left edge. The `.sheet` in wide mode now reserves a 32px inner gutter on **both** sides (`padding-inline: var(--editor-gutter-x)`) and the body stays centered on the paper. With the right rail open, the body has 64px of blank space on each side at 1440, 1280, 1200 and 1101px; the responsive breakpoints at 1100px and 980px give equal 56px and 50px gutters respectively. The whitespace around the text is symmetric.
- **The drag handle is a floating overlay, not reserved content.** The 24px six-dot handle sits inside the left gutter and keeps its original 8px gap before the text. It does not form an extra content column or shift the centered copy: the body's width and symmetric whitespace are set by the equal inner gutters, while the handle is an affordance layered over the left gutter. It no longer sits flush against the paper's left edge or gets clipped by the document scroller on narrower windows; it remains hoverable and operable inside the paper. This is a presentation-only correction.
- **Standard width is unchanged.** In 标宽 (standard) mode the sheet keeps its reading measure and zero horizontal padding, so the existing layout is preserved.

## Compatibility and known limits

- This build changes the desktop stylesheet, the UI regression tests, the browser-demo/version metadata and documentation. It does **not** change the Rust backend, public interfaces, Markdown/vault formats, note data, patrol rules, MCP permissions or encryption behavior.
- Only the presentation of the wide editor changes. Note content, block structure, editing/reading behavior and the standard page width are unaffected.
- The shared CSS of the formal design pages was updated with the same wide-mode inner-gutter rule so the design reference and the desktop app remain aligned.

## Important preview limitations

- **Preview only.** This is a local build; production/stable releases are disabled during development. This `0.2.0-preview.8` build was prepared for local installation and is not published to GitHub Releases.
- **Not signed or notarized.** Windows SmartScreen or macOS Gatekeeper may block the first launch. On macOS you can allow the app under “系统设置 → 隐私与安全性”, or open it from Finder; prompts vary by OS version. In-app updates use official GitHub Releases and verify `SHA256SUMS.txt` after download, but that is not code signing, notarization or a signed update manifest. Installation and restart always require confirmation.
- **Back up first.** Back up your vault (Markdown files, attachments and `.vein/config.toml`) and your local desktop configuration before installing or upgrading. Preview data formats and interfaces may change; do not use a preview as your only copy. Export an `.veinkey` recovery backup from 设置 → 加密密钥 if you rely on encrypted contents.
- **No bundled CLI.** The desktop installer does not include the separate `vein` CLI. Build it from source when you need the CLI or stdio MCP; the desktop app can host its own local HTTP/HTTPS MCP endpoints, disabled by default.
- **Desktop search scope.** `Ctrl/⌘ + K` searches notes already loaded in the desktop app; use `vein search` or MCP `vein_search` for full-text indexed search.

## Verification

- Frontend `pnpm typecheck` and `pnpm build` pass.
- Desktop UI regressions: `pnpm test:ui` — **42 passed, 0 failed**, up from 41 cases. The new real-Chrome case, `wide editor keeps equal paper gutters while the floating drag handle stays inside the page`, checks 1440×900, 1280×800 and 1100×640: both sheet paddings are 32px, the body has equal left/right whitespace relative to the paper with the expected breakpoint values, the 24px handle stays in the left gutter, remains inside the unclipped scroller and paper without horizontal overflow, is visible and operable on hover, and switching back to standard width restores zero sheet padding and the existing handle geometry. Existing toolbar, narrow-library, theme, loading, persistence, permission, link/encryption and notification regressions remain covered.
- All 15 frontend pure-logic `.test.ts` files pass under Node's test runner: **110 passed, 0 failed**.
- This style-only build does not change Rust code; the Rust test suites were not rerun for this build.

## Downloads

Use assets from the official GitHub Release page and verify them against `SHA256SUMS.txt`. Release names and asset filenames use English ASCII naming. No `0.2.0-preview.8` assets have been published to GitHub Releases; the local Windows installer build is for the current machine's evaluation only.

| Platform | Expected asset | Notes |
|---|---|---|
| Windows x64 | `vein-0.2.0-preview.8-windows-x64-setup.exe` | NSIS installer; requires the Microsoft Edge WebView2 Runtime (usually present on Windows 11) |
| Linux x64 | `vein-0.2.0-preview.8-linux-x64.deb` | Debian/Ubuntu package built on Ubuntu 22.04; requires the system WebKitGTK runtime and matching desktop dependencies |
| macOS (Intel and Apple Silicon) | `vein-0.2.0-preview.8-macos-universal.dmg` | Universal app image; unsigned and not notarized |

## Documentation

Release channels and version rules are documented in `docs/RELEASE.md`; setup and MCP connection details are in `docs/MCP_CLIENT_SETUP.md`. Issues and support guidance are in `SUPPORT.md`; report security vulnerabilities privately according to `SECURITY.md`.
