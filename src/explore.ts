// Pure parsers for the Explorer section: branches, remotes, tags and contributors. No I/O here.
import type { ScmBranchInfo, ScmContributor, ScmRemoteInfo, ScmTagInfo } from 'orca'

const F = '\x1f'

/** Pass to `git for-each-ref --format=`; `parseBranches` reads exactly this. */
export const BRANCH_FORMAT = ['%(HEAD)', '%(refname:short)', '%(upstream:short)', '%(upstream:track,nobracket)', '%(committerdate:relative)', '%(subject)', '%(objectname:short)'].join('%1f')
export const REMOTE_BRANCH_FORMAT = ['%(refname)', '%(committerdate:relative)', '%(subject)', '%(objectname:short)'].join('%1f')
export const TAG_FORMAT = ['%(refname:short)', '%(objectname)', '%(*objectname)', '%(creatordate:relative)', '%(contents:subject)'].join('%1f')

const lines = (raw: string) => raw.split('\n').filter(Boolean)

export function parseBranches(raw: string): ScmBranchInfo[] {
  return lines(raw).map((line) => {
    const [head, name, upstream, track, date, subject, short] = line.split(F)
    // `track` reads "ahead 2, behind 1", "ahead 3", "behind 1", or "gone" when the upstream was deleted.
    return {
      name, short, date, subject,
      current: head === '*',
      upstream: upstream || null,
      ahead: Number(/ahead (\d+)/.exec(track)?.[1] ?? 0),
      behind: Number(/behind (\d+)/.exec(track)?.[1] ?? 0),
      gone: track === 'gone'
    }
  })
}

/**
 * A remote URL as it is safe to show. People do put tokens in them (`https://user:ghp_…@github.com/…`), and
 * the panel displays remote URLs in rows and tooltips, so userinfo is dropped from http(s) URLs. An ssh
 * `git@host` carries no secret and is left as it is.
 */
export function stripCredentials(url: string): string {
  return url.replace(/^(https?:\/\/)[^@/\s]+@/i, '$1')
}

/** Joins `git remote -v` with the remote-tracking branches under each remote. */
export function parseRemotes(verbose: string, refs: string): ScmRemoteInfo[] {
  const remotes = new Map<string, ScmRemoteInfo>()
  for (const line of lines(verbose)) {
    const m = /^(\S+)\t(.+) \((fetch|push)\)$/.exec(line)
    if (!m) continue
    const remote = remotes.get(m[1]) ?? { name: m[1], fetchUrl: '', pushUrl: '', branches: [] }
    if (m[3] === 'fetch') remote.fetchUrl = stripCredentials(m[2])
    else remote.pushUrl = stripCredentials(m[2])
    remotes.set(m[1], remote)
  }
  for (const line of lines(refs)) {
    const [ref, date, subject, short] = line.split(F)
    if (ref.endsWith('/HEAD')) continue
    const full = ref.replace(/^refs\/remotes\//, '')
    const slash = full.indexOf('/')
    if (slash <= 0) continue
    const remote = remotes.get(full.slice(0, slash))
    // A branch of a remote that is no longer configured has no row to hang on.
    if (remote) remote.branches.push({ name: full, branch: full.slice(slash + 1), date, subject, short })
  }
  return [...remotes.values()]
}

export function parseTags(raw: string): ScmTagInfo[] {
  return lines(raw).map((line) => {
    const [name, object, target, date, subject] = line.split(F)
    // An annotated tag points at a tag object; `%(*objectname)` is the commit underneath it.
    return { name, commit: target || object, annotated: !!target, date, subject }
  })
}

/**
 * Contributors from `git log --format=%aN%x1f%aE%x1f%at`: one row per email, with how many commits, when
 * the latest one was, and whether it is the person running this (GitLens calls that row "You").
 */
export const CONTRIBUTOR_FORMAT = ['%aN', '%aE', '%at'].join('%x1f')

export function aggregateContributors(raw: string, myEmail: string): ScmContributor[] {
  const me = myEmail.trim().toLowerCase()
  const byEmail = new Map<string, ScmContributor>()
  for (const line of lines(raw)) {
    const [name, email, at] = line.split(F)
    const key = (email ?? '').toLowerCase() || name
    const time = Number(at) || 0
    const found = byEmail.get(key)
    if (!found) {
      byEmail.set(key, { name, email: email ?? '', commits: 1, lastAt: time, you: !!me && key === me })
    } else {
      found.commits++
      // The log is newest first, so the first line seen for a person already carries their latest name and time.
      if (time > found.lastAt) found.lastAt = time
    }
  }
  return [...byEmail.values()].sort((a, b) => b.commits - a.commits || b.lastAt - a.lastAt)
}
