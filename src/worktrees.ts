// Pure parser for `git worktree list --porcelain`. No I/O here.

export type RawWorktree = {
  path: string
  head: string
  /** Short branch name, or null for a detached or bare entry. */
  branch: string | null
  detached: boolean
  bare: boolean
  locked: boolean
  prunable: boolean
}

/** Records are blank-line separated; each line is `key value` (or a bare flag such as `detached`). */
export function parseWorktreeList(raw: string): RawWorktree[] {
  const worktrees: RawWorktree[] = []
  for (const record of raw.split(/\n\n+/)) {
    const lines = record.split('\n').filter(Boolean)
    if (lines.length === 0) continue
    const entry: RawWorktree = { path: '', head: '', branch: null, detached: false, bare: false, locked: false, prunable: false }
    for (const line of lines) {
      const space = line.indexOf(' ')
      const key = space === -1 ? line : line.slice(0, space)
      const value = space === -1 ? '' : line.slice(space + 1)
      if (key === 'worktree') entry.path = value
      else if (key === 'HEAD') entry.head = value
      else if (key === 'branch') entry.branch = value.replace(/^refs\/heads\//, '')
      else if (key === 'detached') entry.detached = true
      else if (key === 'bare') entry.bare = true
      else if (key === 'locked') entry.locked = true
      else if (key === 'prunable') entry.prunable = true
    }
    if (entry.path) worktrees.push(entry)
  }
  return worktrees
}
