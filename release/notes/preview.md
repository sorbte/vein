# Vein `0.3.1-preview.1` · Preview

This is a **preview build** for development and evaluation. Vein publishes preview builds only; there is no production or stable release. Features, data formats, interfaces and performance may change. `0.3.1-preview.1` was built and verified locally on Windows x64 and is **not published yet**; the latest public preview is `0.3.0-preview.1`. Actual publication status, files and checksums are listed on [GitHub Releases](https://github.com/sorbte/vein/releases); repository version bumps and local builds do not by themselves publish a release.

## What changed

This revision fixes Windows installer branding and the update flow.

- **Branded installer and uninstaller.** The Windows NSIS installer and the generated uninstaller now use the Vein app icon instead of the default NSIS icon. The installed app icon is unchanged.
- **Updates stay in the existing installation.** When an older Vein installation is detected, the installer pins the registered install directory, skips the directory selection page, and no longer shows the reinstall/uninstall choice page. It silently uninstalls the old version in place and installs the new version in the same directory within one installer run; it does not create a second installation in another folder or drive.
- **One-click update from the app.** On Windows, clicking “重启并安装” now starts the installer in passive mode. The installer automatically uninstalls the previous version, installs the new version in the original location and reopens Vein when it finishes, without a manual uninstall step or a second installer launch. Auto-update still only checks, downloads and verifies until you confirm.
- **Rollback on failure.** Before removing the old version, the installer backs up the root-level files of the previous installation next to it. If uninstalling, copying or installing fails or is cancelled, the backup and the uninstall registry entry are restored; the backup is removed after a successful update. If the previous installation has no uninstaller, files are replaced in place instead of skipping the update silently.

## Compatibility and known limits

- **No schema or data migration.** Notes, settings, shortcuts and the existing install directory are preserved; vault and desktop configuration locations do not change.
- **Windows-only installer behavior.** The automatic in-place uninstall/reinstall and automatic reopening apply to the Windows NSIS installer. Linux and macOS keep their system install flows and still ask you to finish installation and reopen the app yourself.
- **Preview only.** Production/stable releases are disabled during development. Local verification was performed on Windows x64; Linux and macOS assets are built by their native GitHub Actions runners.
- **Not signed or notarized.** Windows SmartScreen or macOS Gatekeeper may block the first launch. In-app updates use official GitHub Releases and verify `SHA256SUMS.txt` after download, but that is not code signing, notarization or a signed update manifest. Nothing installs or restarts without your confirmation; the installer still shows its progress and failure messages.
- **Back up first.** Back up your vault (Markdown files, attachments and `.vein/config.toml`) and local desktop configuration before upgrading. Export an `.veinkey` recovery backup from 设置 → 加密密钥 if you rely on encrypted contents.

## Verification

- Build: `node scripts/build-release.mjs` produced `target/release-artifacts/vein-0.3.1-preview.1-windows-x64-setup.exe` (17,872,005 bytes; SHA-256 `986fc5c4043784f270a9f5c7c243feb337f84267082f5c36ded1b2171a63d1b2`); installer `FileVersion` and `ProductVersion` report `0.3.1-preview.1`, and the build completed without NSIS warnings.
- Installer branding: the associated icon of the built installer, the installed uninstaller and the installed app all match the Vein app icon source (extracted 32×32 images are identical), whereas the previous installer showed the default NSIS icon.
- End-to-end update: on this Windows machine the previous locally installed `0.2.0-preview.14` (at `%LOCALAPPDATA%\知脉`) was updated by running the new installer with the same arguments used by the app (`/P /UPDATE /R`) plus an unrelated `/D=` target. The installer exited with code 0, the registry still has a single Vein entry pointing to the original directory with `DisplayVersion` `0.3.1-preview.1`, the `/D=` target directory was not created, the Start menu and desktop shortcuts still target that executable, and the updated app was started by the installer. Applying the final installer again over `0.3.1-preview.1` with the same arguments plus another `/D=` target also exited with code 0, left no backup directory and did not create the `/D=` target; the installed `vein-desktop.exe` reports `FileVersion`/`ProductVersion` `0.3.1-preview.1` (SHA-256 `0d07b3afaa11fa23511526ee86159834ad07113242f951c407cf9100d79a6ea9`) and the app was started again by the installer.
- Rollback: an isolated test product (`VeinRollbackTest`, built through a temporary Tauri config override and removed afterwards) was installed fresh, then its uninstaller was replaced with a fake that deletes `vein-desktop.exe` and `WebView2Loader.dll` and exits with code 1. The update installer exited with code 1, restored both files with identical SHA-256 hashes, restored the uninstall registry entry at the original location and removed the backup directory. The test product's files, shortcuts and registry entries were removed after the check.
- Automated checks: `node scripts/release-meta.mjs` passed; `cargo fmt --all -- --check` passed; `cargo clippy -p vein-desktop --all-targets --locked -- -D warnings` passed; `cargo test -p vein-desktop --all-targets --locked -- --test-threads=1` ran 101 tests with 99 passed, 1 failed and 1 ignored (network-only live GitHub test). The single failure is the pre-existing Windows environment-privilege limitation in `vault_location::tests::failed_copy_removes_partial_target_and_leaves_source` (OS error 1314), unchanged by this release. `pnpm typecheck` and `pnpm build` passed during the installer build; `node --test src/lib/updateDisplay.test.ts` passed 2/2 and `pnpm test:ui` passed 61/61. The new updater unit test `updater::tests::windows_installer_command_is_passive_update_with_relaunch` passed and checks the arguments placed on the Windows installer command.
- Manual wizard limit: the interactive double-click wizard was not clicked through with desktop automation in this environment; its page sequence was verified from the compiled NSIS template (reinstall page removed; directory page skipped when an existing installation is detected), while the passive in-app update path was exercised end to end as described above.

## Downloads

When published, expected assets (actual files and checksums will be listed on [GitHub Releases](https://github.com/sorbte/vein/releases); the latest public preview remains `0.3.0-preview.1` until then):

| Platform | Expected asset | Notes |
|---|---|---|
| Windows x64 | `vein-0.3.1-preview.1-windows-x64-setup.exe` | NSIS installer; requires the Microsoft Edge WebView2 Runtime (usually present on Windows 11) |
| Linux x64 | `vein-0.3.1-preview.1-linux-x64.deb` | Debian/Ubuntu package; requires the system WebKitGTK runtime and matching desktop dependencies |
| macOS (Intel and Apple Silicon) | `vein-0.3.1-preview.1-macos-universal.dmg` | Universal app image; unsigned and not notarized |
| CLI (Windows/Linux/macOS) | `vein-cli-0.3.1-preview.1-*` | Lightweight packages; no desktop binaries or runtime |
| Checksums | `SHA256SUMS.txt` | SHA-256 manifest generated for the release assets |

## Documentation

Release channels and version rules are documented in `docs/RELEASE.md`; setup and MCP connection details are in `docs/MCP_CLIENT_SETUP.md`. Issues and support guidance are in `SUPPORT.md`; report security vulnerabilities privately according to `SECURITY.md`.
