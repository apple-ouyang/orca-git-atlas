# Changelog

All notable changes are listed here.

## [1.2.5] - 2026-12-24

### Added
- **GitLens-Style Rich Commit Hover Popover & Expanded SHA Metadata**:
  - Upgraded the interactive commit hover popover across `Commits`, `Search & Compare`, sidebar `Graph`, and the full-width Commit Graph to display a structured header above the full selectable commit message: avatar/initials, author (`You` when matching `git config user.email`), relative + absolute timestamp (plus committer timestamp `%ct` when it differs from author time), clickable short SHA (copies full 40-char hash), remote link button (sidebar), lazily fetched file change stats (`N files +A −D`), and branch/tag refs.
  - Added a `Copy SHA` button to the popover action bar and a `Copy SHA` item to the popover right-click menu while keeping `Select All` / `Copy` scoped strictly to the commit message body.
  - Added clickable short SHA and file change summary stats (`N files +A −D`) to the expanded commit metadata row (`.cmeta`) in the sidebar `Commits` section, and dual timestamps to commit detail headers in `atlas-view.html`.
  - Extended `LOG_FORMAT` / `HISTORY_FORMAT` (`src/history.ts`, `src/commits.ts`) and `ScmCommit` / `ScmHistoryItem` (`src/protocol.ts`) to include committer timestamp (`%ct`) and full commit metadata (`%ae`, `%at`, `%B` in `scm.log`) without slowing down initial `git log` with per-commit stats or GPG checks.

## [1.2.4] - 2026-12-24

### Fixed
- **Align Commit Message Hover Popover Delay with GitLens / VS Code**:
  - Sidebar commit message popovers (`Commits`, `Search & Compare`, sidebar `Graph`) now match VS Code's `workbench.hover.delay` used by GitLens's native Commits TreeView: **1500 ms on macOS**, **500 ms on Windows/Linux**, and **500 ms** (`workbench.hover.reducedDelay`) when switching to another row while a popover is already open (previously 250 ms / 240 ms).
  - Full-width Commit Graph subject hover popovers now match GitLens's Commit Graph webview (`gl-popover` / `gl-tooltip`): **500 ms** show and switch delay (previously 250 ms / 240 ms).
  - Fixed a switch race where leaving row A onto row B scheduled a 280 ms hide that cancelled the 500 ms switch timer; pending target rows are now tracked so diagonal movement onto the popover stays open, dwelling switches cleanly at 500 ms, and leaving into empty space still dismisses after 280 ms.
  - Short non-interactive icon tooltips remain snappy at 250 ms.

## [1.2.3] - 2026-12-23

### Fixed
- **Prevent `scm.status answered with more than 1 MiB` on Repositories with Many Untracked Files**:
  - Switched `scm.status` from `--untracked-files=all` to `--untracked-files=normal` (collapsing untracked folders, matching `git status` and `scm.worktrees`), cutting `status` output drastically and speeding up polling; falls back to `--untracked-files=no` with `truncated: true` if `git status` ever hits `maxBuffer`.
  - Added deterministic UTF-8 JSON size capping (`capStatus`, 750 KB budget) prioritizing conflicts → staged → tracked changes → untracked entries, with `truncated` and `totalCounts` metadata and a bilingual sidebar notice banner.
  - Added proper untracked directory handling across `scm.discard` (`git clean -f -d`), `scm.diff` (empty diff), and the sidebar UI (folder icons, clean names without trailing-slash bugs, no broken Open/Diff buttons, safe tree building).
  - Fixed the empty-state bug where a failed `scm.status` on a valid Git repository falsely displayed "当前打开的文件夹不是 Git 仓库。". It now keeps a clear error/retry prompt instead.

## [1.2.2] - 2026-12-15

### Fixed
- **Auto-dismiss Commit Message Popover After Copy or Clicking Outside Panel**: Clicking **Copy** / **Copy Selection** (button or context menu) now immediately closes the popover and clears selection; pressing `Cmd/Ctrl+C` unlocks auto-dismiss on mouseleave; clicking outside the sidebar iframe (`window.blur` / `visibilitychange`) or anywhere outside the popover (`mousedown` capture phase) immediately dismisses the popover and clears selection.

## [1.2.1] - 2026-12-15

### Added
- **Interactive Stay-Open Commit Message Hover Popover**: Hovering commit messages in Commits, Search & Compare, Sidebar Graph, and Full-Width Commit Graph now opens a scrollable, stay-open popover with hover-bridge grace timing so moving your pointer onto the message never dismisses it. Supports mouse partial text selection, scoped `Cmd/Ctrl+A` select-all (inside the message only), `Cmd/Ctrl+C` and worker clipboard copy, quick `Select All` / `Copy` (`Copy Selection`) buttons, and an in-popover right-click menu (`Copy Selection` / `Select All` / `Copy Message`).
- **Top-Level Copy Message in Commit Context Menus**: Promoted **Copy Message** (`复制提交消息`) and **Copy SHA** (`复制 SHA`) directly to the top level of the commit right-click menu (while keeping `Copy As` submenu), added right-click copy menus to Search & Compare and Sidebar Graph commit rows, added a **Copy Commit Message** button in the full-width Commit Graph inspector, and fixed Commit Graph's right-click **Copy Commit Message** to copy the full multi-line commit message instead of only the subject line.

## [1.2.0] - 2026-12-14

### Added
- **Changes Live Filter & Multi-Select Batch Actions**: Filter changed/staged/conflicted files by filename right inside the sidebar; toggle multi-select mode (or use `Cmd/Ctrl+Click` / `Shift+Click`) to batch Stage, Unstage, selectively Stash chosen files, or Discard with confirmation.
- **Diff Context Expansion, Change Jump & Syntax Highlighting**: Expand unchanged context lines (`↕ +20` / `↕ All`) on any hunk header, jump across change blocks with `↑`/`↓` buttons or `Alt+ArrowUp`/`Alt+ArrowDown`, and read code/Markdown/JSON/YAML/SQL with zero-dependency theme-adaptive syntax highlighting.
- **Per-Block Merge Conflict Resolver**: Detect 2-way and `diff3` conflict markers in working-tree files and resolve each conflict block in one click (`Accept Current`, `Accept Incoming`, `Accept Both`) with auto-save, undo support, and a one-click `Stage Resolved File` button once cleared.
- **Full-Width Commit Graph Refs Filter & Context Menu**: Filter the commit graph by multiple checked branches/tags and right-click any graph row for full GitLens actions (Cherry-pick, Revert, Soft/Mixed/Hard Reset, Rebase, Interactive Rebase, Create Branch/Tag, Compare with Working Tree, Checkout Detached).
- **File History Two-Revision Compare & Restore**: Pick any two commits (or Working Tree) in File History to view their direct file diff, and restore any file to an earlier revision with confirmation.
- **Visual Interactive Rebase Editor & Reflog Recovery**: Reorder commits via drag-and-drop or `↑`/`↓` buttons, choose `pick` / `reword` (with inline message editor) / `squash` / `fixup` / `drop`, and browse the new **Reflog** tab in Explorer to recover from resets or rebases.
- **Complete Bilingual UI (`en` / `zh-CN`)**: Completed Simplified Chinese translations across sidebar headers, commit box, menus, dialogs, diff summaries, PR tabs, conflict resolver, and rebase editor.

## [1.1.2] - 2026-12-14

### Fixed
- **Long Filenames Clipping Hover Action Buttons**: Added `overflow: hidden; text-overflow: ellipsis; min-width: 0; flex: 0 1 auto` to `.file .fname` and `.cfile .cfname`, plus `flex: none` on `.file .acts`, `.file .ficon`, `.folder .count`, and `.xrow .acts`, so hovering long filenames in the sidebar always keeps the right-side `+` (Stage) / Discard / Open / Hunks buttons and status letter visible.

## [1.1.1] - 2026-12-14

### Added
- **Open File Button in Diff & Graph Views**: Added an **Open File** (`打开原文`) button in the working-tree/staged diff header (next to Refresh), on every non-deleted file header in Commit / Compare / Range / PR diffs, and in the Commit Graph inspector. Clicking it flushes any pending working-tree auto-save first and opens the actual file in Orca's native editor.

## [1.1.0] - 2026-12-14

### Added
- **Editable Working-Tree Diff with Auto-Save**: Unstaged working-tree files opened from **Changes** (or **Merge Conflicts**) can now be edited directly in place in Split and Inline diff views (right-side / current lines), or switched to the built-in **Edit File** full-file editor mode. Changes auto-save after a short pause (plus on blur, `Cmd/Ctrl+S`, mode switch, or tab hide) with optimistic disk-hash conflict protection, LF/CRLF preservation, undo/redo, and immediate sidebar status refresh.
- **Strict Read-Only Enforcement for Staged & Committed Views**: Staged diffs, commit diffs, branch/range comparisons, pull requests, blame, and commit graph views remain strictly read-only in both UI and worker RPCs.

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
