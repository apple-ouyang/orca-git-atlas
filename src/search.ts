/**
 * GitLens-style commit search query parser and safe git-log argument builder.
 * Supports:
 *   message:<text> / msg:<text>  — match commit message (--grep)
 *   author:<name> / @<name>      — match author (--author)
 *   file:<path> / path:<path>    — filter by file path (-- <path>)
 *   change:<text> / ~<text>      — pickaxe search for added/removed code (-S)
 *   #<sha>                       — match exact commit hash prefix
 *   bare words                   — commit message search (or SHA if single 7-40 hex token)
 */

export interface ParsedCommitSearch {
  messages: string[]
  authors: string[]
  files: string[]
  changes: string[]
  sha: string | null
  raw: string
}

const HEX_SHA = /^[0-9a-f]{7,40}$/i
const UNSAFE_REF = /(?:^[-])|[\s~^:?*[\]\\@{}\x00-\x1f\x7f]|\.\.|\/\.|\.lock$/

/** Tokenize query string while preserving quoted values like message:"fix login". */
export function tokenizeSearch(input: string): string[] {
  const out: string[] = []
  const re = /([a-z]+:"[^"]*"|"[^"]*"|\S+)/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(input)) !== null) out.push(m[1])
  return out
}

function stripQuotes(s: string): string {
  return s.length >= 2 && s.startsWith('"') && s.endsWith('"') ? s.slice(1, -1) : s
}

export function parseSearchQuery(input: string): ParsedCommitSearch {
  const raw = String(input ?? '').trim()
  const res: ParsedCommitSearch = { messages: [], authors: [], files: [], changes: [], sha: null, raw }
  if (!raw) return res

  const tokens = tokenizeSearch(raw)
  for (const tok of tokens) {
    const kv = /^(message|msg|author|file|path|change):(.*)$/i.exec(tok)
    if (kv) {
      const k = kv[1].toLowerCase()
      const v = stripQuotes(kv[2]).trim()
      if (!v) continue
      if (k === 'message' || k === 'msg') res.messages.push(v)
      else if (k === 'author') res.authors.push(v)
      else if (k === 'file' || k === 'path') res.files.push(v)
      else if (k === 'change') res.changes.push(v)
      continue
    }
    if (tok.startsWith('@') && tok.length > 1) {
      res.authors.push(stripQuotes(tok.slice(1)))
      continue
    }
    if (tok.startsWith('~') && tok.length > 1) {
      res.changes.push(stripQuotes(tok.slice(1)))
      continue
    }
    if (tok.startsWith('#') && HEX_SHA.test(tok.slice(1))) {
      res.sha = tok.slice(1).toLowerCase()
      continue
    }
    const bare = stripQuotes(tok).trim()
    if (!bare) continue
    if (tokens.length === 1 && HEX_SHA.test(bare)) {
      res.sha = bare.toLowerCase()
    } else {
      res.messages.push(bare)
    }
  }
  return res
}

/** Reject pathspecs that could act as git options or escape via null bytes. */
export function isSafeSearchFile(path: string): boolean {
  if (!path || path.length > 512) return false
  if (path.startsWith('-') || path.includes('\0') || path.includes('\n') || path.includes('\r')) return false
  if (path.split(/[\\/]/).includes('..')) return false
  return true
}

/** Validate a ref (branch, remote branch, tag, HEAD, or commit SHA) used in Compare References. */
export function assertSafeCompareRef(ref: string): string {
  const s = String(ref ?? '').trim()
  if (!s || s.length > 256) throw new Error(`Invalid Git reference: ${ref}`)
  if (s === 'HEAD' || HEX_SHA.test(s)) return s
  if (UNSAFE_REF.test(s) || s.startsWith('/') || s.endsWith('/') || s.includes('//')) {
    throw new Error(`Unsafe Git reference: ${s}`)
  }
  return s
}

/** Build safe `git log` arguments from a parsed search query. */
export function buildSearchLogArgs(
  parsed: ParsedCommitSearch,
  limit: number,
  format: string
): string[] {
  const cap = Math.min(200, Math.max(1, Math.floor(limit || 50)))
  const args = ['log', `--max-count=${cap + 1}`, `--format=${format}`, '--decorate=full', '--regexp-ignore-case', '--fixed-strings']

  if (parsed.sha) {
    args.push(parsed.sha)
  } else {
    args.push('--all')
  }

  for (const m of parsed.messages) args.push(`--grep=${m}`)
  if (parsed.messages.length > 1) args.push('--all-match')
  for (const a of parsed.authors) args.push(`--author=${a}`)
  for (const c of parsed.changes) args.push(`-S${c}`)

  const safeFiles = parsed.files.filter(isSafeSearchFile)
  if (safeFiles.length) {
    args.push('--', ...safeFiles)
  }
  return args
}
