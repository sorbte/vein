# Vein `0.2.0-preview.5` · Preview

This is a **preview build** for development and evaluation. Vein currently publishes preview builds only; there is no production or stable release. The project is still under active development, so features, data formats, interfaces and performance may change. Actual publication status, files and checksums are listed on [GitHub Releases](https://github.com/sorbte/vein/releases); repository version bumps and local builds do not by themselves publish a release.

## What changed since `0.2.0-preview.4`

This build synchronizes the approved visual and interaction updates into the desktop frontend: the settings/editor spacing pass, the new brand mark and launch/about treatments, and the third-round interaction review fixes. It keeps the link and inline-encryption behavior delivered in `0.2.0-preview.4`.

- **Brand, launch, and About.** The new blue-to-violet folded-ribbon Vein mark is used as the color master on light and dark surfaces. It replaces the old black, white, and master logo files and is mirrored into the white rounded-plate app icon, browser favicon, and generated Tauri PNG/ICO/ICNS assets. The launch screen embeds the new mark with a subtle breathing animation, a light sheen travelling along its outline, and a blue/violet halo; the rotating copy, slow-launch copy, progress track, and reduced-motion behavior remain. The About dialog no longer shows a logo or app icon and contains only the software name, one-line description, actual version, and a GitHub repository link.
- **Settings and editor spacing.** Main settings and secondary settings dialogs share a 24px inner safe area, 16px gaps, a 32px header, and a 40px navigation/panel-head row rhythm. The editor uses symmetric 16px horizontal gutters in its top and bottom bar, 16px vertical and 32px horizontal paper gutters, a 16px gap under the note title, a 16px empty-state inset, and no extra scroll gap above the footer. Control heights, font sizes, and the small/medium/large scale are unchanged.
- **Editor toolbar no longer overlaps its actions.** The desktop layout previously estimated each icon button at 28px while medium icon buttons are actually 32px; the accumulated error pushed the “更多编辑操作” overflow trigger underneath the edit/read switch. The toolbar now reads `--control-height`, group gap, separator width, padding, and overflow-trigger dimensions from the rendered computed style; block-picker and heading-picker widths remain measured from the DOM. The overflow menu, keyboard behavior, nested table picker, and ResizeObserver remain intact.
- **Narrow library rail keeps all four tools visible.** At the 180px minimum width the “笔记库” title plus four 32px tools need about 193px. The library header is now a width container: below its title threshold the column label yields and the search, archive, filter, and new-folder buttons stay right-aligned and fully visible; the title returns at 220px. Tool sizes, icons, and hit areas are unchanged.
- **Theme switching is immediate.** The artificial 440ms (100ms with reduced motion) pending timer and spinner were removed from both the design prototype and the desktop settings dialog. Choosing follow-system, dark, or light applies the theme and commits the checked state immediately. Persistence, rollback on failure, system-theme listening, and localStorage handling are preserved; local edit/read and notification filters do not show fake loading either.
- **Loading appears only for real asynchronous work.** Persisted settings switches (stdio, HTTP, HTTPS, scheduled patrol, notification options, tray residency, autostart, and the auto-update switch backed by its real Promise) keep their optimistic target state while showing an in-thumb spinner, `aria-busy`, and temporary repeat-click lock until each request settles. MCP write-permission checkbox rows show a trailing spinner only on the option being written and lock only that row; other permissions remain usable. Key-status reads and encrypted-content “正在解密…” states gain matching small rings. `prefers-reduced-motion` stops the animation while preserving state text, the static ring, and accessibility attributes.
- **Write-permission select.** The stdio, HTTP, and HTTPS write-permission triggers use the standard 200px width instead of widening to 240px; long summaries stay on one line with an ellipsis, the chevron does not get pushed out, and the full summary remains in the tooltip/title. The expanded list can independently use at least 240px when its options carry right-hand hints, so labels and hints stay readable. Lists without hints remain aligned with the 200px trigger.

## Compatibility and known limits

- This build changes desktop frontend styles, components, icon assets, and documentation/version metadata only. It does not change the Rust backend, keystore format, Markdown/vault format, or MCP permissions.
- Existing encrypted fields, empty labels, key export/import, legacy `vein-secret` fenced blocks, and note data remain compatible. No vault migration is required.
- The updated Tauri PNG/ICO/ICNS icon files were generated from the new app-icon SVG and checked as images; a live Windows taskbar/tray refresh with the newly installed binary is not separately recorded here.
- Automated loading checks run against the built browser frontend and native-command mocks. The new key-reading and decryption spinner frames were not manually clicked inside a real native WebView/DPAPI environment in this pass; existing native key/backup/encryption commands remain covered by Rust tests.
- The design reference in `design/vein-editor` was synchronized for the narrow library, immediate theme control, switch/choice loading, key/decryption loading frames, and 200px trigger / 240px hint-list examples. The design directory remains excluded from Git; its component index now lists 95 top-level examples plus 78 icons.

## Important preview limitations

- **Preview only.** This is a local build; production/stable releases are disabled during development. This `0.2.0-preview.5` build was prepared for local installation and is not published to GitHub Releases.
- **Not signed or notarized.** Windows SmartScreen or macOS Gatekeeper may block the first launch. On macOS you can allow the app under “System Settings → Privacy & Security”, or open it from Finder; prompts vary by OS version. In-app updates use official GitHub Releases and verify `SHA256SUMS.txt` after download, but that is not code signing, notarization or a signed update manifest. Installation and restart always require confirmation.
- **Back up first.** Back up your vault (Markdown files, attachments and `.vein/config.toml`) and your local desktop configuration before installing or upgrading. Preview data formats and interfaces may change; do not use a preview as your only copy. Export an `.veinkey` recovery backup from 设置 → 加密密钥 if you rely on encrypted contents.
- **No bundled CLI.** The desktop installer does not include the separate `vein` CLI. Build it from source when you need the CLI or stdio MCP; the desktop app can host its own local HTTP/HTTPS MCP endpoints, disabled by default.
- **Desktop search scope.** `Ctrl/⌘ + K` searches notes already loaded in the desktop app; use `vein search` or MCP `vein_search` for full-text indexed search.

## Verification

- Frontend `pnpm typecheck` and `pnpm build` pass.
- All 15 frontend pure-logic `.test.ts` files pass under Node's test runner: 110 passed, 0 failed (including the 12 files under `src/lib`: 69 passed). `editorLayout.test.ts` checks the measured 32px toolbar metrics and retains a regression proving the old 28px estimate underestimates required width.
- Desktop UI regressions: `pnpm test:ui` — 39 passed, 0 failed. New or updated coverage includes the facts-only About dialog, toolbar fit at 1440/1280/1200/1101 with the utility rail open, narrow-library title yielding at 180px and restoring at 220px, immediate theme switching with no pending/busy observer hit, persisted switch pending state with the in-thumb `page-spin` ring, auto-update pending until its native Promise resolves, permission-row pending lock, key/decryption loading indicators, and the 200px trigger / 240px hint-menu width rules.
- Real Chrome checks on the built frontend at 1440×900, 1280×800, 1340×900, 1200×800, 1101×640 and 1100×640 covered toolbar bounds, modal spacing, narrow-library behavior, light/dark theme application, select geometry, About without images, and switch/permission pending state. Rust workspace tests were not rerun for this UI-only change; no Rust source changed in this build.

## Downloads

Use assets from the official GitHub Release page and verify them against `SHA256SUMS.txt`. Release names and asset filenames use English ASCII naming.

| Platform | Expected asset | Notes |
|---|---|---|
| Windows x64 | `vein-0.2.0-preview.5-windows-x64-setup.exe` | NSIS installer; requires the Microsoft Edge WebView2 Runtime (usually present on Windows 11) |
| Linux x64 | `vein-0.2.0-preview.5-linux-x64.deb` | Debian/Ubuntu package built on Ubuntu 22.04; requires the system WebKitGTK runtime and matching desktop dependencies |
| macOS (Intel and Apple Silicon) | `vein-0.2.0-preview.5-macos-universal.dmg` | Universal app image; unsigned and not notarized |

## Documentation

Release channels and version rules are documented in `docs/RELEASE.md`; setup and MCP connection details are in `docs/MCP_CLIENT_SETUP.md`. Issues and support guidance are in `SUPPORT.md`; report security vulnerabilities privately according to `SECURITY.md`.
