# Changelog

All notable changes are listed here.

## [1.0.0] - 2026-12-08

Initial public release of **Git Atlas** (extended from MIT-licensed `Hackoak/GitScope`).

### Added
- **Search & Compare** sidebar section: GitLens-style commit search (`message:`, `author:`/`@`, `file:`, `change:`/`~`, `#sha`), arbitrary reference comparison (branches, remote branches, tags, `HEAD`, working tree), and tracked-file quick picker for Blame and File History.
- **Line Blame & File History** editor view: per-line `git blame --porcelain` with recency heatmap, commit card, `Earlier change` walk-back, and `--follow` single-file history with expandable inline diffs.
- **Full-Width Commit Graph** editor tab (`Git Atlas: Open Commit Graph` command and sidebar button): colored multi-lane graph side by side with the Commit Inspector and inline file diff so opening files never replaces the graph.
- **Bilingual UI (`uiLanguage`)**: automatic `en` / `zh-CN` switching following Orca's locale, with manual override in plugin settings.

### Improved
- Moved the lower-pane resize sash directly above `Commits` with full-height dragging, double-click reset, keyboard resize, and zero blank gap when `Changes` is collapsed.
- Deduplicated outer `Changes` header buttons, aligned group actions to VS Code / GitLens order, and replaced double-press discard arming with explicit confirmation menus on file, folder, hunk, and group discards.
