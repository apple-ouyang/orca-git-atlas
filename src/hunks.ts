// Pure helpers for hunk-level staging: split one file's unified diff into hunks, and rebuild a
// patch for a single hunk that `git apply` accepts.
import { createHash } from 'node:crypto'
import type { ScmHunk } from 'orca'

export type ParsedDiff = {
  /** Everything before the first `@@`: `diff --git`, `index`, `---`, `+++`, mode lines. */
  header: string[]
  hunks: (ScmHunk & { body: string[] })[]
}

export function parseHunks(diff: string): ParsedDiff {
  const lines = diff.split('\n')
  // The diff ends with a newline, so the split leaves one empty string that is not a line.
  if (lines[lines.length - 1] === '') lines.pop()
  const firstHunk = lines.findIndex((line) => line.startsWith('@@ '))
  if (firstHunk === -1) return { header: lines, hunks: [] }

  const hunks: ParsedDiff['hunks'] = []
  let current: string[] = []
  const flush = () => {
    if (current.length === 0) return
    const body = current
    // The id is the hunk's content, so a stale click cannot apply a hunk that has since changed.
    const id = createHash('sha1').update(body.join('\n')).digest('hex').slice(0, 16)
    hunks.push({ id, header: body[0], lines: body.slice(1), body })
    current = []
  }
  for (const line of lines.slice(firstHunk)) {
    // Inside a hunk every line starts with ' ', '+', '-' or '\', so `@@ ` always opens a new one.
    if (line.startsWith('@@ ')) flush()
    current.push(line)
  }
  flush()
  return { header: lines.slice(0, firstHunk), hunks }
}

/** A patch holding only `hunk`, with the file header kept verbatim. */
export function buildPatch(parsed: ParsedDiff, id: string): string | null {
  const hunk = parsed.hunks.find((h) => h.id === id)
  if (!hunk) return null
  return [...parsed.header, ...hunk.body].join('\n') + '\n'
}

export type HunkEdit = { id: string; /** Indexes into the hunk's `lines`; every changed line when omitted. */ lines?: number[] }

/**
 * One hunk cut down to the chosen change lines, the way VS Code's "Stage Selected Ranges" and
 * `git add -p` (edit) do it. A change line left out must stay as it is on the side being patched:
 *  - forward apply (stage): an unchosen `+` is not added, an unchosen `-` stays as context;
 *  - reverse apply (unstage, discard): an unchosen `+` stays as context, an unchosen `-` is not restored.
 * The old/new counts in the `@@` line are recomputed so `git apply` accepts the result.
 */
function cutHunk(header: string, lines: string[], chosen: Set<number>, reverse: boolean): string[] | null {
  const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(header)
  if (!m) return null
  const out: string[] = []
  let kept = true
  let changes = 0
  lines.forEach((line, i) => {
    const t = line[0]
    if (t === '\\') {
      // "No newline at end of file" belongs to the line before it: it goes if that line went.
      if (kept) out.push(line)
      return
    }
    if (t === ' ') { out.push(line); kept = true; return }
    if (chosen.has(i)) { out.push(line); kept = true; changes++; return }
    if (t === '+') {
      if (reverse) { out.push(' ' + line.slice(1)); kept = true } else kept = false
    } else {
      if (reverse) kept = false
      else { out.push(' ' + line.slice(1)); kept = true }
    }
  })
  if (changes === 0) return null
  const count = (re: RegExp) => out.filter((l) => re.test(l[0] ?? '')).length
  const oldN = count(/[ -]/), newN = count(/[ +]/)
  return [`@@ -${m[1]},${oldN} +${m[2]},${newN} @@${m[3]}`, ...out]
}

/** A patch for several hunks (whole or partly chosen) of one file, in file order. Null if a hunk is gone or nothing is chosen. */
export function buildSelectionPatch(parsed: ParsedDiff, edits: HunkEdit[], reverse: boolean): string | null {
  const body: string[] = []
  for (const edit of edits) if (!parsed.hunks.some((h) => h.id === edit.id)) return null
  for (const hunk of parsed.hunks) {
    const edit = edits.find((e) => e.id === hunk.id)
    if (!edit) continue
    const all = hunk.lines.flatMap((l, i) => (l[0] === '+' || l[0] === '-' ? [i] : []))
    const chosen = new Set(edit.lines ? edit.lines.filter((i) => all.includes(i)) : all)
    const cut = cutHunk(hunk.header, hunk.lines, chosen, reverse)
    if (cut) body.push(...cut)
  }
  return body.length === 0 ? null : [...parsed.header, ...body].join('\n') + '\n'
}
