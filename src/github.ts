// Pull request helpers for the GitHub Pull Requests features. Pure functions over what `gh` and git
// print; the worker runs the commands. GitHub only, as the extension this follows is.
import type { ScmPr, ScmPrDetail, ScmPrEvent, ScmPrTimeline } from 'orca'

/** `owner/repo` for a github.com remote of any common shape (https with or without credentials, ssh), else null. */
export function githubRepo(remote: string): string | null {
  const url = remote.trim()
  const scp = /^[\w.-]+@github\.com:(?!\/)(.+)$/.exec(url)
  const parsed = /^(?:https?|ssh|git):\/\/(?:[^@/]+@)?github\.com(?::\d+)?\/(.+)$/.exec(url)
  const path = (scp ?? parsed)?.[1]
  if (!path) return null
  const repo = path.replace(/\.git$/, '').replace(/\/$/, '')
  return /^[\w.-]+\/[\w.-]+$/.test(repo) ? repo : null
}

type CheckItem = { conclusion?: string | null; status?: string | null; state?: string | null }

/**
 * One word for a PR's checks. `gh` returns a rollup of check runs (status + conclusion) and commit
 * statuses (state); any failure wins, then anything still running, else success. No checks is "none".
 */
export function checksState(rollup: CheckItem[] | null | undefined): ScmPr['checks'] {
  if (!rollup || rollup.length === 0) return 'none'
  const failed = /^(FAILURE|CANCELLED|TIMED_OUT|ACTION_REQUIRED|STARTUP_FAILURE|ERROR)$/
  const running = /^(PENDING|EXPECTED|QUEUED|IN_PROGRESS|WAITING|REQUESTED)$/
  let pending = false
  for (const c of rollup) {
    const outcome = (c.conclusion || c.state || '').toUpperCase()
    if (failed.test(outcome)) return 'failure'
    if (running.test(outcome) || (c.status && c.status.toUpperCase() !== 'COMPLETED' && !outcome)) pending = true
  }
  return pending ? 'pending' : 'success'
}

type RawPr = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any -- gh's JSON, read defensively

export function mapPr(raw: RawPr): ScmPr {
  return {
    number: Number(raw.number),
    title: String(raw.title ?? ''),
    url: String(raw.url ?? ''),
    state: raw.state === 'MERGED' ? 'MERGED' : raw.state === 'CLOSED' ? 'CLOSED' : 'OPEN',
    draft: !!raw.isDraft,
    // A deleted account comes back as null; GitHub itself shows "ghost".
    author: String(raw.author?.login ?? 'ghost'),
    head: String(raw.headRefName ?? ''),
    base: String(raw.baseRefName ?? ''),
    updatedAt: String(raw.updatedAt ?? ''),
    checks: checksState(raw.statusCheckRollup),
    review: raw.reviewDecision === 'APPROVED' || raw.reviewDecision === 'CHANGES_REQUESTED' || raw.reviewDecision === 'REVIEW_REQUIRED' ? raw.reviewDecision : null
  }
}

const CHANGE: Record<string, ScmPrDetail['files'][number]['status']> = { ADDED: 'A', DELETED: 'D', RENAMED: 'R', COPIED: 'C' }

export function mapPrDetail(raw: RawPr): ScmPrDetail {
  const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : [])
  return {
    pr: mapPr(raw),
    body: String(raw.body ?? ''),
    createdAt: String(raw.createdAt ?? ''),
    mergeable: raw.mergeable === 'MERGEABLE' ? 'yes' : raw.mergeable === 'CONFLICTING' ? 'conflicts' : 'unknown',
    mergeState: String(raw.mergeStateStatus ?? 'UNKNOWN').toUpperCase(),
    autoMerge: !!raw.autoMergeRequest,
    additions: Number(raw.additions) || 0,
    deletions: Number(raw.deletions) || 0,
    files: list<RawPr>(raw.files).map((f) => ({
      path: String(f.path), additions: Number(f.additions) || 0, deletions: Number(f.deletions) || 0,
      status: CHANGE[String(f.changeType ?? '').toUpperCase()] ?? 'M'
    })),
    commits: list<RawPr>(raw.commits).map((c) => ({
      oid: String(c.oid ?? ''), short: String(c.oid ?? '').slice(0, 7), subject: String(c.messageHeadline ?? ''),
      author: String(c.authors?.[0]?.login ?? c.authors?.[0]?.name ?? ''), date: String(c.committedDate ?? '')
    })),
    reviews: list<RawPr>(raw.reviews).map((r) => ({
      author: String(r.author?.login ?? 'ghost'), state: String(r.state ?? ''), body: String(r.body ?? ''), at: String(r.submittedAt ?? '')
    })),
    comments: list<RawPr>(raw.comments).map((c) => ({ author: String(c.author?.login ?? 'ghost'), body: String(c.body ?? ''), at: String(c.createdAt ?? '') })),
    checks: list<RawPr>(raw.statusCheckRollup).map((c) => ({
      name: String(c.name ?? c.context ?? 'check'),
      state: String((c.conclusion || c.state || c.status || '')).toLowerCase(),
      url: String(c.detailsUrl ?? c.targetUrl ?? '')
    })),
    labels: list<RawPr>(raw.labels).map((l) => String(l.name)),
    reviewers: list<RawPr>(raw.reviewRequests).map((r) => String(r.login ?? r.name ?? r.slug ?? ''))
  }
}

/** A unified diff of a whole PR, split by file (keyed by the new path), so one file's diff can be shown alone. */
export function splitDiffByFile(diff: string): Record<string, string> {
  const files: Record<string, string> = {}
  const parts = diff.split(/^(?=diff --git )/m)
  for (const part of parts) {
    const m = /^diff --git a\/.+? b\/(.+)\n/.exec(part)
    if (m) files[m[1]] = part
  }
  return files
}

/** GitHub's own default: a lone commit's subject, otherwise the branch name read as words. */
export function defaultTitle(branch: string, commits: { subject: string }[]): string {
  if (commits.length === 1) return commits[0].subject
  const words = branch.replace(/[-_]+/g, ' ').trim()
  return words ? words[0].toUpperCase() + words.slice(1) : branch
}

/** The repo's template if it has one, else a lone commit's body, else a bulleted list of the commits. */
export function defaultBody(commits: { subject: string; body: string }[], template: string | null): string {
  if (template && template.trim()) return template
  if (commits.length === 1) return commits[0].body.trim()
  return commits.slice(0, 20).map((c) => `- ${c.subject}`).join('\n')
}

/** The conversation, merge rules and people of one PR, in a single GraphQL round trip. `gh pr view` has none of the events. */
export const TIMELINE_QUERY = `query($owner:String!,$name:String!,$number:Int!){
  viewer{login}
  repository(owner:$owner,name:$name){
    viewerPermission mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed deleteBranchOnMerge
    pullRequest(number:$number){
      state isDraft isCrossRepository createdAt author{login}
      assignees(first:20){nodes{login}}
      milestone{title}
      reactionGroups{content reactors{totalCount}}
      timelineItems(first:100,itemTypes:[ISSUE_COMMENT,PULL_REQUEST_COMMIT,PULL_REQUEST_REVIEW,READY_FOR_REVIEW_EVENT,CONVERT_TO_DRAFT_EVENT,MERGED_EVENT,CLOSED_EVENT,REOPENED_EVENT,LABELED_EVENT,UNLABELED_EVENT,ASSIGNED_EVENT,UNASSIGNED_EVENT,REVIEW_REQUESTED_EVENT,HEAD_REF_FORCE_PUSHED_EVENT,HEAD_REF_DELETED_EVENT,RENAMED_TITLE_EVENT]){
        pageInfo{hasNextPage}
        nodes{
          __typename
          ... on IssueComment{author{login} body createdAt reactionGroups{content reactors{totalCount}}}
          ... on PullRequestCommit{commit{oid messageHeadline committedDate authors(first:1){nodes{user{login} name}}}}
          ... on PullRequestReview{author{login} state body submittedAt reactionGroups{content reactors{totalCount}} comments(first:30){nodes{path body line}}}
          ... on ReadyForReviewEvent{actor{login} createdAt}
          ... on ConvertToDraftEvent{actor{login} createdAt}
          ... on MergedEvent{actor{login} createdAt mergeRefName commit{oid}}
          ... on ClosedEvent{actor{login} createdAt}
          ... on ReopenedEvent{actor{login} createdAt}
          ... on LabeledEvent{actor{login} createdAt label{name}}
          ... on UnlabeledEvent{actor{login} createdAt label{name}}
          ... on AssignedEvent{actor{login} createdAt assignee{... on User{login}}}
          ... on UnassignedEvent{actor{login} createdAt assignee{... on User{login}}}
          ... on ReviewRequestedEvent{actor{login} createdAt requestedReviewer{... on User{login} ... on Team{name}}}
          ... on HeadRefForcePushedEvent{actor{login} createdAt}
          ... on HeadRefDeletedEvent{actor{login} createdAt headRefName}
          ... on RenamedTitleEvent{actor{login} createdAt previousTitle currentTitle}
        }
      }
    }
  }
}`

const reactionList = (groups: unknown): { content: string; count: number }[] =>
  (Array.isArray(groups) ? (groups as RawPr[]) : [])
    .map((g) => ({ content: String(g.content), count: Number(g.reactors?.totalCount) || 0 }))
    .filter((g) => g.count > 0)

/** Normalizes GraphQL's `data` into what the viewer draws; unknown event types are dropped rather than guessed at. */
export function mapTimeline(data: RawPr): ScmPrTimeline {
  const repo = data?.repository ?? {}
  const pr = repo.pullRequest ?? {}
  const viewer = String(data?.viewer?.login ?? '')
  const permission = String(repo.viewerPermission ?? '')
  const login = (o: RawPr | null | undefined) => String(o?.login ?? 'ghost')
  const events: ScmPrEvent[] = []
  let headDeleted = false
  const nodes = (pr.timelineItems?.nodes ?? []) as RawPr[]
  for (const n of nodes) {
    const actor = login(n.actor)
    const at = String(n.createdAt ?? '')
    const say = (text: string) => events.push({ kind: 'event', author: actor, at, text })
    switch (n.__typename) {
      case 'IssueComment':
        events.push({ kind: 'comment', author: login(n.author), at, body: String(n.body ?? ''), reactions: reactionList(n.reactionGroups) })
        break
      case 'PullRequestReview': {
        if (n.state === 'PENDING') break
        const comments = ((n.comments?.nodes ?? []) as RawPr[]).map((c) => ({ path: String(c.path ?? ''), body: String(c.body ?? ''), line: typeof c.line === 'number' ? c.line : null }))
        const body = String(n.body ?? '')
        // A bare "commented" review is just the wrapper of inline comments, which are listed under it.
        if (!body.trim() && !comments.length && n.state === 'COMMENTED') break
        events.push({ kind: 'review', author: login(n.author), at: String(n.submittedAt ?? ''), state: String(n.state ?? ''), body, comments, reactions: reactionList(n.reactionGroups) })
        break
      }
      case 'PullRequestCommit': {
        const c = (n.commit ?? {}) as RawPr
        const a = c.authors?.nodes?.[0]
        events.push({ kind: 'commit', author: String(a?.user?.login ?? a?.name ?? ''), at: String(c.committedDate ?? ''), oid: String(c.oid ?? ''), short: String(c.oid ?? '').slice(0, 7), subject: String(c.messageHeadline ?? '') })
        break
      }
      case 'ReadyForReviewEvent': say('marked this pull request as ready for review'); break
      case 'ConvertToDraftEvent': say('marked this pull request as draft'); break
      case 'MergedEvent': say(`merged commit ${String(n.commit?.oid ?? '').slice(0, 7)} into ${String(n.mergeRefName ?? '')}`.replace('commit  into', 'into')); break
      case 'ClosedEvent': say('closed this pull request'); break
      case 'ReopenedEvent': say('reopened this pull request'); break
      case 'LabeledEvent': say(`added the ${String(n.label?.name ?? '')} label`); break
      case 'UnlabeledEvent': say(`removed the ${String(n.label?.name ?? '')} label`); break
      case 'AssignedEvent': say(`assigned ${String(n.assignee?.login ?? 'someone')}`); break
      case 'UnassignedEvent': say(`unassigned ${String(n.assignee?.login ?? 'someone')}`); break
      case 'ReviewRequestedEvent': say(`requested a review from ${String(n.requestedReviewer?.login ?? n.requestedReviewer?.name ?? 'someone')}`); break
      case 'HeadRefForcePushedEvent': say('force-pushed the head branch'); break
      case 'HeadRefDeletedEvent': headDeleted = true; say(`deleted the ${String(n.headRefName ?? '')} branch`); break
      case 'RenamedTitleEvent': say(`changed the title from "${String(n.previousTitle ?? '')}" to "${String(n.currentTitle ?? '')}"`); break
    }
  }
  const methods: ScmPrTimeline['methods'] = []
  if (repo.mergeCommitAllowed !== false) methods.push('merge')
  if (repo.squashMergeAllowed !== false) methods.push('squash')
  if (repo.rebaseMergeAllowed !== false) methods.push('rebase')
  return {
    viewer, permission,
    canWrite: /^(WRITE|MAINTAIN|ADMIN)$/.test(permission),
    methods, deleteBranchOnMerge: !!repo.deleteBranchOnMerge,
    author: login(pr.author), createdAt: String(pr.createdAt ?? ''),
    assignees: ((pr.assignees?.nodes ?? []) as RawPr[]).map((a) => String(a.login)),
    milestone: pr.milestone?.title ? String(pr.milestone.title) : null,
    reactions: reactionList(pr.reactionGroups), events, truncated: !!pr.timelineItems?.pageInfo?.hasNextPage,
    headGone: headDeleted || !!pr.isCrossRepository
  }
}

export type GhProblemKind = 'no_access' | 'not_signed_in' | 'no_gh' | 'sso' | 'rate_limit' | 'offline' | 'other'
export interface GhProblem {
  kind: GhProblemKind
  title: string
  detail: string
  /** A command the person can run to fix it, when there is one. */
  command?: string
}

/**
 * Turns what `gh` printed into something a person can act on. The commonest case is a repository the signed-in
 * account cannot see: GitHub answers "Could not resolve to a Repository" (or 404) for private repos it will not confirm exist.
 */
export function classifyGhError(message: string, repo: string, account: string | null = null): GhProblem {
  const text = message.replace(/^gh failed:\s*/i, '')
  const who = account ? `You are signed in to gh as ${account}.` : ''
  if (/GitHub CLI \(gh\) not found/i.test(text)) {
    return { kind: 'no_gh', title: 'GitHub CLI is not installed', detail: 'Install gh from cli.github.com, then sign in to see pull requests.', command: 'gh auth login' }
  }
  if (/not signed in|auth login|not logged|HTTP 401|bad credentials|GH_TOKEN/i.test(text)) {
    return { kind: 'not_signed_in', title: 'Not signed in to GitHub', detail: 'Sign in with the GitHub CLI to see pull requests for this repository.', command: 'gh auth login' }
  }
  if (/saml|single sign-on|sso/i.test(text)) {
    return { kind: 'sso', title: `${repo} needs SSO authorization`, detail: `Its organization requires SAML SSO. Authorize your gh token for it on GitHub, then retry. ${who}`.trim() }
  }
  if (/could not resolve to a repository|HTTP 404|not found/i.test(text)) {
    return {
      kind: 'no_access',
      title: `Can't open ${repo}`,
      detail: `${account ? `The account you are signed in as (${account}) can't see it` : "The signed-in GitHub account can't see it"}. Switch to an account with access, or check that the repository still exists and was not renamed.`,
      command: 'gh auth switch'
    }
  }
  if (/rate limit|HTTP 403|abuse/i.test(text)) {
    return { kind: 'rate_limit', title: 'GitHub is limiting requests', detail: 'Wait a few minutes and retry.' }
  }
  if (/error connecting|dial tcp|no such host|enotfound|timed? ?out|network|ECONN/i.test(text)) {
    return { kind: 'offline', title: "Can't reach GitHub", detail: 'Check your connection, then retry.' }
  }
  return { kind: 'other', title: "Couldn't load pull requests", detail: text.slice(0, 200) }
}
