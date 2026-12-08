// Shared by the commit-message providers: fair-share truncation (from Orca's own source-control AI),
// the tool-free headless `claude` invocation, and clean-up of whatever a model wraps around its answer.
// The prompt itself is VS Code's, in vscodePrompt.ts. Pure functions only; the worker does the running.

/** What the prompt may carry of the diffs; past this, files share the budget fairly. */
export const DIFF_BYTE_BUDGET = 200_000

/** Splits at `diff --git` headers, keeping each boundary newline so the pieces concatenate back exactly. */
function fileSections(diff: string): string[] {
  const boundary = '\ndiff --git '
  const sections: string[] = []
  let start = 0
  for (let next = diff.indexOf(boundary); next !== -1; next = diff.indexOf(boundary, start)) {
    sections.push(diff.slice(start, next + 1))
    start = next + 1
  }
  sections.push(diff.slice(start))
  return sections
}

/** Clips to `limit`, preferring a whole line and leaving a marker, unless one line would eat the allowance. */
export function clip(section: string, limit: number): string {
  if (section.length <= limit) return section
  if (limit <= 0) return ''
  const markerFor = (omitted: number) => `\n...(diff truncated, ${omitted} bytes omitted)\n`
  let marker = markerFor(section.length)
  if (marker.length >= limit) return marker.slice(0, limit)
  const target = limit - marker.length
  const lineBreak = section.lastIndexOf('\n', target)
  const cut = lineBreak > target / 2 ? lineBreak : target
  marker = markerFor(section.length - cut)
  return section.slice(0, Math.min(cut, Math.max(0, limit - marker.length))) + marker
}

/** Hands each file an equal share, and passes what small files do not use on to the big ones. */
export function allocate(sizes: number[], budget: number): number[] {
  const given = sizes.map(() => 0)
  let active = sizes.map((_, i) => i)
  let remaining = budget
  while (active.length > 0 && remaining > 0) {
    const share = Math.floor(remaining / active.length)
    if (share === 0) break
    const still: number[] = []
    for (const i of active) {
      const need = sizes[i] - given[i]
      const grant = Math.min(need, share)
      given[i] += grant
      remaining -= grant
      if (grant < need) still.push(i)
    }
    active = still
  }
  return given
}

/** One enormous generated file must not crowd the human-written changes out of the prompt. */
export function truncateDiff(diff: string, budget = DIFF_BYTE_BUDGET): string {
  if (diff.length <= budget) return diff
  const sections = fileSections(diff)
  if (sections.length <= 1) return clip(diff, budget)
  const shares = allocate(sections.map((s) => s.length), budget)
  return sections.map((s, i) => clip(s, shares[i])).join('')
}

/**
 * Arguments for a one-shot, **tool-free** `claude` run: `--tools ''` gives the model no tools at all, so a
 * hostile line in the diff can at worst change the wording of the message. Hooks and MCP servers are off.
 */
export function claudeArgs(model: string, system: string): string[] {
  return [
    // `--system-prompt` replaces Claude Code's own coding-agent prompt with the commit-message rules.
    '-p', '--output-format', 'text', '--model', model, '--system-prompt', system,
    '--tools', '', '--permission-mode', 'dontAsk',
    '--strict-mcp-config', '--settings', '{"disableAllHooks":true}'
  ]
}

/** Strips what CLIs wrap around an answer: progress lines, one enclosing fence, a list marker. */
export function cleanMessage(raw: string): string {
  let text = raw.replace(/\r\n?/g, '\n').trim()
  const newline = text.indexOf('\n')
  if (newline !== -1) {
    const first = text.slice(0, newline)
    if (/^(generating|thinking)\b/i.test(first) || /^[.…]+$/.test(first.trim())) text = text.slice(newline + 1).trim()
  }
  const fenced = /^```[^\n]*\n([\s\S]*?)\n```$/.exec(text)
  if (fenced) text = fenced[1].trim()
  return text.replace(/^(\s*)(?:[-*•●]\s+|\d+[.)]\s+)/, '$1').trim()
}
