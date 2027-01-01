# Vein `0.4.0-preview.1` · Preview

This is a **preview build** for development and evaluation. Vein publishes preview builds only; there is no production or stable release. Features, data formats, interfaces and performance may change. `0.4.0-preview.1` was built and verified locally on Windows x64 and is **not published yet**; the latest public preview is `0.3.0-preview.1`. Actual publication status, files and checksums are listed on [GitHub Releases](https://github.com/sorbte/vein/releases); repository version bumps and local builds do not by themselves publish a release.

## What changed

- **Chinese / English interface language.** Settings → Appearance now starts with an **Interface language** control offering 中文 (default) and English. Selecting a language applies immediately to menus, settings pages, editor tools and popovers, dialogs, the launch and first-run screens, graph labels, native window titles and the system-tray menu, and is saved in local desktop settings (`[ui].language`) so the next launch keeps it. The setting is independent of themes and reading styles; the control keeps the existing 24 px dialog safe area, control sizing and dark/light appearance.
- **Defaults, persistence and repair.** Existing configs without `[ui].language` load as Chinese. English is stored as `"en"`, Chinese as `"zh-CN"`. A hand-edited invalid value is normalized back to Chinese at startup and written back so later settings saves are not blocked. Older desktop versions ignore the key and keep their Chinese interface; saving other settings preserves unknown fields.
- **User data is not rewritten by a language switch.** Note bodies, filenames, frontmatter, folder names, the keystore and other user data stay unchanged. Custom folder names are always shown verbatim, even when they match a dictionary key. Untitled new notes keep the canonical persisted fallback `未命名笔记` while the UI displays the localized placeholder; demo and seed note content is not translated.
- **Carried fixes.** This release also includes `0.3.1-preview.1`'s Windows installer branding, in-place update and passive installer-launch fixes.

## Compatibility and known limits

- **No data or schema migration.** Existing notes, vault configuration, keystore, settings and installation directory are preserved. Language preference lives in the local desktop settings file, not in the vault.
- **Backend-generated text can remain Chinese.** System/patrol notification bodies, patrol-generated summaries and low-level backend error strings are not localized. Errors or cached status text that were already displayed before a language switch can keep the previous language until the panel is reopened or refreshed.
- **Startup hint before the runtime snapshot.** The launch screen and first-run onboarding use a local stored language hint before the native runtime snapshot is available; when that hint is missing or stale they show Chinese first and update after the snapshot is ready.
- **Preview only.** `0.4.0` is the current minor target line because the interface language is a new user-visible capability; `0.3.1` was a local-only revision line superseded by this build. Production/stable releases are disabled during development.
- **Not signed or notarized.** Windows SmartScreen or macOS Gatekeeper may block the first launch. In-app updates use official GitHub Releases and verify `SHA256SUMS.txt` after download, but that is not code signing, notarization or a signed update manifest. Nothing installs or restarts without your confirmation.
- **Back up first.** Back up your vault (Markdown files, attachments and `.vein/config.toml`) and local desktop configuration before upgrading. Export an `.veinkey` recovery backup from 设置 → 加密密钥 if you rely on encrypted contents.

## Verification

- Build: `node scripts/build-release.mjs` produced `target/release-artifacts/vein-0.4.0-preview.1-windows-x64-setup.exe` (17,898,056 bytes; SHA-256 `c94b601f9f78e88efb2ffcccf36db860abe9e9d37b4c6edf59b7a2fb010049c7`); installer `FileVersion` and `ProductVersion` report `0.4.0-preview.1`; the release executable reports the same version.
- Local update: the installer was applied passively with `/P /UPDATE /R` over the locally installed `0.3.1-preview.1`. The running app was relaunched from the original `%LOCALAPPDATA%\知脉` location; the installed `vein-desktop.exe` reports `FileVersion`/`ProductVersion` `0.4.0-preview.1` (65,274,873 bytes; SHA-256 `cb06079780b8e5fed04c0ac79292a35cee13c7cf147f6b8fe2a0c01c146244c4`), the uninstall entry reports `DisplayVersion` `0.4.0-preview.1`, and the bundled `WebView2Loader.dll` is unchanged. The previously stored `desktop-settings.toml` had no language key and the app opened in Chinese by default.
- Automated checks: `cargo fmt --all -- --check` passed; `cargo clippy -p vein-runtime -p vein-desktop --all-targets --locked -- -D warnings` passed; `cargo test -p vein-runtime settings --lib --locked -- --test-threads=1` ran 23 tests, all passed (including default/validation/round-trip/stale-preferences coverage); `cargo test -p vein-desktop --test shell_contract --locked -- --test-threads=1` ran 6 tests, all passed; `cargo test -p vein-desktop --lib --locked -- --test-threads=1` ran 102 tests: 100 passed, 1 ignored (network-only live GitHub check), and 1 pre-existing Windows environment-privilege failure (`vault_location::tests::failed_copy_removes_partial_target_and_leaves_source`, OS error 1314), unchanged by this release, with the new native-chrome label test passing.
- Frontend: `pnpm typecheck` and `pnpm build` passed. All 19 pure-logic `.test.ts` files passed (142 tests), including new language normalization, placeholder, folder-display-name and backlink-label tests. `pnpm test:ui` passed all 63 real-browser UI tests on the final build, including default Chinese, immediate switch to English across settings and editor chrome, runtime-settings persistence across reload while a note title stays unchanged, switching back to Chinese, and repair of an invalid persisted language followed by a successful save.
- Design review: the confirmed temporary language-settings draft was synced to both formal local design prototypes (`editor.html` and `components-dialogs.html`) with the 24 px safe area and 196 px segmented control, verified in a real rendered layout, and the temporary draft/index entry was removed. Design materials are local and not part of this repository.
- Independent review: a separate read-only review found two major issues (custom folder names being translated, and missing dynamic Cron field labels in English); both were fixed and rechecked. Remaining notes were minor; no known blocker remains.
- Manual limit: the installed native app was verified for version, defaults and relaunch, and the language switch is covered by browser tests against the production bundle plus Rust unit tests for native labels; the real native WebView/DPAPI environment was not clicked through manually for each language state.

## Downloads

When published, expected assets (actual files and checksums will be listed on [GitHub Releases](https://github.com/sorbte/vein/releases); the latest public preview remains `0.3.0-preview.1` until then):

| Platform | Expected asset | Notes |
|---|---|---|
| Windows x64 | `vein-0.4.0-preview.1-windows-x64-setup.exe` | NSIS installer; requires the Microsoft Edge WebView2 Runtime (usually present on Windows 11) |
| Linux x64 | `vein-0.4.0-preview.1-linux-x64.deb` | Debian/Ubuntu package; requires the system WebKitGTK runtime and matching desktop dependencies |
| macOS (Intel and Apple Silicon) | `vein-0.4.0-preview.1-macos-universal.dmg` | Universal app image; unsigned and not notarized |
| CLI (Windows/Linux/macOS) | `vein-cli-0.4.0-preview.1-*` | Lightweight packages; no desktop binaries or runtime |
| Checksums | `SHA256SUMS.txt` | SHA-256 manifest generated for the release assets |

## Documentation

Release channels and version rules are documented in `docs/RELEASE.md`; setup and MCP connection details are in `docs/MCP_CLIENT_SETUP.md`. Interface language behavior and limits are described in `docs/USER_GUIDE.md` and `docs/COMPATIBILITY.md`. Issues and support guidance are in `SUPPORT.md`; report security vulnerabilities privately according to `SECURITY.md`.
