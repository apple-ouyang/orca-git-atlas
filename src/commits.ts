// Pure helpers for the Commits section, which follows Orca's own Git History panel: its log format,
// its ref categories and de-duplication, and its per-commit change list. No I/O here.
import type { ScmCommitFile, ScmHistoryItem, ScmRef } from 'orca'

const FIELD = '\x1f'
const RECORD = '\x1e'
const DECORATE_SEPARATOR = '\x1d'

/**
 * Pass to `git log --format= --decorate=full`. `%(decorate:...)` splits ref names reliably, but Git
 * older than 2.33 echoes it back unexpanded, so `%D` rides along as the fallback.
 */
export const HISTORY_FORMAT =
  ['%H', '%aN', '%aE', '%at', '%ct', '%P', '%(decorate:prefix=,suffix=,separator=%x1d)', '%D', '%B'].join('%x1f') + '%x1e'

const REF_ORDER: Record<ScmRef['category'], number> = { branches: 1, 'remote branches': 2, tags: 3 }

function parseRefs(names: string[]): ScmRef[] {
  const refs: ScmRef[] = []
  for (const raw of names) {
    const name = raw.trim()
    if (!name || name === 'HEAD' || /^refs\/remotes\/[^/]+\/HEAD(\s|$)/.test(name)) continue
    if (name.startsWith('HEAD -> refs/heads/')) {
      refs.push({ id: name.slice(8), name: name.slice('HEAD -> refs/heads/'.length), category: 'branches' })
    } else if (name.startsWith('refs/heads/')) {
      refs.push({ id: name, name: name.slice('refs/heads/'.length), category: 'branches' })
    } else if (name.startsWith('refs/remotes/')) {
      refs.push({ id: name, name: name.slice('refs/remotes/'.length), category: 'remote branches' })
    } else if (name.startsWith('tag: refs/tags/')) {
      refs.push({ id: name.slice(5), name: name.slice('tag: refs/tags/'.length), category: 'tags' })
    }
  }
  // Stable by category so local branches read before their remotes, as in Orca.
  return refs
    .map((ref, index) => ({ ref, index }))
    .sort((a, b) => REF_ORDER[a.ref.category] - REF_ORDER[b.ref.category] || a.index - b.index)
    .map(({ ref }) => ref)
}

function splitRemoteBranch(name: string): { remote: string; branch: string } | null {
  const slash = name.indexOf('/')
  return slash <= 0 || slash === name.length - 1 ? null : { remote: name.slice(0, slash), branch: name.slice(slash + 1) }
}

/**
 * Hides `origin/foo` when `foo` is on the same commit, because the pair says nothing the local pill
 * does not. Ids in `preserve` (the current branch and its upstream) always stay.
 */
export function dedupeRemoteRefs(refs: ScmRef[], preserve: string[] = []): ScmRef[] {
  const locals = new Set(refs.filter((r) => r.category === 'branches').map((r) => r.name))
  if (locals.size === 0) return refs
  const keep = new Set(preserve)
  const ambiguous = (name: string) => name.split('/').length > 2
  const matches = new Map<string, number>()
  for (const ref of refs) {
    if (ref.category !== 'remote branches' || ambiguous(ref.name)) continue
    const split = splitRemoteBranch(ref.name)
    if (split && locals.has(split.branch)) matches.set(split.branch, (matches.get(split.branch) ?? 0) + 1)
  }
  return refs.filter((ref) => {
    if (ref.category !== 'remote branches' || keep.has(ref.id) || ambiguous(ref.name)) return true
    const split = splitRemoteBranch(ref.name)
    if (!split || !locals.has(split.branch)) return true
    // Several remotes carrying the same branch stay distinct.
    return matches.get(split.branch) !== 1
  })
}

export function parseHistory(raw: string, preserve: string[] = []): ScmHistoryItem[] {
  return raw
    .split(RECORD)
    .map((record) => record.replace(/^\n/, ''))
    .filter((record) => record !== '')
    .map((record) => {
      const fields = record.split(FIELD)
      const [hash, author, email, at, ct, parents, decorate, plain] = fields
      const message = fields.slice(8).join(FIELD).trimEnd()
      const names = decorate.startsWith('%(decorate')
        ? plain.split(', ')
        : decorate.split(DECORATE_SEPARATOR)
      return {
        hash,
        short: hash.slice(0, 7),
        author,
        email,
        timestamp: Number(at) || 0,
        committerTimestamp: Number(ct) || 0,
        parents: parents ? parents.split(' ') : [],
        refs: dedupeRemoteRefs(parseRefs(names), preserve),
        subject: message.split(/\r?\n/, 1)[0].trim() || '(no commit message)',
        message
      }
    })
}

const STATUS: Record<string, ScmCommitFile['status']> = { A: 'A', D: 'D', R: 'R', C: 'C' }

/** Parses `git diff --raw --numstat -z -M -C`: raw records first, then numstat records. */
export function parseChanges(stdout: string): ScmCommitFile[] {
  let offset = 0
  const field = (): string => {
    const end = stdout.indexOf('\0', offset)
    if (end === -1) throw new Error('Incomplete Git change record')
    const value = stdout.slice(offset, end)
    offset = end + 1
    return value
  }
  const files: ScmCommitFile[] = []
  while (offset < stdout.length && stdout[offset] === ':') {
    const header = field()
    const code = /^:[0-7]{6} [0-7]{6} [0-9a-f]+ [0-9a-f]+ ([A-Z])\d*$/.exec(header)?.[1]
    if (!code) throw new Error('Invalid Git change record')
    const first = field()
    const renamed = code === 'R' || code === 'C'
    const path = renamed ? field() : first
    files.push({ path, ...(renamed ? { oldPath: first } : {}), status: STATUS[code] ?? 'M' })
  }

  const stats = new Map<string, { added?: number; removed?: number }>()
  while (offset < stdout.length) {
    const head = field()
    const [added, removed, inline] = head.split('\t')
    // A rename's numstat has an empty path and carries the old and new names as the next two fields.
    let path = inline
    if (path === '') {
      field()
      path = field()
    }
    stats.set(path, {
      ...(added === '-' ? {} : { added: Number(added) }),
      ...(removed === '-' ? {} : { removed: Number(removed) })
    })
  }
  for (const file of files) Object.assign(file, stats.get(file.path))
  return files
}

type WebRepo = { kind: 'github' | 'gitlab' | 'bitbucket'; base: string }

/** The web home of a remote on the hosts we know how to link to, or null for anything else. */
function webRepo(remote: string): WebRepo | null {
  const url = remote.trim()
  let host: string | undefined
  let path: string | undefined
  const scp = /^[\w.-]+@([^:/]+):(?!\/)(.+)$/.exec(url)
  const parsed = /^(?:https?|ssh|git):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/.exec(url)
  if (scp) [, host, path] = scp
  else if (parsed) [, host, path] = parsed
  if (!host || !path) return null
  const repo = path.replace(/\.git$/, '').replace(/\/$/, '')
  if (!/^[\w.-]+(\/[\w.-]+)+$/.test(repo)) return null
  const base = `https://${host}/${repo}`
  if (host === 'github.com') return { kind: 'github', base }
  if (host === 'bitbucket.org') return { kind: 'bitbucket', base }
  if (host === 'gitlab.com' || host.startsWith('gitlab.')) return { kind: 'gitlab', base }
  return null
}

/** The web page of a commit on the common hosts, or null where there is no URL to build. */
export function remoteCommitUrl(remote: string, hash: string): string | null {
  const repo = webRepo(remote)
  if (!repo) return null
  if (repo.kind === 'github') return `${repo.base}/commit/${hash}`
  if (repo.kind === 'bitbucket') return `${repo.base}/commits/${hash}`
  return `${repo.base}/-/commit/${hash}`
}

/** The repository as it was at a commit (GitLens's "Browse Repository from Here"). */
export function remoteTreeUrl(remote: string, hash: string): string | null {
  const repo = webRepo(remote)
  if (!repo) return null
  if (repo.kind === 'bitbucket') return `${repo.base}/src/${hash}`
  return repo.kind === 'github' ? `${repo.base}/tree/${hash}` : `${repo.base}/-/tree/${hash}`
}

/** One file as it was at a commit. */
export function remoteFileUrl(remote: string, hash: string, path: string): string | null {
  const repo = webRepo(remote)
  if (!repo) return null
  const p = path.split('/').map(encodeURIComponent).join('/')
  if (repo.kind === 'bitbucket') return `${repo.base}/src/${hash}/${p}`
  return repo.kind === 'github' ? `${repo.base}/blob/${hash}/${p}` : `${repo.base}/-/blob/${hash}/${p}`
}

/** The repository's home page on the host. */
export function remoteRepoUrl(remote: string): string | null {
  return webRepo(remote)?.base ?? null
}

/** A branch's page on the host. */
export function remoteBranchUrl(remote: string, branch: string): string | null {
  const repo = webRepo(remote)
  if (!repo) return null
  const b = branch.split('/').map(encodeURIComponent).join('/')
  if (repo.kind === 'bitbucket') return `${repo.base}/branch/${b}`
  return repo.kind === 'github' ? `${repo.base}/tree/${b}` : `${repo.base}/-/tree/${b}`
}

/** The host's prefilled "new pull request" page for `head` into `base`; needs no CLI login. */
export function pullRequestUrl(remote: string, base: string, head: string): string | null {
  const repo = webRepo(remote)
  if (!repo) return null
  const [b, h] = [encodeURIComponent(base), encodeURIComponent(head)]
  // GitHub reads a branch from the path, where a plain `/` (as in `feat/x`) is the form it expects.
  if (repo.kind === 'github') return `${repo.base}/compare/${b.replace(/%2F/g, '/')}...${h.replace(/%2F/g, '/')}?expand=1`
  if (repo.kind === 'bitbucket') return `${repo.base}/pull-requests/new?source=${h}&dest=${b}`
  return `${repo.base}/-/merge_requests/new?merge_request%5Bsource_branch%5D=${h}&merge_request%5Btarget_branch%5D=${b}`
}
