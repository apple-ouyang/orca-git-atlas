/**
 * Parsers for `git blame --porcelain` (with heatmap scores) and `git log --follow --numstat`
 * single-file history, powering the GitLens-style Line Blame & File History view.
 */

export interface BlameLine {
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
  /** 0 = oldest commit in this file, 1 = newest commit in this file (for heatmap coloring). */
  heat: number
}

export interface FileHistoryEntry {
  hash: string
  short: string
  subject: string
  author: string
  email: string
  timestamp: number
  path: string
  added?: number
  removed?: number
}

const ZERO_SHA = '0'.repeat(40)
const BLAME_HDR = /^([0-9a-f]{40})\s+(\d+)\s+(\d+)(?:\s+(\d+))?$/

interface CommitMeta {
  author: string
  email: string
  timestamp: number
  summary: string
  previousHash: string | null
  previousFilename: string | null
  boundary: boolean
}

/** Parse `git blame --porcelain` stdout into structured per-line records with normalized heatmap scores. */
export function parsePorcelainBlame(stdout: string): BlameLine[] {
  const rawLines = stdout.split('\n')
  const metaByHash = new Map<string, CommitMeta>()
  const out: BlameLine[] = []

  let curHash = ''
  let curFinalLine = 0
  let curMeta: CommitMeta | null = null

  for (let i = 0; i < rawLines.length; i++) {
    const row = rawLines[i]
    if (!curHash) {
      const m = BLAME_HDR.exec(row)
      if (!m) continue
      curHash = m[1]
      curFinalLine = Number(m[3])
      curMeta = metaByHash.get(curHash) ?? {
        author: '',
        email: '',
        timestamp: 0,
        summary: '',
        previousHash: null,
        previousFilename: null,
        boundary: false
      }
      metaByHash.set(curHash, curMeta)
      continue
    }

    if (row.startsWith('\t')) {
      const meta = curMeta!
      const uncommitted = curHash === ZERO_SHA
      out.push({
        line: curFinalLine,
        content: row.slice(1).replace(/\r$/, ''),
        hash: curHash,
        short: uncommitted ? 'working' : curHash.slice(0, 7),
        author: uncommitted ? 'Not Committed Yet' : meta.author || 'Unknown',
        email: meta.email,
        timestamp: meta.timestamp,
        summary: uncommitted ? 'Uncommitted changes' : meta.summary,
        previousHash: meta.previousHash,
        previousFilename: meta.previousFilename,
        boundary: meta.boundary,
        uncommitted,
        heat: 0.5
      })
      curHash = ''
      curMeta = null
      continue
    }

    if (!curMeta) continue
    if (row.startsWith('author ')) curMeta.author = row.slice(7)
    else if (row.startsWith('author-mail ')) curMeta.email = row.slice(12).replace(/^<|>$/g, '')
    else if (row.startsWith('author-time ')) curMeta.timestamp = Number(row.slice(12)) || 0
    else if (row.startsWith('summary ')) curMeta.summary = row.slice(8)
    else if (row.startsWith('previous ')) {
      const sp = row.indexOf(' ', 9)
      if (sp > 9) {
        curMeta.previousHash = row.slice(9, sp)
        curMeta.previousFilename = row.slice(sp + 1)
      }
    } else if (row === 'boundary') {
      curMeta.boundary = true
    }
  }

  // Normalize heat across committed lines: newest = 1, oldest = 0.
  const times = out.filter((l) => !l.uncommitted && l.timestamp > 0).map((l) => l.timestamp)
  if (times.length > 0) {
    const minT = Math.min(...times)
    const maxT = Math.max(...times)
    const span = maxT - minT
    for (const l of out) {
      if (l.uncommitted) l.heat = 1
      else if (span === 0) l.heat = 1
      else l.heat = Math.max(0, Math.min(1, (l.timestamp - minT) / span))
    }
  }
  return out
}

export const FILE_HISTORY_FORMAT = '%x1e%H%x1f%an%x1f%ae%x1f%at%x1f%s%x1f'

/** Parse `git log --follow --numstat --format=<FILE_HISTORY_FORMAT>` stdout. */
export function parseFileHistory(stdout: string, fallbackPath: string): FileHistoryEntry[] {
  const entries: FileHistoryEntry[] = []
  for (const chunk of stdout.split('\x1e')) {
    if (!chunk.trim()) continue
    const parts = chunk.split('\x1f')
    if (parts.length < 6) continue
    const [hash, author, email, tsRaw, subject, rest] = parts
    if (!/^[0-9a-f]{40}$/i.test(hash)) continue

    let added: number | undefined
    let removed: number | undefined
    let path = fallbackPath
    const statLine = rest.split('\n').map((l) => l.trim()).find((l) => l.includes('\t'))
    if (statLine) {
      const cols = statLine.split('\t')
      if (cols.length >= 3) {
        if (/^\d+$/.test(cols[0])) added = Number(cols[0])
        if (/^\d+$/.test(cols[1])) removed = Number(cols[1])
        const rawPath = cols.slice(2).join('\t').trim()
        // Handle git rename syntax like "src/{old.ts => new.ts}" or "old.ts => new.ts"
        const brace = /^(.*)\{.* => (.*)\}(.*)$/.exec(rawPath)
        if (brace) path = brace[1] + brace[2] + brace[3]
        else if (rawPath.includes(' => ')) path = rawPath.split(' => ').pop()!.trim()
        else if (rawPath) path = rawPath
      }
    }

    entries.push({
      hash,
      short: hash.slice(0, 7),
      subject: subject.trim(),
      author: author.trim(),
      email: email.trim(),
      timestamp: Number(tsRaw) || 0,
      path,
      ...(added !== undefined ? { added } : {}),
      ...(removed !== undefined ? { removed } : {})
    })
  }
  return entries
}
