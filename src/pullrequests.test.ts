// Pull requests: the pure helpers, then the worker against a fake `gh` (which records each call) and a real
// git repo whose "GitHub" remote is a local bare repository, so a real push can happen.
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { checksState, classifyGhError, defaultBody, defaultTitle, githubRepo, mapPr, mapPrDetail, mapTimeline, splitDiffByFile } from './github'
import * as main from './worker'

const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

test('finds the GitHub repo in any remote shape, and refuses other hosts', () => {
  assert.equal(githubRepo('git@github.com:acme/app.git'), 'acme/app')
  assert.equal(githubRepo('https://github.com/acme/app'), 'acme/app')
  assert.equal(githubRepo('https://user:ghp_SECRET@github.com/acme/app.git'), 'acme/app', 'credentials in the URL are ignored, never kept')
  assert.equal(githubRepo('ssh://git@github.com/acme/app.git'), 'acme/app')
  assert.equal(githubRepo('git@gitlab.com:acme/app.git'), null)
  assert.equal(githubRepo('https://github.com/acme'), null)
  assert.equal(githubRepo('/some/local/path'), null)
})

test('rolls checks up to one word: a failure wins, then anything running', () => {
  assert.equal(checksState(null), 'none')
  assert.equal(checksState([]), 'none')
  assert.equal(checksState([{ status: 'COMPLETED', conclusion: 'SUCCESS' }, { state: 'SUCCESS' }]), 'success')
  assert.equal(checksState([{ status: 'COMPLETED', conclusion: 'SUCCESS' }, { status: 'IN_PROGRESS', conclusion: '' }]), 'pending')
  assert.equal(checksState([{ status: 'IN_PROGRESS', conclusion: '' }, { status: 'COMPLETED', conclusion: 'FAILURE' }]), 'failure')
  assert.equal(checksState([{ state: 'PENDING' }]), 'pending')
  assert.equal(checksState([{ status: 'COMPLETED', conclusion: 'SKIPPED' }]), 'success')
})

test('maps gh\'s JSON, including a deleted author and a detail view', () => {
  const pr = mapPr({ number: 7, title: 'Fix', url: 'u', state: 'OPEN', isDraft: true, author: null, headRefName: 'h', baseRefName: 'b', updatedAt: '2026-01-02T00:00:00Z', reviewDecision: 'APPROVED', statusCheckRollup: [] })
  assert.deepEqual([pr.number, pr.draft, pr.author, pr.review, pr.checks, pr.state], [7, true, 'ghost', 'APPROVED', 'none', 'OPEN'])
  assert.equal(mapPr({ number: 1, reviewDecision: '' }).review, null)
  const detail = mapPrDetail({
    number: 7, title: 'T', state: 'MERGED', author: { login: 'ada' }, body: 'text', mergeable: 'CONFLICTING', additions: 5, deletions: 2,
    files: [{ path: 'a.ts', additions: 3, deletions: 1, changeType: 'RENAMED' }, { path: 'b.ts', additions: 2, deletions: 1 }],
    commits: [{ oid: 'abcdef1234', messageHeadline: 'do it', authors: [{ login: 'ada' }], committedDate: 'd' }],
    reviews: [{ author: { login: 'bob' }, state: 'APPROVED', body: 'lgtm', submittedAt: 't' }], comments: [{ author: null, body: 'hi', createdAt: 't' }],
    statusCheckRollup: [{ name: 'build', conclusion: 'SUCCESS', detailsUrl: 'x' }], labels: [{ name: 'bug' }], reviewRequests: [{ login: 'cy' }]
  })
  assert.deepEqual([detail.pr.state, detail.mergeable, detail.files.map((f) => f.status).join(''), detail.commits[0].short, detail.reviews[0].author, detail.comments[0].author], ['MERGED', 'conflicts', 'RM', 'abcdef1', 'bob', 'ghost'])
  assert.deepEqual([detail.checks[0].name, detail.checks[0].state, detail.labels, detail.reviewers], ['build', 'success', ['bug'], ['cy']])
})

test('splits a whole pull request diff per file, and picks GitHub\'s default title and description', () => {
  const diff = 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-x\n+y\ndiff --git a/old.ts b/new name.ts\nrename from old.ts\n'
  const files = splitDiffByFile(diff)
  assert.deepEqual(Object.keys(files), ['src/a.ts', 'new name.ts'])
  assert.ok(files['src/a.ts'].includes('+y') && !files['src/a.ts'].includes('rename from'))
  assert.equal(defaultTitle('feat/add-login_page', [{ subject: 'one' }, { subject: 'two' }]), 'Feat/add login page')
  assert.equal(defaultTitle('feat/x', [{ subject: 'Add the thing' }]), 'Add the thing')
  assert.equal(defaultBody([{ subject: 'one', body: 'why' }], null), 'why')
  assert.equal(defaultBody([{ subject: 'one', body: '' }, { subject: 'two', body: '' }], null), '- one\n- two')
  assert.equal(defaultBody([{ subject: 'one', body: 'why' }], '## Template'), '## Template')
})

/** A fake `gh`: each call is appended to `<gh>.log`; replies come from `<gh>.out.<name>` files the test writes. */
function fakeGh(dir: string) {
  const file = join(dir, 'gh')
  writeFileSync(file, `#!/bin/sh
printf '%s\\n' "$*" >> "$0.log"
for a in "$@"; do case "$a" in --head=*) HEAD=1;; --author) MINE=1;; --search) REVIEW=1;; closed) CLOSED=1;; merged) MERGED=1;; esac; done
if [ -f "$0.fail" ] && [ "$1 $2" != "api user" ]; then cat "$0.fail" >&2; exit 1; fi
case "$1 $2" in
  "pr list") if [ -n "$CLOSED" ]; then cat "$0.out.closed"; elif [ -n "$MERGED" ]; then cat "$0.out.merged"; elif [ -n "$HEAD" ]; then cat "$0.out.list-head" 2>/dev/null || echo '[]'; elif [ -n "$MINE" ]; then cat "$0.out.mine"; elif [ -n "$REVIEW" ]; then cat "$0.out.review"; else cat "$0.out.all"; fi ;;
  "pr create") cat > "$0.create.stdin"; cat "$0.out.create" ;;
  "pr view") case "$*" in *isCrossRepository*|*id,state*) cat "$0.out.viewmeta" ;; *) cat "$0.out.view" ;; esac ;;
  "pr diff") cat "$0.out.diff" ;;
  "pr checkout") git switch -q -c "pr-$3" ;;
  "api graphql") case "$*" in *revertPullRequest*) cat "$0.out.revert" ;; *) cat "$0.out.graphql" ;; esac ;;
  "pr comment"|"pr review"|"pr edit") cat > "$0.stdin.$2" ;;
  "pr merge"|"pr close"|"pr reopen"|"pr ready"|"pr update-branch") ;;
  "api -X") ;;
  "label list") cat "$0.out.labels" ;;
  "api user") cat "$0.out.user" 2>/dev/null || { echo "gh: HTTP 401" >&2; exit 1; } ;;
  "api repos/acme/app/assignees?per_page=100") echo '["ada","bob"]' ;;
  "api repos/acme/app/milestones?state=open&per_page=50") echo '["v2"]' ;;
  *) echo "unexpected: $*" >&2; exit 2 ;;
esac
`)
  chmodSync(file, 0o755)
  const out = (name: string, content: string) => writeFileSync(`${file}.out.${name}`, content)
  const calls = () => (existsSync(`${file}.log`) ? readFileSync(`${file}.log`, 'utf8').trim().split('\n') : [])
  return { file, out, calls }
}

const KEYS = ['ORCA_SCM_GH_PATH', 'ORCA_SCM_OPEN_COMMAND'] as const

async function scenario(run: (ctx: {
  root: string; dir: string; remote: string; gh: ReturnType<typeof fakeGh>; commit: (f: string, t: string, m: string) => void;
  worker: Awaited<ReturnType<typeof mountWorker>>; host: ReturnType<typeof mockHost>
}) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'scm-pr-'))
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]))
  try {
    const remote = join(root, 'remote.git')
    const dir = join(root, 'repo')
    sh(root, 'init', '-q', '--bare', '-b', 'main', remote)
    sh(root, 'clone', '-q', remote, dir)
    for (const [k, v] of [['user.email', 't@x.io'], ['user.name', 'T']]) sh(dir, 'config', k, v)
    const commit = (f: string, t: string, m: string) => { writeFileSync(join(dir, f), t); sh(dir, 'add', f); sh(dir, 'commit', '-q', '-m', m) }
    commit('a.txt', 'one\n', 'base')
    sh(dir, 'push', '-q', '-u', 'origin', 'main')
    sh(dir, 'remote', 'set-head', 'origin', 'main')
    // The remote reads as GitHub, but a push really goes to the local bare repo.
    sh(dir, 'remote', 'set-url', 'origin', 'git@github.com:acme/app.git')
    sh(dir, 'config', `url.${remote}.insteadOf`, 'git@github.com:acme/app.git')
    const gh = fakeGh(root)
    process.env.ORCA_SCM_GH_PATH = gh.file
    const host = mockHost({ results: { 'workspace.list': { workspaces: [{ id: 'w1', kind: 'worktree', name: 'x', path: dir, branch: 'main', hostId: null }], truncated: false }, 'editor.open': { opened: true } } })
    const worker = await mountWorker(main, { host })
    await run({ root, dir, remote, gh, commit, worker, host })
    await worker.deactivate()
  } finally {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
    rmSync(root, { recursive: true, force: true })
  }
}

const RAW = (n: number, extra: Record<string, unknown> = {}) => ({
  number: n, title: `PR ${n}`, url: `https://github.com/acme/app/pull/${n}`, state: 'OPEN', isDraft: false, author: { login: 'ada' },
  headRefName: 'topic', baseRefName: 'main', updatedAt: `2026-01-0${n}T00:00:00Z`, reviewDecision: '', statusCheckRollup: [], ...extra
})

test('says whether the branch has a pull request, can get one, or the repo cannot have them', async () => {
  await scenario(async ({ dir, gh, worker }) => {
    const w = { workspaceId: 'w1' }
    // On the default branch: supported, but nothing to create a PR from.
    gh.out('list-head', '[]')
    assert.deepEqual(await worker.request('scm.prCurrent', w), { supported: true, repo: 'acme/app', head: 'main', pr: null, canCreate: false })
    sh(dir, 'switch', '-q', '-c', 'topic')
    assert.deepEqual(await worker.request('scm.prCurrent', w), { supported: true, repo: 'acme/app', head: 'topic', pr: null, canCreate: true })
    assert.ok(gh.calls().some((c) => c.includes('--head=topic') && c.includes('--repo acme/app')))

    gh.out('list-head', JSON.stringify([RAW(5, { isDraft: true, statusCheckRollup: [{ status: 'COMPLETED', conclusion: 'FAILURE' }] })]))
    const withPr = await worker.request('scm.prCurrent', w)
    assert.deepEqual([withPr.pr?.number, withPr.pr?.draft, withPr.pr?.checks, withPr.canCreate], [5, true, 'failure', false])

    // Signed out of gh: not an error to show as a failed action, just "unsupported, because".
    writeFileSync(gh.file, '#!/bin/sh\necho "To get started with GitHub CLI, please run:  gh auth login" >&2\nexit 4\n')
    const out = await worker.request('scm.prCurrent', w)
    assert.deepEqual([out.supported, out.canCreate], [false, false])
    assert.match(out.reason ?? '', /not signed in/i)

    sh(dir, 'remote', 'set-url', 'origin', 'git@gitlab.com:acme/app.git')
    assert.deepEqual(await worker.request('scm.prCurrent', w), { supported: false, reason: 'Pull requests need a GitHub remote.', pr: null, canCreate: false })
  })
})

test('lists open pull requests by filter, newest activity first', async () => {
  await scenario(async ({ gh, worker }) => {
    const w = { workspaceId: 'w1' }
    gh.out('mine', JSON.stringify([RAW(1), RAW(3, { statusCheckRollup: [{ state: 'SUCCESS' }], reviewDecision: 'APPROVED' }), RAW(2)]))
    gh.out('review', JSON.stringify([RAW(4)]))
    gh.out('all', JSON.stringify([RAW(9)]))

    const mine = await worker.request('scm.prList', { ...w, filter: 'mine' })
    assert.deepEqual(mine.prs.map((p) => p.number), [3, 2, 1], 'sorted by last update')
    assert.deepEqual([mine.repo, mine.prs[0].checks, mine.prs[0].review], ['acme/app', 'success', 'APPROVED'])
    assert.ok(gh.calls().at(-1)?.includes('--author @me'))
    assert.equal((await worker.request('scm.prList', { ...w, filter: 'review' })).prs[0].number, 4)
    assert.ok(gh.calls().at(-1)?.includes('--search review-requested:@me'))
    await worker.request('scm.prList', { ...w, filter: 'all' })
    assert.ok(!gh.calls().at(-1)?.includes('--author') && !gh.calls().at(-1)?.includes('--search'))
    await assert.rejects(worker.request('scm.prList', { ...w, filter: 'bogus' as 'all' }), /Unknown filter/)
  })
})

test('pages the pull request list: one extra is fetched to know there is more, and Closed holds closed and merged', async () => {
  await scenario(async ({ gh, worker }) => {
    const w = { workspaceId: 'w1' }
    const many = Array.from({ length: 12 }, (_, i) => RAW(i + 1, { updatedAt: `2026-01-${String(i + 1).padStart(2, '0')}T00:00:00Z` }))
    gh.out('all', JSON.stringify(many))
    const first = await worker.request('scm.prList', { ...w, filter: 'all', limit: 10 })
    assert.equal(first.prs.length, 10)
    assert.equal(first.hasMore, true)
    assert.ok(gh.calls().at(-1)!.includes('--limit 11'), 'asks for one more than it shows')
    assert.deepEqual(first.prs.map((p) => p.number).slice(0, 2), [12, 11], 'newest activity first')
    const all = await worker.request('scm.prList', { ...w, filter: 'all', limit: 30 })
    assert.deepEqual([all.prs.length, all.hasMore], [12, false], 'nothing more once everything fits')
    assert.equal((await worker.request('scm.prList', { ...w, filter: 'all' })).prs.length, 10, 'the first page is 10')
    assert.equal((await worker.request('scm.prList', { ...w, filter: 'all', limit: 100000 })).prs.length, 12)
    assert.ok(gh.calls().at(-1)!.includes('--limit 201'), 'the page size is capped')

    gh.out('closed', JSON.stringify([RAW(20, { state: 'CLOSED', updatedAt: '2026-02-01T00:00:00Z' }), RAW(21, { state: 'MERGED', updatedAt: '2026-03-01T00:00:00Z' }), RAW(22, { state: 'MERGED', updatedAt: '2026-01-01T00:00:00Z' })]))
    const closed = await worker.request('scm.prList', { ...w, filter: 'closed', limit: 10 })
    assert.deepEqual(closed.prs.map((p) => [p.number, p.state]), [[21, 'MERGED'], [20, 'CLOSED'], [22, 'MERGED']], 'closed and merged together, newest first, each once')
    assert.equal(closed.hasMore, false)
    assert.equal(gh.calls().filter((c) => c.includes('--state closed')).length, 1, 'one query: gh\'s "closed" already includes merged')
    assert.equal((await worker.request('scm.prList', { ...w, filter: 'closed', limit: 2 })).hasMore, true)
  })
})

test('works out GitHub\'s defaults for the create form: title, description, bases, whether it must push', async () => {
  await scenario(async ({ dir, gh, commit, worker }) => {
    const w = { workspaceId: 'w1' }
    sh(dir, 'switch', '-q', '-c', 'feat/add-login')
    sh(dir, 'push', '-q', '-u', 'origin', 'HEAD:other-branch')   // a second branch on the "remote"
    sh(dir, 'fetch', '-q')
    writeFileSync(join(dir, 'b.txt'), 'b\n'); sh(dir, 'add', 'b.txt'); sh(dir, 'commit', '-q', '-m', 'Add the login form\n\nBecause users need to sign in.')
    gh.out('list-head', '[]')

    let d = await worker.request('scm.prDefaults', w)
    assert.deepEqual([d.head, d.base, d.title, d.body, d.willPush, d.existing], ['feat/add-login', 'main', 'Add the login form', 'Because users need to sign in.', true, null])
    assert.equal(d.bases[0], 'main', 'the default branch comes first')
    assert.ok(d.bases.includes('other-branch') && !d.bases.includes('feat/add-login') && !d.bases.includes('HEAD'))

    // Two commits: the branch name becomes the title and the commits become the list.
    commit('c.txt', 'c\n', 'Second change')
    d = await worker.request('scm.prDefaults', w)
    assert.deepEqual([d.title, d.body], ['Feat/add login', '- Add the login form\n- Second change'])

    // A repo template wins for the description.
    mkdirSync(join(dir, '.github'))
    writeFileSync(join(dir, '.github', 'pull_request_template.md'), '## Summary\n\n## Testing\n')
    assert.equal((await worker.request('scm.prDefaults', w)).body, '## Summary\n\n## Testing\n')

    // Once pushed and level with its upstream, nothing needs pushing; an existing PR is reported.
    sh(dir, 'push', '-q', '-u', 'origin', 'HEAD')
    gh.out('list-head', JSON.stringify([RAW(8)]))
    d = await worker.request('scm.prDefaults', w)
    assert.deepEqual([d.willPush, d.existing?.number], [false, 8])
  })
})

test('creates the pull request: publishes the branch first, sends the text safely, refuses the unsafe', async () => {
  await scenario(async ({ dir, remote, gh, commit, worker }) => {
    const w = { workspaceId: 'w1' }
    sh(dir, 'switch', '-q', '-c', 'topic')
    commit('b.txt', 'b\n', 'work')
    gh.out('list-head', '[]')
    gh.out('create', 'Creating pull request for topic into main in acme/app\n\nhttps://github.com/acme/app/pull/42\n')

    const result = await worker.request('scm.prCreate', { ...w, title: '  Add\nthe thing  ', body: '## Body\n$(touch /tmp/pwned) `x` "q"', base: 'main', draft: true })
    assert.deepEqual(result, { number: 42, url: 'https://github.com/acme/app/pull/42' })
    assert.match(sh(remote, 'branch', '--list', 'topic'), /topic/, 'the branch was published to the remote first')

    const create = gh.calls().find((c) => c.startsWith('pr create'))!
    assert.ok(create.includes('--repo acme/app') && create.includes('--head=topic') && create.includes('--base=main'))
    assert.ok(create.includes('--title=Add the thing'), 'a newline in the title becomes a space')
    assert.ok(create.includes('--body-file -') && create.includes('--draft'))
    assert.ok(!create.includes('touch'), 'the description never appears on the command line')
    assert.equal(readFileSync(`${gh.file}.create.stdin`, 'utf8'), '## Body\n$(touch /tmp/pwned) `x` "q"', 'it travels on stdin, untouched')

    // Not a draft: no flag. And a second branch commit is pushed before the PR (upstream exists, ahead by one).
    gh.out('list-head', '[]')
    commit('d.txt', 'd\n', 'more')
    await worker.request('scm.prCreate', { ...w, title: 'T', body: '', base: 'main', draft: false })
    assert.ok(!gh.calls().filter((c) => c.startsWith('pr create')).at(-1)!.includes('--draft'))
    assert.equal(sh(remote, 'log', '-1', '--format=%s', 'topic').trim(), 'more', 'new commits are pushed before the PR is made')

    // Refusals, all before gh is asked to create anything.
    const before = gh.calls().filter((c) => c.startsWith('pr create')).length
    await assert.rejects(worker.request('scm.prCreate', { ...w, title: '   ', body: '', base: 'main', draft: false }), /Enter a title/)
    await assert.rejects(worker.request('scm.prCreate', { ...w, title: 'x'.repeat(257), body: '', base: 'main', draft: false }), /too long/)
    await assert.rejects(worker.request('scm.prCreate', { ...w, title: 'T', body: '', base: '--help', draft: false }), /Invalid branch/)
    await assert.rejects(worker.request('scm.prCreate', { ...w, title: 'T', body: '', base: 'topic', draft: false }), /both topic/)
    gh.out('list-head', JSON.stringify([RAW(9)]))
    await assert.rejects(worker.request('scm.prCreate', { ...w, title: 'T', body: '', base: 'main', draft: false }), /already exists.*#9/)
    assert.equal(gh.calls().filter((c) => c.startsWith('pr create')).length, before, 'none of those reached `gh pr create`')
  })
})

test('shows a pull request: detail, a per-file diff, an editor tab, checkout and the browser page', async () => {
  await scenario(async ({ dir, root, gh, worker, host }) => {
    const w = { workspaceId: 'w1' }
    gh.out('view', JSON.stringify({ ...RAW(7), body: 'Hello', mergeable: 'MERGEABLE', additions: 3, deletions: 1, files: [{ path: 'a.txt', additions: 3, deletions: 1 }], commits: [], reviews: [], comments: [], labels: [], reviewRequests: [] }))
    const detail = await worker.request('scm.prDetail', { ...w, number: 7 })
    assert.deepEqual([detail.pr.number, detail.body, detail.mergeable, detail.files[0].path], [7, 'Hello', 'yes', 'a.txt'])
    assert.ok(gh.calls().at(-1)?.startsWith('pr view 7 --repo acme/app --json '))

    gh.out('diff', 'diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-one\n+two\n')
    const diff = await worker.request('scm.prDiff', { ...w, number: 7 })
    assert.deepEqual(Object.keys(diff.files), ['a.txt'])
    assert.ok(gh.calls().at(-1)?.includes('--color=never'))

    // Only real numbers reach gh.
    for (const bad of [0, -1, 1.5, Number.NaN]) await assert.rejects(worker.request('scm.prDetail', { ...w, number: bad }), /Invalid pull request number/)
    await assert.rejects(worker.request('scm.prDetail', { ...w, number: '7; rm -rf ~' as unknown as number }), /Invalid pull request number/)

    await worker.request('scm.prOpen', { ...w, number: 7 })
    const [open] = host.callsOf('editor.open') as { path: string }[]
    assert.equal(open.path, join('.git', 'orca-git-atlas', 'PR #7.gitatlas'))
    assert.deepEqual(JSON.parse(readFileSync(join(dir, open.path), 'utf8')), { v: 1, workspaceId: 'w1', kind: 'pr', number: 7 })

    const status = await worker.request('scm.prCheckout', { ...w, number: 7 })
    assert.equal(status.branch, 'pr-7')
    assert.ok(gh.calls().at(-1) === 'pr checkout 7 --repo acme/app')

    const opener = join(root, 'opener')
    writeFileSync(opener, `#!/bin/sh\nprintf '%s' "$1" > "${opener}.url"\n`)
    chmodSync(opener, 0o755)
    process.env.ORCA_SCM_OPEN_COMMAND = opener
    assert.deepEqual(await worker.request('scm.prBrowser', { ...w, number: 7 }), { url: 'https://github.com/acme/app/pull/7' })
    for (let i = 0; i < 40 && !existsSync(`${opener}.url`); i++) await new Promise((r) => setTimeout(r, 25))
    assert.equal(readFileSync(`${opener}.url`, 'utf8'), 'https://github.com/acme/app/pull/7')
  })
})

const GRAPHQL = {
  data: {
    viewer: { login: 'zed' },
    repository: {
      viewerPermission: 'WRITE', mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: false, deleteBranchOnMerge: true,
      pullRequest: {
        state: 'OPEN', isDraft: false, createdAt: '2026-01-01T00:00:00Z', author: { login: 'ada' }, assignees: { nodes: [{ login: 'bob' }] }, milestone: { title: 'v2' },
        reactionGroups: [{ content: 'THUMBS_UP', reactors: { totalCount: 2 } }, { content: 'HEART', reactors: { totalCount: 0 } }],
        timelineItems: {
          pageInfo: { hasNextPage: true },
          nodes: [
            { __typename: 'PullRequestCommit', commit: { oid: 'abcdef1234', messageHeadline: 'do it', committedDate: 'c', authors: { nodes: [{ user: { login: 'ada' }, name: 'Ada' }] } } },
            { __typename: 'ConvertToDraftEvent', actor: { login: 'ada' }, createdAt: 'e1' },
            { __typename: 'IssueComment', author: { login: 'cy' }, body: 'hi', createdAt: 'e2', reactionGroups: [] },
            { __typename: 'PullRequestReview', author: { login: 'bob' }, state: 'COMMENTED', body: '', submittedAt: 'e3', comments: { nodes: [] } },
            { __typename: 'PullRequestReview', author: { login: 'bob' }, state: 'PENDING', body: 'draft review', submittedAt: null, comments: { nodes: [] } },
            { __typename: 'PullRequestReview', author: { login: 'dee' }, state: 'APPROVED', body: '', submittedAt: 'e4', comments: { nodes: [{ path: 'a.ts', body: 'nit', line: 3 }] } },
            { __typename: 'MergedEvent', actor: { login: 'zed' }, createdAt: 'e5', mergeRefName: 'main', commit: { oid: '02c121dabc' } },
            { __typename: 'ClosedEvent', actor: { login: 'zed' }, createdAt: 'e5b' },
            { __typename: 'LabeledEvent', actor: { login: 'zed' }, createdAt: 'e6', label: { name: 'bug' } },
            { __typename: 'SomethingNew', actor: { login: 'zed' }, createdAt: 'e7' }
          ]
        }
      }
    }
  }
}

test('turns the GraphQL conversation into comments, reviews, commits and one-line events', () => {
  const tl = mapTimeline(GRAPHQL.data)
  assert.deepEqual([tl.viewer, tl.canWrite, tl.author, tl.milestone, tl.assignees, tl.methods, tl.deleteBranchOnMerge, tl.truncated], ['zed', true, 'ada', 'v2', ['bob'], ['merge', 'squash'], true, true])
  assert.deepEqual(tl.reactions, [{ content: 'THUMBS_UP', count: 2 }], 'empty reaction groups are dropped')
  assert.deepEqual(tl.events.map((e) => e.kind), ['commit', 'event', 'comment', 'review', 'event', 'event', 'event'], 'a bare COMMENTED review, a pending one and unknown types are dropped')
  assert.deepEqual([tl.events[0].author, tl.events[0].short, tl.events[1].text, tl.events[4].text, tl.events[5].text, tl.events[6].text], ['ada', 'abcdef1', 'marked this pull request as draft', 'merged commit 02c121d into main', 'closed this pull request', 'added the bug label'])
  assert.equal(tl.headGone, false)
  assert.equal(mapTimeline({ ...GRAPHQL.data, repository: { ...GRAPHQL.data.repository, pullRequest: { ...GRAPHQL.data.repository.pullRequest, isCrossRepository: true } } }).headGone, true, 'a fork\'s branch is not ours to delete')
  assert.deepEqual(tl.events[3].comments, [{ path: 'a.ts', body: 'nit', line: 3 }])
  assert.equal(mapTimeline({ viewer: { login: 'q' }, repository: { viewerPermission: 'READ' } }).canWrite, false, 'read access cannot merge or edit')
})

test('loads the conversation through one GraphQL call with the numbers as typed variables', async () => {
  await scenario(async ({ gh, worker }) => {
    gh.out('graphql', JSON.stringify(GRAPHQL))
    const tl = await worker.request('scm.prTimeline', { workspaceId: 'w1', number: 7 })
    assert.equal(tl.events.length, 7)
    // The query itself spans lines, so the log is read whole rather than line by line.
    const log = readFileSync(`${gh.file}.log`, 'utf8')
    assert.ok(log.startsWith('api graphql -f query=') && log.includes('-f owner=acme') && log.includes('-f name=app') && log.includes('-F number=7'), log)
    gh.out('graphql', JSON.stringify({ errors: [{ message: 'Could not resolve' }] }))
    await assert.rejects(worker.request('scm.prTimeline', { workspaceId: 'w1', number: 7 }), /Could not resolve/)
    await assert.rejects(worker.request('scm.prTimeline', { workspaceId: 'w1', number: 0 }), /Invalid pull request number/)
  })
})

test('comments, reviews, merges and state changes go to gh with text on stdin only', async () => {
  await scenario(async ({ gh, worker }) => {
    const w = { workspaceId: 'w1', number: 7 }
    const evil = '--admin $(touch pwned) `x` ;\n"quoted"'
    await worker.request('scm.prComment', { ...w, body: evil })
    assert.equal(readFileSync(`${gh.file}.stdin.comment`, 'utf8'), evil, 'the comment arrives intact on stdin')
    assert.ok(!gh.calls().some((c) => c.includes('touch pwned')), 'and never on the command line')
    await assert.rejects(worker.request('scm.prComment', { ...w, body: '   ' }), /Write something/)

    await worker.request('scm.prReview', { ...w, event: 'request-changes', body: 'fix it' })
    await worker.request('scm.prReview', { ...w, event: 'approve', body: '' })
    await assert.rejects(worker.request('scm.prReview', { ...w, event: 'comment', body: '' }), /Write something/)
    await assert.rejects(worker.request('scm.prReview', { ...w, event: 'nuke' as 'approve', body: 'x' }), /Unknown review type/)
    const calls = gh.calls()
    assert.ok(calls.includes('pr review 7 --repo acme/app --request-changes --body-file -'))
    assert.ok(calls.includes('pr review 7 --repo acme/app --approve'), 'an approval needs no text')

    await worker.request('scm.prMerge', { ...w, method: 'squash', deleteBranch: true })
    await worker.request('scm.prMerge', { ...w, method: 'merge', deleteBranch: false })
    await assert.rejects(worker.request('scm.prMerge', { ...w, method: 'octopus' as 'merge', deleteBranch: false }), /Unknown merge method/)
    for (const action of ['close', 'reopen', 'ready', 'draft'] as const) await worker.request('scm.prSetState', { ...w, action })
    await assert.rejects(worker.request('scm.prSetState', { ...w, action: 'delete' as 'close' }), /Unknown pull request action/)
    const after = gh.calls()
    assert.ok(after.includes('pr merge 7 --repo acme/app --squash --delete-branch'))
    assert.ok(after.includes('pr merge 7 --repo acme/app --merge'))
    assert.ok(['pr close 7 --repo acme/app', 'pr reopen 7 --repo acme/app', 'pr ready 7 --repo acme/app', 'pr ready 7 --repo acme/app --undo'].every((c) => after.includes(c)), after.join('\n'))
  })
})

test('edits title, description, labels, people and milestone, refusing anything that could pose as a flag', async () => {
  await scenario(async ({ gh, worker }) => {
    const w = { workspaceId: 'w1', number: 7 }
    await worker.request('scm.prEdit', { ...w, title: '--web', body: 'new **text**', addLabels: ['good first issue'], removeLabels: ['bug'], addAssignees: ['@me', 'bob'], removeAssignees: ['cy'], addReviewers: ['dee'], removeReviewers: ['eve'], milestone: 'v3' })
    const call = gh.calls().find((c) => c.startsWith('pr edit'))
    assert.equal(call, 'pr edit 7 --repo acme/app --title=--web --body-file - --add-label=good first issue --remove-label=bug --add-assignee=@me --add-assignee=bob --remove-assignee=cy --add-reviewer=dee --remove-reviewer=eve --milestone=v3')
    assert.equal(readFileSync(`${gh.file}.stdin.edit`, 'utf8'), 'new **text**')
    await worker.request('scm.prEdit', { ...w, milestone: null })
    assert.ok(gh.calls().some((c) => c === 'pr edit 7 --repo acme/app --remove-milestone'))
    for (const bad of [{ title: '' }, { title: 'a\nb' }, { addLabels: ['a,b'] }, { addAssignees: ['--web'] }, { addReviewers: ['bob; rm'] }, { milestone: 'x\ny' }, {}]) {
      await assert.rejects(worker.request('scm.prEdit', { ...w, ...bad }), /Invalid|one line|Nothing to change/)
    }
    const before = gh.calls().length
    await assert.rejects(worker.request('scm.prEdit', { ...w, addLabels: ['x\0y'] }))
    assert.equal(gh.calls().length, before, 'nothing reaches gh when the input is refused')
  })
})

test('offers labels, people and milestones for the pickers, and degrades to empty lists', async () => {
  await scenario(async ({ gh, worker }) => {
    gh.out('labels', JSON.stringify([{ name: 'bug', color: 'd73a4a' }]))
    assert.deepEqual(await worker.request('scm.prMeta', { workspaceId: 'w1', number: 7 }), { labels: [{ name: 'bug', color: 'd73a4a' }], users: ['ada', 'bob'], milestones: ['v2'] })
    writeFileSync(`${gh.file}.out.labels`, 'not json')
    assert.deepEqual((await worker.request('scm.prMeta', { workspaceId: 'w1', number: 7 })).labels, [])
  })
})

test('opens only https links, and fetches photos only for plausible GitHub logins', async () => {
  await scenario(async ({ root, worker }) => {
    const marker = join(root, 'opened')
    process.env.ORCA_SCM_OPEN_COMMAND = `/usr/bin/touch`
    void marker
    await assert.rejects(worker.request('scm.openLink', { url: 'http://example.com' }), /Only https/)
    await assert.rejects(worker.request('scm.openLink', { url: 'javascript:alert(1)' }), /Only https/)
    await assert.rejects(worker.request('scm.openLink', { url: 'nonsense' }), /not a link/)
    const photos = await worker.request('scm.prAvatars', { logins: ['../etc', 'a b', '--x', ''] })
    assert.deepEqual(photos.avatars, {}, 'implausible logins are ignored before any request')
  })
})

test('deletes a merged pull request\'s branch only, and never the base, the default branch or a fork\'s', async () => {
  await scenario(async ({ gh, worker }) => {
    const w = { workspaceId: 'w1', number: 7 }
    const meta = (o: Record<string, unknown>) => gh.out('viewmeta', JSON.stringify({ headRefName: 'feat/x', baseRefName: 'main', isCrossRepository: false, state: 'MERGED', ...o }))
    meta({})
    assert.deepEqual(await worker.request('scm.prDeleteBranch', w), { branch: 'feat/x' })
    assert.ok(gh.calls().includes('api -X DELETE repos/acme/app/git/refs/heads/feat/x'))
    for (const [o, re] of [[{ state: 'OPEN' }, /merged/], [{ isCrossRepository: true }, /fork/], [{ headRefName: 'main' }, /Refusing/], [{ headRefName: 'develop', baseRefName: 'develop' }, /Refusing/], [{ headRefName: '-x' }, /Refusing/], [{ headRefName: 'a/../b' }, /Refusing/]] as const) {
      meta(o)
      const before = gh.calls().filter((c) => c.startsWith('api -X')).length
      await assert.rejects(worker.request('scm.prDeleteBranch', w), re)
      assert.equal(gh.calls().filter((c) => c.startsWith('api -X')).length, before, 'nothing was deleted')
    }
  })
})

test('reverts a merged pull request through GitHub and reports the new one', async () => {
  await scenario(async ({ gh, worker }) => {
    const w = { workspaceId: 'w1', number: 7 }
    gh.out('viewmeta', JSON.stringify({ id: 'PR_node', state: 'MERGED' }))
    gh.out('revert', JSON.stringify({ data: { revertPullRequest: { revertPullRequest: { number: 99, url: 'https://github.com/acme/app/pull/99' } } } }))
    assert.deepEqual(await worker.request('scm.prRevert', w), { number: 99, url: 'https://github.com/acme/app/pull/99' })
    assert.ok(readFileSync(`${gh.file}.log`, 'utf8').includes('-f id=PR_node'))
    gh.out('viewmeta', JSON.stringify({ id: 'PR_node', state: 'OPEN' }))
    await assert.rejects(worker.request('scm.prRevert', w), /merged/)
    gh.out('viewmeta', JSON.stringify({ id: 'PR_node', state: 'MERGED' }))
    gh.out('revert', JSON.stringify({ errors: [{ message: 'Cannot revert' }] }))
    await assert.rejects(worker.request('scm.prRevert', w), /Cannot revert/)
  })
})

test('lists the files and commits a branch adds over a base, newest first, for the create view', async () => {
  await scenario(async ({ dir, commit, worker }) => {
    sh(dir, 'switch', '-q', '-c', 'topic')
    commit('new.txt', 'x\n', 'add new')
    commit('a.txt', 'two\n', 'change a')
    const c = await worker.request('scm.prCompare', { workspaceId: 'w1', base: 'main' })
    assert.deepEqual(c.files.map((f) => `${f.status} ${f.path}`).sort(), ['A new.txt', 'M a.txt'])
    assert.deepEqual(c.commits.map((m) => m.subject), ['change a', 'add new'])
    assert.deepEqual(await worker.request('scm.prCompare', { workspaceId: 'w1', base: 'nope' }), { files: [], commits: [] }, 'an unfetched base is just empty')
    await assert.rejects(worker.request('scm.prCompare', { workspaceId: 'w1', base: '--evil' }))
  })
})

test('creates with reviewers, assignees, labels and a milestone, and refuses a bad name before pushing anything', async () => {
  await scenario(async ({ dir, remote, gh, commit, worker }) => {
    const w = { workspaceId: 'w1' }
    sh(dir, 'switch', '-q', '-c', 'topic')
    commit('b.txt', 'b\n', 'work')
    gh.out('list-head', '[]')
    gh.out('create', 'https://github.com/acme/app/pull/43\n')
    await assert.rejects(worker.request('scm.prCreate', { ...w, title: 'T', body: '', base: 'main', draft: false, reviewers: ['--web'] }), /Invalid GitHub username/)
    await assert.rejects(worker.request('scm.prCreate', { ...w, title: 'T', body: '', base: 'main', draft: false, labels: ['a,b'] }), /Invalid label/)
    assert.equal(sh(remote, 'branch', '--list', 'topic').trim(), '', 'nothing was pushed for a refused create')
    await worker.request('scm.prCreate', { ...w, title: 'T', body: '', base: 'main', draft: false, labels: ['good first issue'], assignees: ['@me'], reviewers: ['bob'], milestone: 'v2' })
    const create = gh.calls().find((c) => c.startsWith('pr create'))!
    for (const part of ['--label=good first issue', '--assignee=@me', '--reviewer=bob', '--milestone=v2']) assert.ok(create.includes(part), create)
  })
})

test('lists the branch\'s files over a base and opens them in the editor, refusing paths and bases that are not safe', async () => {
  await scenario(async ({ dir, commit, worker, host }) => {
    const w = { workspaceId: 'w1', base: 'main' }
    sh(dir, 'switch', '-q', '-c', 'topic')
    commit('new.txt', 'x\n', 'add new')
    const { files } = await worker.request('scm.rangeFiles', w)
    assert.deepEqual(files.map((f) => f.path), ['new.txt'])
    const diff = await worker.request('scm.rangeFileDiff', { ...w, path: 'new.txt' })
    assert.ok(diff.text.includes('+x'))
    await worker.request('scm.rangeDiffOpen', { ...w, path: 'new.txt' })
    const [open] = host.callsOf('editor.open') as { path: string }[]
    assert.match(open.path, /\.gitatlas$/)
    assert.deepEqual(JSON.parse(readFileSync(join(dir, open.path), 'utf8')), { v: 1, workspaceId: 'w1', kind: 'range', base: 'main', head: null, path: 'new.txt' })
    await assert.rejects(worker.request('scm.rangeFileDiff', { ...w, path: '--output=/tmp/x' }))
    await assert.rejects(worker.request('scm.rangeFiles', { ...w, base: '--evil' }))
    await assert.rejects(worker.request('scm.rangeFiles', { ...w, base: 'nobranch' }), /not been fetched/)
  })
})

test('writes a pull request title and description with the chosen model, and asks for new wording on a repeat', async () => {
  await scenario(async ({ root, dir, commit, worker }) => {
    const fake = join(root, 'claude')
    writeFileSync(fake, '#!/bin/sh\ncat > "$0.stdin"\necho "TITLE: feat: add new file"\necho\necho "Adds new.txt."\n')
    chmodSync(fake, 0o755)
    const saved = [process.env.ORCA_SCM_PROVIDER, process.env.ORCA_SCM_CLAUDE_PATH]
    process.env.ORCA_SCM_PROVIDER = 'claude'; process.env.ORCA_SCM_CLAUDE_PATH = fake
    try {
      sh(dir, 'switch', '-q', '-c', 'topic')
      commit('new.txt', 'hello\n', 'add new')
      const r = await worker.request('scm.prGenerate', { workspaceId: 'w1', base: 'main' })
      assert.deepEqual(r, { title: 'feat: add new file', body: 'Adds new.txt.' })
      const prompt = readFileSync(`${fake}.stdin`, 'utf8')
      assert.ok(prompt.includes('Branch: topic') && prompt.includes('+hello') && prompt.includes('- add new'), 'the prompt carries the commits and the diff')
      assert.ok(!prompt.includes('attempt 2'))
      await worker.request('scm.prGenerate', { workspaceId: 'w1', base: 'main' })
      assert.ok(readFileSync(`${fake}.stdin`, 'utf8').includes('attempt 2'), 'a repeat asks for different wording')
      sh(dir, 'switch', '-q', 'main')
      await assert.rejects(worker.request('scm.prGenerate', { workspaceId: 'w1', base: 'main' }), /no changes/)
    } finally {
      for (const [k, v] of [['ORCA_SCM_PROVIDER', saved[0]], ['ORCA_SCM_CLAUDE_PATH', saved[1]]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
    }
  })
})

test('merges with auto-merge or admin override, updates a behind branch, and turns auto-merge off', async () => {
  await scenario(async ({ gh, worker }) => {
    const w = { workspaceId: 'w1', number: 7 }
    await worker.request('scm.prMerge', { ...w, method: 'squash', deleteBranch: false, auto: true })
    await worker.request('scm.prMerge', { ...w, method: 'merge', deleteBranch: true, admin: true })
    await worker.request('scm.prSetState', { ...w, action: 'update' })
    await worker.request('scm.prSetState', { ...w, action: 'autoOff' })
    const calls = gh.calls()
    for (const c of ['pr merge 7 --repo acme/app --squash --auto', 'pr merge 7 --repo acme/app --merge --delete-branch --admin', 'pr update-branch 7 --repo acme/app', 'pr merge 7 --repo acme/app --disable-auto']) assert.ok(calls.includes(c), c + '\n' + calls.join('\n'))
    assert.deepEqual([mapPrDetail({ number: 1, mergeStateStatus: 'behind', autoMergeRequest: { enabledAt: 'x' } }).mergeState, mapPrDetail({ number: 1, mergeStateStatus: 'behind', autoMergeRequest: { enabledAt: 'x' } }).autoMerge], ['BEHIND', true])
    assert.deepEqual([mapPrDetail({ number: 1 }).mergeState, mapPrDetail({ number: 1 }).autoMerge], ['UNKNOWN', false])
  })
})

test('makes a pull request from a branch that is not checked out: defaults, comparison, push and create all follow it', async () => {
  await scenario(async ({ dir, remote, gh, commit, worker, host }) => {
    const w = { workspaceId: 'w1' }
    sh(dir, 'switch', '-q', '-c', 'topic')
    commit('b.txt', 'b\n', 'topic work')
    sh(dir, 'switch', '-q', 'main')
    gh.out('list-head', '[]')
    gh.out('create', 'https://github.com/acme/app/pull/50\n')

    const d = await worker.request('scm.prDefaults', { ...w, head: 'topic' })
    assert.equal(d.head, 'topic')
    assert.deepEqual(d.heads, ['main', 'topic'], 'the checked-out branch first, then the others')
    assert.equal(d.title, 'topic work', 'the title comes from topic\'s own commit, not the checked-out branch')
    assert.deepEqual(d.compare.files, [{ path: 'b.txt', status: 'A' }])
    assert.equal(d.willPush, true)
    const none = await worker.request('scm.prDefaults', w)
    assert.equal(none.head, 'main')
    assert.deepEqual((await worker.request('scm.prCompare', { ...w, base: 'main', head: 'topic' })).commits.map((c) => c.subject), ['topic work'])
    assert.deepEqual((await worker.request('scm.rangeFiles', { ...w, base: 'main', head: 'topic' })).files.map((f) => f.path), ['b.txt'])
    assert.ok((await worker.request('scm.rangeFileDiff', { ...w, base: 'main', head: 'topic', path: 'b.txt' })).text.includes('+b'))
    await worker.request('scm.rangeDiffOpen', { ...w, base: 'main', head: 'topic', path: 'b.txt' })
    const [open] = host.callsOf('editor.open') as { path: string }[]
    assert.equal(JSON.parse(readFileSync(join(dir, open.path), 'utf8')).head, 'topic')

    await worker.request('scm.prCreate', { ...w, title: 'T', body: '', base: 'main', head: 'topic', draft: false })
    assert.match(sh(remote, 'branch', '--list', 'topic'), /topic/, 'the other branch was published without checking it out')
    assert.equal(sh(dir, 'symbolic-ref', '--short', 'HEAD').trim(), 'main', 'the checkout did not move')
    assert.ok(gh.calls().find((c) => c.startsWith('pr create'))!.includes('--head=topic'))

    for (const head of ['nope', '--evil', 'a..b']) {
      await assert.rejects(worker.request('scm.prCreate', { ...w, title: 'T', body: '', base: 'main', head, draft: false }), /no local branch|Invalid branch/)
    }
    await assert.rejects(worker.request('scm.prCreate', { ...w, title: 'T', body: '', base: 'main', head: 'main', draft: false }), /both main/)
  })
})

test('opens a changed file\'s diff in the plugin\'s own viewer through a stub, and refuses unsafe paths', async () => {
  await scenario(async ({ dir, worker, host }) => {
    const w = { workspaceId: 'w1' }
    writeFileSync(join(dir, 'a.txt'), 'one\ntwo\n')
    await worker.request('scm.diffOpen', { ...w, path: 'a.txt', staged: false })
    await worker.request('scm.diffOpen', { ...w, path: 'a.txt', staged: true })
    const opened = host.callsOf('editor.open') as { path: string }[]
    assert.equal(opened.length, 2)
    assert.ok(opened.every((o) => /\.gitatlas$/.test(o.path)))
    assert.deepEqual(JSON.parse(readFileSync(join(dir, opened[0].path), 'utf8')), { v: 1, workspaceId: 'w1', kind: 'work', path: 'a.txt', staged: false })
    assert.equal(JSON.parse(readFileSync(join(dir, opened[1].path), 'utf8')).staged, true)
    assert.notEqual(opened[0].path, opened[1].path, 'staged and unstaged diffs of one file are separate tabs')
    for (const path of ['--output=/tmp/x', '../outside', '/etc/passwd']) await assert.rejects(worker.request('scm.diffOpen', { ...w, path, staged: false }))
  })
})

test('explains why gh failed, in words that say what to do', () => {
  const raw = "gh failed: GraphQL: Could not resolve to a Repository with the name 'Hackoak/finserv_backend'. (repository)"
  const missing = classifyGhError(raw, 'Hackoak/finserv_backend', 'ada')
  assert.equal(missing.kind, 'no_access')
  assert.match(missing.title, /Can't open Hackoak\/finserv_backend/)
  assert.match(missing.detail, /\(ada\) can't see it/)
  assert.equal(missing.command, 'gh auth switch')
  assert.ok(!/GraphQL|\(repository\)/.test(missing.detail), 'the raw API text is not shown')
  assert.match(classifyGhError('gh failed: HTTP 404: Not Found', 'a/b').detail, /signed-in GitHub account can't see it/, 'without a known account it still reads well')
  assert.equal(classifyGhError('GitHub CLI is not signed in. Run `gh auth login`', 'a/b').kind, 'not_signed_in')
  assert.equal(classifyGhError('GitHub CLI (gh) not found. Install it', 'a/b').kind, 'no_gh')
  assert.equal(classifyGhError('gh failed: Resource protected by organization SAML enforcement', 'a/b').kind, 'sso')
  assert.equal(classifyGhError('gh failed: HTTP 403: API rate limit exceeded', 'a/b').kind, 'rate_limit')
  assert.equal(classifyGhError('gh failed: error connecting to api.github.com', 'a/b').kind, 'offline')
  const other = classifyGhError('gh failed: something odd', 'a/b')
  assert.deepEqual([other.kind, other.detail], ['other', 'something odd'])
})

test('a repository the signed-in account cannot see comes back as a problem, not a failed request', async () => {
  await scenario(async ({ gh, worker }) => {
    const w = { workspaceId: 'w1' }
    writeFileSync(`${gh.file}.fail`, "GraphQL: Could not resolve to a Repository with the name 'acme/app'. (repository)\n")
    gh.out('user', 'ada\n')
    const list = await worker.request('scm.prList', { ...w, filter: 'all' })
    assert.deepEqual([list.prs.length, list.hasMore, list.problem?.kind], [0, false, 'no_access'])
    assert.match(list.problem!.detail, /\(ada\)/, 'names the account gh is using')
    const current = await worker.request('scm.prCurrent', { ...w })
    assert.deepEqual([current.supported, current.problem?.kind, current.reason], [false, 'no_access', "Can't open acme/app"])
    // Signed out entirely: the account lookup fails too, and the answer is "sign in".
    rmSync(`${gh.file}.out.user`)
    writeFileSync(`${gh.file}.fail`, 'To get started with GitHub CLI, please run:  gh auth login\n')
    assert.equal((await worker.request('scm.prList', { ...w, filter: 'all' })).problem?.kind, 'not_signed_in')
    // And once access is back, the list returns with no problem.
    rmSync(`${gh.file}.fail`); gh.out('all', JSON.stringify([RAW(1)]))
    const ok = await worker.request('scm.prList', { ...w, filter: 'all' })
    assert.deepEqual([ok.prs.length, ok.problem], [1, undefined])
  })
})
