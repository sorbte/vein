<p align="center">
  <img src="crates/vein-desktop/public/brand/vein-logo-color.svg" width="88" alt="Vein logo">
</p>

# Vein

[English](README.md) | [中文](README.zh.md)

**A local-first, Markdown-native personal knowledge base for people and AI assistants.**

![Vein desktop frontend preview with demo data](docs/assets/desktop-workspace.png)

*Vein's desktop frontend preview rendered in a browser with demo data; not a native desktop capture.*

## Download

The preview pipeline builds desktop installers and separate, desktop-free CLI packages for Windows, Linux and macOS. Check [GitHub Releases](https://github.com/sorbte/vein/releases) for the assets and checksums currently available. Preview builds are unsigned; back up your vault before upgrading.

## Get started in three steps

1. **Install and open.** Install the desktop app and choose an empty folder or an existing vault. For terminal or AI-only use, unpack a CLI-only package instead and run `vein init`.
2. **Write and connect.** Create notes, link them with `[[...]]`, and search your vault with `Ctrl/⌘ + K`.
3. **Bring your AI client.** Enable local MCP in the desktop app. With a CLI-only package or a source build, run `vein setup` (the default is Claude Desktop; use `--client cursor`, `claude-code` or `vscode`, or `--print` for other clients), then restart your AI client. Add `--permissions read-only` for read-only access. The desktop installer does not bundle the `vein` CLI.

## Features

- **Markdown is the source of truth.** Notes are ordinary Markdown files with YAML frontmatter; indexes are disposable caches you can rebuild.
- **Desktop workspace.** Block editing and reading, tabs, library folders, archive, themes, reading styles and a Chinese/English interface language in one local app.
- **Connected retrieval.** Chinese/English full-text search with filters, wikilinks, backlinks, outlines and a 3D graph.
- **Trust and freshness.** Explicit verification and trust records, with freshness states computed when notes are read.
- **Encrypted secrets.** Keep passwords and keys out of plaintext notes, with local key management and recovery backups.
- **AI-ready and scriptable.** CLI and MCP over stdio or local HTTP/HTTPS, a portable knowledge skill, and independent permissions for each endpoint.

## Documentation

[Documentation map](docs/README.md) · [User guide](docs/USER_GUIDE.md) · [CLI reference](docs/CLI_REFERENCE.md) · [MCP client setup](docs/MCP_CLIENT_SETUP.md) · [Data compatibility](docs/COMPATIBILITY.md) · [Error codes](docs/ERROR_CODES.md)

Contributions are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md). Licensed under [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE).

Copyright © 2026 Vein contributors
