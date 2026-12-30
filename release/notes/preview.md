# Vein `0.2.0-preview.6` · Preview

This is a **preview build** for development and evaluation. Vein currently publishes preview builds only; there is no production or stable release. The project is still under active development, so features, data formats, interfaces and performance may change. Actual publication status, files and checksums are listed on [GitHub Releases](https://github.com/sorbte/vein/releases); repository version bumps and local builds do not by themselves publish a release.

## What changed since `0.2.0-preview.5`

This build is a settings-cleanup pass over the desktop frontend and the design reference. It keeps the visual and interaction sync from `0.2.0-preview.5` and the link and inline-encryption behavior from `0.2.0-preview.4`, and removes feedback that duplicated or contradicted the top Toast.

- **Toast-only success feedback.** Successful AI and MCP configuration, permission and switch changes no longer append a success status line inside the panel (such lines differed between the app and design). Validation and application failures remain inline with their reason and still produce the existing failure Toast. Successful patrol switches, configuration saves, immediate patrol runs and index rebuilds likewise report only through the top Toast: the inline `inspectNotice` / `settings-row-notice` and `indexNotice` result rows are gone. Rebuilding still updates the index generation, last-check label and busy state; a real rebuild failure now reports its detail in the Toast. The diagnostic-details button remains available on the right side of the AI and MCP panel and still expands the full details.
- **Removed redundant helper copy.** The persistent MCP status summary at the bottom of the AI and MCP tab is gone, as are the bottom “当前：托盘驻留…” summary in patrol and notifications, the two explanatory notes below the encryption-key card, the repeated node-limit note under Graph, the global-style note under Appearance, the GitHub Releases/SHA-256 note under Updates and About, the browser-demo background note, and the AI-access footnote. Per-row functional descriptions, key facts and hints, action controls, inline validation errors, the key-status demo notice and the loading/pending indicators remain.
- **Errors and core behavior retained.** Generic `.settings-inline-notice` and error states remain for MCP validation/application failures, patrol failures, key errors, invalid graph limits and other field-level errors. Successful results from real asynchronous switches/permissions/auto-update, key reads and encrypted-content decryption still preserve their pending and reduced-motion behavior from `.5`.
- **Design and version sync.** The formal design pages (`editor.html`, `editor.js`, `components-dialogs.html`, shared styles and related pages) remove the same inline success banners, footers, key/AI-access notes and duplicate snapshots; the design prototype keeps validation errors inline while reporting success through Toast. Design version labels now match `0.2.0-preview.6` with `0.2.0-preview.7` as the next demo version. Component counts remain six component pages with 95 top-level examples plus 78 icons; annotations now total 63 with the settings-feedback-clean note.

## Compatibility and known limits

- This build changes desktop frontend components, styles, tests, demo/version metadata, documentation and the Git-excluded design reference only. It does not change the Rust backend, keystore format, Markdown/vault data format, MCP permissions, or the real asynchronous write/decryption paths.
- Removing the explanatory notes does not change the underlying protection behavior: the UI still does not display or copy real keys; recovery backups still use a user passphrase; AI plaintext return remains allowed only when the user explicitly asks for or permits it in the current conversation (the documented model/client responsibility, not a server-side gate).
- The design directory remains excluded from Git. Automated browser checks run against the built frontend and native-command mocks; no Rust workspace tests were rerun for this UI-only pass because no Rust source changed. Native WebView/DPAPI manual checks of key reads and decryption were not repeated here.

## Important preview limitations

- **Preview only.** This is a local build; production/stable releases are disabled during development. This `0.2.0-preview.6` build was prepared for local installation and is not published to GitHub Releases.
- **Not signed or notarized.** Windows SmartScreen or macOS Gatekeeper may block the first launch. On macOS you can allow the app under “System Settings → Privacy & Security”, or open it from Finder; prompts vary by OS version. In-app updates use official GitHub Releases and verify `SHA256SUMS.txt` after download, but that is not code signing, notarization or a signed update manifest. Installation and restart always require confirmation.
- **Back up first.** Back up your vault (Markdown files, attachments and `.vein/config.toml`) and your local desktop configuration before installing or upgrading. Preview data formats and interfaces may change; do not use a preview as your only copy. Export an `.veinkey` recovery backup from 设置 → 加密密钥 if you rely on encrypted contents.
- **No bundled CLI.** The desktop installer does not include the separate `vein` CLI. Build it from source when you need the CLI or stdio MCP; the desktop app can host its own local HTTP/HTTPS MCP endpoints, disabled by default.
- **Desktop search scope.** `Ctrl/⌘ + K` searches notes already loaded in the desktop app; use `vein search` or MCP `vein_search` for full-text indexed search.

## Verification

- Frontend `pnpm typecheck` and `pnpm build` pass.
- All 15 frontend pure-logic `.test.ts` files pass under Node's test runner: 110 passed, 0 failed (including the 12 files under `src/lib`: 69 passed).
- Desktop UI regressions: `pnpm test:ui` — **40 passed, 0 failed**. The added pass walks all seven settings tabs to confirm removed selectors/copy are absent and core cards remain; checks that an activating stdio switch only shows the top Toast with no inline success; keeps an HTTP token validation error visible inline as `role="alert"`; checks immediate patrol and index rebuild only Toast while updating the summary, generation and last-check label; confirms the diagnostics toggle stays right-aligned and expands; and verifies the AI-access dialog has no footnote while retaining its facts and “知道了” action. The existing key-card test now asserts zero removed notes.
- Chrome checks on the rebuilt frontend covered all seven settings tabs without errors or horizontal overflow, Toast-only success, preserved validation errors, and the rebuilt design reference at 1440×900 and 1280×800. The 13 formal design pages report no page errors, horizontal overflow or duplicate ids; all 63 annotations resolve.
- Rust workspace tests were not rerun for this frontend/documentation-only change; no Rust source changed in this build.

## Downloads

Use assets from the official GitHub Release page and verify them against `SHA256SUMS.txt`. Release names and asset filenames use English ASCII naming.

| Platform | Expected asset | Notes |
|---|---|---|
| Windows x64 | `vein-0.2.0-preview.6-windows-x64-setup.exe` | NSIS installer; requires the Microsoft Edge WebView2 Runtime (usually present on Windows 11) |
| Linux x64 | `vein-0.2.0-preview.6-linux-x64.deb` | Debian/Ubuntu package built on Ubuntu 22.04; requires the system WebKitGTK runtime and matching desktop dependencies |
| macOS (Intel and Apple Silicon) | `vein-0.2.0-preview.6-macos-universal.dmg` | Universal app image; unsigned and not notarized |

## Documentation

Release channels and version rules are documented in `docs/RELEASE.md`; setup and MCP connection details are in `docs/MCP_CLIENT_SETUP.md`. Issues and support guidance are in `SUPPORT.md`; report security vulnerabilities privately according to `SECURITY.md`.
