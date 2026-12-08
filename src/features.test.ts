// Explorer data, commit-message generation and pull-request links. The `claude` CLI and the browser
// opener are replaced by recording scripts, so no diff leaves the machine and no browser opens.
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { claudeArgs, cleanMessage, DIFF_BYTE_BUDGET, truncateDiff } from './commitMessage'
import { pullRequestUrl } from './commits'
import { aggregateContributors, parseBranches, parseRemotes, parseTags } from './explore'
import * as main from './worker'

const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

test('shares the diff budget fairly, so a huge file cannot crowd out a small one', () => {
  const small = 'diff --git a/small.ts b/small.ts\n+tiny change\n'
  const huge = 'diff --git a/huge.json b/huge.json\n' + '+x'.repeat(DIFF_BYTE_BUDGET) + '\n'
  const out = truncateDiff(small + huge)
  assert.ok(out.includes('+tiny change'), 'the small file survives whole')
  assert.ok(out.includes('diff truncated'), 'the huge file is clipped with a marker')
  assert.ok(out.length <= DIFF_BYTE_BUDGET + 200)
  assert.equal(truncateDiff(small), small)
})

test('runs claude tool-free, and cleans fences, progress lines and list markers off the answer', () => {
  const args = claudeArgs('sonnet', 'SYSTEM RULES')
  assert.deepEqual(args.slice(args.indexOf('--tools'), args.indexOf('--tools') + 2), ['--tools', ''])
  assert.deepEqual(args.slice(args.indexOf('--system-prompt'), args.indexOf('--system-prompt') + 2), ['--system-prompt', 'SYSTEM RULES'])
  assert.ok(args.includes('dontAsk') && args.includes('--strict-mcp-config'))
  assert.equal(cleanMessage('```\nfeat: add thing\n\nbody\n```'), 'feat: add thing\n\nbody')
  assert.equal(cleanMessage('Generating...\nfix: a bug'), 'fix: a bug')
  assert.equal(cleanMessage('- chore: tidy'), 'chore: tidy')
  assert.equal(cleanMessage('  plain subject  \n'), 'plain subject')
})

test('builds pull request pages for each host, and nothing for unknown hosts', () => {
  assert.equal(pullRequestUrl('git@github.com:acme/app.git', 'main', 'feat/x'), 'https://github.com/acme/app/compare/main...feat/x?expand=1')
  assert.equal(
    pullRequestUrl('https://gitlab.com/g/app.git', 'main', 'feat/x'),
    'https://gitlab.com/g/app/-/merge_requests/new?merge_request%5Bsource_branch%5D=feat%2Fx&merge_request%5Btarget_branch%5D=main'
  )
  assert.equal(pullRequestUrl('git@bitbucket.org:acme/app.git', 'main', 'x'), 'https://bitbucket.org/acme/app/pull-requests/new?source=x&dest=main')
  assert.equal(pullRequestUrl('git@selfhosted.example:acme/app.git', 'main', 'x'), null)
})

test('parses branches, remotes, tags and contributors', () => {
  const F = '\x1f'
  const branches = parseBranches(
    ['*', 'main', 'origin/main', 'ahead 2, behind 1', '3 days ago', 'Fix it', 'abc1234'].join(F) + '\n' +
    [' ', 'old', 'origin/old', 'gone', '2 years ago', 'Old', 'def5678'].join(F) + '\n'
  )
  assert.deepEqual([branches[0].current, branches[0].ahead, branches[0].behind, branches[1].gone], [true, 2, 1, true])
  const remotes = parseRemotes(
    'origin\tgit@github.com:a/b.git (fetch)\norigin\tgit@github.com:a/b.git (push)\n',
    ['refs/remotes/origin/HEAD', '1 day ago', 'x', 'aaa'].join(F) + '\n' + ['refs/remotes/origin/feat/x', '1 day ago', 'Add x', 'bbb'].join(F) + '\n'
  )
  assert.equal(remotes[0].fetchUrl, 'git@github.com:a/b.git')
  // A remote with a token in its URL must never reach the panel.
  const leaky = parseRemotes('origin\thttps://Hari:ghp_SECRET123@github.com/a/b.git (fetch)\norigin\thttps://ghp_SECRET456@github.com/a/b.git (push)\n', '')
  assert.deepEqual([leaky[0].fetchUrl, leaky[0].pushUrl], ['https://github.com/a/b.git', 'https://github.com/a/b.git'])
  assert.ok(!JSON.stringify(leaky).includes('ghp_'), 'no token survives')
  assert.deepEqual(remotes[0].branches.map((b) => [b.name, b.branch]), [['origin/feat/x', 'feat/x']])
  const tags = parseTags(['v1', 'tagobj', 'commitsha', '2 days ago', 'Release'].join(F) + '\n' + ['light', 'commit2', '', '1 day ago', 'Subject'].join(F) + '\n')
  assert.deepEqual(tags.map((t) => [t.commit, t.annotated]), [['commitsha', true], ['commit2', false]])
  // Newest first, as `git log` prints it: Ada twice (the latest at 300), Bob once, and Ada's email is "mine".
  const people = aggregateContributors(
    ['Ada L', 'ada@x.io', '300'].join(F) + '\n' + ['Bob', 'bob@x.io', '200'].join(F) + '\n' + ['Ada Lovelace', 'ADA@x.io', '100'].join(F) + '\n',
    'Ada@X.io'
  )
  assert.deepEqual(people.map((c) => [c.name, c.commits, c.lastAt, c.you]), [['Ada L', 2, 300, true], ['Bob', 1, 200, false]])
})

/** A recording stand-in for a command: stdin goes to `<name>.stdin`, arguments to `<name>.args`. */
function fakeCommand(dir: string, name: string, body = 'cat > /dev/null'): string {
  const file = join(dir, name)
  writeFileSync(file, `#!/bin/sh\nprintf '%s\\n' "$@" > "${file}.args"\ncat > "${file}.stdin"\n${body}\n`)
  chmodSync(file, 0o755)
  return file
}

test('lists branches, remotes, tags and contributors of a real repo', async () => {
  const root = mkdtempSync(join(tmpdir(), 'scm-explore-'))
  try {
    const remote = join(root, 'remote.git')
    const mine = join(root, 'mine')
    sh(root, 'init', '-q', '--bare', '-b', 'main', remote)
    sh(root, 'clone', '-q', remote, mine)
    for (const [k, v] of [['user.email', 'ada@x.io'], ['user.name', 'Ada']]) sh(mine, 'config', k, v)
    writeFileSync(join(mine, 'a.txt'), '1\n')
    sh(mine, 'add', '.')
    sh(mine, 'commit', '-q', '-m', 'first')
    sh(mine, 'tag', 'light')
    sh(mine, 'tag', '-a', 'v1', '-m', 'Release one')
    sh(mine, 'push', '-q', '-u', 'origin', 'main', '--tags')
    writeFileSync(join(mine, 'b.txt'), '2\n')
    sh(mine, 'add', '.')
    sh(mine, 'commit', '-q', '-m', 'second')
    sh(mine, 'switch', '-q', '-c', 'topic')
    sh(mine, '-c', 'user.name=Bob', '-c', 'user.email=bob@x.io', 'commit', '-q', '--allow-empty', '-m', 'bob work')

    const worker = await mountWorker(main, {
      host: mockHost({ results: { 'workspace.list': { workspaces: [{ id: 'w1', kind: 'worktree', name: 'x', path: mine, branch: 'topic', hostId: null }], truncated: false } } })
    })
    const w = { workspaceId: 'w1' }

    const { branches } = await worker.request('scm.exploreBranches', w)
    const main1 = branches.find((b) => b.name === 'main')
    assert.deepEqual([main1?.ahead, main1?.behind, main1?.upstream], [1, 0, 'origin/main'])
    assert.equal(branches.find((b) => b.current)?.name, 'topic')

    const { remotes } = await worker.request('scm.exploreRemotes', w)
    assert.equal(remotes.length, 1)
    assert.equal(remotes[0].name, 'origin')
    assert.deepEqual(remotes[0].branches.map((b) => b.name), ['origin/main'])

    const { tags } = await worker.request('scm.exploreTags', w)
    const first = sh(mine, 'rev-parse', 'v1^{commit}').trim()
    assert.deepEqual(tags.map((t) => t.name).sort(), ['light', 'v1'])
    assert.equal(tags.find((t) => t.name === 'v1')?.commit, first, 'an annotated tag leads to its commit, not the tag object')
    assert.equal(tags.find((t) => t.name === 'v1')?.annotated, true)

    const { contributors } = await worker.request('scm.exploreContributors', w)
    assert.deepEqual(contributors.map((c) => [c.name, c.commits]), [['Ada', 2], ['Bob', 1]])
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('generates a message by piping the diff to a tool-free claude, and reports its failures', async () => {
  const root = mkdtempSync(join(tmpdir(), 'scm-gen-'))
  const saved = process.env.ORCA_SCM_CLAUDE_PATH
  // Tests must never reach a real CLI: the provider is pinned to the faked claude.
  const savedProvider = process.env.ORCA_SCM_PROVIDER
  process.env.ORCA_SCM_PROVIDER = 'claude'
  try {
    const dir = join(root, 'repo')
    sh(root, 'init', '-q', '-b', 'main', dir)
    for (const [k, v] of [['user.email', 't@x.io'], ['user.name', 'T']]) sh(dir, 'config', k, v)
    writeFileSync(join(dir, 'a.txt'), 'one\n')
    sh(dir, 'add', '.')
    sh(dir, 'commit', '-q', '-m', 'base')
    const worker = await mountWorker(main, {
      host: mockHost({ results: { 'workspace.list': { workspaces: [{ id: 'w1', kind: 'worktree', name: 'x', path: dir, branch: 'main', hostId: null }], truncated: false } } })
    })
    const w = { workspaceId: 'w1' }

    await assert.rejects(worker.request('scm.generateMessage', w), /no changes/i)

    const claude = fakeCommand(root, 'claude', 'printf "%s\\n" "\\`\\`\\`text" "feat: describe the change" "\\`\\`\\`"')
    process.env.ORCA_SCM_CLAUDE_PATH = claude

    // Nothing staged: the working-tree change is described.
    writeFileSync(join(dir, 'a.txt'), 'one\nUNSTAGED_LINE\n')
    assert.deepEqual(await worker.request('scm.generateMessage', w), { message: 'feat: describe the change' })
    assert.ok(readFileSync(`${claude}.stdin`, 'utf8').includes('+UNSTAGED_LINE'))

    // Something staged: only the staged change is sent.
    writeFileSync(join(dir, 'b.txt'), 'STAGED_LINE\n')
    sh(dir, 'add', 'b.txt')
    await worker.request('scm.generateMessage', w)
    const sent = readFileSync(`${claude}.stdin`, 'utf8')
    assert.ok(sent.includes('+STAGED_LINE') && !sent.includes('UNSTAGED_LINE'), 'staged changes win')
    assert.ok(sent.startsWith('<repository-context>'), 'the user message is VS Code\'s tagged context')
    assert.ok(sent.includes('Repository name: repo') && sent.includes('Branch name: main'))
    assert.ok(sent.includes('# RECENT REPOSITORY COMMITS') && sent.includes('- base'), 'recent commit subjects give the style')
    const args = readFileSync(`${claude}.args`, 'utf8')
    assert.ok(args.startsWith('-p\n--output-format\ntext\n--model\nsonnet\n--system-prompt\nYou are an AI programming assistant'), 'VS Code\'s rules are the system prompt')
    assert.ok(args.includes('--tools\n\n--permission-mode\ndontAsk'), 'run without tools')

    // A failing CLI surfaces its own message instead of a blank box.
    process.env.ORCA_SCM_CLAUDE_PATH = fakeCommand(root, 'claude-broken', 'echo "Not logged in" >&2; exit 1')
    await assert.rejects(worker.request('scm.generateMessage', w), /Not logged in/)
    await worker.deactivate()
  } finally {
    if (saved === undefined) delete process.env.ORCA_SCM_CLAUDE_PATH
    else process.env.ORCA_SCM_CLAUDE_PATH = saved
    if (savedProvider === undefined) delete process.env.ORCA_SCM_PROVIDER
    else process.env.ORCA_SCM_PROVIDER = savedProvider
    rmSync(root, { recursive: true, force: true })
  }
})

test('opens the pull request page for the current branch, and refuses the default branch or an unknown host', async () => {
  const root = mkdtempSync(join(tmpdir(), 'scm-pr-'))
  const saved = process.env.ORCA_SCM_OPEN_COMMAND
  try {
    const dir = join(root, 'repo')
    sh(root, 'init', '-q', '-b', 'main', dir)
    for (const [k, v] of [['user.email', 't@x.io'], ['user.name', 'T']]) sh(dir, 'config', k, v)
    writeFileSync(join(dir, 'a.txt'), '1\n')
    sh(dir, 'add', '.')
    sh(dir, 'commit', '-q', '-m', 'base')
    sh(dir, 'remote', 'add', 'origin', 'git@github.com:acme/app.git')
    sh(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
    const opener = fakeCommand(root, 'fake-open')
    process.env.ORCA_SCM_OPEN_COMMAND = opener

    const worker = await mountWorker(main, {
      host: mockHost({ results: { 'workspace.list': { workspaces: [{ id: 'w1', kind: 'worktree', name: 'x', path: dir, branch: 'main', hostId: null }], truncated: false } } })
    })
    const w = { workspaceId: 'w1' }

    await assert.rejects(worker.request('scm.createPullRequest', w), /default branch/)
    await assert.rejects(worker.request('scm.createPullRequest', { ...w, preflight: true }), /default branch/)
    sh(dir, 'switch', '-q', '-c', 'feat/login')
    // A preflight validates and returns the URL but opens nothing.
    const checked = await worker.request('scm.createPullRequest', { ...w, preflight: true })
    assert.equal(checked.head, 'feat/login')
    await new Promise((r) => setTimeout(r, 150))
    // The opener records its arguments to a file when it runs; no file means it never ran.
    assert.throws(() => readFileSync(`${opener}.args`, 'utf8'), /ENOENT/)
    const result = await worker.request('scm.createPullRequest', w)
    assert.deepEqual(result, { url: 'https://github.com/acme/app/compare/main...feat/login?expand=1', base: 'main', head: 'feat/login' })
    // The opener runs detached, so give it a moment to record its argument.
    for (let i = 0; i < 40; i++) { try { if (readFileSync(`${opener}.args`, 'utf8').includes('github.com')) break } catch { /* not yet */ } await new Promise((r) => setTimeout(r, 25)) }
    assert.equal(readFileSync(`${opener}.args`, 'utf8').trim(), 'https://github.com/acme/app/compare/main...feat/login?expand=1')

    sh(dir, 'remote', 'set-url', 'origin', 'git@selfhosted.example:acme/app.git')
    await assert.rejects(worker.request('scm.createPullRequest', w), /not on GitHub, GitLab or Bitbucket/)
    sh(dir, 'switch', '-q', '--detach')
    await assert.rejects(worker.request('scm.createPullRequest', w), /detached/)
    await worker.deactivate()
  } finally {
    if (saved === undefined) delete process.env.ORCA_SCM_OPEN_COMMAND
    else process.env.ORCA_SCM_OPEN_COMMAND = saved
    rmSync(root, { recursive: true, force: true })
  }
})
