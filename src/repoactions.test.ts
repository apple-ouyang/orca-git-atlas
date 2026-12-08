// The "…" menu's actions: branches, remotes, tags, clone and the git output log, on real temporary repositories.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

async function repo(run: (ctx: { root: string; dir: string; worker: Awaited<ReturnType<typeof mountWorker>> }) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'scm-menu-'))
  const dir = join(root, 'app')
  try {
    sh(root, 'init', '-q', '-b', 'main', dir)
    for (const [k, v] of [['user.email', 't@x.io'], ['user.name', 'T']]) sh(dir, 'config', k, v)
    writeFileSync(join(dir, 'a.txt'), 'one\n'); sh(dir, 'add', '.'); sh(dir, 'commit', '-q', '-m', 'base')
    const host = mockHost({ results: { 'workspace.list': { workspaces: [{ id: 'w1', kind: 'worktree', name: 'x', path: dir, branch: 'main', hostId: null }], truncated: false } } })
    const worker = await mountWorker(main, { host })
    await run({ root, dir, worker })
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test('merges, renames and deletes branches, refusing the current one and unsafe names', async () => {
  await repo(async ({ dir, worker }) => {
    const w = { workspaceId: 'w1' }
    sh(dir, 'switch', '-q', '-c', 'topic'); writeFileSync(join(dir, 'b.txt'), 'b\n'); sh(dir, 'add', '.'); sh(dir, 'commit', '-q', '-m', 'topic work')
    sh(dir, 'switch', '-q', 'main')
    await worker.request('scm.branchAction', { ...w, action: 'merge', name: 'topic' })
    assert.equal(sh(dir, 'log', '-1', '--format=%s').trim(), 'topic work', 'the branch was merged')
    await assert.rejects(worker.request('scm.branchAction', { ...w, action: 'merge', name: 'main' }), /itself/)
    await assert.rejects(worker.request('scm.branchAction', { ...w, action: 'delete', name: 'main' }), /Switch to another branch/)
    await worker.request('scm.branchAction', { ...w, action: 'delete', name: 'topic' })
    assert.ok(!sh(dir, 'branch', '--list', 'topic').includes('topic'))
    await worker.request('scm.branchAction', { ...w, action: 'rename', newName: 'trunk' })
    assert.equal(sh(dir, 'symbolic-ref', '--short', 'HEAD').trim(), 'trunk')
    for (const name of ['--force', 'a b', '../x']) await assert.rejects(worker.request('scm.branchAction', { ...w, action: 'merge', name }), /Invalid branch name/)
    await assert.rejects(worker.request('scm.branchAction', { ...w, action: 'nuke' as 'merge', name: 'x' }), /Unknown branch action/)
  })
})

test('adds and removes remotes with safe URLs only, and creates and deletes tags', async () => {
  await repo(async ({ dir, worker }) => {
    const w = { workspaceId: 'w1' }
    await worker.request('scm.remoteAction', { ...w, action: 'add', name: 'up', url: 'https://github.com/acme/app.git' })
    assert.match(sh(dir, 'remote', '-v'), /up\s+https:\/\/github.com\/acme\/app.git/)
    for (const url of ['ext::sh -c touch /tmp/x', '--upload-pack=x', 'file:///etc', '/local/path', 'http://plain.example/x.git']) {
      await assert.rejects(worker.request('scm.remoteAction', { ...w, action: 'add', name: 'bad', url }), /https or ssh/)
    }
    await assert.rejects(worker.request('scm.remoteAction', { ...w, action: 'add', name: '-x', url: 'https://a.io/b.git' }), /Invalid remote name/)
    await worker.request('scm.remoteAction', { ...w, action: 'remove', name: 'up' })
    assert.equal(sh(dir, 'remote').trim(), '')
    await worker.request('scm.tagAction', { ...w, action: 'create', name: 'v1.0' })
    assert.match(sh(dir, 'tag', '--list'), /v1\.0/)
    await worker.request('scm.tagAction', { ...w, action: 'delete', name: 'v1.0' })
    assert.equal(sh(dir, 'tag', '--list').trim(), '')
    await assert.rejects(worker.request('scm.tagAction', { ...w, action: 'create', name: '-d' }), /Invalid/)
  })
})

test('clones next to the repository, never over a folder, and refuses URLs that are not https or ssh', async () => {
  await repo(async ({ root, worker }) => {
    const w = { workspaceId: 'w1' }
    await assert.rejects(worker.request('scm.clone', { ...w, url: 'ext::sh -c id' }), /https or ssh/)
    await assert.rejects(worker.request('scm.clone', { ...w, url: 'https://github.com/' }), /folder name/)
    sh(root, 'init', '-q', join(root, 'taken'))
    await assert.rejects(worker.request('scm.clone', { ...w, url: 'https://github.com/acme/taken.git' }), /already exists/)
    assert.ok(!existsSync(join(root, 'acme')))
  })
})

test('lists the commands that changed something, without credentials, and leaves reads out', async () => {
  await repo(async ({ dir, worker }) => {
    const w = { workspaceId: 'w1' }
    await worker.request('scm.status', w)
    await worker.request('scm.tagAction', { ...w, action: 'create', name: 'v9' })
    await worker.request('scm.remoteAction', { ...w, action: 'add', name: 'cred', url: 'https://user:ghp_SECRET@github.com/acme/app.git' })
    await assert.rejects(worker.request('scm.tagAction', { ...w, action: 'create', name: 'v9' }))
    void dir
    const { text } = await worker.request('scm.gitOutput', {})
    assert.match(text, /git tag -- v9\s+→ ok/)
    assert.match(text, /git remote add -- cred https:\/\/github\.com\/acme\/app\.git\s+→ ok/)
    assert.ok(!text.includes('ghp_SECRET'), 'a token in a URL never reaches the log')
    assert.match(text, /→ exit \d+: .*already exists/)
    assert.ok(!/git (status|rev-parse|for-each-ref|log)/.test(text), 'reads are not logged')
  })
})

test('ignores a file by appending its path once, and copies or reveals only safe paths', async () => {
  await repo(async ({ dir, worker }) => {
    const w = { workspaceId: 'w1' }
    writeFileSync(join(dir, 'scratch.log'), 'x\n'); writeFileSync(join(dir, 'odd name #1.txt'), 'x\n')
    await worker.request('scm.ignore', { ...w, path: 'scratch.log' })
    await worker.request('scm.ignore', { ...w, path: 'odd name #1.txt' })
    const ignore = readFileSync(join(dir, '.gitignore'), 'utf8')
    assert.equal(ignore, '/scratch.log\n/odd\\ name\\ \\#1.txt\n')
    assert.equal(sh(dir, 'status', '--porcelain', '--', 'scratch.log', 'odd name #1.txt').trim(), '', 'git really ignores both')
    await assert.rejects(worker.request('scm.ignore', { ...w, path: 'scratch.log' }), /already in .gitignore/)
    for (const path of ['--output=/tmp/x', '../outside', '/etc/passwd']) {
      await assert.rejects(worker.request('scm.ignore', { ...w, path }))
      await assert.rejects(worker.request('scm.copyPath', { ...w, path, relative: false }))
      await assert.rejects(worker.request('scm.reveal', { ...w, path }))
    }
  })
})

test('reports lines added and removed for staged, unstaged and untracked files, and nothing for binaries', async () => {
  await repo(async ({ dir, worker }) => {
    const w = { workspaceId: 'w1' }
    writeFileSync(join(dir, 'a.txt'), 'one\ntwo\nthree\n')            // +2 over "one\n"
    writeFileSync(join(dir, 'staged.txt'), 'x\ny\n'); sh(dir, 'add', 'staged.txt')
    writeFileSync(join(dir, 'new.txt'), 'l1\nl2\nl3')                  // untracked, no final newline: 3 lines
    writeFileSync(join(dir, 'blob.bin'), Buffer.from([0, 1, 2, 3]))
    const st = await worker.request('scm.status', w)
    const by = (list: { path: string; added?: number; removed?: number }[], p: string) => list.find((e) => e.path === p)
    assert.deepEqual([by(st.changes, 'a.txt')?.added, by(st.changes, 'a.txt')?.removed], [2, 0])
    assert.deepEqual([by(st.staged, 'staged.txt')?.added, by(st.staged, 'staged.txt')?.removed], [2, 0])
    assert.deepEqual([by(st.changes, 'new.txt')?.added, by(st.changes, 'new.txt')?.removed], [3, 0])
    assert.equal(by(st.changes, 'blob.bin')?.added, undefined, 'a binary file has no line count')
    writeFileSync(join(dir, 'a.txt'), 'changed\n')                     // one line replaced: +1 −1
    assert.deepEqual([by((await worker.request('scm.status', w)).changes, 'a.txt')?.added, by((await worker.request('scm.status', w)).changes, 'a.txt')?.removed], [1, 1])
  })
})

const commitFile = (dir: string, name: string, text: string, msg: string, author?: string) => {
  writeFileSync(join(dir, name), text); sh(dir, 'add', name)
  sh(dir, ...(author ? ['-c', `user.name=${author}`, '-c', `user.email=${author.toLowerCase()}@x.io`] : []), 'commit', '-q', '-m', msg)
  return sh(dir, 'rev-parse', 'HEAD').trim()
}

async function withRemote(run: (c: { root: string; dir: string; remote: string; worker: Awaited<ReturnType<typeof mountWorker>> }) => Promise<void>) {
  await repo(async ({ root, dir, worker }) => {
    const remote = join(root, 'remote.git')
    sh(root, 'init', '-q', '--bare', '-b', 'main', remote)
    sh(dir, 'remote', 'add', 'origin', 'git@github.com:acme/app.git')
    sh(dir, 'config', `url.${remote}.insteadOf`, 'git@github.com:acme/app.git')
    sh(dir, 'push', '-q', '-u', 'origin', 'main')
    await run({ root, dir, remote, worker })
  })
}

test('marks the commits that are not pushed (and those only the remote has), and filters by author and merges', async () => {
  await withRemote(async ({ dir, worker }) => {
    const w = { workspaceId: 'w1', limit: 50 }
    const one = commitFile(dir, 'a.txt', 'two\n', 'local one', 'Ada')
    const two = commitFile(dir, 'b.txt', 'b\n', 'local two', 'Bob')
    let h = await worker.request('scm.history', w)
    assert.deepEqual(h.outgoingHashes, [two, one], 'both local commits are unpushed, newest first')
    assert.equal(h.incomingHashes.length, 0)
    assert.deepEqual((await worker.request('scm.history', { ...w, author: 'bob' })).items.map((i) => i.subject), ['local two'], 'author filter (case-insensitive)')
    sh(dir, 'push', '-q')
    h = await worker.request('scm.history', w)
    assert.deepEqual(h.outgoingHashes, [], 'after a push nothing is outgoing')
    // A branch that was never published: everything not on a remote counts.
    sh(dir, 'switch', '-q', '-c', 'topic'); const t = commitFile(dir, 'c.txt', 'c\n', 'topic commit')
    assert.deepEqual((await worker.request('scm.history', w)).outgoingHashes, [t])
    // Merge commits can be hidden.
    sh(dir, 'switch', '-q', 'main'); commitFile(dir, 'd.txt', 'd\n', 'main side')
    sh(dir, 'merge', '-q', '--no-ff', '-m', 'merge topic', 'topic')
    assert.ok((await worker.request('scm.history', w)).items.some((i) => i.subject === 'merge topic'))
    assert.ok(!(await worker.request('scm.history', { ...w, hideMerges: true })).items.some((i) => i.subject === 'merge topic'))
    // Incoming: the remote has a commit this branch lacks.
    const other = join(dir, '..', 'other')
    sh(join(dir, '..'), 'clone', '-q', join(dir, '..', 'remote.git'), other)
    for (const [k, v] of [['user.email', 'o@x.io'], ['user.name', 'O']]) sh(other, 'config', k, v)
    const theirs = commitFile(other, 'o.txt', 'o\n', 'from elsewhere'); sh(other, 'push', '-q')
    sh(dir, 'fetch', '-q')
    assert.deepEqual((await worker.request('scm.history', w)).incomingHashes, [theirs])
    assert.ok(typeof (await worker.request('scm.history', w)).fetchedAt === 'number', 'the last fetch time is reported')
  })
})

test('runs GitLens\'s commit actions, refusing unsafe input and anything while an operation is open', async () => {
  await withRemote(async ({ dir, remote, worker }) => {
    const w = { workspaceId: 'w1' }
    const base = sh(dir, 'rev-parse', 'HEAD').trim()
    sh(dir, 'switch', '-q', '-c', 'side'); const side = commitFile(dir, 'side.txt', 's\n', 'side work'); sh(dir, 'switch', '-q', 'main')
    await worker.request('scm.commitAction', { ...w, hash: side, action: 'cherry-pick' })
    assert.equal(sh(dir, 'log', '-1', '--format=%s').trim(), 'side work', 'cherry-picked onto main')
    const head = sh(dir, 'rev-parse', 'HEAD').trim()
    await worker.request('scm.commitAction', { ...w, hash: head, action: 'revert' })
    assert.match(sh(dir, 'log', '-1', '--format=%s').trim(), /^Revert "side work"/)
    const reverted = sh(dir, 'rev-parse', 'HEAD').trim()
    commitFile(dir, 'extra.txt', 'e\n', 'extra work')
    await worker.request('scm.commitAction', { ...w, hash: reverted, action: 'reset', mode: 'soft' })
    assert.equal(sh(dir, 'rev-parse', 'HEAD').trim(), reverted)
    assert.match(sh(dir, 'status', '--porcelain'), /A\s+extra\.txt/, 'soft reset keeps the changes staged')
    await worker.request('scm.commitAction', { ...w, hash: reverted, action: 'reset', mode: 'hard' })
    assert.equal(sh(dir, 'status', '--porcelain').trim(), '', 'hard reset discards them')
    await assert.rejects(worker.request('scm.commitAction', { ...w, hash: base, action: 'reset', mode: 'wild' as 'soft' }), /soft, mixed or hard/)
    await worker.request('scm.commitAction', { ...w, hash: side, action: 'branch', name: 'at-side' })
    assert.equal(sh(dir, 'rev-parse', 'at-side').trim(), side)
    await worker.request('scm.commitAction', { ...w, hash: side, action: 'tag', name: 'v-side' })
    assert.equal(sh(dir, 'rev-parse', 'v-side^{commit}').trim(), side)
    await worker.request('scm.commitAction', { ...w, hash: side, action: 'checkout' })
    assert.equal(sh(dir, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'HEAD', 'HEAD is detached')
    sh(dir, 'switch', '-q', 'main')

    // Push to Here: only the older of two local commits reaches the remote.
    const c1 = commitFile(dir, 'p1.txt', '1\n', 'push one'); commitFile(dir, 'p2.txt', '2\n', 'push two')
    await worker.request('scm.commitAction', { ...w, hash: c1, action: 'push' })
    assert.equal(sh(remote, 'rev-parse', 'main').trim(), c1, 'the remote stops at the chosen commit')

    // Refusals.
    for (const hash of ['--evil', 'zzzz', 'a'.repeat(3)]) await assert.rejects(worker.request('scm.commitAction', { ...w, hash, action: 'revert' }))
    await assert.rejects(worker.request('scm.commitAction', { ...w, hash: base, action: 'nuke' as 'revert' }), /Unknown commit action/)
    await assert.rejects(worker.request('scm.commitAction', { ...w, hash: base, action: 'branch', name: '--bad' }), /Invalid/)
    // A conflicting cherry-pick leaves an operation open, and then nothing else may start.
    sh(dir, 'switch', '-q', '-c', 'x1', base); const x1 = commitFile(dir, 'a.txt', 'x1\n', 'x1')
    sh(dir, 'switch', '-q', 'main'); commitFile(dir, 'a.txt', 'main edit\n', 'main edit')
    await assert.rejects(worker.request('scm.commitAction', { ...w, hash: x1, action: 'cherry-pick' }))
    await assert.rejects(worker.request('scm.commitAction', { ...w, hash: base, action: 'reset', mode: 'hard' }), /Finish or abort the current cherry-pick/)
  })
})

test('builds web links for a commit, the repository at a commit, a file and a branch', async () => {
  await withRemote(async ({ dir, worker }) => {
    const w = { workspaceId: 'w1' }
    const h = sh(dir, 'rev-parse', 'HEAD').trim()
    assert.equal((await worker.request('scm.remoteLink', { ...w, kind: 'commit', hash: h })).url, `https://github.com/acme/app/commit/${h}`)
    assert.equal((await worker.request('scm.remoteLink', { ...w, kind: 'tree', hash: h })).url, `https://github.com/acme/app/tree/${h}`)
    assert.equal((await worker.request('scm.remoteLink', { ...w, kind: 'file', hash: h, path: 'dir/a b.txt' })).url, `https://github.com/acme/app/blob/${h}/dir/a%20b.txt`)
    assert.equal((await worker.request('scm.remoteLink', { ...w, kind: 'branch' })).url, 'https://github.com/acme/app/tree/main')
    await assert.rejects(worker.request('scm.remoteLink', { ...w, kind: 'file', hash: h, path: '../x' }))
    await assert.rejects(worker.request('scm.remoteLink', { ...w, kind: 'commit', hash: '--x' }))
  })
})

test('tells the Commits view about the upstream: its remote, host, whether it exists, and which commits are yours', async () => {
  await withRemote(async ({ dir, remote, worker }) => {
    const w = { workspaceId: 'w1', limit: 50 }
    commitFile(dir, 'a.txt', 'two\n', 'by ada', 'Ada')
    const h = await worker.request('scm.history', w)
    assert.deepEqual([h.hasUpstream, h.upstreamMissing, h.remoteName, h.provider], [true, false, 'origin', 'GitHub'])
    assert.deepEqual(h.items.map((i) => [i.subject, !!i.you]), [['by ada', false], ['base', true]], 'only commits by the configured user are "you"')
    // No upstream at all: the branch can be published.
    sh(dir, 'switch', '-q', '-c', 'fresh')
    const none = await worker.request('scm.history', w)
    assert.deepEqual([none.hasUpstream, none.upstreamMissing, none.remoteName], [false, false, null])
    // The upstream was deleted on the remote: it is "missing", not "up to date".
    sh(dir, 'switch', '-q', 'main'); sh(dir, 'push', '-q'); sh(dir, 'switch', '-q', '-c', 'gone'); sh(dir, 'push', '-q', '-u', 'origin', 'gone')
    sh(remote, 'branch', '-q', '-D', 'gone'); sh(dir, 'fetch', '-q', '--prune')
    const missing = await worker.request('scm.history', w)
    assert.deepEqual([missing.hasUpstream, missing.upstreamMissing, missing.remoteRef], [true, true, null])
  })
})

test('lists commits in git\'s own order, newest first by date, as GitLens does (not grouped by branch)', async () => {
  await repo(async ({ dir, worker }) => {
    const at = (day: number, name: string, file: string, branch?: string) => {
      const date = `2026-01-${String(day).padStart(2, '0')}T12:00:00`
      writeFileSync(join(dir, file), name + '\n'); sh(dir, 'add', file)
      execFileSync('git', ['commit', '-q', '-m', name], { cwd: dir, env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } })
      void branch
    }
    sh(dir, 'switch', '-q', '-c', 'side'); at(2, 's1', 's1.txt'); at(6, 's2', 's2.txt')
    sh(dir, 'switch', '-q', 'main'); at(4, 'm1', 'm1.txt'); at(8, 'm2', 'm2.txt')
    const date = '2026-01-10T12:00:00'
    execFileSync('git', ['merge', '-q', '--no-ff', '-m', 'merge side', 'side'], { cwd: dir, env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } })
    const subjects = (await worker.request('scm.history', { workspaceId: 'w1', limit: 50 })).items.map((i) => i.subject)
    // Date order interleaves the two lines; topological order would have kept s2, s1 together after the merge.
    assert.deepEqual(subjects.slice(0, 4), ['merge side', 'm2', 's2', 'm1'])
    assert.ok(subjects.includes('s1') && subjects.includes('base'))
  })
})

test('commits signed off, staged-only and with everything staged first, as VS Code\'s Commit submenu does', async () => {
  await repo(async ({ dir, worker }) => {
    const w = { workspaceId: 'w1' }
    writeFileSync(join(dir, 'a.txt'), 'two\n'); writeFileSync(join(dir, 'new.txt'), 'n\n')
    await assert.rejects(worker.request('scm.commit', { ...w, message: 'x', amend: false, scope: 'staged' }), /no staged changes/)
    sh(dir, 'add', 'a.txt')
    await worker.request('scm.commit', { ...w, message: 'only staged', amend: false, scope: 'staged', signoff: true })
    assert.match(sh(dir, 'log', '-1', '--format=%B'), /Signed-off-by: T <t@x\.io>/)
    assert.match(sh(dir, 'status', '--porcelain'), /\?\? new\.txt/, 'the unstaged file was left alone')
    await worker.request('scm.commit', { ...w, message: 'everything', amend: false, scope: 'all' })
    assert.equal(sh(dir, 'status', '--porcelain').trim(), '', 'Commit All staged the new file too')
  })
})

test('rebases onto a branch, force-deletes an unmerged one, and starts a branch from another ref', async () => {
  await repo(async ({ dir, worker }) => {
    const w = { workspaceId: 'w1' }
    sh(dir, 'switch', '-q', '-c', 'topic'); writeFileSync(join(dir, 'b.txt'), 'b\n'); sh(dir, 'add', '.'); sh(dir, 'commit', '-q', '-m', 'topic work')
    sh(dir, 'switch', '-q', 'main'); writeFileSync(join(dir, 'c.txt'), 'c\n'); sh(dir, 'add', '.'); sh(dir, 'commit', '-q', '-m', 'main work')
    sh(dir, 'switch', '-q', 'topic')
    await worker.request('scm.branchAction', { ...w, action: 'rebase', name: 'main' })
    assert.equal(sh(dir, 'log', '--format=%s', '-2').trim().split('\n').join('|'), 'topic work|main work', 'topic now sits on top of main')
    await assert.rejects(worker.request('scm.branchAction', { ...w, action: 'rebase', name: 'topic' }), /itself/)
    sh(dir, 'switch', '-q', 'main')
    await worker.request('scm.checkout', { ...w, name: 'from-topic', create: true, from: 'topic' })
    assert.equal(sh(dir, 'rev-parse', 'HEAD').trim(), sh(dir, 'rev-parse', 'topic').trim(), 'the new branch starts at topic')
    sh(dir, 'switch', '-q', 'main')
    await assert.rejects(worker.request('scm.branchAction', { ...w, action: 'delete', name: 'topic' }), /not fully merged|not merged/i)
    await worker.request('scm.branchAction', { ...w, action: 'forceDelete', name: 'topic' })
    assert.ok(!sh(dir, 'branch', '--list', 'topic').includes('topic'))
    await assert.rejects(worker.request('scm.checkout', { ...w, name: 'x', create: true, from: '--force' }), /Invalid branch name/)
  })
})

test('lists refs, deletes remote branches and tags, pushes tags, and pulls, pushes and fetches with a named remote', async () => {
  await repo(async ({ root, dir, worker }) => {
    const w = { workspaceId: 'w1' }
    const bare = join(root, 'remote.git')
    sh(root, 'init', '-q', '--bare', '-b', 'main', bare)
    sh(dir, 'remote', 'add', 'origin', bare); sh(dir, 'push', '-q', '-u', 'origin', 'main')
    sh(dir, 'switch', '-q', '-c', 'side'); sh(dir, 'push', '-q', 'origin', 'side'); sh(dir, 'switch', '-q', 'main')
    await worker.request('scm.tagAction', { ...w, action: 'create', name: 'v2', message: 'release two' })
    assert.match(sh(dir, 'cat-file', '-t', 'v2'), /tag/, 'a message makes an annotated tag')
    await worker.request('scm.tagAction', { ...w, action: 'push' })
    assert.match(sh(bare, 'tag', '--list'), /v2/)
    sh(dir, 'remote', 'set-head', 'origin', 'main')
    const refs = await worker.request('scm.refs', w)
    assert.ok(!refs.remoteBranches.includes('origin'), 'origin/HEAD is not offered as a branch')
    assert.deepEqual(refs.remotes, ['origin']); assert.ok(refs.remoteBranches.includes('origin/side')); assert.deepEqual(refs.tags, ['v2'])
    await worker.request('scm.tagAction', { ...w, action: 'deleteRemote', name: 'v2' })
    assert.equal(sh(bare, 'tag', '--list').trim(), '', 'the tag is gone from the remote')
    await worker.request('scm.branchAction', { ...w, action: 'deleteRemote', name: 'origin/side' })
    assert.ok(!sh(bare, 'branch', '--list').includes('side'), 'the remote branch is gone')
    await assert.rejects(worker.request('scm.branchAction', { ...w, action: 'deleteRemote', name: 'side' }), /remote branch/)

    writeFileSync(join(dir, 'p.txt'), 'p\n'); sh(dir, 'add', '.'); sh(dir, 'commit', '-q', '-m', 'to push')
    await worker.request('scm.sync', { ...w, action: 'push', remote: 'origin' })
    assert.equal(sh(bare, 'rev-parse', 'main').trim(), sh(dir, 'rev-parse', 'HEAD').trim())
    // Rewrite history, then a plain push is refused and the lease-guarded force push is not.
    sh(dir, 'commit', '-q', '--amend', '-m', 'rewritten')
    await assert.rejects(worker.request('scm.sync', { ...w, action: 'push' }))
    await worker.request('scm.sync', { ...w, action: 'push', force: true })
    assert.equal(sh(bare, 'rev-parse', 'main').trim(), sh(dir, 'rev-parse', 'HEAD').trim())
    await worker.request('scm.sync', { ...w, action: 'pull', rebase: true, remote: 'origin', branch: 'main' })
    await worker.request('scm.sync', { ...w, action: 'fetch', all: true, prune: true })
    await worker.request('scm.sync', { ...w, action: 'fetch', remote: 'origin' })
    for (const remote of ['--upload-pack=x', 'a b', '../x']) await assert.rejects(worker.request('scm.sync', { ...w, action: 'pull', remote }), /Invalid remote name/)
    await assert.rejects(worker.request('scm.sync', { ...w, action: 'pull', remote: 'origin', branch: '--force' }), /Invalid branch name/)
  })
})

test('stashes tracked, untracked or staged changes only, and clears every stash', async () => {
  await repo(async ({ dir, worker }) => {
    const w = { workspaceId: 'w1' }
    writeFileSync(join(dir, 'a.txt'), 'edited\n'); writeFileSync(join(dir, 'u.txt'), 'u\n')
    await worker.request('scm.stashPush', { ...w, message: 'tracked', mode: 'tracked' })
    assert.ok(existsSync(join(dir, 'u.txt')), 'tracked mode leaves untracked files')
    assert.equal(readFileSync(join(dir, 'a.txt'), 'utf8'), 'one\n')
    sh(dir, 'stash', 'pop', '-q')
    sh(dir, 'add', 'a.txt')
    await worker.request('scm.stashPush', { ...w, message: 'staged', mode: 'staged' })
    assert.ok(existsSync(join(dir, 'u.txt')))
    assert.equal(readFileSync(join(dir, 'a.txt'), 'utf8'), 'one\n')
    await worker.request('scm.stashPush', { ...w, message: 'rest', mode: 'untracked' })
    assert.ok(!existsSync(join(dir, 'u.txt')), 'untracked mode takes new files too')
    assert.equal(sh(dir, 'stash', 'list').trim().split('\n').length, 2)
    await worker.request('scm.stashApply', { ...w, index: 0, action: 'clear' })
    assert.equal(sh(dir, 'stash', 'list').trim(), '')
  })
})

test('links the repository on its host, and lists, reveals and refuses to remove worktrees it does not know', async () => {
  await repo(async ({ root, dir, worker }) => {
    const w = { workspaceId: 'w1' }
    assert.deepEqual(await worker.request('scm.remoteLink', { ...w, kind: 'repo' }), { url: null }, 'no remote, no link')
    sh(dir, 'remote', 'add', 'origin', 'https://github.com/acme/app.git')
    assert.deepEqual(await worker.request('scm.remoteLink', { ...w, kind: 'repo' }), { url: 'https://github.com/acme/app' })
    const other = join(root, 'linked')
    sh(dir, 'worktree', 'add', '-q', '-b', 'linked', other)
    await assert.rejects(worker.request('scm.worktreeAction', { ...w, path: join(root, 'nowhere'), action: 'remove' }), /not a worktree/)
    await assert.rejects(worker.request('scm.worktreeAction', { ...w, path: dir, action: 'remove' }), /main worktree/)
    await assert.rejects(worker.request('scm.worktreeAction', { ...w, path: other, action: 'nuke' as 'remove' }), /Unknown worktree action/)
    sh(dir, 'worktree', 'lock', other)
    await worker.request('scm.worktreeAction', { ...w, path: other, action: 'unlock' })
    assert.ok(!/locked/.test(sh(dir, 'worktree', 'list', '--porcelain')), 'the worktree was unlocked')
    await assert.rejects(worker.request('scm.worktreeCreate', { ...w, name: '--bad' }), /letters, numbers/)
    await assert.rejects(worker.request('scm.worktreeCreate', { ...w, name: 'ok', base: '--force' }), /Invalid branch name/)
  })
})

test('creates and removes worktrees through the Orca CLI, naming the repository and worktree by path', async () => {
  await repo(async ({ root, dir, worker }) => {
    const w = { workspaceId: 'w1' }
    const log = join(root, 'cli.log'), fake = join(root, 'orca')
    writeFileSync(fake, `#!/bin/sh\necho "$@" >> "${log}"\n`, { mode: 0o755 })
    process.env.ORCA_SCM_CLI = fake
    try {
      await worker.request('scm.worktreeCreate', { ...w, name: 'feature/x', base: 'main' })
      const other = join(root, 'linked')
      sh(dir, 'worktree', 'add', '-q', '-b', 'linked', other)
      await worker.request('scm.worktreeAction', { ...w, path: other, action: 'remove' })
      const lines = readFileSync(log, 'utf8').trim().split('\n')
      assert.match(lines[0]!, new RegExp(`^worktree create --name feature/x --repo path:.*app --base-branch main --activate --json$`))
      assert.match(lines[1]!, /^worktree rm --worktree path:.*linked --json$/)
      await assert.rejects(worker.request('scm.worktreeAction', { ...w, path: dir, action: 'remove' }), /main worktree/)
    } finally {
      delete process.env.ORCA_SCM_CLI
    }
  })
})

test('opens a stash in the commit viewer through a stub', async () => {
  const root = mkdtempSync(join(tmpdir(), 'scm-stash-'))
  const dir = join(root, 'app')
  try {
    sh(root, 'init', '-q', '-b', 'main', dir)
    for (const [k, v] of [['user.email', 't@x.io'], ['user.name', 'T']]) sh(dir, 'config', k, v)
    writeFileSync(join(dir, 'a.txt'), 'one\n'); sh(dir, 'add', '.'); sh(dir, 'commit', '-q', '-m', 'base')
    writeFileSync(join(dir, 'a.txt'), 'stashed\n'); sh(dir, 'stash', 'push', '-q', '-m', 'wip')
    const host = mockHost({ results: { 'workspace.list': { workspaces: [{ id: 'w1', kind: 'worktree', name: 'x', path: dir, branch: 'main', hostId: null }], truncated: false }, 'editor.open': { opened: true } } })
    const worker = await mountWorker(main, { host })
    await worker.request('scm.stashOpen', { workspaceId: 'w1', index: 0 })
    const [open] = host.callsOf('editor.open') as { path: string }[]
    const stub = JSON.parse(readFileSync(join(dir, '.git', 'orca-git-atlas', open!.path.split('/').pop()!), 'utf8'))
    assert.equal(stub.hash, sh(dir, 'rev-parse', 'stash@{0}').trim(), 'the stub names the stash commit')
    await assert.rejects(worker.request('scm.stashOpen', { workspaceId: 'w1', index: 7 }))
    await assert.rejects(worker.request('scm.stashOpen', { workspaceId: 'w1', index: -1 }))
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('renames a stash, copies its patch and compares it with HEAD and the working tree', async () => {
  const root = mkdtempSync(join(tmpdir(), 'scm-stashops-'))
  const dir = join(root, 'app')
  try {
    sh(root, 'init', '-q', '-b', 'main', dir)
    for (const [k, v] of [['user.email', 't@x.io'], ['user.name', 'T']]) sh(dir, 'config', k, v)
    writeFileSync(join(dir, 'a.txt'), 'one\n'); sh(dir, 'add', '.'); sh(dir, 'commit', '-q', '-m', 'base')
    writeFileSync(join(dir, 'a.txt'), 'first\n'); sh(dir, 'stash', 'push', '-q', '-m', 'older')
    writeFileSync(join(dir, 'a.txt'), 'second\n'); sh(dir, 'stash', 'push', '-q', '-m', 'newer')
    const host = mockHost({ results: { 'workspace.list': { workspaces: [{ id: 'w1', kind: 'worktree', name: 'x', path: dir, branch: 'main', hostId: null }], truncated: false }, 'editor.open': { opened: true } } })
    const worker = await mountWorker(main, { host })
    const w = { workspaceId: 'w1' }

    // Rename the older stash (index 1): it comes back on top with the new message and the same content.
    const before = (await worker.request('scm.stashes', w)).stashes
    assert.deepEqual(before.map((s) => s.message), ['newer', 'older'])
    assert.ok(before.every((s) => /^[0-9a-f]{40}$/.test(s.hash)))
    await worker.request('scm.stashRename', { ...w, index: 1, message: 'renamed: with colon' })
    const after = (await worker.request('scm.stashes', w)).stashes
    assert.deepEqual(after.map((s) => s.message), ['renamed: with colon', 'newer'])
    assert.equal(after[0].hash, before[1].hash, 'the renamed stash is the same commit')
    await assert.rejects(worker.request('scm.stashRename', { ...w, index: 0, message: '  ' }))
    await assert.rejects(worker.request('scm.stashRename', { ...w, index: 9, message: 'x' }))

    const patch = await worker.request('scm.stashPatch', { ...w, index: 0 })
    assert.ok(patch.text.includes('-one') && patch.text.includes('+first'))

    // Compare the stash with HEAD, and with the working tree (clean: a.txt is back to "one").
    const head = sh(dir, 'rev-parse', 'HEAD').trim()
    const files = await worker.request('scm.compareFiles', { ...w, from: head, to: after[0].hash })
    assert.deepEqual(files.files.map((f) => f.path), ['a.txt'])
    const diff = await worker.request('scm.compareFileDiff', { ...w, from: head, to: after[0].hash, path: 'a.txt' })
    assert.ok(diff.text.includes('+first'))
    const work = await worker.request('scm.compareFileDiff', { ...w, from: after[0].hash, path: 'a.txt' })
    assert.ok(work.text.includes('-first') && work.text.includes('+one'), 'no `to` means the working tree')

    await worker.request('scm.compareOpen', { ...w, from: 'HEAD', to: after[0].hash, fromLabel: 'HEAD', toLabel: 'stash@{0}' })
    const [open] = host.callsOf('editor.open') as { path: string }[]
    const stub = JSON.parse(readFileSync(join(dir, '.git', 'orca-git-atlas', open!.path.split('/').pop()!), 'utf8'))
    assert.deepEqual([stub.kind, stub.from, stub.to], ['compare', head, after[0].hash], 'HEAD is saved as a full hash')
    await assert.rejects(worker.request('scm.compareOpen', { ...w, from: '--output=x', fromLabel: 'a', toLabel: 'b' }))
    await assert.rejects(worker.request('scm.compareFiles', { ...w, from: 'HEAD' }))
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
