// Pure helpers for the worker: parse `git status` and refuse unsafe arguments. No I/O here.
import type { ScmEntry, ScmStatus } from 'orca'

const CONFLICT_CODES = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'])

/** Keeps `scm.status` JSON safely under Orca's 1 MiB (1,048,576-byte) plugin response limit. */
export const MAX_STATUS_BYTES = 750_000

/** True for directory entries emitted by `git status --untracked-files=normal` (trailing slash). */
export function isDirEntryPath(path: string): boolean {
  return path.endsWith('/')
}

/**
 * Ensures serialized `ScmStatus` JSON fits within `maxBytes` (UTF-8).
 * Keeps conflicts first, then staged changes, then tracked working-tree changes, then untracked entries.
 */
export function capStatus(status: ScmStatus, maxBytes = MAX_STATUS_BYTES): ScmStatus {
  const byteLen = (v: unknown) => Buffer.byteLength(JSON.stringify(v), 'utf8')
  if (byteLen(status) <= maxBytes) return status

  const totalCounts = status.totalCounts ?? {
    staged: status.staged.length,
    changes: status.changes.length,
    conflicts: status.conflicts.length
  }
  const out: ScmStatus = {
    branch: status.branch,
    upstream: status.upstream,
    ahead: status.ahead,
    behind: status.behind,
    staged: [],
    changes: [],
    conflicts: [],
    ...(status.operation !== undefined ? { operation: status.operation } : {}),
    truncated: true,
    totalCounts
  }

  let used = byteLen(out)
  const tryPush = (target: ScmEntry[], item: ScmEntry): boolean => {
    const cost = byteLen(item) + (target.length > 0 ? 1 : 0)
    if (used + cost > maxBytes) return false
    target.push(item)
    used += cost
    return true
  }

  for (const e of status.conflicts) if (!tryPush(out.conflicts, e)) break
  for (const e of status.staged) if (!tryPush(out.staged, e)) break
  const tracked = status.changes.filter((e) => e.letter !== 'U')
  const untracked = status.changes.filter((e) => e.letter === 'U')
  for (const e of tracked) if (!tryPush(out.changes, e)) break
  for (const e of untracked) if (!tryPush(out.changes, e)) break

  // Safety trim in case rounding or unexpected serialization pushed us over maxBytes.
  while (byteLen(out) > maxBytes) {
    if (out.changes.length > 0) out.changes.pop()
    else if (out.staged.length > 0) out.staged.pop()
    else if (out.conflicts.length > 0) out.conflicts.pop()
    else break
  }
  return out
}

/** Parses `git status --porcelain=v1 -z -b` output. */
export function parseStatus(raw: string): ScmStatus {
  const status: ScmStatus = {
    branch: null,
    upstream: null,
    ahead: 0,
    behind: 0,
    staged: [],
    changes: [],
    conflicts: []
  }
  const parts = raw.split('\0')
  for (let i = 0; i < parts.length; i++) {
    const item = parts[i]
    if (!item) continue
    if (item.startsWith('## ')) {
      parseBranchHeader(item.slice(3), status)
      continue
    }
    const xy = item.slice(0, 2)
    const path = item.slice(3)
    const x = xy[0]
    const y = xy[1]
    // A rename or copy is followed by its source path as its own NUL-terminated field.
    const from = x === 'R' || x === 'C' || y === 'R' || y === 'C' ? parts[++i] : undefined
    if (xy === '??') {
      status.changes.push({ path, letter: 'U' })
    } else if (CONFLICT_CODES.has(xy)) {
      status.conflicts.push({ path, letter: '!' })
    } else {
      if (x !== ' ') status.staged.push(entry(path, x, from))
      if (y !== ' ') status.changes.push(entry(path, y, from))
    }
  }
  return status
}

function entry(path: string, letter: string, from: string | undefined): ScmEntry {
  return from ? { path, from, letter } : { path, letter }
}

function parseBranchHeader(header: string, status: ScmStatus): void {
  const counts = /\s\[(.*)\]$/.exec(header)
  const names = counts ? header.slice(0, counts.index) : header
  if (counts) {
    status.ahead = Number(/ahead (\d+)/.exec(counts[1])?.[1] ?? 0)
    status.behind = Number(/behind (\d+)/.exec(counts[1])?.[1] ?? 0)
  }
  if (names.startsWith('No commits yet on ')) {
    status.branch = names.slice('No commits yet on '.length)
    return
  }
  if (names.startsWith('HEAD (no branch)')) return
  const split = names.indexOf('...')
  status.branch = split === -1 ? names : names.slice(0, split)
  status.upstream = split === -1 ? null : names.slice(split + 3)
}

/** Repository-relative paths only: no absolute paths, no `..`, nothing Git would read as an option. */
export function assertSafePaths(paths: string[]): void {
  if (paths.length === 0) throw coded('invalid_params', 'No paths given.')
  for (const p of paths) {
    const bad =
      typeof p !== 'string' ||
      p === '' ||
      p.startsWith('/') ||
      p.startsWith('-') ||
      p.includes('\0') ||
      p.split(/[\\/]/).includes('..')
    if (bad) throw coded('invalid_params', `Unsafe path: ${String(p)}`)
  }
}

/** Branch names go after `git switch`, so refuse a leading dash and anything `git check-ref-format` rejects. */
export function assertSafeBranch(name: string): void {
  const bad =
    typeof name !== 'string' ||
    name === '' ||
    name.startsWith('-') ||
    /[\s~^:?*[\\\0]|\.\.|@\{|\/\/|\.lock$|\/$|^\//.test(name)
  if (bad) throw coded('invalid_params', `Invalid branch name: ${String(name)}`)
}

export function coded(code: string, message: string): Error {
  return Object.assign(new Error(message), { code })
}
