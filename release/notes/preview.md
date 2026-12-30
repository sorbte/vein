# Vein `0.2.0-preview.10` · Preview

This is a **preview build** for development and evaluation. Vein currently publishes preview builds only; there is no production or stable release. The project is still under active development, so features, data formats, interfaces and performance may change. Actual publication status, files and checksums are listed on [GitHub Releases](https://github.com/sorbte/vein/releases); repository version bumps and local builds do not by themselves publish a release.

## What changed since `0.2.0-preview.9`

This build corrects inconsistent outer spacing across the dialog family and records the rule as a mandatory part of the design reference. It keeps the visual, brand, loading, settings-feedback, compatibility, patrol-notification, wide-editor and dialog/notification changes delivered through `0.2.0-preview.9`.

- **Every dialog now shares one four-side safe area.** All `.app-modal` variants, secondary `.settings-sub-modal` dialogs and the shared confirmation `.dialog` use `--modal-inset: 24px` on the top, right, bottom and left. `--modal-footer-inset-bottom` is now 24px instead of 16px. The shared modal header uses 24px top and side insets, header actions no longer use an extra top offset, and older 16/18/20/22px local patches are removed. The settings dialog and its secondary dialogs already used a 24px safe area and keep their internal layout.
- **Note Info form spacing is corrected.** The Note Info dialog's header top inset goes from 20px to 24px, its fields keep 24px left/right insets, and its footer bottom inset goes from 16px to 24px. The `保存信息` button now sits 24px from both the right and bottom edges, while its title begins 24px from the top and left. The scrollable form still keeps its action row fixed.
- **The About information card is corrected too.** The About header uses 24px top and right insets, and the facts card uses 24px left, right and bottom insets instead of 30px sides / 28px bottom. The title, close button and information card now share the same 24px boundary. The centered wordmark, brand rule, tagline, version/GitHub card, no-logo rule and product-facts-only content are unchanged.
- **The remaining dialog families are normalized.** Notification Center header/list/footer areas, Verify, Archive manager header/scroll/actions, AI Access, Trust review, Delete Folder, Rename/Move, New Folder, secondary settings dialogs, Update, About, Patrol Details and the historical-notification fallback all place their primary content on the same 24px four-side boundary. Close buttons that previously used negative margins to escape a padded dialog now align by their 32px hit box. Labels, inputs, section spacing, content-to-action spacing, dialog width ranges, copy, colors, control sizes, interactions and data are unchanged.
- **The rule is written into the formal design reference.** `design/vein-editor/README.md` now has a mandatory “弹窗四边留白规范（强制）” section covering all modal families, states, narrow layouts, scroll areas, close buttons and themes. `components-dialogs.html` adds the `comp-dialogs-13` rule note, taking the annotation total from 68 to 69. Temporary review pages and their preview server are removed after the approved change is synchronized.

## Compatibility and known limits

- This build changes desktop CSS, design tokens, existing UI regression assertions, design-reference documentation and version metadata. It does **not** change React component structure, state logic, user interactions, Rust sources, Tauri commands, persisted data, Markdown/vault formats, MCP permissions, encryption behavior or editor width behavior.
- All internal spacing between labels and inputs, between sections, and inside action groups remains unchanged. Changes are limited to outer safe-area insets and the position of close-button hit boxes inside that area.
- Tall dialogs still scroll within their existing height limits. The confirmed temporary design was used only for review and is not shipped.

## Important preview limitations

- **Preview only.** This is a local build; production/stable releases are disabled during development. This `0.2.0-preview.10` build was prepared for local installation and is not published to GitHub Releases.
- **Not signed or notarized.** Windows SmartScreen or macOS Gatekeeper may block the first launch. On macOS you can allow the app under “系统设置 → 隐私与安全性”, or open it from Finder; prompts vary by OS version. In-app updates use official GitHub Releases and verify `SHA256SUMS.txt` after download, but that is not code signing, notarization or a signed update manifest. Installation and restart always require confirmation.
- **Back up first.** Back up your vault (Markdown files, attachments and `.vein/config.toml`) and your local desktop configuration before installing or upgrading. Preview data formats and interfaces may change; do not use a preview as your only copy. Export an `.veinkey` recovery backup from 设置 → 加密密钥 if you rely on encrypted contents.
- **No bundled CLI.** The desktop installer does not include the separate `vein` CLI. Build it from source when you need the CLI or stdio MCP; the desktop app can host its own local HTTP/HTTPS MCP endpoints, disabled by default.
- **Desktop search scope.** `Ctrl/⌘ + K` searches notes already loaded in the desktop app; use `vein search` or MCP `vein_search` for full-text indexed search.

## Verification

- Frontend `pnpm typecheck` and `pnpm build` pass.
- Desktop UI regressions: `pnpm test:ui` — **44 passed, 0 failed** (about 79.1 seconds). The case count remains 44 because this style-only round adds no cases; the seven directly affected existing real-Chrome cases were strengthened with 24px geometry assertions and all pass in the full suite: Note Info titles start at 24px from top/left and fields and the save action sit 24px from the right/bottom boundaries; About close button and information-card edges sit at 24px; notification-center close button and first notice card use 24px insets; archive title/close/action buttons use 24px; the historical-patrol close button uses 24px; AI Access root padding is 24px.
- All 15 frontend pure-logic `.test.ts` files pass under Node's test runner: **110 passed, 0 failed**.
- No Rust sources changed in this style-only build, so Rust suites were not rerun for `0.2.0-preview.10`. The `0.2.0-preview.9` runtime result (108 passed) and desktop-crate run (98 passed / 1 pre-existing environment-permission failure / 1 ignored) remain historical records, not reruns for this build.
- Formal design: the main prototype and all affected component specimens are synchronized with the README mandatory modal-spacing rule and the `comp-dialogs-13` annotation (**69 annotations total**, all resolving). All **13 HTML pages** report **ISSUES 0** at 1440×900 and 1280×800 with no script errors, horizontal overflow or duplicate IDs. Temporary review pages and their preview server are removed; design version placeholders are `.10` and demo-next `.11`.

## Downloads

Use assets from the official GitHub Release page and verify them against `SHA256SUMS.txt`. Release names and asset filenames use English ASCII naming. No `0.2.0-preview.10` assets have been published to GitHub Releases; the local Windows installer build is for the current machine's evaluation only.

| Platform | Expected asset | Notes |
|---|---|---|
| Windows x64 | `vein-0.2.0-preview.10-windows-x64-setup.exe` | NSIS installer; requires the Microsoft Edge WebView2 Runtime (usually present on Windows 11) |
| Linux x64 | `vein-0.2.0-preview.10-linux-x64.deb` | Debian/Ubuntu package built on Ubuntu 22.04; requires the system WebKitGTK runtime and matching desktop dependencies |
| macOS (Intel and Apple Silicon) | `vein-0.2.0-preview.10-macos-universal.dmg` | Universal app image; unsigned and not notarized |

## Documentation

Release channels and version rules are documented in `docs/RELEASE.md`; setup and MCP connection details are in `docs/MCP_CLIENT_SETUP.md`. Issues and support guidance are in `SUPPORT.md`; report security vulnerabilities privately according to `SECURITY.md`.
