# Vein（知脉）

[English](README.md) | [中文](README.zh.md)

**A local-first, Markdown-native personal knowledge base for people and AI assistants.**

Vein keeps your notes as ordinary Markdown files on your computer. YAML frontmatter carries titles, tags, verification, freshness and trust information, while the note body stays readable in any text editor. The desktop app provides block editing and reading, a library with tabs, outlines, backlinks and a 3D graph. The `vein` CLI and MCP server let AI clients search, write, verify and review the same knowledge on demand. Full-text indexes are disposable, rebuildable caches, never a second copy of your knowledge.

## Status

- Current preview version in this repository: **`0.1.0-preview.12`** (local development build; published previews and downloadable assets are listed on [GitHub Releases](https://github.com/sorbte/vein/releases) — if `.12` is not yet published, the latest public preview remains `.11`). During development Vein publishes **preview builds only**; production/stable releases are disabled. Preview features, data formats and interfaces may change; back up your vault before upgrading.
- Preview builds are **not code-signed or notarized**. Windows SmartScreen or macOS Gatekeeper may block the first launch. On macOS you can allow the app under “System Settings → Privacy & Security”; the exact prompt depends on your OS version and is not guaranteed to succeed. The app can check official GitHub Releases manually or automatically (off by default), download the platform installer in the background and verify its SHA-256 against `SHA256SUMS.txt`; installation or restart always requires your confirmation and is never silent.
- No telemetry or cloud sync is included; the app does not upload your notes.

### Download

Get preview builds from [GitHub Releases](https://github.com/sorbte/vein/releases). Releases use English names (title `Vein <version> · Preview`, assets `vein-<version>-...`). The expected assets for `0.1.0-preview.12` are listed below; **check the Releases page for the assets that are actually available**, together with `SHA256SUMS.txt`.

| Platform | Expected file | Notes |
|---|---|---|
| Windows x64 | `vein-0.1.0-preview.12-windows-x64-setup.exe` | NSIS installer; requires the WebView2 Runtime (usually present on Windows 11) |
| Linux x64 | `vein-0.1.0-preview.12-linux-x64.deb` | Debian/Ubuntu package; requires the system WebKitGTK runtime |
| macOS (Intel and Apple Silicon) | `vein-0.1.0-preview.12-macos-universal.dmg` | Universal app image; unsigned and not notarized |

This is a development preview, not a production/stable release. Back up your vault and do not treat it as your only copy. A warning from SmartScreen or Gatekeeper does not mean the file was verified; use only assets from the official release page and check their checksums.

## Features

- **Markdown as the source of truth.** Notes are Markdown files with YAML frontmatter. Unknown frontmatter fields, line-ending style and body text are preserved; the search cache can be deleted and rebuilt.
- **Desktop workspace.** Tauri 2 + React 19 + TypeScript app with block editing and reading, headings, lists, tasks, quotes, callouts, code blocks, tables and dividers; toolbar, slash commands and `[[` link completion. A tabbed note library with folder groups (create folders, drag notes between groups with undo, and persisted empty custom folders), archive management, note metadata, rename/move, trust status, Markdown copy and single-note HTML export are included. The workspace also provides overlay scrollbars, per-tab editor/reading mode, side-panel state and article scroll position, paper-white/dark themes and global or per-note reading styles.
- **Connections and retrieval.** Wikilinks, block references, embeds and unresolved references; outline and live-derived backlink panels — click a backlink to jump to its exact paragraph in the source, or Ctrl/⌘-click to open it in a new tab; a searchable, zoomable 3D graph with filters and a node cap. `vein` CLI and MCP full-text search uses Tantivy with Chinese/English and code/error-code tokenization, tag/kind/freshness/trust filters and counts of omitted results. Desktop `Ctrl/⌘ + K` searches notes currently loaded in memory; use `vein search` or MCP `vein_search` for the indexed search.
- **Freshness and trust.** Independent verification and trust records (verifier type, basis, review date, expiry, superseded pointer and a trust review). For notes from non-human origins (import, scan, AI, legacy), body edits invalidate the trust review; human-authored notes are trusted by origin and ordinary edits do not demote them. Derived states such as `fresh`, `review_due`, `unverified`, `expired` and `inactive` are computed at read time. Default search returns only active, non-expired, effectively trusted notes.
- **AI access.** MCP over stdio and desktop-hosted local HTTP/HTTPS, all **disabled by default**. Read/search/folder listing are always available. The desktop write-permission multi-select independently manages **create**, **modify** and **delete**: none selected means read-only; stdio defaults to create + modify when enabled, HTTP/HTTPS default to read-only; toggling one capability never adds or clears another. Each endpoint persists its authoritative `permissions = [...]` list; legacy `mode` / `write_mode` tiers (`read-only` / `create-only` / `read-write`), `write_enabled` and `allow_delete` fields are still read for migration and written as conservative compatibility mirrors. Permanent deletion is **off by default** and controlled solely by the independent delete permission. Create gates `vein_create`; modify gates update, verify, trust, move and leases; delete gates delete preview and delete. A missing permission returns `READ_ONLY` with `details.reason = "permission_disabled"` and `required_permission`. HTTP and HTTPS are two independent local services: each has its own switch, Bearer access token, independent permissions, listen address/port and copyable client configuration; HTTPS additionally has its own TLS certificate (auto-generated on first enable when none is supplied). HTTP listens on loopback only; HTTPS can bind a non-loopback address once TLS is configured. Eleven tools cover search, read, folder listing, create, update, verify, trust, move, delete preview, delete and optional task leases. `vein_delete` requires a `preview_token` from the read-only `vein_delete_preview` tool (bound to the note id and revision, valid for 10 minutes); the AI must show the preview to the user and wait for explicit confirmation before deleting, and the token itself is not user consent. Write tools return a `receipt` (`summary`, `target`, `changed`, `warnings` and more), and tool errors include `hint`, `retryable` and, where known, a `field`. The server also exposes an MCP prompt `skill` (commonly `/skill`) and declares note naming rules: `title` lives only in frontmatter, bodies must not repeat it as an H1 and start sections at `##`, and a note can belong to a `folder` grouping chosen from `vein_folders` or created by passing a new folder name. Writes use `expected_revision`, a vault lock, atomic replacement and idempotency keys.
- **Portable agent skill.** [`skills/vein-knowledge/SKILL.md`](skills/vein-knowledge/SKILL.md) gives AI clients a repeatable workflow for ingesting and organizing articles in Vein: search before writing, high-signal metadata, honest verify/trust steps, precise wikilinks, and post-write retrieval checks. The same text is served as the MCP `skill` prompt, so prompt-capable clients can invoke `/skill`; installation notes for skill-file clients are in [`skills/README.md`](skills/README.md).
- **Local runtime.** Read-only background patrol (review/expiry/trust, link and index health), in-app notifications with a secondary patrol-detail view, system notifications, tray residency and login autostart. The app menu provides update checks and a compact About dialog; preview update checks and downloads are verified and only install after confirmation. Patrol never edits notes, verifies notes or calls AI. Settings, tokens, TLS material and updater state live in the per-user desktop config, not in the vault.

## How it fits together

```text
People ─────── desktop app (Tauri 2 + React 19) ──┐
AI clients ─── MCP over stdio (vein process) ──────┤
AI clients ─── HTTP/HTTPS MCP (desktop-hosted) ───┼── vein-core (NoteService) ──► Markdown vault (source of truth)
Scripts ────── vein CLI ──────────────────────────┘                                └── rebuildable caches (Tantivy, manifest, link graph)
```

The CLI, MCP server and desktop app share one `vein-core` service and one Markdown vault. Configuring MCP alone does not make an AI automatically remember; add a client instruction such as “search Vein before technical tasks”.

## Quick start

### Run from source

You need Rust stable (`rust-version = "1.95"` or newer), Node.js 24, pnpm 11.21.0, and the Tauri 2 system prerequisites for your platform. See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) for details and the Linux package list.

```sh
git clone https://github.com/sorbte/vein.git
cd vein/crates/vein-desktop
pnpm install --frozen-lockfile
pnpm tauri dev
```

To build an unpacked development binary, run `pnpm tauri build --no-bundle` in the same directory; output goes to the repository's `target/release/` and reports the `development` channel. To use MCP over stdio from source, build the CLI at the repository root:

```sh
cargo build --release -p vein-cli
```

The resulting `vein` (`vein.exe` on Windows) is in `target/release/`. The current release workflow packages desktop installers only and does not ship the CLI; with an installer alone, use the desktop-hosted HTTP/HTTPS MCP.

On first launch the desktop app shows a fixed 680 × 520 setup window instead of creating or opening anything automatically. Its default candidate is the `Vein` folder under your system Documents directory; you can choose another empty folder or an existing vault, and only confirming the choice writes files. The chosen location is remembered in `vault-location.json` in the per-user app config directory. Later launches open that vault directly; change it under **Settings → Data & Index → Vault location**. `--vault <DIR>` or `VEIN_VAULT` bypasses the saved choice and attempts to open the given directory directly. A genuinely new vault gets `.vein/config.toml`, `notes/`, `assets/` and one editable, archivable welcome note. The CLI requires initialization first:

```sh
vein --vault "<ABSOLUTE_VAULT_PATH>" init
vein --vault "<ABSOLUTE_VAULT_PATH>" doctor
```

## Documentation

The detailed documentation is primarily in Chinese:

- [docs/README.md](docs/README.md) — documentation map
- [docs/USER_GUIDE.md](docs/USER_GUIDE.md) — installation, desktop workflows, backup and preview limitations
- [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) — prerequisites, development, builds, tests and CI
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — components, vault model, indexing, MCP, permissions and security boundaries
- [docs/MCP_CLIENT_SETUP.md](docs/MCP_CLIENT_SETUP.md) — AI client setup, tools, HTTP/HTTPS and TLS
- [docs/RELEASE.md](docs/RELEASE.md) — channels, version rules and release workflow
- [CONTRIBUTING.md](CONTRIBUTING.md) · [SECURITY.md](SECURITY.md) · [SUPPORT.md](SUPPORT.md) · [CHANGELOG.md](CHANGELOG.md)

## Contributing and security

Contributions and issue reports are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) first. Report security issues privately as described in [SECURITY.md](SECURITY.md); do not open a public issue for an unfixed vulnerability.

## License

Licensed under either [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE), at your option. SPDX: `MIT OR Apache-2.0`.

Copyright © 2026 Vein contributors
