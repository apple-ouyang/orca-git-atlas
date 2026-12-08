// Pure helpers for the worker: parse `git status` and refuse unsafe arguments. No I/O here.
import type { ScmEntry, ScmStatus } from 'orca'

const CONFLICT_CODES = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'])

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
