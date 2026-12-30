# Vein `0.2.0-preview.4` · Preview

This is a **preview build** for development and evaluation. Vein currently publishes preview builds only; there is no production or stable release. The project is still under active development, so features, data formats, interfaces and performance may change. Actual publication status, files and checksums are listed on [GitHub Releases](https://github.com/sorbte/vein/releases); repository version bumps and local builds do not by themselves publish a release.

## What changed since `0.2.0-preview.3`

This build syncs the confirmed design changes for note links and inline encrypted content into the desktop editor.

- **Insert-link and edit-link forms.** Both flows share the compact two-field form (文本 / 链接 / 确定) with a dark primary confirm button, no clear X, no cancel button, and no legacy heading/status/key-hint rows. Inserting requires an inline caret or selection; the button is disabled without one. With a bare caret the editor immediately shows a real「链接」placeholder and both form fields update the placeholder label and target live; pressing Esc or clicking the toolbar insert control again cancels, removes the draft and restores the caret, while clicking outside removes the draft without reclaiming focus; confirming finalises it. With selected text, the selection is prefilled as the display text and replaced only on confirmation. Confirmation is rejected with an inline link-field error when the selected range sits inside an existing link, so nested links are never created and the original link is not rewritten. The link field starts empty, search results are never preselected, and the first ArrowDown/ArrowUp selects the first/last result. The existing-link form now also updates the link text and target live, restores the original values on cancel, and keeps the new values only on confirm. Popups anchor below the selection/placeholder or link.
- **Link styling and tail input.** Note links are blue without underlines (`#1f6feb` light / `#7aaaff` dark), with a light blue hover surface and a blue focus-visible outline; standalone HTML export uses the same blue, underline-free style. Typing at the end of a link label or immediately after the link now lands outside the link in ordinary text; typing in the middle still edits the label.
- **Inline encrypted content.** Inline fields (and the caret placeholder) are red text without a lock icon or underline, with a subtle red hover surface. The toolbar lock is disabled until an inline caret/selection exists. At a bare caret, clicking it immediately inserts a real DOM-only placeholder labelled「加密文本」at the caret; the popup's display field updates that placeholder live, cancel removes it and restores the caret, and a successful encrypted create replaces it with the real encoded field (failures stay inline and keep the placeholder removable). Selections keep the existing prefill/replace flow. The insert popup anchors below the caret/placeholder or selection, and the edit popup sits below the field. Empty labels remain valid and keep a clickable placeholder area. Typing at the end of an encrypted label, or just after the field, stays outside the field; middle typing still edits its display text.
- **Read-mode encrypted preview.** In edit mode hovering an encrypted field still shows only the edit/remove toolbar and opens the edit popup. In read mode it now shows a 260px read-only plaintext card (title 加密内容, tinted rounded content area, 28×28 copy icon). Copying writes the decrypted plaintext and changes the icon to a check with「已复制」. The card stays open while the pointer moves onto it and dismisses about 160 ms after leaving both field and card; scrolling inside the editor (including nested table/code scrollers via document capture), resizing, clicking outside, switching fields, switching back to edit mode, or unmounting closes it and resets the copy state. If the pointer stays over the field after an overlay closes, a small pointer move reopens the secret toolbar or read preview and re-anchors it. No edit controls are available in read mode.

## Compatibility and known limits

- This build changes desktop frontend UI/interaction and documents only. It does not change the Rust backend, keystore format, Markdown/vault format or MCP permissions.
- Existing encrypted fields, empty labels, key export/import and legacy `vein-secret` fenced blocks remain compatible. The storage/DOM lock-mark element is kept for compatibility but is visually hidden (`display:none`); empty labels keep a clickable inline-block placeholder.
- Previously noted design/software deviations that are not part of this change remain unchanged: the show/hide passphrase controls in key export/import stay in the software, the design prototype's application-menu/about version placeholders still show a placeholder version, and the archive source-folder label remains UI-only with the documented fallback after native restart.

## Important preview limitations

- **Preview only.** This is a local build; production/stable releases are disabled during development. This `0.2.0-preview.4` build was prepared for local installation and is not published to GitHub Releases.
- **Not signed or notarized.** Windows SmartScreen or macOS Gatekeeper may block the first launch. On macOS you can allow the app under “System Settings → Privacy & Security”, or open it from Finder; prompts vary by OS version. In-app updates use official GitHub Releases and verify `SHA256SUMS.txt` after download, but that is not code signing, notarization or a signed update manifest. Installation and restart always require confirmation.
- **Back up first.** Back up your vault (Markdown files, attachments and `.vein/config.toml`) and your local desktop configuration before installing or upgrading. Preview data formats and interfaces may change; do not use a preview as your only copy. Export an `.veinkey` recovery backup from 设置 → 加密密钥 if you rely on encrypted contents.
- **No bundled CLI.** The desktop installer does not include the separate `vein` CLI. Build it from source when you need the CLI or stdio MCP; the desktop app can host its own local HTTP/HTTPS MCP endpoints, disabled by default.
- **Desktop search scope.** `Ctrl/⌘ + K` searches notes already loaded in the desktop app; use `vein search` or MCP `vein_search` for full-text indexed search.

## Verification

- Frontend `pnpm typecheck` and `pnpm build` pass.
- All 15 frontend pure-logic `.test.ts` files pass under Node's test runner.
- Desktop UI regressions: `pnpm test:ui` — 33 passed, 0 failed (including the new caret-draft/live-sync/cancel checks, toolbar-toggle cancel/focus restoration, rejection of a selection inside an existing link without nesting, link and encrypted tail-boundary checks, red/blue no-underline computed styles, and read-mode plaintext preview/copy feedback).
- The Rust workspace suite was not rerun for this UI-only change; no Rust source changed in this build.

## Downloads

Use assets from the official GitHub Release page and verify them against `SHA256SUMS.txt`. Release names and asset filenames use English ASCII naming.

| Platform | Expected asset | Notes |
|---|---|---|
| Windows x64 | `vein-0.2.0-preview.4-windows-x64-setup.exe` | NSIS installer; requires the Microsoft Edge WebView2 Runtime (usually present on Windows 11) |
| Linux x64 | `vein-0.2.0-preview.4-linux-x64.deb` | Debian/Ubuntu package built on Ubuntu 22.04; requires the system WebKitGTK runtime and matching desktop dependencies |
| macOS (Intel and Apple Silicon) | `vein-0.2.0-preview.4-macos-universal.dmg` | Universal app image; unsigned and not notarized |

## Documentation

Release channels and version rules are documented in `docs/RELEASE.md`; setup and MCP connection details are in `docs/MCP_CLIENT_SETUP.md`. Issues and support guidance are in `SUPPORT.md`; report security vulnerabilities privately according to `SECURITY.md`.
