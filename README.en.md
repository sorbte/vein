# Vein（知脉）

**A local-first, Markdown-native personal knowledge base for people and AI assistants.**

Vein keeps your notes as ordinary Markdown files on your computer. YAML frontmatter carries titles, tags, verification, freshness and trust information, while the note body stays readable in any text editor. The desktop app provides block editing and reading, a library with tabs, outlines, backlinks and a 3D graph. The `vein` CLI and MCP server let AI clients search, write, verify and review the same knowledge on demand. Full-text indexes are disposable, rebuildable caches, never a second copy of your knowledge.

## Status

- Current production channel: **`0.1.0` small-scope production release**, prioritising Windows for individuals and small teams. Current preview channel: **`0.1.0-preview.7`**. The production release is not broad GA: real user vaults have not been validated by the publisher, and the Linux/macOS installers are built by CI without item-by-item manual native desktop validation. Back up your vault and keep an older installer for rollback before upgrading or trying it.
- Both production and preview builds are **not code-signed or notarized and have no auto-update**. Windows SmartScreen or macOS Gatekeeper may block the first launch. On macOS you can allow the app under “System Settings → Privacy & Security”; the exact prompt depends on your OS version and is not guaranteed to succeed.
- No telemetry or cloud sync is included; the app does not upload your notes.

### Download

Get release assets from [GitHub Releases](https://github.com/sorbte/vein/releases); **check the Releases page for the assets actually available and their Latest/Pre-release status**, together with `SHA256SUMS.txt`:

| Platform | Production `0.1.0` (Windows first) | Preview `0.1.0-preview.7` | Notes |
|---|---|---|---|
| Windows x64 | `vein-0.1.0-windows-x64-setup.exe` | `vein-0.1.0-preview.7-windows-x64-setup.exe` | NSIS installer; requires the WebView2 Runtime (usually present on Windows 11); currently the best-covered platform |
| Linux x64 | `vein-0.1.0-linux-x64.deb` | `vein-0.1.0-preview.7-linux-x64.deb` | CI-built Debian/Ubuntu package; requires the system WebKitGTK runtime; native desktop experience not manually validated |
| macOS (Intel and Apple Silicon) | `vein-0.1.0-macos-universal.dmg` | `vein-0.1.0-preview.7-macos-universal.dmg` | CI-built universal image; native desktop experience not manually validated; unsigned and not notarized |

The small-scope production release should be tried only on recoverable data: back up your vault and configuration and do not treat it as your only copy. A warning from SmartScreen or Gatekeeper does not mean the file was verified; use only assets from the official release page and check their checksums. The retained `0.1.0-preview.7` preview remains available when the production build does not fit your platform or use case.

## Features

- **Markdown as the source of truth.** Notes are Markdown files with YAML frontmatter. Unknown frontmatter fields, line-ending style and body text are preserved; the search cache can be deleted and rebuilt.
- **Desktop workspace.** Tauri 2 + React 19 + TypeScript app with block editing and reading, headings, lists, tasks, quotes, callouts, code blocks, tables and dividers; toolbar, slash commands and `[[` link completion. A tabbed library, archive management, note metadata, rename/move, trust status, Markdown copy and single-note HTML export are included, along with paper-white/dark themes and global or per-note reading styles.
- **Connections and retrieval.** Wikilinks, block references, embeds and unresolved references; outline and backlink panels; a searchable, zoomable 3D graph with filters and a node cap. `vein` CLI and MCP full-text search uses Tantivy with Chinese/English and code/error-code tokenization, tag/kind/freshness/trust filters and counts of omitted results. Desktop `Ctrl/⌘ + K` searches notes currently loaded in memory; use `vein search` or MCP `vein_search` for the indexed search.
- **Freshness and trust.** Independent verification and trust records (verifier type, basis, review date, expiry, superseded pointer and a trust review). For notes from non-human origins (import, scan, AI, legacy), body edits invalidate the trust review; human-authored notes are trusted by origin and ordinary edits do not demote them. Derived states such as `fresh`, `review_due`, `unverified`, `expired` and `inactive` are computed at read time. Default search returns only active, non-expired, effectively trusted notes.
- **AI access.** MCP over stdio and desktop-hosted local HTTP/HTTPS, both **disabled by default**. Once enabled, HTTP/HTTPS is read-only by default and listens on loopback by default (HTTPS can bind a non-loopback address once TLS is configured); writes must be enabled explicitly. Stdio is read-write by default when enabled and can be changed to read-only or create-only in settings or configuration (its modes are read-only, create-only and read-write). Nine tools cover search, read, create, update, verify, trust, move, delete and optional task leases. Writes use `expected_revision`, a vault lock, atomic replacement and idempotency keys.
- **Portable agent skill.** [`skills/vein-knowledge/SKILL.md`](skills/vein-knowledge/SKILL.md) gives AI clients a repeatable workflow for ingesting and organizing articles in Vein: search before writing, high-signal metadata, honest verify/trust steps, precise wikilinks, and post-write retrieval checks. Installation notes are in [`skills/README.md`](skills/README.md).
- **Local runtime.** Read-only background patrol (review/expiry/trust, link and index health), in-app notifications, system notifications, tray residency and login autostart. Patrol never edits notes, verifies notes or calls AI. Settings, tokens and TLS material live in the per-user desktop config, not in the vault.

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

On first launch the desktop app opens the `Vein` folder under your system Documents directory unless `--vault <DIR>` or `VEIN_VAULT` is set. A genuinely new vault gets `.vein/config.toml`, `notes/`, `assets/` and one editable, archivable welcome note. The CLI requires initialization first:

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
- [docs/archive/README.md](docs/archive/README.md) — why pre-release internal records are not published

## Contributing and security

Contributions and issue reports are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) first. Report security issues privately as described in [SECURITY.md](SECURITY.md); do not open a public issue for an unfixed vulnerability.

## License

Licensed under either [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE), at your option. SPDX: `MIT OR Apache-2.0`.

Copyright © 2026 Vein contributors
