// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
export {}

declare module 'orca' {
  /** One row of the Staged Changes / Changes / Merge Conflicts lists. */
  interface ScmEntry {
    path: string
    /** Source path of a rename or copy. */
    from?: string
    /** One letter as VS Code shows it: M A D R C U (untracked) or ! (conflict). */
    letter: string
    /** Lines added and removed, as the +n −n beside the file; absent for binary files or very large changes lists. */
    added?: number
    removed?: number
  }

  interface ScmStatus {
    branch: string | null
    upstream: string | null
    ahead: number
    behind: number
    staged: ScmEntry[]
    changes: ScmEntry[]
    conflicts: ScmEntry[]
    /** The unfinished operation behind the conflicts, if one is in progress. */
    operation?: 'merge' | 'rebase' | 'cherry-pick' | null
    /** True when entries were capped or untracked directories were collapsed to stay within Orca's 1 MiB response limit. */
    truncated?: boolean
    /** Original entry counts before capping when `truncated` is true and exact counts are known. */
    totalCounts?: { staged: number; changes: number; conflicts: number }
  }

  interface ScmBranch {
    name: string
    current: boolean
  }

  interface ScmCommit {
    hash: string
    short: string
    author: string
    email?: string
    /** Author time, in seconds since the epoch. */
    timestamp?: number
    /** Committer time, in seconds since the epoch. */
    committerTimestamp?: number
    /** Relative, as `git log %ar` prints it ("3 hours ago"). */
    date: string
    subject: string
    /** Full commit message (subject + body). */
    message?: string
    /** Branch and tag names pointing at this commit. */
    refs: string[]
    parents: string[]
  }

  /** One commit's slice of the graph: lane columns for the upper and lower half of its row. */
  interface ScmGraphRow {
    lane: number
    color: number
    top: { from: number; to: number; color: number }[]
    bottom: { from: number; to: number; color: number }[]
    /** Columns this row needs, so the panel can size the column. */
    width: number
  }

  interface ScmPrProblem {
    kind: 'no_access' | 'not_signed_in' | 'no_gh' | 'sso' | 'rate_limit' | 'offline' | 'other'
    title: string
    detail: string
    command?: string
  }

  interface ScmStash {
    /** Position in `git stash list`; 0 is the newest. */
    index: number
    message: string
    date: string
    /** The stash commit; what Copy SHA copies and what compares use. */
    hash: string
  }

  interface ScmHunk {
    /** Content hash of the hunk; the apply request must name it, so a changed hunk is refused. */
    id: string
    /** The `@@ -a,b +c,d @@ context` line. */
    header: string
    /** The hunk's diff lines, prefixed with ' ', '+', '-' or '\'. */
    lines: string[]
  }

  /** A branch, remote branch or tag name shown as a pill, categorised the way Orca does. */
  interface ScmRef {
    id: string
    name: string
    category: 'branches' | 'remote branches' | 'tags'
  }

  /** One row of the Commits section. */
  interface ScmHistoryItem {
    hash: string
    short: string
    subject: string
    /** The whole commit message. */
    message: string
    author: string
    email: string
    /** Author time, in seconds since the epoch. */
    timestamp: number
    /** Committer time, in seconds since the epoch. */
    committerTimestamp?: number
    parents: string[]
    refs: ScmRef[]
    /** The commit is by the person running the panel (their git `user.email`), which GitLens words as "You". */
    you?: boolean
  }

  /** The current branch's HEAD history, with the comparison against its upstream. */
  interface ScmHistory {
    items: ScmHistoryItem[]
    graph: ScmGraphRow[]
    currentRef: ScmRef | null
    remoteRef: ScmRef | null
    /** Commits on the upstream that HEAD lacks, and commits on HEAD the upstream lacks. */
    incoming: number
    outgoing: number
    /** Item the "Incoming Changes" row sits above: the commit both sides share. */
    mergeBase: string | null
    hasMore: boolean
    /** Hashes of the commits not yet pushed (shown with an up arrow) and of those waiting on the upstream (down arrow). */
    outgoingHashes: string[]
    incomingHashes: string[]
    /** When the remote was last fetched (seconds since the epoch), if ever. */
    fetchedAt: number | null
    /** The upstream's remote (`origin`), its host's name (`GitHub`) and whether the branch has an upstream and it still exists. */
    remoteName: string | null
    provider: string | null
    hasUpstream: boolean
    upstreamMissing: boolean
  }

  interface ScmCommitFile {
    path: string
    /** Source path of a rename or copy. */
    oldPath?: string
    status: 'M' | 'A' | 'D' | 'R' | 'C'
    /** Absent for binary files, which `git diff --numstat` reports as `-`. */
    added?: number
    removed?: number
  }

  /** One git worktree of the focused repository. */
  interface ScmWorktree {
    path: string
    /** Folder name, for display. */
    name: string
    branch: string | null
    head: string
    detached: boolean
    locked: boolean
    /** The repository's main working tree, listed first by git. */
    isMain: boolean
    /** The worktree the panel is showing. */
    isCurrent: boolean
    /** The Orca workspace that has this worktree open, or null when none does (it cannot be switched to). */
    workspaceId: string | null
    /** Number of changed files, or undefined when it could not be read. */
    changes?: number
  }

  /** A local branch, with how it stands against its upstream and its newest commit. */
  interface ScmBranchInfo {
    name: string
    short: string
    current: boolean
    upstream: string | null
    ahead: number
    behind: number
    /** The upstream branch was deleted on the remote. */
    gone: boolean
    date: string
    subject: string
  }

  interface ScmRemoteInfo {
    name: string
    fetchUrl: string
    pushUrl: string
    branches: { name: string; branch: string; date: string; subject: string; short: string }[]
  }

  interface ScmTagInfo {
    name: string
    /** The commit the tag leads to (under an annotated tag object, when there is one). */
    commit: string
    annotated: boolean
    date: string
    subject: string
  }

  interface ScmContributor {
    name: string
    email: string
    commits: number
    /** Author time of their newest commit, in seconds since the epoch. */
    lastAt: number
    /** This is the person running the panel (their `user.email`), shown as "You". */
    you: boolean
  }

  /** A pull request, as a list row shows it. */
  interface ScmPr {
    number: number
    title: string
    url: string
    state: 'OPEN' | 'CLOSED' | 'MERGED'
    draft: boolean
    author: string
    head: string
    base: string
    updatedAt: string
    /** Roll-up of its checks: any failure wins, then anything still running. */
    checks: 'success' | 'failure' | 'pending' | 'none'
    review: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null
  }

  /** Everything the pull request editor shows. */
  interface ScmPrDetail {
    pr: ScmPr
    body: string
    createdAt: string
    mergeable: 'yes' | 'conflicts' | 'unknown'
    /** GitHub's merge state: CLEAN, BEHIND (needs the base merged in), BLOCKED (requirements unmet), UNSTABLE (checks failing), DIRTY (conflicts), DRAFT, UNKNOWN. */
    mergeState: string
    /** Auto-merge is switched on: it merges by itself once requirements pass. */
    autoMerge: boolean
    additions: number
    deletions: number
    files: { path: string; additions: number; deletions: number; status: 'M' | 'A' | 'D' | 'R' | 'C' }[]
    commits: { oid: string; short: string; subject: string; author: string; date: string }[]
    reviews: { author: string; state: string; body: string; at: string }[]
    comments: { author: string; body: string; at: string }[]
    checks: { name: string; state: string; url: string }[]
    labels: string[]
    reviewers: string[]
  }

  /** One entry of a pull request's conversation: a comment, a review, a commit, or a one-line event ("marked as draft"). */
  interface ScmPrEvent {
    kind: 'comment' | 'review' | 'commit' | 'event'
    author: string
    at: string
    body?: string
    /** Reviews: APPROVED, CHANGES_REQUESTED, COMMENTED or DISMISSED. */
    state?: string
    /** Events: the sentence after the actor's name. */
    text?: string
    oid?: string
    short?: string
    subject?: string
    /** Line comments left as part of a review. */
    comments?: { path: string; body: string; line: number | null }[]
    reactions?: { content: string; count: number }[]
  }

  /** The conversation and the people/merge rules around one pull request. */
  interface ScmPrTimeline {
    viewer: string
    permission: string
    /** The signed-in user can merge and edit metadata (write access or better). */
    canWrite: boolean
    methods: ('merge' | 'squash' | 'rebase')[]
    deleteBranchOnMerge: boolean
    author: string
    createdAt: string
    assignees: string[]
    milestone: string | null
    reactions: { content: string; count: number }[]
    events: ScmPrEvent[]
    /** More than 100 events exist; the rest are on GitHub. */
    truncated: boolean
    /** The head branch is already gone from the remote, or lives in a fork, so there is nothing to delete here. */
    headGone: boolean
  }

  /** What the "Create Pull Request" form starts with, worked out the way GitHub does. */
  interface ScmPrDefaults {
    head: string
    base: string
    /** Local branches a PR can be made from, the checked-out one first. */
    heads: string[]
    /** Branches on the remote the PR could target, default branch first. */
    bases: string[]
    title: string
    body: string
    /** The branch is not on the remote (or has commits it lacks) and will be pushed first. */
    willPush: boolean
    /** An open PR already exists for this branch. */
    existing: { number: number; url: string } | null
    /** What the PR would contain over `base`, for the form's Files Changed and Commits sections. */
    compare: ScmPrCompare
  }

  interface ScmPrCompare {
    files: { path: string; status: 'M' | 'A' | 'D' | 'R' | 'C' }[]
    /** Newest first, as the Commits list shows them. */
    commits: { hash: string; short: string; subject: string }[]
  }

  interface ScmReflogEntry {
    hash: string
    short: string
    selector: string
    action: string
    subject: string
    timestamp: number
  }

  interface ScmRebaseEntry {
    hash: string
    action: 'pick' | 'reword' | 'squash' | 'fixup' | 'drop'
    message?: string
  }

  interface PluginRequests {
    /** Where the current branch stands for pull requests: its open PR, or whether one can be created. */
    'scm.prCurrent': {
      input: { workspaceId: string }
      output: { supported: boolean; reason?: string; problem?: ScmPrProblem; repo?: string; head?: string; pr: ScmPr | null; canCreate: boolean }
    }
    /** Open pull requests: `mine` (created by me), `review` (review requested from me) or `all`. */
    'scm.prList': {
      input: { workspaceId: string; filter: 'mine' | 'review' | 'all' | 'closed'; limit?: number }
      /** `problem` replaces the list when GitHub cannot be asked (no access, signed out, offline …). */
      output: { repo: string; prs: ScmPr[]; hasMore: boolean; problem?: ScmPrProblem }
    }
    /** Files and commits the branch adds over another base, for when the form's base changes. */
    /** Writes a title and description for the branch's changes over `base`, with the AI backend the commit box uses. */
    'scm.prGenerate': { input: { workspaceId: string; base: string; head?: string }; output: { title: string; body: string } }
    /** Opens the branch's changes over `base` (all files, or one) in Orca's editor area. */
    'scm.rangeDiffOpen': { input: { workspaceId: string; base: string; head?: string; path?: string }; output: { opened: true } }
    'scm.rangeFiles': { input: { workspaceId: string; base: string; head?: string }; output: { files: ScmCommitFile[] } }
    'scm.rangeFileDiff': { input: { workspaceId: string; base: string; head?: string; path: string; context?: number }; output: { text: string; truncated: boolean } }
    'scm.prCompare': { input: { workspaceId: string; base: string; head?: string }; output: ScmPrCompare }
    'scm.prDefaults': { input: { workspaceId: string; head?: string }; output: ScmPrDefaults }
    /** Pushes the branch if it needs it, then creates the pull request on GitHub. */
    'scm.prCreate': {
      input: {
        workspaceId: string; title: string; body: string; base: string; head?: string; draft: boolean
        labels?: string[]; assignees?: string[]; reviewers?: string[]; milestone?: string | null
      }
      output: { number: number; url: string }
    }
    'scm.prDetail': { input: { workspaceId: string; number: number }; output: ScmPrDetail }
    /** The whole pull request's diff, split per file (keyed by path). */
    'scm.prDiff': { input: { workspaceId: string; number: number }; output: { files: Record<string, string>; truncated: boolean } }
    /** Opens the pull request in Orca's editor area. */
    'scm.prOpen': { input: { workspaceId: string; number: number }; output: { opened: true } }
    /** `gh pr checkout`: switches to the pull request's branch. */
    'scm.prCheckout': { input: { workspaceId: string; number: number }; output: ScmStatus }
    /** The conversation: comments, reviews, commits and events, plus assignees, milestone and merge rules. */
    'scm.prTimeline': { input: { workspaceId: string; number: number }; output: ScmPrTimeline }
    /** Choices for the label, assignee, reviewer and milestone pickers. */
    'scm.prMeta': { input: { workspaceId: string; number?: number }; output: { labels: { name: string; color: string }[]; users: string[]; milestones: string[] } }
    'scm.prComment': { input: { workspaceId: string; number: number; body: string }; output: { ok: true } }
    /** Submits a review: approve, request changes (needs text) or comment (needs text). */
    'scm.prReview': { input: { workspaceId: string; number: number; event: 'approve' | 'request-changes' | 'comment'; body: string }; output: { ok: true } }
    /** `auto` merges once requirements pass; `admin` merges past unmet requirements (needs admin rights). */
    'scm.prMerge': { input: { workspaceId: string; number: number; method: 'merge' | 'squash' | 'rebase'; deleteBranch: boolean; auto?: boolean; admin?: boolean }; output: { ok: true } }
    /** `close`, `reopen`, `ready` (leave draft) or `draft` (back to draft). */
    'scm.prSetState': { input: { workspaceId: string; number: number; action: 'close' | 'reopen' | 'ready' | 'draft' | 'update' | 'autoOff' }; output: { ok: true } }
    /** Edits the title, description, labels, assignees, reviewers or milestone (`null` clears it). Only what is given changes. */
    'scm.prEdit': {
      input: {
        workspaceId: string; number: number; title?: string; body?: string
        addLabels?: string[]; removeLabels?: string[]; addAssignees?: string[]; removeAssignees?: string[]
        addReviewers?: string[]; removeReviewers?: string[]; milestone?: string | null
      }
      output: { ok: true }
    }
    /** Deletes a merged pull request's head branch on the remote (never the base or default branch, never a fork's). */
    'scm.prDeleteBranch': { input: { workspaceId: string; number: number }; output: { branch: string } }
    /** Opens GitHub's "revert" pull request for a merged one, as the Revert button on its page does. */
    'scm.prRevert': { input: { workspaceId: string; number: number }; output: { number: number; url: string } }
    /** Merge, delete or rename branches (`name` / `newName`). */
    'scm.branchAction': { input: { workspaceId: string; action: 'merge' | 'rebase' | 'delete' | 'forceDelete' | 'deleteRemote' | 'rename'; name?: string; newName?: string }; output: ScmStatus }
    'scm.remoteAction': { input: { workspaceId: string; action: 'add' | 'remove' | 'prune'; name?: string; url?: string }; output: ScmStatus }
    'scm.tagAction': {
      input: { workspaceId: string; action: 'create' | 'delete' | 'deleteRemote' | 'push'; name?: string; message?: string; remote?: string }
      output: ScmStatus
    }
    /** Remotes, remote branches and tags, for the "…" menu's pickers. */
    'scm.refs': { input: { workspaceId: string }; output: { remotes: string[]; remoteBranches: string[]; tags: string[] } }
    /** A new worktree made through Orca itself, so it shows up as a workspace. `base` is the branch or ref it starts from. */
    'scm.worktreeCreate': { input: { workspaceId: string; name: string; base?: string }; output: { created: true } }
    /** Acts on one of this repository's worktrees; `path` must be listed by `git worktree list`. */
    'scm.worktreeAction': {
      input: { workspaceId: string; path: string; action: 'reveal' | 'copyPath' | 'remove' | 'unlock' }
      output: { done: true }
    }
    /** Clones a repository next to this one (its parent folder). */
    'scm.clone': { input: { workspaceId: string; url: string }; output: { path: string } }
    /** Copies a changed file's absolute or repository-relative path. */
    'scm.copyPath': { input: { workspaceId: string; path: string; relative: boolean }; output: { copied: true } }
    /** Shows the file in the system file manager. */
    'scm.reveal': { input: { workspaceId: string; path: string }; output: { revealed: true } }
    /** Appends the file's path to the repository's .gitignore. */
    'scm.ignore': { input: { workspaceId: string; path: string }; output: ScmStatus }
    /** The log of changes and remote operations this panel asked git for ("Show Git Output"). */
    'scm.gitOutput': { input: Record<string, never>; output: { text: string } }
    /** GitHub profile pictures by login, as data URIs (null where there is none). The viewer asks only after the person agreed to photos. */
    'scm.prAvatars': { input: { logins: string[] }; output: { avatars: Record<string, string | null> } }
    /** Opens a link from a Markdown description in the browser (https only). */
    'scm.openLink': { input: { url: string }; output: { opened: true } }
    /** Opens the pull request's page on GitHub. */
    'scm.prBrowser': { input: { workspaceId: string; number: number }; output: { url: string } }
    /**
     * Photos for commit authors, as data URIs (null where there is none). It contacts Gravatar or
     * GitHub with a hash of each email, so the panel only asks after the person agrees.
     */
    'scm.avatars': { input: { emails: string[] }; output: { avatars: Record<string, string | null> } }
    /**
     * Undoes the latest commit with `git reset --soft HEAD~1`, as GitLens's "Undo Commit" does: its
     * changes stay staged and its message comes back. A commit already on the upstream is not undone
     * unless `force` is set (`undone` false, `pushed` true), because that makes the branch diverge.
     */
    'scm.undoCommit': {
      input: { workspaceId: string; hash: string; force?: boolean }
      output: { undone: boolean; pushed: boolean; message: string; status?: ScmStatus }
    }
    'scm.exploreBranches': { input: { workspaceId: string }; output: { branches: ScmBranchInfo[] } }
    'scm.exploreRemotes': { input: { workspaceId: string }; output: { remotes: ScmRemoteInfo[] } }
    'scm.exploreTags': { input: { workspaceId: string }; output: { tags: ScmTagInfo[] } }
    /** Which model backend generates messages, for the wording of the question the panel asks first. */
    'scm.generateInfo': { input: Record<string, never>; output: { provider: 'copilot' | 'claude'; label: string } }
    /**
     * Starts GitHub Copilot's browser sign-in (the device-code flow), opens GitHub, and returns the code to
     * type there. Nothing is granted until the person approves it on github.com.
     */
    'scm.copilotSignIn': { input: Record<string, never>; output: { code: string; url: string } }
    /** Where that sign-in stands: `idle` (none started), `waiting`, `done` or `failed`. */
    'scm.copilotSignInStatus': { input: Record<string, never>; output: { state: 'idle' | 'waiting' | 'done' | 'failed'; error?: string } }
    'scm.exploreContributors': { input: { workspaceId: string }; output: { contributors: ScmContributor[] } }
    /**
     * Drafts a commit message from the staged changes (or, with nothing staged, the working-tree changes)
     * by running the user's own `claude` CLI, tool-free, as Orca's own panel does.
     */
    'scm.generateMessage': { input: { workspaceId: string }; output: { message: string } }
    /**
     * Opens the host's "new pull request" page for the current branch in the browser. With `preflight`
     * it only checks that a pull request is possible (not on the default branch, a supported host) and
     * opens nothing, so the caller can refuse before it commits or pushes anything.
     */
    'scm.createPullRequest': {
      input: { workspaceId: string; preflight?: boolean }
      output: { url: string; base: string; head: string }
    }
    /** One commit's message, author, time and parents, for the Commit Diff editor's header. */
    'scm.commitInfo': { input: { workspaceId: string; hash: string }; output: ScmHistoryItem }
    /**
     * Opens a commit's diff in Orca's editor area. With `path` the editor starts on that file;
     * without it, it shows every file the commit changed ("Open all changes together").
     */
    'scm.commitDiffOpen': {
      input: { workspaceId: string; hash: string; path?: string }
      output: { opened: true }
    }
    /** Every worktree of the focused repository, with Orca's workspace for each where one exists. */
    'scm.worktrees': { input: { workspaceId: string }; output: { worktrees: ScmWorktree[] } }
    /** Shows another worktree's Orca workspace; `target` must be a workspace Orca lists. */
    'scm.worktreeOpen': { input: { workspaceId: string; target: string }; output: { opened: true } }
    /** Orca-style Commits section: HEAD's history plus incoming and outgoing counts. */
    'scm.history': {
      input: { workspaceId: string; limit: number; author?: string; hideMerges?: boolean }
      output: ScmHistory
    }
    /**
     * GitLens's commit actions on the current branch: cherry-pick, revert, reset (soft | mixed | hard), rebase onto, checkout
     * (detached), create a branch or tag at the commit, and push up to it.
     */
    'scm.commitAction': {
      input: {
        workspaceId: string; hash: string
        action: 'cherry-pick' | 'revert' | 'reset' | 'rebase' | 'checkout' | 'branch' | 'tag' | 'push'
        mode?: 'soft' | 'mixed' | 'hard'; name?: string; checkout?: boolean
      }
      output: ScmStatus
    }
    /** A web link for a commit, the repository at a commit, a file at a commit, or a branch; null where the host is unknown. */
    'scm.remoteLink': {
      input: { workspaceId: string; kind: 'commit' | 'tree' | 'file' | 'branch' | 'repo'; hash?: string; path?: string }
      output: { url: string | null }
    }
    /** Files a commit changed, against its first parent, with line stats. */
    'scm.commitFiles': {
      input: { workspaceId: string; hash: string }
      output: { files: ScmCommitFile[] }
    }
    /** One file's patch within a commit. */
    'scm.commitFileDiff': {
      input: { workspaceId: string; hash: string; path: string; context?: number }
      output: { text: string; truncated: boolean }
    }
    /** Puts text on the system clipboard (the sandboxed panel cannot). */
    'scm.copy': { input: { text: string }; output: { copied: true } }
    /** The commit's web page on the remote, or null when the remote is not a supported host. */
    'scm.remoteCommitUrl': {
      input: { workspaceId: string; hash: string }
      output: { url: string | null }
    }
    /** One tracked file's diff split into hunks; empty for binary files and pure mode changes. */
    'scm.hunks': {
      input: { workspaceId: string; path: string; staged: boolean; context?: number }
      output: { hunks: ScmHunk[] }
    }
    /** Stages, unstages or discards one hunk. Fails with `conflict` if the hunk changed meanwhile. */
    'scm.hunkApply': {
      input: {
        workspaceId: string
        path: string
        staged: boolean
        context?: number
        /** One hunk; `lines` narrows it to those indexes of the hunk's `lines` (a partial hunk). */
        id?: string
        lines?: number[]
        /** Several hunks, each whole or partial, applied as one patch. Used instead of `id`. */
        edits?: { id: string; lines?: number[] }[]
        action: 'stage' | 'unstage' | 'discard'
      }
      output: ScmStatus
    }
    /** Takes our or their side of conflicted files (a deletion counts as a side) and stages them. */
    'scm.resolve': {
      input: { workspaceId: string; paths: string[]; side: 'ours' | 'theirs' }
      output: ScmStatus
    }
    /** Abandons the merge, rebase or cherry-pick in progress and restores the pre-operation state. */
    'scm.abort': { input: { workspaceId: string }; output: ScmStatus }
    /** Newest-first commits of the current branch; `skip` pages further back. */
    'scm.log': {
      /** `all` walks every ref (the graph's "All" mode); `refs` restricts to explicit branches/tags; otherwise HEAD and its upstream ("Auto"). */
      input: { workspaceId: string; limit: number; skip: number; all?: boolean; refs?: string[] }
      output: { commits: ScmCommit[]; graph: ScmGraphRow[] }
    }
    /** Message, file summary and patch of one commit. */
    'scm.show': {
      input: { workspaceId: string; hash: string }
      output: { text: string; truncated: boolean }
    }
    /** Opens a stash's changes in the viewer a commit uses. */
    'scm.stashOpen': { input: { workspaceId: string; index: number }; output: { opened: true } }
    /** Gives a stash a new message. The renamed stash comes back as the newest one, as in GitLens. */
    'scm.stashRename': { input: { workspaceId: string; index: number; message: string }; output: ScmStatus }
    /** The stash's changes as a patch, for Copy Changes (Patch). */
    'scm.stashPatch': { input: { workspaceId: string; index: number }; output: { text: string; truncated: boolean } }
    /** Opens a comparison of two commits, or a commit and the working tree (`to` omitted), in the viewer. `HEAD` is allowed. */
    'scm.compareOpen': { input: { workspaceId: string; from: string; to?: string; fromLabel: string; toLabel: string }; output: { opened: true } }
    'scm.compareFiles': { input: { workspaceId: string; from: string; to?: string }; output: { files: ScmCommitFile[] } }
    'scm.compareFileDiff': { input: { workspaceId: string; from: string; to?: string; path: string; context?: number }; output: { text: string; truncated: boolean } }
    'scm.stashes': { input: { workspaceId: string }; output: { stashes: ScmStash[] } }
    /** Stashes staged and unstaged changes, untracked files included (optionally scoped to `paths`). */
    'scm.stashPush': {
      input: { workspaceId: string; message: string; mode?: 'tracked' | 'untracked' | 'staged'; paths?: string[] }
      output: ScmStatus
    }
    /** `pop` applies then drops; `apply` keeps the stash; `drop` deletes it unapplied. */
    'scm.stashApply': {
      input: { workspaceId: string; index: number; action: 'apply' | 'pop' | 'drop' | 'clear' }
      output: ScmStatus
    }
    /** The focused workspace, or null when none is open or it is not a Git repository. */
    'scm.context': { output: { workspaceId: string; name: string; repo: string } | null }
    'scm.status': { input: { workspaceId: string }; output: ScmStatus }
    /** Unified diff text of one file; `staged` picks the index-vs-HEAD side. */
    'scm.diff': {
      input: { workspaceId: string; path: string; staged: boolean; context?: number }
      output: { text: string; truncated: boolean }
    }
    /** Restores a file in the working tree to its content at `hash`. */
    'scm.restoreFileAt': {
      input: { workspaceId: string; hash: string; path: string }
      output: ScmStatus
    }
    /** Recent git reflog entries for recovery after reset/rebase/checkout. */
    'scm.reflog': {
      input: { workspaceId: string; limit?: number }
      output: { entries: ScmReflogEntry[] }
    }
    /** Opens the visual Interactive Rebase editor tab starting from `base` (or recent commits). */
    'scm.rebaseOpen': {
      input: { workspaceId: string; base?: string }
      output: { opened: true }
    }
    /** Lists commits in `base..HEAD` (oldest first) for the Interactive Rebase editor. */
    'scm.rebaseCommits': {
      input: { workspaceId: string; base: string }
      output: { base: string; isRoot: boolean; branch: string | null; commits: ScmHistoryItem[] }
    }
    /** Executes a visual interactive rebase plan (`pick` / `reword` / `squash` / `fixup` / `drop` + reordering). */
    'scm.interactiveRebase': {
      input: { workspaceId: string; base: string; entries: ScmRebaseEntry[] }
      output: { status: ScmStatus; conflicts: boolean }
    }
    /** Reads a working-tree text file for inline editing in the unstaged diff view. */
    'scm.readFile': {
      input: { workspaceId: string; path: string; staged?: boolean }
      output: {
        editable: boolean
        reason?: 'read_only' | 'missing' | 'binary' | 'too_large' | 'symlink' | 'not_file'
        text?: string
        eol?: '\n' | '\r\n'
        hash?: string
      }
    }
    /** Writes edited working-tree text back to disk with optimistic hash concurrency check. Refuses staged/read-only calls. */
    'scm.writeFile': {
      input: { workspaceId: string; path: string; text: string; eol?: '\n' | '\r\n'; expectedHash?: string; staged?: boolean }
      output: { saved: true; hash: string }
    }
    'scm.stage': { input: { workspaceId: string; paths: string[] }; output: ScmStatus }
    'scm.unstage': { input: { workspaceId: string; paths: string[] }; output: ScmStatus }
    /** Throws away working-tree changes; untracked files are deleted. */
    'scm.discard': { input: { workspaceId: string; paths: string[] }; output: ScmStatus }
    'scm.commit': {
      input: { workspaceId: string; message: string; amend: boolean; signoff?: boolean; scope?: 'staged' | 'all' }
      output: ScmStatus
    }
    'scm.branches': { input: { workspaceId: string }; output: { branches: ScmBranch[] } }
    'scm.checkout': {
      input: { workspaceId: string; name: string; create: boolean; from?: string }
      output: ScmStatus
    }
    'scm.sync': {
      input: {
        workspaceId: string
        action: 'fetch' | 'pull' | 'push' | 'sync'
        /** Pull with --rebase. */
        rebase?: boolean
        /** Push with --force-with-lease. */
        force?: boolean
        /** Fetch every remote. */
        all?: boolean
        prune?: boolean
        /** "Pull from…" / "Push to…" / "Fetch from…". */
        remote?: string
        branch?: string
      }
      output: ScmStatus
    }
    /** Opens Orca's own diff tab for one file in the editor area, like VS Code's click-a-change. */
    /** Opens a changed file's diff in the plugin's own viewer (staged, or the working tree against the index). */
    'scm.diffOpen': {
      input: { workspaceId: string; path: string; staged: boolean }
      output: { opened: true }
    }
    /** Opens the file in Orca's editor. */
    'scm.open': { input: { workspaceId: string; path: string }; output: { opened: true } }
    /** GitLens-style commit search supporting message:, author:/@, file:/path:, change:/~, and #sha. */
    'scm.searchCommits': {
      input: { workspaceId: string; query: string; limit?: number }
      output: { items: ScmHistoryItem[]; hasMore: boolean }
    }
    /** Single-file commit history with --follow rename tracking and line stats. */
    'scm.fileHistory': {
      input: { workspaceId: string; path: string; limit?: number }
      output: {
        entries: {
          hash: string
          short: string
          subject: string
          author: string
          email: string
          timestamp: number
          path: string
          added?: number
          removed?: number
        }[]
        hasMore: boolean
      }
    }
    /** Line-by-line git blame with heatmap scores for a file at HEAD or a specific commit. */
    'scm.fileBlame': {
      input: { workspaceId: string; path: string; rev?: string }
      output: {
        path: string
        rev: string
        truncated: boolean
        lines: {
          line: number
          content: string
          hash: string
          short: string
          author: string
          email: string
          timestamp: number
          summary: string
          previousHash: string | null
          previousFilename: string | null
          boundary: boolean
          uncommitted: boolean
          heat: number
        }[]
      }
    }
    /** Opens the File Blame & File History view for one file in the custom editor tab. */
    'scm.fileBlameOpen': {
      input: { workspaceId: string; path: string; rev?: string; tab?: 'blame' | 'history' }
      output: { opened: true }
    }
    /** Opens the full-width Commit Graph view in the custom editor tab. */
    'scm.graphOpen': {
      input: { workspaceId: string; all?: boolean }
      output: { opened: true }
    }
    /** Lists tracked files in the repository for file history / blame quick picking. */
    'scm.listFiles': {
      input: { workspaceId: string; query?: string }
      output: { files: string[] }
    }
  }

  interface PluginPanelEvents {
    /** Posted when the focused workspace changes, so panels reload. */
    'scm.refresh': { workspaceId: string | null }
  }
}
