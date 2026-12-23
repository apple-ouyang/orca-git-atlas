// The Source Control worker: answers the panel by running `git` in the workspace's folder.
// It resolves the folder from the workspace id itself, so a panel can only reach workspaces Orca lists.
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync,
  type Stats
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, delimiter, dirname, join, resolve, sep } from 'node:path'
import type { ScmPrCompare, ScmStatus } from 'orca'
import type { OrcaWorkerApi } from 'orca/worker'
import { assertSafeBranch, assertSafePaths, capStatus, coded, isDirEntryPath, parseStatus } from './git'
import { avatarUrl, fetchAvatar } from './avatars'
import { classifyGhError, defaultBody, defaultTitle, githubRepo, mapPr, mapPrDetail, mapTimeline, splitDiffByFile, TIMELINE_QUERY } from './github'
import { claudeArgs, cleanMessage } from './commitMessage'
import { buildPrMessage, parsePrResponse, PR_SYSTEM_PROMPT } from './prPrompt'
import { HISTORY_FORMAT, parseChanges, parseHistory, pullRequestUrl, remoteBranchUrl, remoteRepoUrl, remoteCommitUrl, remoteFileUrl, remoteTreeUrl } from './commits'
import {
  aggregateContributors, BRANCH_FORMAT, CONTRIBUTOR_FORMAT, parseBranches, parseRemotes, parseTags, REMOTE_BRANCH_FORMAT, TAG_FORMAT
} from './explore'
import { layoutGraph } from './graph'
import { buildMessages, parseResponse, temperatureFor, type FileChange, type RecentCommits } from './vscodePrompt'
import { parseWorktreeList } from './worktrees'
import { buildSelectionPatch, parseHunks } from './hunks'
import {
  assertSafeHash,
  assertStashIndex,
  LOG_FORMAT,
  parseLog,
  parseStashes,
  STASH_FORMAT
} from './history'
import { assertSafeCompareRef, buildSearchLogArgs, parseSearchQuery } from './search'
import { FILE_HISTORY_FORMAT, parseFileHistory, parsePorcelainBlame } from './blame'
import { buildRebaseTodo, parseReflog, REFLOG_FORMAT } from './rebase'

const MAX_DIFF_BYTES = 200_000
const MAX_EDIT_BYTES = 2_000_000
const GIT_TIMEOUT_MS = 60_000

type GitResult = { stdout: string; stderr: string; code: number }

// "Show Git Output": what this plugin asked git to do that changed something or talked to a remote. Reads are
// left out (the panel polls every few seconds), and credentials inside URLs never reach the log.
const GIT_OUTPUT_MAX = 300
const gitOutput: string[] = []
const WRITES = new Set(['add', 'rm', 'restore', 'reset', 'commit', 'push', 'pull', 'fetch', 'switch', 'checkout', 'merge', 'rebase', 'apply', 'cherry-pick', 'revert', 'clone'])
function worthLogging(args: string[]): boolean {
  const [cmd, sub] = args
  if (WRITES.has(cmd)) return true
  if (cmd === 'stash') return sub !== 'list' && sub !== 'show'
  if (cmd === 'branch') return args.some((a) => /^-(d|D|m|M|c|C)$/.test(a))
  if (cmd === 'tag') return args.length > 1 && !args.some((a) => /^-(l|n)/.test(a))
  if (cmd === 'remote') return ['add', 'remove', 'rename', 'set-url', 'prune'].includes(sub)
  return false
}
function logGit(args: string[], code: number, stderr: string): void {
  if (!worthLogging(args)) return
  const time = new Date().toTimeString().slice(0, 8)
  const scrub = (s: string) => s.replace(/(\w+:\/\/)[^@/\s]+@/g, '$1')
  const first = scrub(stderr.trim().split('\n')[0] ?? '').slice(0, 200)
  gitOutput.push(`${time}  git ${args.map(scrub).join(' ').slice(0, 300)}  ${code === 0 ? '→ ok' : `→ exit ${code}${first ? ': ' + first : ''}`}`)
  if (gitOutput.length > GIT_OUTPUT_MAX) gitOutput.shift()
}

function git(
  cwd: string,
  args: string[],
  okCodes: number[] = [0],
  extraEnv: Record<string, string> = {},
  input?: string
): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      args,
      {
        cwd,
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: 16 * 1024 * 1024,
        // Never block on a credential prompt; keep `status` from taking index locks.
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: '0',
          GIT_OPTIONAL_LOCKS: '0',
          LC_ALL: 'C',
          ...extraEnv
        }
      },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0
        logGit(args, code, stderr)
        if (okCodes.includes(code)) return resolve({ stdout, stderr, code })
        reject(new Error((stderr || error?.message || 'git failed').trim()))
      }
    )
    // `git apply` reads its patch from stdin; ending it is also what lets the command start.
    if (input !== undefined) child.stdin?.end(input)
  })
}

/** Where stub files for the Commit Diff editor live; older ones are swept away on each open. */
const STUB_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

/** Adds a pattern to the repository's local exclude file, so the stub folder never shows in `git status`. */
async function excludeLocally(cwd: string, pattern: string): Promise<void> {
  const where = (await git(cwd, ['rev-parse', '--git-path', 'info/exclude'])).stdout.trim()
  const file = resolve(cwd, where)
  mkdirSync(dirname(file), { recursive: true })
  const current = existsSync(file) ? readFileSync(file, 'utf8') : ''
  if (current.split('\n').includes(pattern)) return
  appendFileSync(file, `${current && !current.endsWith('\n') ? '\n' : ''}# Orca Source Control plugin\n${pattern}\n`)
}

/**
 * Orca opens editors on files, so a commit diff or a pull request is a tiny JSON stub the Commit Diff /
 * Pull Request editor reads. In a normal checkout it goes inside `.git/` (never listed by git); in a linked
 * worktree, where `.git` is a file, it goes in an excluded folder. `label` names the file (and so the tab).
 * Returns the path relative to the worktree.
 */
async function writeDiffStub(cwd: string, stub: Record<string, unknown>, label: string): Promise<string> {
  // A checkout is untrusted input: a repository can commit `.orca-git-atlas` as a symlink to anywhere. Every
  // step below uses lstat (never follows links) and the folder must resolve to inside this worktree.
  const dotGitStat = lstatOrNull(join(cwd, '.git'))
  const inGit = !!dotGitStat && dotGitStat.isDirectory() && !dotGitStat.isSymbolicLink()
  const dirRel = inGit ? join('.git', 'orca-git-atlas') : '.orca-git-atlas'
  const dir = join(cwd, dirRel)
  const existing = lstatOrNull(dir)
  if (existing && (existing.isSymbolicLink() || !existing.isDirectory())) {
    throw new Error(`Refusing to use ${dirRel}: it is not a plain folder.`)
  }
  mkdirSync(dir, { recursive: true })
  if (!realpathSync(dir).startsWith(realpathSync(cwd) + sep)) {
    throw new Error(`Refusing to use ${dirRel}: it points outside the worktree.`)
  }
  if (!inGit) await excludeLocally(cwd, '/.orca-git-atlas/')
  // Only our own stubs are ever swept: regular files ending in .gitatlas, never links or anything else.
  for (const entry of readdirSync(dir)) {
    const file = join(dir, entry)
    const st = lstatOrNull(file)
    if (st && st.isFile() && entry.endsWith('.gitatlas') && Date.now() - st.mtimeMs > STUB_MAX_AGE_MS) unlinkSync(file)
  }
  const body = JSON.stringify({ v: 1, ...stub })
  const base = label.replace(/[^\w.@# -]/g, '_')
  // Two files named alike in different folders must not share a stub, or one tab would show the other.
  for (let n = 0; ; n++) {
    const name = `${base}${n ? ` (${n + 1})` : ''}.gitatlas`
    const file = join(dir, name)
    const st = lstatOrNull(file)
    // A link or odd entry in the way is skipped, never written through.
    if (st && (!st.isFile() || st.isSymbolicLink())) continue
    if (!st || readFileSync(file, 'utf8') === body) {
      writeFileSync(file, body)
      return join(dirRel, name)
    }
  }
}

function lstatOrNull(p: string): Stats | null {
  try {
    return lstatSync(p)
  } catch {
    return null
  }
}

/** An executable the worker should run: an env override, then PATH, then the usual install spots. */
function findExecutable(override: string | undefined, name: string, extra: string[]): string | null {
  const candidates = [
    override,
    ...(process.env.PATH ?? '').split(delimiter).filter(Boolean).map((dir) => join(dir, name)),
    ...extra
  ]
  return candidates.find((c): c is string => !!c && existsSync(c)) ?? null
}

const copilotCli = (): string | null =>
  findExecutable(process.env.ORCA_SCM_COPILOT_PATH, 'copilot', [
    join(homedir(), '.local/share/orca-source-control/copilot/node_modules/.bin/copilot'),
    join(homedir(), '.local/bin/copilot'),
    '/opt/homebrew/bin/copilot',
    '/usr/local/bin/copilot'
  ])

const ghCli = (): string | null => findExecutable(process.env.ORCA_SCM_GH_PATH, 'gh', ['/usr/local/bin/gh', '/opt/homebrew/bin/gh'])

const claudeCli = (): string | null =>
  findExecutable(process.env.ORCA_SCM_CLAUDE_PATH, 'claude', [
    join(homedir(), '.local/bin/claude'),
    join(homedir(), '.claude/local/claude'),
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude'
  ])

/** Runs a command with `input` on stdin and returns its stdout; failures carry the command's own message. */
function runWithInput(
  cmd: string, args: string[], input: string, cwd: string, timeoutMs: number, env: Record<string, string> = {}
): Promise<string> {
  return new Promise((done, fail) => {
    const child = execFile(cmd, args, { cwd, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, ...env } }, (error, stdout, stderr) => {
      if (!error) return done(stdout)
      const detail = (stderr || stdout || error.message).trim().slice(0, 400)
      fail(new Error(`${basename(cmd)} failed: ${detail}`))
    })
    child.stdin?.end(input)
  })
}

/** Opens an https link in the default browser. The worker does it, so no click in the panel has to survive a long push. */
function openInBrowser(url: string): Promise<void> {
  if (new URL(url).protocol !== 'https:') throw new Error('Only https links can be opened.')
  const custom = process.env.ORCA_SCM_OPEN_COMMAND
  const [cmd, args]: [string, string[]] = custom
    ? [custom, [url]]
    : process.platform === 'darwin'
      ? ['open', [url]]
      : process.platform === 'win32'
        ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
        : ['xdg-open', [url]]
  return new Promise((done, fail) => {
    const child = spawn(cmd, args, { stdio: 'ignore', detached: true })
    child.on('error', (e) => fail(new Error(`Could not open the browser: ${e.message}`)))
    child.on('spawn', () => { child.unref(); done() })
  })
}

/** The panel runs in a sandbox with no clipboard access, so the worker pipes text to the OS tool. */
function copyToClipboard(text: string): Promise<void> {
  const [cmd, args]: [string, string[]] =
    process.platform === 'darwin'
      ? ['pbcopy', []]
      : process.platform === 'win32'
        ? ['clip', []]
        : ['xclip', ['-selection', 'clipboard']]
  return new Promise((done, fail) => {
    const child = spawn(cmd, args, { stdio: ['pipe', 'ignore', 'ignore'] })
    child.on('error', (e) => fail(new Error(`Could not copy: ${e.message}`)))
    child.on('close', (code) => (code === 0 ? done() : fail(new Error('Could not copy to the clipboard.'))))
    child.stdin?.end(text)
  })
}

export default function activate(orca: OrcaWorkerApi): void {
  async function folder(workspaceId: string): Promise<string> {
    const { workspaces } = await orca.host.call('workspace.list')
    const found = workspaces.find((w) => w.id === workspaceId)
    if (!found) throw coded('invalid_params', 'Unknown workspace.')
    return found.path
  }

  /** Which unfinished operation, if any, left this repository's control files behind. */
  async function operation(cwd: string): Promise<'merge' | 'rebase' | 'cherry-pick' | null> {
    // In a linked worktree these files live in that worktree's own git dir, which this resolves.
    const dir = resolve(cwd, (await git(cwd, ['rev-parse', '--git-dir'])).stdout.trim())
    const has = (name: string) => existsSync(join(dir, name))
    if (has('rebase-merge') || has('rebase-apply')) return 'rebase'
    if (has('MERGE_HEAD')) return 'merge'
    if (has('CHERRY_PICK_HEAD')) return 'cherry-pick'
    return null
  }

  // Line counts of untracked files, remembered by size and modification time so the 3-second poll never re-reads one.
  const untrackedCounts = new Map<string, { key: string; lines: number | null }>()

  function countUntracked(cwd: string, path: string): number | null {
    try {
      const file = join(cwd, path)
      const st = lstatSync(file)
      if (!st.isFile() || st.size > 1_000_000) return null
      const key = `${st.size}:${st.mtimeMs}`
      const hit = untrackedCounts.get(file)
      if (hit && hit.key === key) return hit.lines
      const buf = readFileSync(file)
      let lines: number | null = null
      if (!buf.subarray(0, 8000).includes(0)) {
        lines = 0
        for (const byte of buf) if (byte === 10) lines++
        if (buf.length > 0 && buf[buf.length - 1] !== 10) lines++
      }
      untrackedCounts.set(file, { key, lines })
      if (untrackedCounts.size > 2000) untrackedCounts.clear()
      return lines
    } catch {
      return null
    }
  }

  /** Adds +n −n to each changed file, from `git diff --numstat` (and a line count for untracked files). */
  async function addStats(cwd: string, st: ScmStatus): Promise<void> {
    if (st.staged.length + st.changes.length > 400) return
    const parse = (raw: string) => {
      const map = new Map<string, { a: number; r: number }>()
      for (const rec of raw.split('\0')) {
        const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(rec)
        if (m && m[1] !== '-') map.set(m[3], { a: Number(m[1]), r: Number(m[2]) })
      }
      return map
    }
    const [unstaged, staged] = await Promise.all([
      git(cwd, ['diff', '--no-renames', '--numstat', '-z'], [0, 1]).then((r) => parse(r.stdout)),
      git(cwd, ['diff', '--cached', '--no-renames', '--numstat', '-z'], [0, 1]).then((r) => parse(r.stdout))
    ])
    for (const e of st.staged) { const s = staged.get(e.path); if (s) { e.added = s.a; e.removed = s.r } }
    for (const e of st.changes) {
      if (e.letter === 'U') { const n = countUntracked(cwd, e.path); if (n !== null) { e.added = n; e.removed = 0 } continue }
      const s = unstaged.get(e.path)
      if (s) { e.added = s.a; e.removed = s.r }
    }
  }

  async function status(cwd: string): Promise<ScmStatus> {
    let out: GitResult
    let fallbackTruncated = false
    try {
      // Collapse untracked directories (`normal`) so repos with tens of thousands of generated files
      // stay fast and below Orca's 1 MiB RPC response limit.
      out = await git(cwd, ['status', '--porcelain=v1', '-z', '-b', '--untracked-files=normal'])
    } catch (e) {
      if (!/maxBuffer/i.test(String(e))) throw e
      out = await git(cwd, ['status', '--porcelain=v1', '-z', '-b', '--untracked-files=no'])
      fallbackTruncated = true
    }
    const parsed = parseStatus(out.stdout)
    await addStats(cwd, parsed).catch(() => {})
    const full: ScmStatus = {
      ...parsed,
      operation: await operation(cwd),
      ...(fallbackTruncated ? { truncated: true } : {})
    }
    return capStatus(full)
  }

  /** Runs a mutation, then answers with the fresh status so the panel never shows stale rows. */
  async function mutate(workspaceId: string, run: (cwd: string) => Promise<void>) {
    const cwd = await folder(workspaceId)
    await run(cwd)
    return status(cwd)
  }

  orca.panels.handle('scm.context', async () => {
    const context = await orca.host.call('workspace.readContext')
    if (!context?.workspaceId) return null
    const { workspaces } = await orca.host.call('workspace.list')
    const found = workspaces.find((w) => w.id === context.workspaceId)
    if (!found) return null
    const probe = await git(found.path, ['rev-parse', '--is-inside-work-tree'], [0, 128])
    if (probe.code !== 0) return null
    // The repository's own name (what VS Code's Repositories row shows), not the worktree's branch label.
    return { workspaceId: context.workspaceId, name: context.displayName, repo: found.project ?? found.name }
  })

  orca.panels.handle('scm.status', async ({ workspaceId }) => status(await folder(workspaceId)))

  const diffContextArgs = (context?: number): string[] => {
    if (context === undefined || context === null) return []
    const n = Math.min(99_999, Math.max(0, Math.trunc(Number(context))))
    return Number.isFinite(n) ? [`-U${n}`] : []
  }

  orca.panels.handle('scm.diff', async ({ workspaceId, path, staged, context }) => {
    assertSafePaths([path])
    if (isDirEntryPath(path)) return { text: '', truncated: false }
    const cwd = await folder(workspaceId)
    const ctx = diffContextArgs(context)
    const tracked = await git(cwd, ['ls-files', '--error-unmatch', '--', path], [0, 1])
    // An untracked file has no index entry, so diff it against nothing (exit 1 means "differs").
    const result =
      tracked.code !== 0 && !staged
        ? await git(cwd, ['diff', '--no-color', ...ctx, '--no-index', '--', '/dev/null', path], [0, 1])
        : await git(cwd, ['diff', '--no-color', ...ctx, ...(staged ? ['--cached'] : []), '--', path])
    const truncated = result.stdout.length > MAX_DIFF_BYTES
    return { text: truncated ? result.stdout.slice(0, MAX_DIFF_BYTES) : result.stdout, truncated }
  })

  function sha256(buf: Buffer): string {
    return createHash('sha256').update(buf).digest('hex')
  }

  /** Resolves a safe repository-relative working-tree file, refusing `.git`, symlinks, escapes, binaries, and oversized files. */
  async function inspectEditableFile(cwd: string, relPath: string): Promise<
    | { ok: true; file: string; buf: Buffer }
    | { ok: false; reason: 'missing' | 'binary' | 'too_large' | 'symlink' | 'not_file' }
  > {
    assertSafePaths([relPath])
    if (/^[A-Za-z]:/.test(relPath) || relPath.split(/[\\/]/).includes('.git')) {
      throw coded('invalid_params', `Refusing to edit protected path: ${relPath}`)
    }
    const top = (await git(cwd, ['rev-parse', '--show-toplevel'])).stdout.trim() || cwd
    const file = resolve(top, relPath)
    const st = lstatOrNull(file)
    if (!st) return { ok: false, reason: 'missing' }
    if (st.isSymbolicLink()) return { ok: false, reason: 'symlink' }
    if (!st.isFile()) return { ok: false, reason: 'not_file' }
    const realTop = realPath(top)
    const realFile = realPath(file)
    if (!realFile.startsWith(realTop + sep)) return { ok: false, reason: 'symlink' }
    if (st.size > MAX_EDIT_BYTES) return { ok: false, reason: 'too_large' }
    const buf = readFileSync(file)
    if (buf.subarray(0, 8000).includes(0)) return { ok: false, reason: 'binary' }
    return { ok: true, file, buf }
  }

  orca.panels.handle('scm.readFile', async ({ workspaceId, path, staged }) => {
    if (staged) return { editable: false, reason: 'read_only' as const }
    const cwd = await folder(workspaceId)
    const inspected = await inspectEditableFile(cwd, path)
    if (!inspected.ok) return { editable: false, reason: inspected.reason }
    const raw = inspected.buf.toString('utf8')
    const eol: '\n' | '\r\n' = raw.includes('\r\n') ? '\r\n' : '\n'
    const text = eol === '\r\n' ? raw.replace(/\r\n/g, '\n') : raw
    return { editable: true, text, eol, hash: sha256(inspected.buf) }
  })

  orca.panels.handle('scm.writeFile', async ({ workspaceId, path, text, eol, expectedHash, staged }) => {
    if (staged) throw coded('invalid_params', 'Staged or committed views are read-only.')
    if (typeof text !== 'string') throw coded('invalid_params', 'File content must be a string.')
    const outText = eol === '\r\n' ? text.replace(/\r?\n/g, '\r\n') : text
    const outBuf = Buffer.from(outText, 'utf8')
    if (outBuf.length > MAX_EDIT_BYTES) throw coded('invalid_params', 'File is too large to save from this editor.')
    const cwd = await folder(workspaceId)
    const inspected = await inspectEditableFile(cwd, path)
    if (!inspected.ok) {
      throw coded('invalid_params', `Cannot save file (${inspected.reason}).`)
    }
    if (expectedHash && sha256(inspected.buf) !== expectedHash) {
      throw coded('conflict', 'File changed on disk since it was loaded. Refresh before editing.')
    }
    writeFileSync(inspected.file, outBuf)
    orca.panels.post('scm.refresh', { workspaceId })
    return { saved: true as const, hash: sha256(outBuf) }
  })

  orca.panels.handle('scm.stage', ({ workspaceId, paths }) => {
    assertSafePaths(paths)
    return mutate(workspaceId, async (cwd) => void (await git(cwd, ['add', '-A', '--', ...paths])))
  })

  orca.panels.handle('scm.unstage', ({ workspaceId, paths }) => {
    assertSafePaths(paths)
    return mutate(workspaceId, async (cwd) => {
      try {
        await git(cwd, ['restore', '--staged', '--', ...paths])
      } catch {
        // No commits yet: there is no HEAD to restore from, so drop the paths from the index.
        await git(cwd, ['rm', '--cached', '-r', '-q', '--', ...paths])
      }
    })
  })

  orca.panels.handle('scm.discard', ({ workspaceId, paths }) => {
    assertSafePaths(paths)
    return mutate(workspaceId, async (cwd) => {
      const current = await status(cwd)
      const untracked = new Set(
        current.changes.filter((e) => e.letter === 'U').map((e) => e.path)
      )
      const toClean = paths.filter((p) => untracked.has(p))
      const toRestore = paths.filter((p) => !untracked.has(p))
      const cleanFiles = toClean.filter((p) => !isDirEntryPath(p))
      const cleanDirs = toClean.filter((p) => isDirEntryPath(p))
      if (toRestore.length > 0) await git(cwd, ['restore', '--', ...toRestore])
      if (cleanFiles.length > 0) await git(cwd, ['clean', '-f', '-q', '--', ...cleanFiles])
      if (cleanDirs.length > 0) await git(cwd, ['clean', '-f', '-d', '-q', '--', ...cleanDirs])
    })
  })

  orca.panels.handle('scm.commit', ({ workspaceId, message, amend, signoff, scope }) => {
    const text = message.trim()
    return mutate(workspaceId, async (cwd) => {
      const op = await operation(cwd)
      // "Commit All" stages everything first, "Commit Staged" refuses to run with nothing staged, as in VS Code.
      if (scope === 'all') await git(cwd, ['add', '-A'])
      else if (scope === 'staged' && (await status(cwd)).staged.length === 0) throw new Error('There are no staged changes to commit.')
      // Mid-operation, an empty message means "use the one Git prepared" (MERGE_MSG and friends).
      if (!text && !amend && !op) throw coded('invalid_params', 'Enter a commit message.')
      if (op === 'rebase' && !amend) {
        // `rebase --continue` would open an editor; `true` accepts the prepared message instead.
        await git(cwd, ['rebase', '--continue'], [0], { GIT_EDITOR: 'true' })
        return
      }
      const args = ['commit', ...(amend ? ['--amend'] : []), ...(signoff ? ['--signoff'] : [])]
      args.push(...(text ? ['-m', text] : ['--no-edit']))
      await git(cwd, args)
    })
  })

  /** One tracked file's diff, parsed. `staged` picks index-vs-HEAD instead of worktree-vs-index. */
  async function fileHunks(cwd: string, path: string, staged: boolean, context?: number) {
    const out = await git(cwd, [
      'diff',
      '--no-color',
      '--no-ext-diff',
      ...diffContextArgs(context),
      ...(staged ? ['--cached'] : []),
      '--',
      path
    ])
    return parseHunks(out.stdout)
  }

  orca.panels.handle('scm.hunks', async ({ workspaceId, path, staged, context }) => {
    assertSafePaths([path])
    const parsed = await fileHunks(await folder(workspaceId), path, staged, context)
    return { hunks: parsed.hunks.map(({ id, header, lines }) => ({ id, header, lines })) }
  })

  orca.panels.handle('scm.hunkApply', ({ workspaceId, path, staged, context, id, action, lines, edits }) => {
    assertSafePaths([path])
    // Each action only makes sense on one side of the index; refuse the rest instead of guessing.
    const valid =
      (action === 'stage' && !staged) ||
      (action === 'discard' && !staged) ||
      (action === 'unstage' && staged)
    if (!valid) throw coded('invalid_params', `Cannot ${String(action)} a ${staged ? 'staged' : 'unstaged'} hunk.`)
    // One hunk (optionally only some of its lines) or several at once; several must go in one patch because
    // applying the first moves the line numbers the others were cut against.
    const list = edits ?? (id === undefined ? [] : [{ id, lines }])
    const bad = (n: unknown) => !Number.isInteger(n) || (n as number) < 0
    if (list.length === 0 || list.some((e) => typeof e.id !== 'string' || (e.lines !== undefined && (!Array.isArray(e.lines) || e.lines.some(bad))))) {
      throw coded('invalid_params', 'Choose at least one change.')
    }
    return mutate(workspaceId, async (cwd) => {
      const parsed = await fileHunks(cwd, path, staged, context)
      const reverse = action !== 'stage'
      const patch = buildSelectionPatch(parsed, list, reverse)
      if (patch === null) throw coded('conflict', 'This change was edited since it was shown. Refresh and try again.')
      const flags =
        action === 'stage' ? ['--cached'] : action === 'unstage' ? ['--cached', '--reverse'] : ['--reverse']
      await git(cwd, ['apply', ...flags, '-'], [0], {}, patch)
    })
  })

  orca.panels.handle('scm.resolve', ({ workspaceId, paths, side }) => {
    assertSafePaths(paths)
    if (side !== 'ours' && side !== 'theirs') {
      throw coded('invalid_params', `Unknown side: ${String(side)}`)
    }
    return mutate(workspaceId, async (cwd) => {
      for (const path of paths) {
        let checkedOut = true
        try {
          await git(cwd, ['checkout', `--${side}`, '--', path])
        } catch {
          checkedOut = false
        }
        // Only the checkout failing means the chosen side deleted the file: accept the deletion.
        // A failed `add` must surface as an error, never turn into a delete.
        if (checkedOut) await git(cwd, ['add', '--', path])
        else await git(cwd, ['rm', '-f', '-q', '--', path])
      }
    })
  })

  orca.panels.handle('scm.abort', ({ workspaceId }) =>
    mutate(workspaceId, async (cwd) => {
      const op = await operation(cwd)
      if (!op) throw coded('invalid_params', 'Nothing to abort.')
      await git(cwd, [op, '--abort'])
    })
  )

  orca.panels.handle('scm.branches', async ({ workspaceId }) => {
    const cwd = await folder(workspaceId)
    const out = await git(cwd, [
      'for-each-ref',
      '--format=%(HEAD)%09%(refname:short)',
      '--sort=-committerdate',
      'refs/heads'
    ])
    const branches = out.stdout
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [head, name] = line.split('\t')
        return { name, current: head === '*' }
      })
    return { branches }
  })

  orca.panels.handle('scm.checkout', ({ workspaceId, name, create, from }) => {
    assertSafeBranch(name)
    if (from !== undefined) assertSafeBranch(from)
    return mutate(workspaceId, async (cwd) => {
      // "Create Branch From…" starts the branch at `from` instead of HEAD.
      await git(cwd, ['switch', ...(create ? ['-c'] : []), name, ...(create && from ? [from] : [])])
    })
  })

  const cleanRefName = (name: unknown, what: string): string => {
    if (typeof name !== 'string') throw coded('invalid_params', `Invalid ${what}.`)
    assertSafeBranch(name.trim())
    return name.trim()
  }

  const cleanRemoteName = (name: unknown): string => {
    if (typeof name !== 'string' || !/^[\w][\w.-]{0,63}$/.test(name.trim())) throw coded('invalid_params', 'Invalid remote name.')
    return name.trim()
  }
  orca.panels.handle('scm.branchAction', ({ workspaceId, action, name, newName }) =>
    mutate(workspaceId, async (cwd) => {
      const current = (await git(cwd, ['symbolic-ref', '--short', '-q', 'HEAD'], [0, 1])).stdout.trim()
      if (action === 'merge') {
        const branch = cleanRefName(name, 'branch name')
        if (branch === current) throw new Error('A branch cannot be merged into itself.')
        await git(cwd, ['merge', '--no-edit', branch])
      } else if (action === 'rebase') {
        const branch = cleanRefName(name, 'branch name')
        if (branch === current) throw new Error('A branch cannot be rebased onto itself.')
        await git(cwd, ['rebase', branch], [0], { GIT_EDITOR: 'true' })
      } else if (action === 'delete' || action === 'forceDelete') {
        const branch = cleanRefName(name, 'branch name')
        if (branch === current) throw new Error('Switch to another branch before deleting this one.')
        await git(cwd, ['branch', action === 'forceDelete' ? '-D' : '-d', '--', branch])
      } else if (action === 'deleteRemote') {
        // `origin/topic`: the first segment is the remote, as `git branch -r` prints it.
        const full = cleanRefName(name, 'branch name')
        const cut = full.indexOf('/')
        if (cut < 1) throw coded('invalid_params', 'Pick a remote branch such as origin/topic.')
        await git(cwd, ['push', cleanRemoteName(full.slice(0, cut)), '--delete', '--', full.slice(cut + 1)])
      } else if (action === 'rename') {
        const next = cleanRefName(newName, 'branch name')
        if (!current) throw new Error('Check out a branch first: HEAD is detached.')
        await git(cwd, ['branch', '-m', '--', current, next])
      } else throw coded('invalid_params', `Unknown branch action: ${String(action)}`)
    })
  )

  const cleanRemoteUrl = (url: unknown): string => {
    const v = typeof url === 'string' ? url.trim() : ''
    // https, ssh and scp-style only: never `ext::`, `file:` or anything that starts like an option.
    if (!/^(https:\/\/|ssh:\/\/|git@[\w.-]+:)[^\s]+$/.test(v) || v.length > 500) throw coded('invalid_params', 'Enter an https or ssh repository URL.')
    return v
  }

  orca.panels.handle('scm.remoteAction', ({ workspaceId, action, name, url }) =>
    mutate(workspaceId, async (cwd) => {
      if (action === 'add') await git(cwd, ['remote', 'add', '--', cleanRemoteName(name), cleanRemoteUrl(url)])
      else if (action === 'remove') await git(cwd, ['remote', 'remove', cleanRemoteName(name)])
      else if (action === 'prune') await git(cwd, ['fetch', '--all', '--prune'])
      else throw coded('invalid_params', `Unknown remote action: ${String(action)}`)
    })
  )

  orca.panels.handle('scm.tagAction', ({ workspaceId, action, name, message, remote }) =>
    mutate(workspaceId, async (cwd) => {
      if (action === 'push') {
        await git(cwd, ['push', ...(remote ? [cleanRemoteName(remote)] : []), '--tags'])
        return
      }
      const tag = cleanRefName(name, 'tag name')
      if (action === 'create') {
        const text = typeof message === 'string' ? message.trim() : ''
        await git(cwd, text ? ['tag', '-a', '-m', text, '--', tag] : ['tag', '--', tag])
      } else if (action === 'delete') await git(cwd, ['tag', '-d', '--', tag])
      else if (action === 'deleteRemote') {
        const to = remote ? cleanRemoteName(remote) : ((await git(cwd, ['remote'])).stdout.split('\n').filter(Boolean)[0] ?? '')
        if (!to) throw new Error('This repository has no remote.')
        await git(cwd, ['push', to, '--delete', `refs/tags/${tag}`])
      } else throw coded('invalid_params', `Unknown tag action: ${String(action)}`)
    })
  )

  /** What the "…" menu's pickers choose from: remotes, remote branches and tags. */
  orca.panels.handle('scm.refs', async ({ workspaceId }) => {
    const cwd = await folder(workspaceId)
    const lines = async (args: string[]) => (await git(cwd, args, [0, 1])).stdout.split('\n').map((l) => l.trim()).filter(Boolean)
    const remotes = (await lines(['remote'])).slice(0, 50)
    // Full names, because `origin/HEAD` shortens to a bare `origin`, which is not a branch.
    const remoteBranches = (await lines(['for-each-ref', '--format=%(refname)', 'refs/remotes']))
      .filter((n) => !n.endsWith('/HEAD'))
      .map((n) => n.replace(/^refs\/remotes\//, ''))
      .slice(0, 500)
    const tags = (await lines(['tag', '--sort=-creatordate'])).slice(0, 500)
    return { remotes, remoteBranches, tags }
  })

  /** `git clone` next to the current repository (its parent folder), named after the URL; never over an existing folder. */
  orca.panels.handle('scm.clone', async ({ workspaceId, url }) => {
    const remote = cleanRemoteUrl(url)
    const cwd = await folder(workspaceId)
    const top = (await git(cwd, ['rev-parse', '--show-toplevel'])).stdout.trim()
    const name = (remote.split(/[/:]/).pop() ?? '').replace(/\.git$/, '')
    if (!/^[\w][\w.-]*$/.test(name)) throw coded('invalid_params', 'Could not work out a folder name from that URL.')
    const target = join(dirname(top), name)
    if (existsSync(target)) throw new Error(`${target} already exists.`)
    await new Promise<void>((done, fail) => {
      execFile('git', ['clone', '--', remote, target], { timeout: 600_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (error, _out, stderr) => {
        logGit(['clone', remote, target], error ? 1 : 0, stderr)
        error ? fail(new Error((stderr || error.message).trim().slice(0, 300))) : done()
      })
    })
    return { path: target }
  })

  orca.panels.handle('scm.gitOutput', async () => ({ text: gitOutput.length ? gitOutput.join('\n') : 'Nothing has been run yet. Changes, pulls, pushes and fetches made from this panel are listed here.' }))

  orca.panels.handle('scm.sync', ({ workspaceId, action, rebase, force, all, prune, remote, branch }) =>
    mutate(workspaceId, async (cwd) => {
      // A remote and branch only ever reach git as separate, validated arguments ("Pull from…", "Push to…").
      const to = remote ? [cleanRemoteName(remote), ...(branch ? [cleanRefName(branch, 'branch name')] : [])] : []
      const pull = () => git(cwd, ['pull', ...(rebase ? ['--rebase'] : []), ...to])
      const push = async () => {
        const current = await status(cwd)
        const lease = force ? ['--force-with-lease'] : []
        if (remote) await git(cwd, ['push', ...lease, ...(current.upstream ? [] : ['--set-upstream']), cleanRemoteName(remote), 'HEAD'])
        // A new branch has no upstream yet; publish it the way VS Code's "Publish Branch" does.
        else await git(cwd, current.upstream ? ['push', ...lease] : ['push', ...lease, '--set-upstream', 'origin', 'HEAD'])
      }
      if (action === 'fetch') await git(cwd, ['fetch', ...(all ? ['--all'] : remote ? [cleanRemoteName(remote)] : []), ...(prune ? ['--prune'] : [])])
      else if (action === 'pull') await pull()
      else if (action === 'push') await push()
      else {
        await pull()
        await push()
      }
    })
  )

  // Photos already asked for, including the "none" answers, so a scroll never refetches an author.
  const avatarCache = new Map<string, string | null>()

  orca.panels.handle('scm.avatars', async ({ emails }) => {
    const unique = [...new Set((Array.isArray(emails) ? emails : []).map((e) => String(e).trim().toLowerCase()))].slice(0, 40)
    const avatars: Record<string, string | null> = {}
    const todo: string[] = []
    for (const email of unique) {
      if (avatarCache.has(email)) avatars[email] = avatarCache.get(email) ?? null
      else todo.push(email)
    }
    const doFetch = globalThis.fetch
    // Four at a time: polite to the photo hosts, and a slow one cannot hold the rest up for long.
    for (let i = 0; i < todo.length; i += 4) {
      await Promise.all(
        todo.slice(i, i + 4).map(async (email) => {
          const url = avatarUrl(email)
          const photo = url && doFetch ? await fetchAvatar(url, doFetch) : null
          avatarCache.set(email, photo)
          avatars[email] = photo
        })
      )
    }
    return { avatars }
  })

  orca.panels.handle('scm.undoCommit', async ({ workspaceId, hash, force }) => {
    assertSafeHash(hash)
    const cwd = await folder(workspaceId)
    const head = (await git(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], [0, 1])).stdout.trim()
    if (!head) throw new Error('There is no commit to undo.')
    // A stale click must never undo a different commit than the one the person was looking at.
    if (!head.startsWith(hash.toLowerCase())) throw new Error('The latest commit changed. Refresh and try again.')
    const op = await operation(cwd)
    if (op) throw new Error(`Finish or abort the ${op} before undoing a commit.`)
    const parents = (await git(cwd, ['rev-list', '--parents', '-n1', head])).stdout.trim().split(' ').slice(1)
    if (parents.length > 1) throw new Error('This is a merge commit. Undoing a merge is not supported here.')
    const message = (await git(cwd, ['log', '-1', '--format=%B', head])).stdout.trimEnd()

    // On the upstream already? Then undoing it makes this branch differ from the remote.
    const upstream = await git(cwd, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'], [0, 128])
    const pushed = upstream.code === 0 && (await git(cwd, ['merge-base', '--is-ancestor', head, upstream.stdout.trim()], [0, 1])).code === 0
    if (pushed && !force) return { undone: false, pushed, message }

    // `reset --soft` moves the branch back and leaves the index alone, so the commit's changes are staged
    // again. A root commit has no parent to move to, so its branch ref is removed instead; same result.
    if (parents.length === 0) await git(cwd, ['update-ref', '-d', 'HEAD'])
    else await git(cwd, ['reset', '--soft', 'HEAD~1'])
    return { undone: true, pushed, message, status: await status(cwd) }
  })

  orca.panels.handle('scm.exploreBranches', async ({ workspaceId }) => {
    const cwd = await folder(workspaceId)
    const out = await git(cwd, ['for-each-ref', '--sort=-committerdate', `--format=${BRANCH_FORMAT}`, 'refs/heads'])
    return { branches: parseBranches(out.stdout) }
  })

  orca.panels.handle('scm.exploreRemotes', async ({ workspaceId }) => {
    const cwd = await folder(workspaceId)
    const [verbose, refs] = await Promise.all([
      git(cwd, ['remote', '-v']),
      git(cwd, ['for-each-ref', '--sort=-committerdate', `--format=${REMOTE_BRANCH_FORMAT}`, 'refs/remotes'])
    ])
    return { remotes: parseRemotes(verbose.stdout, refs.stdout) }
  })

  orca.panels.handle('scm.exploreTags', async ({ workspaceId }) => {
    const cwd = await folder(workspaceId)
    // Capped: a repo with thousands of tags must not turn this panel into a wall of text.
    const out = await git(cwd, ['for-each-ref', '--sort=-creatordate', '--count=200', `--format=${TAG_FORMAT}`, 'refs/tags'])
    return { tags: parseTags(out.stdout) }
  })

  orca.panels.handle('scm.exploreContributors', async ({ workspaceId }) => {
    const cwd = await folder(workspaceId)
    // An unborn branch has no history; that is "no contributors", not an error. Capped so a monster
    // history cannot make this a multi-second walk, and read as a log so each person's newest commit is known.
    const [out, me] = await Promise.all([
      git(cwd, ['log', 'HEAD', '-n', '200000', `--format=${CONTRIBUTOR_FORMAT}`, '--'], [0, 128]),
      git(cwd, ['config', 'user.email'], [0, 1])
    ])
    return { contributors: out.code === 0 ? aggregateContributors(out.stdout, me.stdout).slice(0, 200) : [] }
  })

  orca.panels.handle('scm.generateInfo', async () =>
    process.env.ORCA_SCM_PROVIDER === 'claude' ? { provider: 'claude' as const, label: 'Claude' } : { provider: 'copilot' as const, label: 'GitHub Copilot' }
  )

  // GitHub Copilot's own sign-in (`copilot login`, the OAuth device-code flow), driven from the panel. The CLI
  // keeps the resulting token in the system credential store; this worker never sees it.
  let signIn: { state: 'waiting' | 'done' | 'failed'; code: string; url: string; error?: string } | null = null

  orca.panels.handle('scm.copilotSignIn', async () => {
    if (signIn?.state === 'waiting') return { code: signIn.code, url: signIn.url }
    const cli = copilotCli()
    if (!cli) throw new Error('GitHub Copilot CLI not found. Install it with `npm install -g @github/copilot`. (Or set ORCA_SCM_COPILOT_PATH.)')
    const child = spawn(cli, ['--no-auto-update', 'login', '--device-code'], {
      cwd: tmpdir(), stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, COPILOT_AUTO_UPDATE: 'false' }
    })
    let output = ''
    const state: NonNullable<typeof signIn> = { state: 'waiting', code: '', url: '' }
    signIn = state
    const grab = (chunk: Buffer) => {
      output += chunk.toString()
      const m = /visit (https:\/\/\S+) and enter code ([A-Z0-9-]{4,})/.exec(output)
      if (m && !state.code) { state.url = m[1]; state.code = m[2] }
    }
    child.stdout?.on('data', grab)
    child.stderr?.on('data', grab)
    child.on('close', (code) => {
      state.state = code === 0 ? 'done' : 'failed'
      if (code !== 0) state.error = output.trim().slice(-300) || `copilot login exited with ${code}`
    })
    child.on('error', (e) => { state.state = 'failed'; state.error = e.message })
    // The CLI prints the code within a moment of starting; give it a few seconds, then give up cleanly.
    for (let i = 0; i < 80 && !state.code && state.state === 'waiting'; i++) await new Promise((r) => setTimeout(r, 100))
    if (!state.code) {
      child.kill()
      state.state = 'failed'
      throw new Error(state.error ?? 'Copilot did not give a sign-in code. Try `copilot login` in a terminal.')
    }
    // Only ever GitHub's own page, whatever the CLI printed.
    if (new URL(state.url).hostname === 'github.com') await openInBrowser(state.url).catch(() => undefined)
    return { code: state.code, url: state.url }
  })

  orca.panels.handle('scm.copilotSignInStatus', async () =>
    signIn ? { state: signIn.state, ...(signIn.error ? { error: signIn.error } : {}) } : { state: 'idle' as const }
  )

  /**
   * The changes VS Code describes: the staged files, or with nothing staged the working-tree and
   * untracked files. Each carries its diff and the file as it was before (the "original code").
   */
  async function collectChanges(cwd: string): Promise<FileChange[]> {
    const names = async (args: string[]) => (await git(cwd, args)).stdout.split('\0').filter(Boolean)
    const staged = await names(['diff', '--cached', '--name-only', '-z'])
    const untracked = new Set<string>()
    let files = staged
    if (staged.length === 0) {
      const modified = await names(['diff', '--name-only', '-z'])
      for (const other of await names(['ls-files', '--others', '--exclude-standard', '-z'])) untracked.add(other)
      files = [...modified, ...untracked]
    }
    // Capped like the rest of the panel: a prompt cannot usefully carry hundreds of files.
    files = [...new Set(files)].slice(0, 50)
    const one = async (file: string): Promise<FileChange> => {
      if (untracked.has(file)) {
        const diff = await git(cwd, ['diff', '--no-index', '--no-color', '--', '/dev/null', file], [0, 1])
        return { path: file, diff: diff.stdout, original: null }
      }
      const diff = await git(cwd, ['diff', ...(staged.length ? ['--cached'] : []), '--no-color', '--no-ext-diff', '--', file])
      // The "before" text: HEAD for a staged change, the index for an unstaged one. A new file has none.
      const before = await git(cwd, ['show', staged.length ? `HEAD:${file}` : `:${file}`], [0, 128])
      return { path: file, diff: diff.stdout, original: before.code === 0 && !before.stdout.includes('\0') ? before.stdout : null }
    }
    const out: FileChange[] = []
    for (let i = 0; i < files.length; i += 8) out.push(...(await Promise.all(files.slice(i, i + 8).map(one))))
    return out.filter((c) => c.diff.trim() !== '')
  }

  /** The subjects of the last five commits, and of the last five by this user: VS Code's style references. */
  async function recentCommits(cwd: string): Promise<RecentCommits> {
    const subjects = async (args: string[]) => (await git(cwd, ['log', '-5', '--format=%s', ...args], [0, 128])).stdout.split('\n').filter(Boolean)
    const name = (await git(cwd, ['config', 'user.name'], [0, 1])).stdout.trim()
    return { repository: await subjects([]), user: name ? await subjects(['--fixed-strings', `--author=${name}`]) : [] }
  }

  /** `.vscode/commitInstructions.md`, VS Code's file form of its commit-message instructions setting. */
  function commitInstructions(cwd: string): string | undefined {
    const file = join(cwd, '.vscode', 'commitInstructions.md')
    const st = lstatOrNull(file)
    // A plain, small file only: a link could point anywhere, and a huge one would eat the prompt.
    if (!st || !st.isFile() || st.isSymbolicLink() || st.size > 8192) return undefined
    return readFileSync(file, 'utf8')
  }

  // VS Code counts how often the same changes were described on the same HEAD, and turns the temperature up
  // each time, so pressing the button again gives a different answer rather than the same one.
  const attempts = new Map<string, { head: string; changes: string; attempt: number }>()

  orca.panels.handle('scm.generateMessage', async ({ workspaceId }) => {
    const cwd = await folder(workspaceId)
    const changes = await collectChanges(cwd)
    if (changes.length === 0) throw coded('invalid_params', 'There are no changes to describe.')

    const head = (await git(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD'], [0, 1])).stdout.trim()
    const fingerprint = createHash('sha1').update(changes.map((c) => c.diff).join('\0')).digest('hex')
    const last = attempts.get(cwd)
    const attempt = last && last.head === head && last.changes === fingerprint ? last.attempt + 1 : 0

    const repositoryName = basename((await git(cwd, ['rev-parse', '--show-toplevel'])).stdout.trim())
    const branchName = (await git(cwd, ['symbolic-ref', '--short', '-q', 'HEAD'], [0, 1])).stdout.trim()
    const { system, user } = buildMessages({
      repositoryName, branchName, changes, recent: await recentCommits(cwd), instructions: commitInstructions(cwd)
    })

    const raw = await complete({ system, user, temperature: temperatureFor(attempt), attempt, cwd })
    const message = cleanMessage(parseResponse(raw).message)
    if (!message) throw new Error('The model did not return a commit message.')
    attempts.set(cwd, { head, changes: fingerprint, attempt })
    return { message }
  })

  /**
   * Runs the model. Claude Code's CLI is the provider that works today: tool-free, the system rules
   * through `--system-prompt`, the rest on stdin. It has no temperature flag, so that setting is unused.
   */
  type Completion = { system: string; user: string; temperature: number; attempt: number; cwd: string }

  /**
   * Runs the model. GitHub Copilot is the default, as in VS Code; `ORCA_SCM_PROVIDER=claude` switches to the
   * Claude CLI. There is deliberately no fallback from one to the other: if Copilot is missing or signed out
   * the person is told, rather than their code quietly going to a different service than the one they chose.
   */
  async function complete(input: Completion): Promise<string> {
    return process.env.ORCA_SCM_PROVIDER === 'claude' ? completeWithClaude(input) : completeWithCopilot(input)
  }

  /** The model name goes to a CLI as an argument, so only plain model names are accepted. */
  const modelFrom = (value: string | undefined, fallback: string) => (/^[\w.[\]-]+$/.test(value ?? '') ? (value as string) : fallback)

  /**
   * GitHub Copilot CLI, headless: `-s` prints just the answer and the prompt arrives on stdin. VS Code asks the
   * `copilot-fast` model; the CLI's `auto` model at the `efficiency` tier is the closest equivalent. The CLI is a
   * coding agent, so every tool is withheld (none available, plus explicit denies) and it runs in a neutral
   * folder with no custom instructions or MCP servers: the diff is the only thing it is given.
   */
  async function completeWithCopilot(input: Completion): Promise<string> {
    const cli = copilotCli()
    if (!cli) {
      throw new Error('GitHub Copilot CLI not found. Install it with `npm install -g @github/copilot`, then run `copilot login`. (Or set ORCA_SCM_COPILOT_PATH.)')
    }
    const model = modelFrom(process.env.ORCA_SCM_COPILOT_MODEL, 'auto')
    // The CLI has no temperature setting and its own system prompt, so VS Code's rules lead the prompt, and a
    // repeat request for the same changes asks outright for a different wording (where VS Code raises temperature).
    const retry = input.attempt > 0 ? `\n\n(This is attempt ${input.attempt + 1} for the same changes: give a clearly different wording from earlier attempts.)` : ''
    const args = [
      '-s', '--no-color', '--no-auto-update', '--no-ask-user', '--no-custom-instructions', '--disable-builtin-mcps',
      '--available-tools', '--model', model, '--deny-tool', 'shell', '--deny-tool', 'write'
    ]
    const env = { COPILOT_AUTO_TIER: 'efficiency', COPILOT_AUTO_UPDATE: 'false', COPILOT_DISABLE_DESKTOP_NOTIFICATIONS: '1' }
    const notSignedIn = (detail: string) =>
      new Error(`GitHub Copilot is not signed in. Run \`${cli} login\` in a terminal, then try again.${detail ? ` (${detail})` : ''}`)
    let out: string
    try {
      out = await runWithInput(cli, args, `${input.system}\n\n${input.user}${retry}`, tmpdir(), 120_000, env)
    } catch (e) {
      const text = e instanceof Error ? e.message : String(e)
      throw /authenticat|log ?in|not signed|token/i.test(text) ? notSignedIn('') : e
    }
    // The CLI can report a failure on stdout and still exit cleanly, so an "Error:" answer is an error.
    if (/^Error:/.test(out.trimStart())) {
      throw /authenticat|log ?in|token/i.test(out) ? notSignedIn('') : new Error(`copilot: ${out.trim().slice(0, 300)}`)
    }
    return out
  }

  /** Claude Code's CLI: tool-free, the system rules through `--system-prompt`, the rest on stdin. No temperature flag. */
  async function completeWithClaude(input: Completion): Promise<string> {
    const cli = claudeCli()
    if (!cli) throw new Error('Could not find the claude command. Install Claude Code, or set ORCA_SCM_CLAUDE_PATH.')
    return runWithInput(cli, claudeArgs(modelFrom(process.env.ORCA_SCM_CLAUDE_MODEL, 'sonnet'), input.system), input.user, input.cwd, 120_000)
  }

  orca.panels.handle('scm.createPullRequest', async ({ workspaceId, preflight }) => {
    const cwd = await folder(workspaceId)
    const head = (await git(cwd, ['symbolic-ref', '--short', '-q', 'HEAD'], [0, 1])).stdout.trim()
    if (!head) throw new Error('Check out a branch first: HEAD is detached.')
    const { remote, url: remoteUrl } = await branchRemote(cwd, head)
    if (!remoteUrl) throw new Error(`No "${remote}" remote is configured.`)
    const base = await defaultBase(cwd, remote)
    if (head === base) throw new Error(`You are on ${base}, the default branch. Create a branch to open a pull request from.`)
    const url = pullRequestUrl(remoteUrl, base, head)
    if (!url) throw new Error('This remote is not on GitHub, GitLab or Bitbucket, so there is no pull request page to open.')
    if (!preflight) await openInBrowser(url)
    return { url, base, head }
  })

  /** The branch's remote (its configured one, else origin) and that remote's URL, or null when it has none. */
  async function branchRemote(cwd: string, head: string) {
    const configured = (await git(cwd, ['config', '--get', `branch.${head}.remote`], [0, 1])).stdout.trim()
    const remote = /^[A-Za-z0-9_][\w.-]*$/.test(configured) ? configured : 'origin'
    const url = await git(cwd, ['config', '--get', `remote.${remote}.url`], [0, 1])
    return { remote, url: url.code === 0 ? url.stdout.trim() : null }
  }

  /** The remote's default branch, which is where a pull request normally goes; main, then master, as a fallback. */
  async function defaultBase(cwd: string, remote: string): Promise<string> {
    const base = (await git(cwd, ['symbolic-ref', '--short', '-q', `refs/remotes/${remote}/HEAD`], [0, 1])).stdout.trim().replace(`${remote}/`, '')
    if (base) return base
    const hasMain = await git(cwd, ['rev-parse', '--verify', '--quiet', `refs/remotes/${remote}/main`], [0, 1])
    return hasMain.code === 0 ? 'main' : 'master'
  }

  /** Runs `gh` as the signed-in user; the CLI keeps the credentials, so this code never touches a token. */
  async function runGh(cwd: string, args: string[], input = ''): Promise<string> {
    const cli = ghCli()
    if (!cli) throw new Error('GitHub CLI (gh) not found. Install it from https://cli.github.com, then run `gh auth login`.')
    try {
      return await runWithInput(cli, args, input, cwd, 60_000, { GH_PROMPT_DISABLED: '1', NO_COLOR: '1', GH_NO_UPDATE_NOTIFIER: '1', GH_PAGER: 'cat' })
    } catch (e) {
      const text = e instanceof Error ? e.message : String(e)
      if (/auth login|not logged|authentication|HTTP 401|GH_TOKEN/i.test(text)) {
        throw new Error('GitHub CLI is not signed in. Run `gh auth login` in a terminal, then try again.')
      }
      throw e
    }
  }

  const PR_LIST_FIELDS = 'number,title,url,state,isDraft,author,headRefName,baseRefName,updatedAt,reviewDecision,statusCheckRollup'
  const PR_DETAIL_FIELDS = `${PR_LIST_FIELDS},body,createdAt,mergeable,mergeStateStatus,autoMergeRequest,additions,deletions,files,commits,reviews,comments,labels,reviewRequests`

  /** What a pull request needs to know about this checkout: its branch, remote and the GitHub repo behind it. */
  async function prContext(cwd: string) {
    const head = (await git(cwd, ['symbolic-ref', '--short', '-q', 'HEAD'], [0, 1])).stdout.trim()
    const { remote, url } = await branchRemote(cwd, head || 'HEAD')
    return { head, remote, nwo: url ? githubRepo(url) : null }
  }

  async function githubContext(cwd: string) {
    const ctx = await prContext(cwd)
    if (!ctx.nwo) throw new Error('Pull requests need a GitHub remote, and this repository has none.')
    return { ...ctx, nwo: ctx.nwo }
  }

  const assertPrNumber = (n: number) => {
    if (!Number.isInteger(n) || n < 1 || n > 10_000_000) throw coded('invalid_params', `Invalid pull request number: ${String(n)}`)
  }

  /** The open pull request whose head is this branch, if any. */
  async function openPrFor(cwd: string, nwo: string, head: string) {
    const out = await runGh(cwd, ['pr', 'list', '--repo', nwo, `--head=${head}`, '--state', 'open', '--limit', '1', '--json', PR_LIST_FIELDS])
    const [raw] = JSON.parse(out || '[]')
    return raw ? mapPr(raw) : null
  }

  /** Which GitHub account `gh` is using, for the "your account can't see this repository" message. Best effort. */
  async function ghAccount(cwd: string): Promise<string | null> {
    try {
      return (await runGh(cwd, ['api', 'user', '--jq', '.login'])).trim() || null
    } catch {
      return null
    }
  }

  async function problemFor(cwd: string, e: unknown, nwo: string) {
    const text = e instanceof Error ? e.message : String(e)
    const base = classifyGhError(text, nwo)
    // The account name only helps when the answer is "that account cannot see it".
    return base.kind === 'no_access' || base.kind === 'sso' ? classifyGhError(text, nwo, await ghAccount(cwd)) : base
  }

  orca.panels.handle('scm.prCurrent', async ({ workspaceId }) => {
    const cwd = await folder(workspaceId)
    const ctx = await prContext(cwd)
    if (!ctx.nwo) return { supported: false, reason: 'Pull requests need a GitHub remote.', pr: null, canCreate: false }
    if (!ctx.head) return { supported: true, repo: ctx.nwo, pr: null, canCreate: false, reason: 'HEAD is detached.' }
    try {
      const pr = await openPrFor(cwd, ctx.nwo, ctx.head)
      const base = await defaultBase(cwd, ctx.remote)
      return { supported: true, repo: ctx.nwo, head: ctx.head, pr, canCreate: !pr && ctx.head !== base }
    } catch (e) {
      // Not signed in, no network, no gh: the panel shows the reason quietly, not as a failed action.
      const problem = await problemFor(cwd, e, ctx.nwo)
      return { supported: false, repo: ctx.nwo, reason: problem.title, problem, pr: null, canCreate: false }
    }
  })

  orca.panels.handle('scm.prList', async ({ workspaceId, filter, limit }) => {
    const cwd = await folder(workspaceId)
    const { nwo } = await githubContext(cwd)
    if (!['mine', 'review', 'all', 'closed'].includes(String(filter))) throw coded('invalid_params', `Unknown filter: ${String(filter)}`)
    // The list is paged: the panel asks for what it shows, and one more is fetched to know whether there is a next page.
    const want = Math.min(Math.max(Math.trunc(Number(limit)) || 10, 1), 200)
    const query = async (state: string) => {
      const args = ['pr', 'list', '--repo', nwo, '--state', state, '--limit', String(want + 1), '--json', PR_LIST_FIELDS]
      if (filter === 'mine') args.push('--author', '@me')
      else if (filter === 'review') args.push('--search', 'review-requested:@me')
      return (JSON.parse((await runGh(cwd, args)) || '[]') as Record<string, unknown>[]).map(mapPr)
    }
    // GitHub's "Closed" tab holds closed and merged pull requests alike, and so does `gh --state closed`.
    let found
    try {
      found = await query(filter === 'closed' ? 'closed' : 'open')
    } catch (e) {
      // Not a failed action: the panel shows what is wrong and how to fix it, in place of the list.
      return { repo: nwo, prs: [], hasMore: false, problem: await problemFor(cwd, e, nwo) }
    }
    const sorted = found.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    return { repo: nwo, prs: sorted.slice(0, want), hasMore: sorted.length > want }
  })

  /** The repo's pull request template, if it has one: a plain, small file in one of GitHub's known places. */
  function pullRequestTemplate(cwd: string): string | null {
    for (const name of ['.github/pull_request_template.md', '.github/PULL_REQUEST_TEMPLATE.md', 'pull_request_template.md', 'docs/pull_request_template.md', 'PULL_REQUEST_TEMPLATE.md']) {
      const st = lstatOrNull(join(cwd, name))
      if (st && st.isFile() && !st.isSymbolicLink() && st.size <= 65_536) return readFileSync(join(cwd, name), 'utf8')
    }
    return null
  }

  /** Whether the branch has to be pushed before a pull request can exist: no upstream, or commits the upstream lacks. */
  async function needsPush(cwd: string, branch?: string): Promise<boolean> {
    const at = branch ?? 'HEAD'
    const upstream = branch ? `${branch}@{upstream}` : '@{upstream}'
    const up = await git(cwd, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', upstream], [0, 128])
    if (up.code !== 0) return true
    return Number((await git(cwd, ['rev-list', '--count', `${upstream}..${at}`])).stdout) > 0
  }

  /** The branch a pull request is made from: the one asked for, else the checked-out one. A named branch must exist locally. */
  async function headOf(cwd: string, current: string, asked?: string): Promise<{ name: string; ref: string; current: boolean }> {
    const name = asked ? String(asked).trim() : current
    if (!name) throw new Error('Check out a branch first: HEAD is detached.')
    assertSafeBranch(name)
    if (name === current) return { name, ref: 'HEAD', current: true }
    if ((await git(cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`], [0, 1])).code !== 0) throw new Error(`There is no local branch named ${name}.`)
    return { name, ref: `refs/heads/${name}`, current: false }
  }

  /** Files and commits this checkout adds over `remote/base`; empty if that base is not fetched. */
  async function comparePr(cwd: string, remote: string, base: string, head = 'HEAD'): Promise<ScmPrCompare> {
    assertSafeBranch(base)
    const ref = `refs/remotes/${remote}/${base}`
    if ((await git(cwd, ['rev-parse', '--verify', '--quiet', ref], [0, 1])).code !== 0) return { files: [], commits: [] }
    const diff = await git(cwd, ['diff', '--name-status', '-M', '--no-color', `${ref}...${head}`, '--'], [0, 128])
    const files = diff.stdout.split('\n').filter(Boolean).map((line) => {
      const parts = line.split('\t')
      const letter = parts[0][0]
      return { path: parts[parts.length - 1], status: (/^[MADRC]$/.test(letter) ? letter : 'M') as 'M' }
    }).slice(0, 500)
    const log = await git(cwd, ['log', '--format=%H%x1f%s', '--max-count=200', `${ref}..${head}`, '--'], [0, 128])
    const commits = log.stdout.split('\n').filter(Boolean).map((l) => {
      const [hash, subject = ''] = l.split('\x1f')
      return { hash, short: hash.slice(0, 7), subject }
    })
    return { files, commits }
  }

  /** The remote-tracking ref of `base` for the checked-out branch's remote; throws when it has not been fetched. */
  async function rangeRef(cwd: string, base: string): Promise<string> {
    assertSafeBranch(base)
    const head = (await git(cwd, ['symbolic-ref', '--short', '-q', 'HEAD'], [0, 1])).stdout.trim()
    const { remote } = await branchRemote(cwd, head || 'HEAD')
    const ref = `refs/remotes/${remote}/${base}`
    if ((await git(cwd, ['rev-parse', '--verify', '--quiet', ref], [0, 1])).code !== 0) throw new Error(`The base branch ${remote}/${base} has not been fetched.`)
    return ref
  }

  /** `HEAD`, or a named local branch's ref (for a pull request made from a branch that is not checked out). */
  async function localHeadRef(cwd: string, head?: string): Promise<string> {
    if (!head) return 'HEAD'
    assertSafeBranch(head)
    if ((await git(cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${head}`], [0, 1])).code !== 0) throw new Error(`There is no local branch named ${head}.`)
    return `refs/heads/${head}`
  }

  orca.panels.handle('scm.rangeDiffOpen', async ({ workspaceId, base, head, path }) => {
    const cwd = await folder(workspaceId)
    if (path !== undefined) assertSafePaths([path])
    await rangeRef(cwd, base)
    await localHeadRef(cwd, head)
    const relative = await writeDiffStub(cwd, { workspaceId, kind: 'range', base, head: head ?? null, path: path ?? null }, `${path ? basename(path) : 'all files'} vs ${base}`)
    await orca.host.call('editor.open', { workspaceId, path: relative })
    return { opened: true as const }
  })

  orca.panels.handle('scm.rangeFiles', async ({ workspaceId, base, head }) => {
    const cwd = await folder(workspaceId)
    const ref = await rangeRef(cwd, base)
    const from = await localHeadRef(cwd, head)
    return { files: parseChanges((await git(cwd, ['diff', '--raw', '--numstat', '-z', '-M', '-C', `${ref}...${from}`, '--'])).stdout) }
  })

  orca.panels.handle('scm.rangeFileDiff', async ({ workspaceId, base, head, path, context }) => {
    assertSafePaths([path])
    const cwd = await folder(workspaceId)
    const ref = await rangeRef(cwd, base)
    const from = await localHeadRef(cwd, head)
    const out = await git(cwd, ['diff', '--no-color', '--no-ext-diff', ...diffContextArgs(context), '-M', `${ref}...${from}`, '--', path])
    const truncated = out.stdout.length > MAX_DIFF_BYTES
    return { text: truncated ? out.stdout.slice(0, MAX_DIFF_BYTES) : out.stdout, truncated }
  })

  const prAttempts = new Map<string, { key: string; attempt: number }>()
  orca.panels.handle('scm.prGenerate', async ({ workspaceId, base, head }) => {
    const cwd = await folder(workspaceId)
    const ctx = await githubContext(cwd)
    const from = await headOf(cwd, ctx.head, head)
    const ref = await rangeRef(cwd, base)
    const diff = (await git(cwd, ['diff', '--no-color', '--no-ext-diff', '-M', `${ref}...${from.ref}`, '--'])).stdout
    if (!diff.trim()) throw coded('invalid_params', 'This branch has no changes over the base to describe.')
    const log = await git(cwd, ['log', '--reverse', '--format=%s%x1f%b%x1e', `${ref}..${from.ref}`, '--'], [0, 128])
    const commits = log.stdout.split('\x1e').map((r) => r.replace(/^\n/, '')).filter(Boolean).map((r) => {
      const [subject, text = ''] = r.split('\x1f')
      return { subject, body: text.trim() }
    })
    // Asking again for the same changes asks for a different wording, as the commit box does.
    const key = createHash('sha1').update(`${base}\0${diff}`).digest('hex')
    const last = prAttempts.get(cwd)
    const attempt = last && last.key === key ? last.attempt + 1 : 0
    const user = buildPrMessage({ branch: from.name, base, commits, diff, template: pullRequestTemplate(cwd), attempt })
    const raw = await complete({ system: PR_SYSTEM_PROMPT, user, temperature: temperatureFor(attempt), attempt, cwd })
    const result = parsePrResponse(raw)
    if (!result) throw new Error('The model did not return a pull request title.')
    prAttempts.set(cwd, { key, attempt })
    return result
  })

  orca.panels.handle('scm.prCompare', async ({ workspaceId, base, head }) => {
    const cwd = await folder(workspaceId)
    const ctx = await githubContext(cwd)
    const from = await headOf(cwd, ctx.head, head)
    return comparePr(cwd, ctx.remote, String(base), from.ref)
  })

  orca.panels.handle('scm.prDefaults', async ({ workspaceId, head: asked }) => {
    const cwd = await folder(workspaceId)
    const ctx = await githubContext(cwd)
    const from = await headOf(cwd, ctx.head, asked)
    const locals = (await git(cwd, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'], [0, 128])).stdout.split('\n').filter(Boolean)
    const heads = [...(ctx.head ? [ctx.head] : []), ...locals.filter((n) => n !== ctx.head)].slice(0, 2000)
    const defBase = await defaultBase(cwd, ctx.remote)
    const remoteNames = (await git(cwd, ['for-each-ref', '--format=%(refname)', `refs/remotes/${ctx.remote}`], [0, 128])).stdout.split('\n').filter(Boolean)
      .map((r) => r.replace(`refs/remotes/${ctx.remote}/`, '')).filter((n) => n && n !== 'HEAD' && n !== from.name)
    // Making a PR from the default branch itself: offer the next branch as the base rather than the same one.
    const base = defBase === from.name ? (remoteNames[0] ?? defBase) : defBase
    const refs = (await git(cwd, ['for-each-ref', '--format=%(refname)', `refs/remotes/${ctx.remote}`], [0, 128])).stdout.split('\n').filter(Boolean)
    const names = refs.map((r) => r.replace(`refs/remotes/${ctx.remote}/`, '')).filter((n) => n && n !== 'HEAD' && n !== from.name)
    const bases = [base, ...names.filter((n) => n !== base)].slice(0, 2000)

    // The commits this branch adds over the base, oldest first: GitHub's own source for the default text.
    const hasBase = (await git(cwd, ['rev-parse', '--verify', '--quiet', `refs/remotes/${ctx.remote}/${base}`], [0, 1])).code === 0
    const log = hasBase ? await git(cwd, ['log', '--reverse', '--format=%s%x1f%b%x1e', `refs/remotes/${ctx.remote}/${base}..${from.ref}`, '--'], [0, 128]) : null
    const commits = (log?.stdout ?? '').split('\x1e').map((r) => r.replace(/^\n/, '')).filter(Boolean).map((r) => {
      const [subject, body = ''] = r.split('\x1f')
      return { subject, body: body.trim() }
    })
    // Best effort: with gh signed out the form still opens, it just cannot warn about an existing PR.
    const existing = await openPrFor(cwd, ctx.nwo, from.name).catch(() => null)
    return {
      head: from.name, heads, base, bases,
      title: defaultTitle(from.name, commits), body: defaultBody(commits, pullRequestTemplate(cwd)),
      willPush: from.current ? await needsPush(cwd) : await needsPush(cwd, from.name),
      compare: await comparePr(cwd, ctx.remote, base, from.ref),
      existing: existing ? { number: existing.number, url: existing.url } : null
    }
  })

  orca.panels.handle('scm.prCreate', async ({ workspaceId, title, body, base, head: asked, draft, labels, assignees, reviewers, milestone }) => {
    const cwd = await folder(workspaceId)
    // Titles are one line; a pasted newline becomes a space instead of breaking the request.
    const cleanTitle = String(title ?? '').replace(/\s*\n\s*/g, ' ').trim()
    if (!cleanTitle) throw coded('invalid_params', 'Enter a title for the pull request.')
    if (cleanTitle.length > 256) throw coded('invalid_params', 'The title is too long (256 characters at most).')
    if (String(body ?? '').length > 65_536) throw coded('invalid_params', 'The description is too long (65,536 characters at most).')
    assertSafeBranch(base)
    const ctx = await githubContext(cwd)
    const from = await headOf(cwd, ctx.head, asked)
    if (from.name === base) throw new Error(`The branch and its base are both ${base}. Pick a different base or branch.`)
    const existing = await openPrFor(cwd, ctx.nwo, from.name)
    if (existing) throw coded('conflict', `A pull request already exists for ${from.name}: #${existing.number}.`)

    // Validated before anything is pushed, so a bad name never leaves a half-done create behind.
    const extras = [
      ...listOf(labels, (v) => cleanName(v, 'label')).map((l) => `--label=${l}`),
      ...listOf(assignees, cleanLogin).map((u) => `--assignee=${u}`),
      ...listOf(reviewers, cleanLogin).map((u) => `--reviewer=${u}`),
      ...(milestone ? [`--milestone=${cleanName(milestone, 'milestone')}`] : [])
    ]

    // GitHub can only open a PR from a branch it has, so publish (or update) the branch first.
    const up = await git(cwd, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', from.current ? '@{upstream}' : `${from.name}@{upstream}`], [0, 128])
    if (up.code !== 0) await git(cwd, ['push', '--set-upstream', ctx.remote, from.name])
    else if (await needsPush(cwd, from.current ? undefined : from.name)) await git(cwd, from.current ? ['push'] : ['push', ctx.remote, from.name])

    // Everything user-written goes through `--flag=value` or stdin, never into a shell.
    const out = await runGh(cwd, [
      'pr', 'create', '--repo', ctx.nwo, `--head=${from.name}`, `--base=${base}`, `--title=${cleanTitle}`, '--body-file', '-',
      ...(draft ? ['--draft'] : []), ...extras
    ], String(body ?? ''))
    const url = /https:\/\/github\.com\/\S+\/pull\/(\d+)/.exec(out)
    if (!url) throw new Error(`GitHub did not report the new pull request: ${out.trim().slice(0, 200)}`)
    return { number: Number(url[1]), url: url[0] }
  })

  orca.panels.handle('scm.prDetail', async ({ workspaceId, number }) => {
    assertPrNumber(number)
    const cwd = await folder(workspaceId)
    const { nwo } = await githubContext(cwd)
    return mapPrDetail(JSON.parse(await runGh(cwd, ['pr', 'view', String(number), '--repo', nwo, '--json', PR_DETAIL_FIELDS])))
  })

  orca.panels.handle('scm.prDiff', async ({ workspaceId, number }) => {
    assertPrNumber(number)
    const cwd = await folder(workspaceId)
    const { nwo } = await githubContext(cwd)
    const out = await runGh(cwd, ['pr', 'diff', String(number), '--repo', nwo, '--color=never'])
    const limit = 3_000_000
    return { files: splitDiffByFile(out.length > limit ? out.slice(0, limit) : out), truncated: out.length > limit }
  })

  orca.panels.handle('scm.prOpen', async ({ workspaceId, number }) => {
    assertPrNumber(number)
    const cwd = await folder(workspaceId)
    await githubContext(cwd)
    const relative = await writeDiffStub(cwd, { workspaceId, kind: 'pr', number }, `PR #${number}`)
    await orca.host.call('editor.open', { workspaceId, path: relative })
    return { opened: true as const }
  })

  orca.panels.handle('scm.prCheckout', async ({ workspaceId, number }) => {
    assertPrNumber(number)
    return mutate(workspaceId, async (cwd) => {
      const { nwo } = await githubContext(cwd)
      await runGh(cwd, ['pr', 'checkout', String(number), '--repo', nwo])
    })
  })

  orca.panels.handle('scm.prTimeline', async ({ workspaceId, number }) => {
    assertPrNumber(number)
    const cwd = await folder(workspaceId)
    const { nwo } = await githubContext(cwd)
    const [owner, name] = nwo.split('/')
    const out = await runGh(cwd, ['api', 'graphql', '-f', `query=${TIMELINE_QUERY}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `number=${number}`])
    const parsed = JSON.parse(out || '{}')
    if (parsed.errors?.length) throw new Error(String(parsed.errors[0]?.message ?? 'GitHub refused the request.'))
    return mapTimeline(parsed.data)
  })

  // Names that reach `gh` as flag values. `=`-joined flags keep them from being read as options, and commas and
  // newlines are refused because gh splits lists on commas.
  const cleanName = (value: unknown, what: string): string => {
    const v = typeof value === 'string' ? value.trim() : ''
    if (!v || v.length > 100 || /[,\n\r\0]/.test(v)) throw coded('invalid_params', `Invalid ${what}.`)
    return v
  }
  const cleanLogin = (value: unknown): string => {
    const v = typeof value === 'string' ? value.trim() : ''
    if (v !== '@me' && !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})(?:\[bot\])?$/.test(v)) throw coded('invalid_params', 'Invalid GitHub username.')
    return v
  }
  const listOf = (value: unknown, clean: (v: unknown) => string): string[] => (Array.isArray(value) ? value.slice(0, 50).map(clean) : [])
  const cleanBody = (value: unknown, required: boolean): string => {
    const v = typeof value === 'string' ? value : ''
    if (v.length > 65_000) throw coded('invalid_params', 'That text is too long for GitHub.')
    if (required && !v.trim()) throw coded('invalid_params', 'Write something first.')
    return v
  }

  orca.panels.handle('scm.prMeta', async ({ workspaceId }) => {
    const cwd = await folder(workspaceId)
    const { nwo } = await githubContext(cwd)
    const json = async <T>(args: string[], fallback: T): Promise<T> => {
      try {
        return JSON.parse((await runGh(cwd, args)) || 'null') ?? fallback
      } catch {
        return fallback
      }
    }
    const [labels, users, milestones] = await Promise.all([
      json<{ name: string; color: string }[]>(['label', 'list', '--repo', nwo, '--json', 'name,color', '--limit', '100'], []),
      json<string[]>(['api', `repos/${nwo}/assignees?per_page=100`, '--jq', '[.[].login]'], []),
      json<string[]>(['api', `repos/${nwo}/milestones?state=open&per_page=50`, '--jq', '[.[].title]'], [])
    ])
    return { labels: labels.map((l) => ({ name: String(l.name), color: String(l.color ?? '') })), users: users.map(String), milestones: milestones.map(String) }
  })

  orca.panels.handle('scm.prComment', async ({ workspaceId, number, body }) => {
    assertPrNumber(number)
    const text = cleanBody(body, true)
    const cwd = await folder(workspaceId)
    const { nwo } = await githubContext(cwd)
    await runGh(cwd, ['pr', 'comment', String(number), '--repo', nwo, '--body-file', '-'], text)
    return { ok: true as const }
  })

  orca.panels.handle('scm.prReview', async ({ workspaceId, number, event, body }) => {
    assertPrNumber(number)
    const flag = ({ approve: '--approve', 'request-changes': '--request-changes', comment: '--comment' } as Record<string, string>)[String(event)]
    if (!flag) throw coded('invalid_params', 'Unknown review type.')
    const text = cleanBody(body, event !== 'approve')
    const cwd = await folder(workspaceId)
    const { nwo } = await githubContext(cwd)
    await runGh(cwd, ['pr', 'review', String(number), '--repo', nwo, flag, ...(text.trim() ? ['--body-file', '-'] : [])], text.trim() ? text : '')
    return { ok: true as const }
  })

  orca.panels.handle('scm.prMerge', async ({ workspaceId, number, method, deleteBranch, auto, admin }) => {
    assertPrNumber(number)
    const flag = ({ merge: '--merge', squash: '--squash', rebase: '--rebase' } as Record<string, string>)[String(method)]
    if (!flag) throw coded('invalid_params', 'Unknown merge method.')
    const cwd = await folder(workspaceId)
    const { nwo } = await githubContext(cwd)
    // `auto` queues the merge for when requirements pass; `admin` merges past requirements and needs admin rights on GitHub's side.
    await runGh(cwd, ['pr', 'merge', String(number), '--repo', nwo, flag, ...(deleteBranch ? ['--delete-branch'] : []), ...(auto ? ['--auto'] : []), ...(admin ? ['--admin'] : [])])
    return { ok: true as const }
  })

  orca.panels.handle('scm.prSetState', async ({ workspaceId, number, action }) => {
    assertPrNumber(number)
    const commands: Record<string, string[]> = { close: ['close'], reopen: ['reopen'], ready: ['ready'], draft: ['ready', '--undo'], update: ['update-branch'], autoOff: ['merge', '--disable-auto'] }
    const command = commands[String(action)]
    if (!command) throw coded('invalid_params', 'Unknown pull request action.')
    const cwd = await folder(workspaceId)
    const { nwo } = await githubContext(cwd)
    await runGh(cwd, ['pr', command[0], String(number), '--repo', nwo, ...command.slice(1)])
    return { ok: true as const }
  })

  orca.panels.handle('scm.prEdit', async (input) => {
    assertPrNumber(input.number)
    const args: string[] = []
    let stdin = ''
    if (typeof input.title === 'string') {
      const title = input.title.trim()
      if (!title || title.length > 256 || /[\n\r]/.test(title)) throw coded('invalid_params', 'A title is one line, up to 256 characters.')
      args.push(`--title=${title}`)
    }
    if (typeof input.body === 'string') {
      stdin = cleanBody(input.body, false)
      args.push('--body-file', '-')
    }
    for (const l of listOf(input.addLabels, (v) => cleanName(v, 'label'))) args.push(`--add-label=${l}`)
    for (const l of listOf(input.removeLabels, (v) => cleanName(v, 'label'))) args.push(`--remove-label=${l}`)
    for (const u of listOf(input.addAssignees, cleanLogin)) args.push(`--add-assignee=${u}`)
    for (const u of listOf(input.removeAssignees, cleanLogin)) args.push(`--remove-assignee=${u}`)
    for (const u of listOf(input.addReviewers, cleanLogin)) args.push(`--add-reviewer=${u}`)
    for (const u of listOf(input.removeReviewers, cleanLogin)) args.push(`--remove-reviewer=${u}`)
    if (input.milestone === null) args.push('--remove-milestone')
    else if (input.milestone !== undefined) args.push(`--milestone=${cleanName(input.milestone, 'milestone')}`)
    if (!args.length) throw coded('invalid_params', 'Nothing to change.')
    const cwd = await folder(input.workspaceId)
    const { nwo } = await githubContext(cwd)
    await runGh(cwd, ['pr', 'edit', String(input.number), '--repo', nwo, ...args], stdin)
    return { ok: true as const }
  })

  orca.panels.handle('scm.prDeleteBranch', async ({ workspaceId, number }) => {
    assertPrNumber(number)
    const cwd = await folder(workspaceId)
    const ctx = await githubContext(cwd)
    const info = JSON.parse(await runGh(cwd, ['pr', 'view', String(number), '--repo', ctx.nwo, '--json', 'headRefName,baseRefName,isCrossRepository,state']))
    const branch = String(info.headRefName ?? '')
    if (info.state !== 'MERGED') throw new Error('Only a merged pull request\'s branch is deleted from here.')
    if (info.isCrossRepository) throw new Error('This branch lives in a fork, so it cannot be deleted from here.')
    // Never the branch other work is based on, and never the repository's default.
    if (!branch || branch === info.baseRefName || branch === (await defaultBase(cwd, ctx.remote)) || !/^[\w][\w./-]*$/.test(branch) || branch.includes('..')) {
      throw new Error(`Refusing to delete "${branch}".`)
    }
    await runGh(cwd, ['api', '-X', 'DELETE', `repos/${ctx.nwo}/git/refs/heads/${branch}`])
    return { branch }
  })

  orca.panels.handle('scm.prRevert', async ({ workspaceId, number }) => {
    assertPrNumber(number)
    const cwd = await folder(workspaceId)
    const { nwo } = await githubContext(cwd)
    const info = JSON.parse(await runGh(cwd, ['pr', 'view', String(number), '--repo', nwo, '--json', 'id,state']))
    if (info.state !== 'MERGED') throw new Error('Only a merged pull request can be reverted.')
    const mutation = 'mutation($id:ID!){revertPullRequest(input:{pullRequestId:$id}){revertPullRequest{number url}}}'
    const out = JSON.parse(await runGh(cwd, ['api', 'graphql', '-f', `query=${mutation}`, '-f', `id=${String(info.id)}`]))
    if (out.errors?.length) throw new Error(String(out.errors[0]?.message ?? 'GitHub refused to revert.'))
    const made = out.data?.revertPullRequest?.revertPullRequest
    if (!made?.number) throw new Error('GitHub did not report the revert pull request.')
    return { number: Number(made.number), url: String(made.url) }
  })

  const loginPhotos = new Map<string, string | null>()
  orca.panels.handle('scm.prAvatars', async ({ logins }) => {
    const unique = [...new Set((Array.isArray(logins) ? logins : []).map(String))].filter((l) => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(l)).slice(0, 40)
    const avatars: Record<string, string | null> = {}
    const doFetch = globalThis.fetch
    for (let i = 0; i < unique.length; i += 4) {
      await Promise.all(unique.slice(i, i + 4).map(async (login) => {
        if (!loginPhotos.has(login)) loginPhotos.set(login, doFetch ? await fetchAvatar(`https://github.com/${encodeURIComponent(login)}.png?size=64`, doFetch) : null)
        avatars[login] = loginPhotos.get(login) ?? null
      }))
    }
    return { avatars }
  })

  orca.panels.handle('scm.openLink', async ({ url }) => {
    let parsed: URL
    try {
      parsed = new URL(String(url))
    } catch {
      throw coded('invalid_params', 'That is not a link.')
    }
    if (parsed.protocol !== 'https:') throw coded('invalid_params', 'Only https links can be opened.')
    await openInBrowser(parsed.toString())
    return { opened: true as const }
  })

  orca.panels.handle('scm.prBrowser', async ({ workspaceId, number }) => {
    assertPrNumber(number)
    const { nwo } = await githubContext(await folder(workspaceId))
    const url = `https://github.com/${nwo}/pull/${number}`
    await openInBrowser(url)
    return { url }
  })

  const realPath = (p: string): string => {
    // macOS reports /private/var for /var and similar, so compare resolved paths, never raw ones.
    try {
      return realpathSync(p)
    } catch {
      return p
    }
  }

  orca.panels.handle('scm.worktrees', async ({ workspaceId }) => {
    const cwd = await folder(workspaceId)
    const listed = parseWorktreeList((await git(cwd, ['worktree', 'list', '--porcelain'])).stdout)
    const { workspaces } = await orca.host.call('workspace.list')
    const open = new Map(workspaces.map((w) => [realPath(w.path), w.id]))
    const mine = realPath(cwd)
    // Capped: each worktree costs one `git status`, and a panel polled every few seconds must stay cheap.
    const worktrees = await Promise.all(
      listed.slice(0, 16).map(async (w, index) => {
        let changes: number | undefined
        if (!w.bare && !w.prunable && existsSync(w.path)) {
          try {
            const out = await git(w.path, ['status', '--porcelain=v1', '--untracked-files=normal'])
            changes = out.stdout.split('\n').filter(Boolean).length
          } catch {
            // An unreadable worktree just has no count.
          }
        }
        return {
          path: w.path,
          name: basename(w.path),
          branch: w.branch,
          head: w.head.slice(0, 7),
          detached: w.detached,
          locked: w.locked,
          isMain: index === 0,
          isCurrent: realPath(w.path) === mine,
          workspaceId: open.get(realPath(w.path)) ?? null,
          ...(changes === undefined ? {} : { changes })
        }
      })
    )
    return { worktrees }
  })


  /** Orca's own CLI, so worktrees made or removed here are known to Orca (its sidebar, setup hooks, metadata). */
  const orcaCliPath = () => process.env.ORCA_SCM_CLI || '/Applications/Orca.app/Contents/Resources/bin/orca'
  function orcaCli(args: string[]): Promise<string> {
    return new Promise((done, fail) => {
      execFile(orcaCliPath(), args, { timeout: 120_000, maxBuffer: 4_000_000 }, (error, out, stderr) => {
        logGit(['orca', ...args], error ? 1 : 0, stderr)
        if (error) fail(new Error((stderr || out || error.message).trim().slice(0, 300)))
        else done(out)
      })
    })
  }

  orca.panels.handle('scm.worktreeCreate', async ({ workspaceId, name, base }) => {
    const wanted = typeof name === 'string' ? name.trim() : ''
    if (!/^[A-Za-z0-9][\w./-]{0,100}$/.test(wanted)) throw coded('invalid_params', 'Use letters, numbers, dots, dashes or slashes for the worktree name.')
    if (base !== undefined) assertSafeBranch(base)
    const cwd = await folder(workspaceId)
    // The main worktree is the repository's identity for Orca, wherever this panel happens to be focused.
    const main = parseWorktreeList((await git(cwd, ['worktree', 'list', '--porcelain'])).stdout)[0]?.path ?? cwd
    await orcaCli(['worktree', 'create', '--name', wanted, '--repo', `path:${main}`, ...(base ? ['--base-branch', base] : []), '--activate', '--json'])
    return { created: true as const }
  })

  orca.panels.handle('scm.worktreeAction', async ({ workspaceId, path, action }) => {
    const cwd = await folder(workspaceId)
    const listed = parseWorktreeList((await git(cwd, ['worktree', 'list', '--porcelain'])).stdout)
    // Only a path git itself lists is acted on, never one the panel merely names.
    const index = listed.findIndex((w) => realPath(w.path) === realPath(String(path)))
    if (index < 0) throw coded('invalid_params', 'That is not a worktree of this repository.')
    const target = listed[index]!
    if (action === 'copyPath') await copyToClipboard(target.path)
    else if (action === 'reveal') {
      const [cmd, args]: [string, string[]] =
        process.platform === 'darwin' ? ['open', [target.path]] : process.platform === 'win32' ? ['explorer', [target.path]] : ['xdg-open', [target.path]]
      execFile(process.env.ORCA_SCM_OPEN_COMMAND || cmd, process.env.ORCA_SCM_OPEN_COMMAND ? [target.path] : args, () => {})
    } else if (action === 'unlock') await git(cwd, ['worktree', 'unlock', target.path])
    else if (action === 'remove') {
      if (index === 0) throw new Error('The main worktree cannot be removed.')
      if (realPath(target.path) === realPath(cwd)) throw new Error('Switch to another worktree before removing this one.')
      await orcaCli(['worktree', 'rm', '--worktree', `path:${target.path}`, '--json'])
    } else throw coded('invalid_params', `Unknown worktree action: ${String(action)}`)
    return { done: true as const }
  })

  orca.panels.handle('scm.worktreeOpen', async ({ target }) => {
    const { workspaces } = await orca.host.call('workspace.list')
    // Only a workspace Orca itself lists can be opened; the panel cannot name an arbitrary id.
    if (!workspaces.some((w) => w.id === target)) throw coded('invalid_params', 'That worktree is not open in Orca.')
    await orca.host.call('workspace.open', { workspaceId: target })
    return { opened: true as const }
  })

  /** A commit's first parent, or null for a root commit. Changes are shown against it, as in Orca. */
  async function firstParent(cwd: string, hash: string): Promise<string | null> {
    const out = await git(cwd, ['rev-parse', '--verify', '--quiet', `${hash}^1`], [0, 1])
    return out.code === 0 ? out.stdout.trim() : null
  }

  orca.panels.handle('scm.history', async ({ workspaceId, limit, author, hideMerges }) => {
    const cwd = await folder(workspaceId)
    const n = Math.min(Math.max(Math.trunc(limit) || 50, 1), 500)
    const empty = { items: [], graph: [], currentRef: null, remoteRef: null, incoming: 0, outgoing: 0, mergeBase: null, hasMore: false, outgoingHashes: [], incomingHashes: [], fetchedAt: null, remoteName: null, provider: null, hasUpstream: false, upstreamMissing: false }
    const headOut = await git(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], [0, 1])
    if (headOut.code !== 0) return empty
    const head = headOut.stdout.trim()

    const branch = (await git(cwd, ['symbolic-ref', '--short', '-q', 'HEAD'], [0, 1])).stdout.trim() || null
    const currentRef = branch ? { id: `refs/heads/${branch}`, name: branch, category: 'branches' as const } : null
    let remoteRef: { id: string; name: string; category: 'remote branches' } | null = null
    let remoteOid: string | null = null
    let hasUpstream = false
    let upstreamMissing = false
    if (branch) {
      const up = await git(cwd, ['for-each-ref', '--format=%(upstream)%00%(upstream:short)', `refs/heads/${branch}`])
      const [full, short] = up.stdout.split('\0').map((s) => s.trim())
      if (full && short) {
        hasUpstream = true
        const oid = await git(cwd, ['rev-parse', '--verify', '--quiet', `${full}^{commit}`], [0, 1])
        if (oid.code === 0) {
          remoteOid = oid.stdout.trim()
          remoteRef = { id: full, name: short, category: 'remote branches' }
        } else upstreamMissing = true
      }
    }
    const remoteName = remoteRef ? remoteRef.name.split('/')[0] : null
    let provider: string | null = null
    if (remoteName) {
      const remoteUrl = (await git(cwd, ['config', '--get', `remote.${remoteName}.url`], [0, 1])).stdout.trim()
      const host = /^(?:[\w.-]+@|(?:https?|ssh|git):\/\/(?:[^@/]+@)?)([^/:]+)/.exec(remoteUrl)?.[1] ?? ''
      provider = host === 'github.com' ? 'GitHub' : host === 'bitbucket.org' ? 'Bitbucket' : host === 'gitlab.com' || host.startsWith('gitlab.') ? 'GitLab' : null
    }

    // Incoming and outgoing are measured from the commit both sides share.
    let mergeBase: string | null = null
    let incoming = 0
    let outgoing = 0
    let outgoingHashes: string[] = []
    let incomingHashes: string[] = []
    if (remoteOid && remoteOid !== head) {
      const base = await git(cwd, ['merge-base', head, remoteOid], [0, 1])
      if (base.code === 0) {
        mergeBase = base.stdout.trim()
        const count = async (range: string) => Number((await git(cwd, ['rev-list', '--count', range])).stdout) || 0
        incoming = mergeBase === remoteOid ? 0 : await count(`${mergeBase}..${remoteOid}`)
        outgoing = mergeBase === head ? 0 : await count(`${mergeBase}..${head}`)
        const list = async (range: string) => (await git(cwd, ['rev-list', '--max-count=500', range])).stdout.split('\n').filter(Boolean)
        if (outgoing) outgoingHashes = await list(`${mergeBase}..${head}`)
        if (incoming) incomingHashes = await list(`${mergeBase}..${remoteOid}`)
      }
    } else if (!remoteOid && branch) {
      // A branch that was never published: every commit not on any remote branch is waiting to be pushed.
      outgoingHashes = (await git(cwd, ['rev-list', '--max-count=500', head, '--not', '--remotes'], [0, 128])).stdout.split('\n').filter(Boolean)
      outgoing = outgoingHashes.length
    }
    const commonDir = resolve(cwd, (await git(cwd, ['rev-parse', '--git-common-dir'], [0, 128])).stdout.trim() || '.git')
    const fetchHead = lstatOrNull(join(commonDir, 'FETCH_HEAD'))
    const fetchedAt = fetchHead ? Math.floor(fetchHead.mtimeMs / 1000) : null
    const authorArg = typeof author === 'string' && author.trim() ? [`--author=${author.trim().replace(/^-+/, '')}`, '--regexp-ignore-case', '--fixed-strings'] : []

    const out = await git(cwd, [
      // GitLens's `getLog` adds an ordering flag only when `gitlens.advanced.commitOrdering` is set, and by default it is
      // not: commits come in git's own order (newest first by commit date), so a merged branch's commits are interleaved
      // by date rather than grouped. It also reads authors through `--use-mailmap`.
      'log', '--no-show-signature', '--no-color', `--format=${HISTORY_FORMAT}`, '--use-mailmap', '--decorate=full',
      ...(hideMerges ? ['--no-merges'] : []), ...authorArg, `-n${n + 1}`, head, '--'
    ])
    const parsed = parseHistory(out.stdout, [currentRef?.id, remoteRef?.id].filter((id): id is string => !!id))
    const items = parsed.slice(0, n)
    const me = (await git(cwd, ['config', 'user.email'], [0, 1])).stdout.trim().toLowerCase()
    if (me) for (const item of items) if (item.email.toLowerCase() === me) item.you = true
    return { items, graph: layoutGraph(items), currentRef, remoteRef, incoming, outgoing, mergeBase, hasMore: parsed.length > n, outgoingHashes, incomingHashes, fetchedAt, remoteName, provider, hasUpstream, upstreamMissing }
  })

  orca.panels.handle('scm.commitAction', ({ workspaceId, hash, action, mode, name, checkout }) => {
    assertSafeHash(hash)
    return mutate(workspaceId, async (cwd) => {
      const op = await operation(cwd)
      if (op) throw new Error(`Finish or abort the current ${op} first.`)
      const parents = (await git(cwd, ['rev-list', '--parents', '-n1', hash])).stdout.trim().split(' ').length - 1
      const mainline = parents > 1 ? ['-m', '1'] : []
      if (action === 'cherry-pick') await git(cwd, ['cherry-pick', ...mainline, hash])
      else if (action === 'revert') await git(cwd, ['revert', '--no-edit', ...mainline, hash])
      else if (action === 'reset') {
        if (mode !== 'soft' && mode !== 'mixed' && mode !== 'hard') throw coded('invalid_params', 'Choose soft, mixed or hard.')
        await git(cwd, ['reset', `--${mode}`, hash])
      } else if (action === 'rebase') await git(cwd, ['rebase', hash])
      else if (action === 'checkout') await git(cwd, ['switch', '--detach', hash])
      else if (action === 'branch') {
        const branch = cleanRefName(name, 'branch name')
        await git(cwd, ['branch', '--', branch, hash])
        if (checkout) await git(cwd, ['switch', branch])
      } else if (action === 'tag') await git(cwd, ['tag', '--', cleanRefName(name, 'tag name'), hash])
      else if (action === 'push') {
        // "Push to Here": publish the branch up to this commit, leaving the newer ones local.
        const branch = (await git(cwd, ['symbolic-ref', '--short', '-q', 'HEAD'], [0, 1])).stdout.trim()
        if (!branch) throw new Error('Check out a branch first: HEAD is detached.')
        const { remote } = await branchRemote(cwd, branch)
        const target = (await git(cwd, ['config', '--get', `branch.${branch}.merge`], [0, 1])).stdout.trim() || `refs/heads/${branch}`
        if (!/^refs\/heads\/[\w./-]+$/.test(target) || target.includes('..')) throw new Error('This branch has an unusual upstream; push it from a terminal.')
        await git(cwd, ['push', '--set-upstream', remote, `${hash}:${target}`])
      } else throw coded('invalid_params', `Unknown commit action: ${String(action)}`)
    })
  })

  orca.panels.handle('scm.remoteLink', async ({ workspaceId, kind, hash, path }) => {
    const cwd = await folder(workspaceId)
    const branch = (await git(cwd, ['symbolic-ref', '--short', '-q', 'HEAD'], [0, 1])).stdout.trim()
    const { url: remoteUrl } = await branchRemote(cwd, branch || 'HEAD')
    if (!remoteUrl) return { url: null }
    if (kind === 'repo') return { url: remoteRepoUrl(remoteUrl) }
    if (kind === 'branch') return { url: branch ? remoteBranchUrl(remoteUrl, branch) : null }
    if (typeof hash !== 'string') throw coded('invalid_params', 'A commit is needed.')
    assertSafeHash(hash)
    if (kind === 'commit') return { url: remoteCommitUrl(remoteUrl, hash) }
    if (kind === 'tree') return { url: remoteTreeUrl(remoteUrl, hash) }
    if (kind === 'file') { assertSafePaths([String(path)]); return { url: remoteFileUrl(remoteUrl, hash, String(path)) } }
    throw coded('invalid_params', 'Unknown link kind.')
  })

  orca.panels.handle('scm.commitInfo', async ({ workspaceId, hash }) => {
    assertSafeHash(hash)
    const cwd = await folder(workspaceId)
    const out = await git(cwd, ['log', '-n1', '--no-show-signature', '--no-color', `--format=${HISTORY_FORMAT}`, '--decorate=full', hash, '--'])
    const [item] = parseHistory(out.stdout)
    if (!item) throw new Error('Commit not found.')
    return item
  })

  orca.panels.handle('scm.commitDiffOpen', async ({ workspaceId, hash, path }) => {
    assertSafeHash(hash)
    if (path !== undefined) assertSafePaths([path])
    const cwd = await folder(workspaceId)
    await git(cwd, ['cat-file', '-e', `${hash}^{commit}`])
    const relative = await writeDiffStub(cwd, { workspaceId, hash, path: path ?? null }, `${path ? basename(path) : 'all files'} @ ${hash.slice(0, 7)}`)
    await orca.host.call('editor.open', { workspaceId, path: relative })
    return { opened: true as const }
  })

  orca.panels.handle('scm.commitFiles', async ({ workspaceId, hash }) => {
    assertSafeHash(hash)
    const cwd = await folder(workspaceId)
    const parent = await firstParent(cwd, hash)
    const out = await git(
      cwd,
      parent
        ? ['diff', '--raw', '--numstat', '-z', '-M', '-C', parent, hash, '--']
        : ['diff-tree', '--root', '--no-commit-id', '-r', '--raw', '--numstat', '-z', '-M', '-C', hash, '--']
    )
    return { files: parseChanges(out.stdout) }
  })

  orca.panels.handle('scm.commitFileDiff', async ({ workspaceId, hash, path, context }) => {
    assertSafeHash(hash)
    assertSafePaths([path])
    const cwd = await folder(workspaceId)
    const parent = await firstParent(cwd, hash)
    const ctx = diffContextArgs(context)
    const out = await git(
      cwd,
      parent
        ? ['diff', '--no-color', '--no-ext-diff', ...ctx, '-M', parent, hash, '--', path]
        : ['diff-tree', '-p', '--root', '--no-commit-id', '--no-color', '--no-ext-diff', ...ctx, hash, '--', path]
    )
    const truncated = out.stdout.length > MAX_DIFF_BYTES
    return { text: truncated ? out.stdout.slice(0, MAX_DIFF_BYTES) : out.stdout, truncated }
  })

  orca.panels.handle('scm.copy', async ({ text }) => {
    if (typeof text !== 'string' || text.length > 200_000) throw coded('invalid_params', 'Nothing to copy.')
    await copyToClipboard(text)
    return { copied: true as const }
  })

  orca.panels.handle('scm.copyPath', async ({ workspaceId, path, relative }) => {
    assertSafePaths([path])
    const cwd = await folder(workspaceId)
    const top = (await git(cwd, ['rev-parse', '--show-toplevel'])).stdout.trim()
    await copyToClipboard(relative ? path : join(top, path))
    return { copied: true as const }
  })

  orca.panels.handle('scm.reveal', async ({ workspaceId, path }) => {
    assertSafePaths([path])
    const cwd = await folder(workspaceId)
    const top = (await git(cwd, ['rev-parse', '--show-toplevel'])).stdout.trim()
    const target = join(top, path)
    const [cmd, args]: [string, string[]] =
      process.platform === 'darwin' ? ['open', ['-R', target]] : process.platform === 'win32' ? ['explorer', [`/select,${target}`]] : ['xdg-open', [dirname(target)]]
    execFile(process.env.ORCA_SCM_OPEN_COMMAND || cmd, process.env.ORCA_SCM_OPEN_COMMAND ? [target] : args, () => {})
    return { revealed: true as const }
  })

  orca.panels.handle('scm.ignore', ({ workspaceId, path }) => {
    assertSafePaths([path])
    return mutate(workspaceId, async (cwd) => {
      const top = (await git(cwd, ['rev-parse', '--show-toplevel'])).stdout.trim()
      const file = join(top, '.gitignore')
      const current = existsSync(file) ? readFileSync(file, 'utf8') : ''
      const line = '/' + path.replace(/[\\ #!]/g, (c) => '\\' + c)
      if (current.split('\n').includes(line)) throw new Error(`${path} is already in .gitignore.`)
      appendFileSync(file, `${current && !current.endsWith('\n') ? '\n' : ''}${line}\n`)
    })
  })

  orca.panels.handle('scm.remoteCommitUrl', async ({ workspaceId, hash }) => {
    assertSafeHash(hash)
    const cwd = await folder(workspaceId)
    const branch = (await git(cwd, ['symbolic-ref', '--short', '-q', 'HEAD'], [0, 1])).stdout.trim()
    const configured = branch
      ? (await git(cwd, ['config', '--get', `branch.${branch}.remote`], [0, 1])).stdout.trim()
      : ''
    // `.` means "this repository"; a name with odd characters cannot be a configured remote key we can trust.
    const remote = /^[A-Za-z0-9_][\w.-]*$/.test(configured) ? configured : 'origin'
    const url = await git(cwd, ['config', '--get', `remote.${remote}.url`], [0, 1])
    return { url: url.code === 0 ? remoteCommitUrl(url.stdout, hash) : null }
  })

  // Plugins cannot open a diff tab through the host API, but Orca's own CLI can, and this worker
  // runs with the user's access. The CLI talks to the running app, so the tab opens in its window.
  orca.panels.handle('scm.diffOpen', async ({ workspaceId, path, staged }) => {
    assertSafePaths([path])
    const cwd = await folder(workspaceId)
    // Opened in this plugin's own viewer (the same one commits and pull requests use), so a changed file's diff reads
    // like every other diff here. Orca's built-in diff tab can't be recoloured by a plugin.
    const relative = await writeDiffStub(cwd, { workspaceId, kind: 'work', path, staged: !!staged }, `${basename(path)} (${staged ? 'staged' : 'changes'})`)
    await orca.host.call('editor.open', { workspaceId, path: relative })
    return { opened: true as const }
  })

  orca.panels.handle('scm.open', async ({ workspaceId, path }) => {
    assertSafePaths([path])
    await folder(workspaceId)
    await orca.host.call('editor.open', { workspaceId, path })
    return { opened: true as const }
  })

  orca.panels.handle('scm.log', async ({ workspaceId, limit, skip, all, refs }) => {
    const cwd = await folder(workspaceId)
    const n = Math.min(Math.max(Math.trunc(limit) || 30, 1), 500)
    const s = Math.max(Math.trunc(skip) || 0, 0)
    // Explicit refs filter (multi-branch/tag), else "All" walks every ref, else "Auto" shows HEAD and its upstream.
    let revisions = ['--all']
    if (Array.isArray(refs) && refs.length > 0) {
      revisions = refs.slice(0, 50).map((r) => assertSafeCompareRef(String(r)))
    } else if (!all) {
      const upstream = await git(cwd, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'], [0, 128])
      revisions = ['HEAD', ...(upstream.code === 0 ? [upstream.stdout.trim()] : [])]
    }
    // An unborn branch has no commits: git exits 128, which is an empty history, not an error.
    const out = await git(
      cwd,
      [
        'log',
        `--max-count=${n}`,
        `--skip=${s}`,
        `--format=${LOG_FORMAT}`,
        '--decorate=short',
        // Children before parents, which the lane layout depends on.
        '--topo-order',
        ...revisions,
        '--'
      ],
      [0, 128]
    )
    const commits = out.code === 0 ? parseLog(out.stdout) : []
    return { commits, graph: layoutGraph(commits) }
  })

  orca.panels.handle('scm.show', async ({ workspaceId, hash }) => {
    assertSafeHash(hash)
    const cwd = await folder(workspaceId)
    const out = await git(cwd, ['show', '--no-color', '--stat', '--patch', '--format=fuller', hash, '--'])
    const truncated = out.stdout.length > MAX_DIFF_BYTES
    return { text: truncated ? out.stdout.slice(0, MAX_DIFF_BYTES) : out.stdout, truncated }
  })

  orca.panels.handle('scm.stashes', async ({ workspaceId }) => {
    const cwd = await folder(workspaceId)
    const out = await git(cwd, ['stash', 'list', `--format=${STASH_FORMAT}`])
    return { stashes: parseStashes(out.stdout) }
  })

  /** "View Stash…": the stash is a commit, so it opens in the same viewer as one. */
  orca.panels.handle('scm.stashOpen', async ({ workspaceId, index }) => {
    assertStashIndex(index)
    const cwd = await folder(workspaceId)
    const hash = (await git(cwd, ['rev-parse', '--verify', `stash@{${index}}`])).stdout.trim()
    const relative = await writeDiffStub(cwd, { workspaceId, hash, path: null }, `stash@{${index}}`)
    await orca.host.call('editor.open', { workspaceId, path: relative })
    return { opened: true as const }
  })

  orca.panels.handle('scm.stashRename', ({ workspaceId, index, message }) => {
    assertStashIndex(index)
    const text = String(message ?? '').trim()
    if (!text) throw coded('invalid_params', 'A stash needs a message.')
    return mutate(workspaceId, async (cwd) => {
      const hash = (await git(cwd, ['rev-parse', '--verify', `stash@{${index}}`])).stdout.trim()
      // Store the new entry first, so a failure leaves the original in place; then drop the old one, which has moved down one.
      await git(cwd, ['stash', 'store', '-m', text, hash])
      const moved = (await git(cwd, ['rev-parse', '--verify', `stash@{${index + 1}}`])).stdout.trim()
      if (moved !== hash) throw coded('conflict', 'The stash list changed meanwhile. Refresh and try again.')
      await git(cwd, ['stash', 'drop', `stash@{${index + 1}}`])
    })
  })

  orca.panels.handle('scm.stashPatch', async ({ workspaceId, index }) => {
    assertStashIndex(index)
    const cwd = await folder(workspaceId)
    const out = await git(cwd, ['stash', 'show', '-p', '--include-untracked', '--no-color', `stash@{${index}}`])
    const truncated = out.stdout.length > MAX_DIFF_BYTES
    return { text: truncated ? out.stdout.slice(0, MAX_DIFF_BYTES) : out.stdout, truncated }
  })

  /** A commit ref for a compare: branch, remote branch, tag, hash, or `HEAD`. Resolved to a full hash so the saved stub never goes stale. */
  async function compareRef(cwd: string, ref: string): Promise<string> {
    const safe = assertSafeCompareRef(ref)
    return (await git(cwd, ['rev-parse', '--verify', `${safe}^{commit}`])).stdout.trim()
  }

  orca.panels.handle('scm.compareOpen', async ({ workspaceId, from, to, fromLabel, toLabel }) => {
    const cwd = await folder(workspaceId)
    const a = await compareRef(cwd, from)
    const b = to === undefined ? null : await compareRef(cwd, to)
    const clean = (t: unknown) => String(t ?? '').replace(/[\u0000-\u001f]/g, ' ').slice(0, 80)
    const relative = await writeDiffStub(cwd, { workspaceId, kind: 'compare', from: a, to: b, fromLabel: clean(fromLabel), toLabel: clean(toLabel) }, `${clean(fromLabel)} vs ${clean(toLabel)}`)
    await orca.host.call('editor.open', { workspaceId, path: relative })
    return { opened: true as const }
  })

  orca.panels.handle('scm.compareFiles', async ({ workspaceId, from, to }) => {
    assertSafeHash(from)
    if (to !== undefined) assertSafeHash(to)
    const cwd = await folder(workspaceId)
    return { files: parseChanges((await git(cwd, ['diff', '--raw', '--numstat', '-z', '-M', '-C', from, ...(to ? [to] : []), '--'])).stdout) }
  })

  orca.panels.handle('scm.compareFileDiff', async ({ workspaceId, from, to, path, context }) => {
    assertSafeHash(from)
    if (to !== undefined) assertSafeHash(to)
    assertSafePaths([path])
    const cwd = await folder(workspaceId)
    const out = await git(cwd, ['diff', '--no-color', '--no-ext-diff', ...diffContextArgs(context), '-M', from, ...(to ? [to] : []), '--', path])
    const truncated = out.stdout.length > MAX_DIFF_BYTES
    return { text: truncated ? out.stdout.slice(0, MAX_DIFF_BYTES) : out.stdout, truncated }
  })

  orca.panels.handle('scm.stashPush', ({ workspaceId, message, mode, paths }) => {
    if (paths && paths.length > 0) assertSafePaths(paths)
    return mutate(workspaceId, async (cwd) => {
      const text = message.trim()
      // `untracked` stays the default, as the Stashes header button has always behaved.
      const flag = mode === 'tracked' ? [] : mode === 'staged' ? ['--staged'] : ['--include-untracked']
      const pathArgs = paths && paths.length > 0 ? ['--', ...paths] : []
      await git(cwd, ['stash', 'push', ...flag, ...(text ? ['-m', text] : []), ...pathArgs])
    })
  })

  orca.panels.handle('scm.stashApply', ({ workspaceId, index, action }) => {
    if (action === 'clear') return mutate(workspaceId, async (cwd) => { await git(cwd, ['stash', 'clear']) })
    assertStashIndex(index)
    if (action !== 'apply' && action !== 'pop' && action !== 'drop') {
      throw coded('invalid_params', `Unknown stash action: ${String(action)}`)
    }
    return mutate(workspaceId, async (cwd) => {
      await git(cwd, ['stash', action, `stash@{${index}}`])
    })
  })

  orca.panels.handle('scm.searchCommits', async ({ workspaceId, query, limit }) => {
    const cwd = await folder(workspaceId)
    const parsed = parseSearchQuery(query)
    if (!parsed.raw) return { items: [], hasMore: false }
    const cap = Math.min(200, Math.max(1, Math.floor(limit || 50)))
    const args = buildSearchLogArgs(parsed, cap, HISTORY_FORMAT)
    const out = await git(cwd, args, [0, 128])
    let items = out.code === 0 ? parseHistory(out.stdout) : []
    // If a single 7-40 hex token didn't resolve as a commit SHA, fall back to message search.
    if (!items.length && parsed.sha && !parsed.messages.length && !parsed.authors.length && !parsed.files.length && !parsed.changes.length) {
      const fb = buildSearchLogArgs({ ...parsed, sha: null, messages: [parsed.sha] }, cap, HISTORY_FORMAT)
      const out2 = await git(cwd, fb, [0, 128])
      if (out2.code === 0) items = parseHistory(out2.stdout)
    }
    const hasMore = items.length > cap
    return { items: hasMore ? items.slice(0, cap) : items, hasMore }
  })

  orca.panels.handle('scm.fileHistory', async ({ workspaceId, path, limit }) => {
    assertSafePaths([path])
    const cwd = await folder(workspaceId)
    const cap = Math.min(200, Math.max(1, Math.floor(limit || 80)))
    const out = await git(cwd, ['log', '--follow', '--numstat', `--max-count=${cap + 1}`, `--format=${FILE_HISTORY_FORMAT}`, '--', path], [0, 128])
    const entries = out.code === 0 ? parseFileHistory(out.stdout, path) : []
    const hasMore = entries.length > cap
    return { entries: hasMore ? entries.slice(0, cap) : entries, hasMore }
  })

  const MAX_BLAME_LINES = 5000
  orca.panels.handle('scm.fileBlame', async ({ workspaceId, path, rev }) => {
    assertSafePaths([path])
    const cwd = await folder(workspaceId)
    const safeRev = rev && rev !== 'WORKING' ? assertSafeCompareRef(rev) : 'HEAD'
    const resolved = rev === 'WORKING' ? 'WORKING' : (await git(cwd, ['rev-parse', '--verify', `${safeRev}^{commit}`])).stdout.trim()
    const args = resolved === 'WORKING'
      ? ['blame', '--porcelain', '--', path]
      : ['blame', '--porcelain', resolved, '--', path]
    const out = await git(cwd, args)
    const all = parsePorcelainBlame(out.stdout)
    const truncated = all.length > MAX_BLAME_LINES
    return { path, rev: resolved, truncated, lines: truncated ? all.slice(0, MAX_BLAME_LINES) : all }
  })

  orca.panels.handle('scm.fileBlameOpen', async ({ workspaceId, path, rev, tab }) => {
    assertSafePaths([path])
    const cwd = await folder(workspaceId)
    const safeRev = rev && rev !== 'WORKING' ? assertSafeCompareRef(rev) : (rev === 'WORKING' ? 'WORKING' : 'HEAD')
    const shortTag = safeRev === 'HEAD' || safeRev === 'WORKING' ? '' : ` @ ${safeRev.slice(0, 7)}`
    const label = `${basename(path)} (${tab === 'history' ? 'History' : 'Blame'}${shortTag})`
    const relative = await writeDiffStub(cwd, { workspaceId, kind: 'blame', path, rev: safeRev, tab: tab ?? 'blame' }, label)
    await orca.host.call('editor.open', { workspaceId, path: relative })
    return { opened: true as const }
  })

  orca.panels.handle('scm.graphOpen', async ({ workspaceId, all }) => {
    const cwd = await folder(workspaceId)
    const repoName = basename(cwd) || 'repo'
    const relative = await writeDiffStub(cwd, { workspaceId, kind: 'graph', all: all !== false, repoName }, `Commit Graph — ${repoName}`)
    await orca.host.call('editor.open', { workspaceId, path: relative })
    return { opened: true as const }
  })

  orca.panels.handle('scm.restoreFileAt', ({ workspaceId, hash, path }) => {
    assertSafeHash(hash)
    assertSafePaths([path])
    return mutate(workspaceId, async (cwd) => {
      await git(cwd, ['cat-file', '-e', `${hash}^{commit}`])
      await git(cwd, ['restore', `--source=${hash}`, '--worktree', '--', path])
    })
  })

  orca.panels.handle('scm.reflog', async ({ workspaceId, limit }) => {
    const cwd = await folder(workspaceId)
    const cap = Math.min(200, Math.max(1, Math.trunc(limit || 50)))
    const out = await git(cwd, ['reflog', `-n${cap}`, `--format=${REFLOG_FORMAT}`], [0, 128])
    return { entries: out.code === 0 ? parseReflog(out.stdout) : [] }
  })

  /** Resolves an interactive rebase base ref (commit hash, branch/ref, or 'ROOT'). */
  async function resolveRebaseBase(cwd: string, base?: string): Promise<string> {
    if (base === 'ROOT') return 'ROOT'
    if (base) {
      const safe = assertSafeCompareRef(base)
      return (await git(cwd, ['rev-parse', '--verify', `${safe}^{commit}`])).stdout.trim()
    }
    // Default: upstream merge-base when ahead, otherwise up to 10 commits back (or ROOT for short histories).
    const up = await git(cwd, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'], [0, 128])
    if (up.code === 0 && up.stdout.trim()) {
      const mb = await git(cwd, ['merge-base', 'HEAD', up.stdout.trim()], [0, 1])
      if (mb.code === 0 && mb.stdout.trim()) {
        const ahead = Number((await git(cwd, ['rev-list', '--count', `${mb.stdout.trim()}..HEAD`])).stdout) || 0
        if (ahead > 0) return mb.stdout.trim()
      }
    }
    const back = await git(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD~10^{commit}'], [0, 1])
    return back.code === 0 && back.stdout.trim() ? back.stdout.trim() : 'ROOT'
  }

  orca.panels.handle('scm.rebaseOpen', async ({ workspaceId, base }) => {
    const cwd = await folder(workspaceId)
    const resolved = await resolveRebaseBase(cwd, base)
    const tag = resolved === 'ROOT' ? 'root' : resolved.slice(0, 7)
    const relative = await writeDiffStub(cwd, { workspaceId, kind: 'rebase', base: resolved }, `Interactive Rebase (${tag})`)
    await orca.host.call('editor.open', { workspaceId, path: relative })
    return { opened: true as const }
  })

  orca.panels.handle('scm.rebaseCommits', async ({ workspaceId, base }) => {
    const cwd = await folder(workspaceId)
    const isRoot = base === 'ROOT'
    const resolved = isRoot ? 'ROOT' : (await git(cwd, ['rev-parse', '--verify', `${assertSafeCompareRef(base)}^{commit}`])).stdout.trim()
    const branch = (await git(cwd, ['symbolic-ref', '--short', '-q', 'HEAD'], [0, 1])).stdout.trim() || null
    const range = isRoot ? ['HEAD'] : [`${resolved}..HEAD`]
    const out = await git(cwd, ['log', '--reverse', '--no-show-signature', '--no-color', `--format=${HISTORY_FORMAT}`, '--decorate=full', '-n200', ...range, '--'], [0, 128])
    const commits = out.code === 0 ? parseHistory(out.stdout) : []
    return { base: resolved, isRoot, branch, commits }
  })

  orca.panels.handle('scm.interactiveRebase', async ({ workspaceId, base, entries }) => {
    const cwd = await folder(workspaceId)
    const op = await operation(cwd)
    if (op) throw new Error(`Finish or abort the current ${op} before starting a rebase.`)
    const cur = await status(cwd)
    if (cur.staged.length || cur.changes.length || cur.conflicts.length) {
      throw new Error('Commit or stash your uncommitted changes before starting an interactive rebase.')
    }
    const isRoot = base === 'ROOT'
    const resolved = isRoot ? 'ROOT' : (await git(cwd, ['rev-parse', '--verify', `${assertSafeCompareRef(base)}^{commit}`])).stdout.trim()
    const expectedOut = await git(cwd, ['rev-list', '--reverse', '--max-count=200', isRoot ? 'HEAD' : `${resolved}..HEAD`])
    const expectedHashes = expectedOut.stdout.split('\n').filter(Boolean)
    const { todo, rewordMessages } = buildRebaseTodo(entries, expectedHashes)

    const dir = mkdtempSync(join(tmpdir(), 'orca-git-atlas-rebase-'))
    try {
      const todoFile = join(dir, 'todo.txt')
      const msgFile = join(dir, 'rewords.json')
      const seqScript = join(dir, 'seq.mjs')
      const editScript = join(dir, 'edit.mjs')
      writeFileSync(todoFile, todo, 'utf8')
      writeFileSync(msgFile, JSON.stringify(rewordMessages), 'utf8')
      writeFileSync(
        seqScript,
        `import { copyFileSync } from 'node:fs'\ncopyFileSync(${JSON.stringify(todoFile)}, process.argv[2])\n`,
        'utf8'
      )
      writeFileSync(
        editScript,
        `import { readFileSync, writeFileSync } from 'node:fs'\n` +
        `const target = process.argv[2]\n` +
        `const cur = readFileSync(target, 'utf8')\n` +
        `if (!/^# This is a combination of/m.test(cur)) {\n` +
        `  const queue = JSON.parse(readFileSync(${JSON.stringify(msgFile)}, 'utf8'))\n` +
        `  if (queue.length > 0) {\n` +
        `    const next = queue.shift()\n` +
        `    writeFileSync(${JSON.stringify(msgFile)}, JSON.stringify(queue), 'utf8')\n` +
        `    writeFileSync(target, next + '\\n', 'utf8')\n` +
        `  }\n` +
        `}\n`,
        'utf8'
      )
      const q = (p: string) => `"${p.replace(/"/g, '\\"')}"`
      const nodeBin = q(process.execPath)
      const env = {
        GIT_SEQUENCE_EDITOR: `${nodeBin} ${q(seqScript)}`,
        GIT_EDITOR: `${nodeBin} ${q(editScript)}`
      }
      const res = await git(cwd, ['rebase', '-i', isRoot ? '--root' : resolved], [0, 1], env)
      const nextStatus = await status(cwd)
      if (res.code !== 0) {
        if (nextStatus.operation === 'rebase') {
          orca.panels.post('scm.refresh', { workspaceId })
          return { status: nextStatus, conflicts: true }
        }
        throw new Error((res.stderr || 'Interactive rebase failed.').trim())
      }
      orca.panels.post('scm.refresh', { workspaceId })
      return { status: nextStatus, conflicts: false }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  orca.panels.handle('scm.listFiles', async ({ workspaceId, query }) => {
    const cwd = await folder(workspaceId)
    const out = await git(cwd, ['ls-files', '-z'], [0, 128])
    const all = out.code === 0 ? out.stdout.split('\0').filter(Boolean) : []
    const q = String(query ?? '').trim().toLowerCase()
    const filtered = q ? all.filter((f) => f.toLowerCase().includes(q)) : all
    return { files: filtered.slice(0, 200) }
  })

  orca.commands.register('openGraph', async () => {
    const ctx = await orca.host.call('workspace.readContext')
    if (!ctx?.workspaceId) return 'No Git workspace focused.'
    const cwd = await folder(ctx.workspaceId)
    const repoName = basename(cwd) || 'repo'
    const relative = await writeDiffStub(cwd, { workspaceId: ctx.workspaceId, kind: 'graph', all: true, repoName }, `Commit Graph — ${repoName}`)
    await orca.host.call('editor.open', { workspaceId: ctx.workspaceId, path: relative })
    return `Opened Commit Graph for ${repoName}`
  })

  orca.events.on('workspace.changed', (payload) => {
    orca.panels.post('scm.refresh', { workspaceId: payload.context?.workspaceId ?? null })
  })
}
