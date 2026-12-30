# GitGraph

A Git-first desktop client: readable commit graph, excellent diffs and staging,
no accounts, no subscriptions, no cloud dependency. Works with any Git remote
(GitHub, GitLab, Codeberg, self-hosted) and with purely local repositories.

> Status: MVP scaffold. The core loop (open repo → browse graph → stage → diff → commit) works.

## Features (MVP)

- Open any local repository by path; recent repos are remembered
- Custom SVG commit graph: lanes, merges, branches, tags and HEAD decorations
- Working-tree status with per-file stage/unstage
- Side-by-side diff viewer (staged and working-tree views, untracked files included)
- Stage/unstage individual **hunks** and **lines** (tick lines in the diff, then
  “Stage selected lines” — works for tracked and untracked files)
- Commit from the UI

## Roadmap

Branch checkout/creation · interactive rebase ·
cherry-pick & revert · stash management · conflict resolution ·
integrated terminal · SQLite app metadata · native folder picker

## Stack

- **Tauri v2** desktop shell (Rust backend, WebView2 on Windows)
- **Git CLI** integration in `src-tauri/src/lib.rs` (no libgit2 — your local `git` does the work)
- Vanilla JS frontend in `ui/` — no bundler, no framework dependencies

## Run

Requirements: Rust (cargo), Git on PATH, and WebView2 (preinstalled on Windows 10/11).

```bash
cargo run            # dev build
cargo build --release
```

Then paste a repository path (e.g. `D:\develop\my-project`) into the header and press **Open repo**.

## Layout

```
src-tauri/src/lib.rs   Rust commands wrapping the git CLI
ui/index.html          window markup
ui/app.js              graph layout, diff parsing, UI wiring
ui/styles.css
```

## License

MIT — see `LICENSE`.
