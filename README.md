# Git Atlas for Orca

GitLens-style Source Control, Commit Graph, File History, Line Blame, Search & Compare, Stashes, Worktrees, and GitHub Pull Requests inside [Orca](https://orca.dev) — with English and Simplified Chinese (`简体中文`) UI support.

## Highlights

- **Source Control & Safe Staging**: Stage or unstage whole files, folders, hunks, or individual lines from VS Code's split-diff centre gutter. Group headers follow VS Code / GitLens order (`Open all`, `Stash`, `Discard all`, `Stage all`), and every destructive discard action (file, folder, hunk, or group) asks for explicit confirmation showing what will be discarded.
- **Resizable Sidebar Layout**: Drag the horizontal sash directly above `Commits` to resize the lower pane across the full sidebar height (double-click to reset, keyboard `ArrowUp`/`ArrowDown` supported). Collapsing `Changes` automatically expands `Commits` into the freed space.
- **Search & Compare**:
  - **Search Commits** with GitLens query qualifiers: `message:`, `author:` / `@name`, `file:` / `path:`, `change:` / `~code` (pickaxe `-S`), and `#sha`.
  - **Compare References** between any local branch, remote branch, tag, `HEAD`, or the working tree.
  - **Tracked Files Picker** to jump straight to any file's **Line Blame** or **File History**.
- **Line Blame & File History View**: Open from any changed file, commit file, or the Files tab to inspect per-line blame with a recency heatmap, click any line for its commit card, walk backward with **Earlier change**, or switch to `--follow` **File History** with inline diffs.
- **Full-Width Commit Graph Tab**: Open from the `Graph` section or the command palette (`Git Atlas: Open Commit Graph`). Keeps the multi-lane commit graph beside the Commit Inspector and inline file diff so inspecting files never replaces the graph.
- **Stashes, Worktrees, Explorer & GitHub PRs**: Manage stashes, switch linked worktrees, browse branches/remotes/tags/contributors, and review or create GitHub pull requests without leaving Orca.
- **Bilingual UI**: `uiLanguage` setting supports `auto` (follows Orca's locale), `en`, and `zh-CN`.

## Install

In Orca, open **Settings → Plugins**, search for **Git Atlas**, and install it. Or run:

```sh
orca plugin install apple-ouyang/orca-git-atlas
```

Requires Orca `>= 1.4.248` and `git` on your `PATH` (optional `gh` CLI for GitHub Pull Requests).

## Permissions

- `workspace:read` — read open repositories, worktrees, and branches.
- `workspace:write` — switch worktrees and open diff/blame/graph views in editor tabs.
- `storage:own` — remember panel height, view mode, and diff layout.
- `settings:own` — read the `uiLanguage` setting.

## Verification

```sh
npm test                  # jsdom panel + editor smoke tests
orca plugin test .        # worker & git integration tests
npx tsc -p . --noEmit     # TypeScript type check
orca plugin validate .    # manifest & asset validation
```

## Attribution & License

MIT License. Built upon and extended from the MIT-licensed [Hackoak/GitScope](https://github.com/Hackoak/GitScope) project; see [LICENSE](LICENSE).
