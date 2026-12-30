# Vein `0.2.0-preview.3` · Preview

This is a **preview build** for development and evaluation. Vein currently publishes preview builds only; there is no production or stable release. The project is still under active development, so features, data formats, interfaces and performance may change. Actual publication status, files and checksums are listed on [GitHub Releases](https://github.com/sorbte/vein/releases); repository version bumps and local builds do not by themselves publish a release.

## What changed since `0.2.0-preview.2`

This is a focused bug-fix build for the toolbar Insert-link search selection. The wider UI alignment delivered in `0.2.0-preview.2` remains unchanged. The installed desktop application was updated locally; the public release channel remains `0.1.0-preview.12`.

- **Insert-link results no longer start with the first candidate selected.** After typing a query, the result list loads with no row highlighted and no selected check. `aria-activedescendant` is unset and the status row stays hidden until the user makes a choice. This now matches the annotated design prototype.
- **Keyboard selection still works as expected.** Starting from no selection, the first ArrowDown selects the first result and the first ArrowUp selects the last; subsequent arrow presses cycle through the list. Enter inserts the highlighted candidate, or the raw input when nothing is selected. Loading, the 180ms debounce, stale-result protection, no-match copy, Escape, the clear button and pointer selection are unchanged.
- **Scope.** Only the toolbar Insert-link search was changed. The existing hover-pencil Edit-link form, its candidate default/selection behaviour, other selects/dialogs and all unmarked areas were left untouched.
- **Coverage.** The existing Insert-link UI regression now first asserts zero selected rows, zero checks, no `aria-activedescendant` and a hidden status row after the results load. It then exercises ArrowDown selection, pointer selection, multi-result ArrowUp/ArrowDown navigation from no selection, and the stale-query state. Design and built frontend were also checked directly at 1440×900 with the query `c`: both showed 0 selected / 0 checks initially and exactly 1 selected / 1 check after ArrowDown.

## Compatibility and known limits

- This preview is UI-only and adds no backend metadata schema or vault-format change. The archive source-folder label remains a UI-side value with existing fallback limits after a native restart; see the `0.2.0-preview.2` release notes below in the changelog.
- The show/hide passphrase buttons in key export/import remain a software usability enhancement that the current design does not show. They were intentionally kept; this fix does not change them.
- Existing keystores, encrypted inline fields and legacy `vein-secret` fenced blocks are unchanged from `0.2.0-preview.1`/`.2`.
- The design prototype's application-menu/about version placeholders still show an older version than the software; that design-side cleanup is not part of this build.

## Important preview limitations

- **Preview only.** This is a local build; production/stable releases are disabled during development. This `0.2.0-preview.3` build was prepared for local installation and is not published to GitHub Releases.
- **Not signed or notarized.** Windows SmartScreen or macOS Gatekeeper may block the first launch. On macOS you can allow the app under “System Settings → Privacy & Security”, or open it from Finder; prompts vary by OS version. In-app updates use official GitHub Releases and verify `SHA256SUMS.txt` after download, but that is not code signing, notarization or a signed update manifest. Installation and restart always require confirmation.
- **Back up first.** Back up your vault (Markdown files, attachments and `.vein/config.toml`) and your local desktop configuration before installing or upgrading. Preview data formats and interfaces may change; do not use a preview as your only copy. Export an `.veinkey` recovery backup from 设置 → 加密密钥 if you rely on encrypted contents.
- **No bundled CLI.** The desktop installer does not include the separate `vein` CLI. Build it from source when you need the CLI or stdio MCP; the desktop app can host its own local HTTP/HTTPS MCP endpoints, disabled by default.
- **Desktop search scope.** `Ctrl/⌘ + K` searches notes already loaded in the desktop app; use `vein search` or MCP `vein_search` for full-text indexed search.

## Verification

- Frontend `pnpm typecheck` and `pnpm build` pass.
- Desktop UI regressions: `pnpm test:ui` — 29 passed, 0 failed.
- Direct 1440×900 checks of both the design prototype and the built frontend confirmed the annotated state: before any user selection, 0 rows selected, 0 checks, no `aria-activedescendant`, status hidden; after ArrowDown, exactly 1 row highlighted and checked.
- No Rust source changed for this fix; the Rust workspace suite was last run on `0.2.0-preview.1`. Native file-picker, DPAPI and real-vault write operations were not manually re-tested here.

## Downloads

Use assets from the official GitHub Release page and verify them against `SHA256SUMS.txt`. Release names and asset filenames use English ASCII naming.

| Platform | Expected asset | Notes |
|---|---|---|
| Windows x64 | `vein-0.2.0-preview.3-windows-x64-setup.exe` | NSIS installer; requires the Microsoft Edge WebView2 Runtime (usually present on Windows 11) |
| Linux x64 | `vein-0.2.0-preview.3-linux-x64.deb` | Debian/Ubuntu package built on Ubuntu 22.04; requires the system WebKitGTK runtime and matching desktop dependencies |
| macOS (Intel and Apple Silicon) | `vein-0.2.0-preview.3-macos-universal.dmg` | Universal app image; unsigned and not notarized |

## Documentation

Release channels and version rules are documented in `docs/RELEASE.md`; setup and MCP connection details are in `docs/MCP_CLIENT_SETUP.md`. Issues and support guidance are in `SUPPORT.md`; report security vulnerabilities privately according to `SECURITY.md`.
