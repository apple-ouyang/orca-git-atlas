// Commits section: parsers, then the worker against a real repo with an upstream that has moved.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { dedupeRemoteRefs, parseChanges, parseHistory, remoteCommitUrl } from './commits'
import * as main from './worker'

const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

test('hides a remote pill that only repeats a local branch, unless it is preserved', () => {
  const refs = [
    { id: 'refs/heads/main', name: 'main', category: 'branches' as const },
    { id: 'refs/remotes/origin/main', name: 'origin/main', category: 'remote branches' as const },
    { id: 'refs/remotes/origin/other', name: 'origin/other', category: 'remote branches' as const }
  ]
  assert.deepEqual(dedupeRemoteRefs(refs).map((r) => r.name), ['main', 'origin/other'])
  assert.deepEqual(dedupeRemoteRefs(refs, ['refs/remotes/origin/main']).map((r) => r.name), ['main', 'origin/main', 'origin/other'])
})

test('parses log records, sorts refs by category and survives old-Git decorate output', () => {
  const sep = '\x1f'
  const record = (decorate: string, plain: string) =>
    ['a'.repeat(40), 'Ada', 'a@x.io', '1700000000', '1700000600', 'b'.repeat(40), decorate, plain, 'Subject line\n\nbody text'].join(sep) + '\x1e\n'
  // The worker preserves the upstream's id, which is what keeps `origin/main` next to `main`.
  const modern = parseHistory(
    record('tag: refs/tags/v1\x1dHEAD -> refs/heads/main\x1drefs/remotes/origin/main', ''),
    ['refs/remotes/origin/main']
  )
  assert.deepEqual(modern[0].refs.map((r) => r.category), ['branches', 'remote branches', 'tags'])
  assert.equal(modern[0].subject, 'Subject line')
  assert.equal(modern[0].message, 'Subject line\n\nbody text')
  assert.equal(modern[0].timestamp, 1700000000)
  assert.equal(modern[0].committerTimestamp, 1700000600)
  assert.deepEqual(modern[0].parents, ['b'.repeat(40)])
  const old = parseHistory(record('%(decorate:prefix=,suffix=,separator=\x1d)', 'HEAD -> refs/heads/main, tag: refs/tags/v1'))
  assert.deepEqual(old[0].refs.map((r) => r.name), ['main', 'v1'])
})

test('parses raw and numstat change records, including a rename and a binary file', () => {
  const raw =
    ':100644 100644 aaa bbb M\0src/a.ts\0' +
    ':100644 100644 ccc ddd R097\0old.ts\0new.ts\0' +
    ':000000 100644 000 eee A\0img.png\0' +
    '3\t1\tsrc/a.ts\0' +
    '2\t0\t\0old.ts\0new.ts\0' +
    '-\t-\timg.png\0'
  const files = parseChanges(raw)
  assert.deepEqual(files[0], { path: 'src/a.ts', status: 'M', added: 3, removed: 1 })
  assert.deepEqual(files[1], { path: 'new.ts', oldPath: 'old.ts', status: 'R', added: 2, removed: 0 })
  assert.deepEqual(files[2], { path: 'img.png', status: 'A' })
})

test('builds commit URLs for supported hosts only', () => {
  const h = 'abc1234'
  assert.equal(remoteCommitUrl('git@github.com:acme/app.git', h), 'https://github.com/acme/app/commit/abc1234')
  assert.equal(remoteCommitUrl('https://github.com/acme/app', h), 'https://github.com/acme/app/commit/abc1234')
  assert.equal(remoteCommitUrl('ssh://git@gitlab.com/group/sub/app.git', h), 'https://gitlab.com/group/sub/app/-/commit/abc1234')
  assert.equal(remoteCommitUrl('git@bitbucket.org:acme/app.git', h), 'https://bitbucket.org/acme/app/commits/abc1234')
  assert.equal(remoteCommitUrl('git@selfhosted.example:acme/app.git', h), null)
  assert.equal(remoteCommitUrl('/local/path/repo', h), null)
})

test('lists HEAD history with incoming and outgoing counts, and a commit\'s files with stats', async () => {
  const root = mkdtempSync(join(tmpdir(), 'scm-commits-'))
  try {
    const remote = join(root, 'remote.git')
    const mine = join(root, 'mine')
    const other = join(root, 'other')
    sh(root, 'init', '-q', '--bare', '-b', 'main', remote)
    for (const dir of [mine, other]) {
      sh(root, 'clone', '-q', remote, dir)
      sh(dir, 'config', 'user.email', 't@example.com')
      sh(dir, 'config', 'user.name', 'T')
    }
    writeFileSync(join(mine, 'a.txt'), 'one\ntwo\n')
    sh(mine, 'add', '.')
    sh(mine, 'commit', '-q', '-m', 'base')
    sh(mine, 'push', '-q', '-u', 'origin', 'main')

    // The other clone pushes one commit (incoming for us); we make two local ones (outgoing).
    sh(other, 'pull', '-q', 'origin', 'main')
    writeFileSync(join(other, 'theirs.txt'), 'x\n')
    sh(other, 'add', '.')
    sh(other, 'commit', '-q', '-m', 'their change')
    sh(other, 'push', '-q', 'origin', 'main')
    renameSync(join(mine, 'a.txt'), join(mine, 'b.txt'))
    writeFileSync(join(mine, 'b.txt'), 'one\ntwo\nthree\n')
    sh(mine, 'add', '-A')
    sh(mine, 'commit', '-q', '-m', 'rename and extend')
    writeFileSync(join(mine, 'c.txt'), 'c\n')
    sh(mine, 'add', '.')
    sh(mine, 'commit', '-q', '-m', 'add c')
    sh(mine, 'fetch', '-q')

    const worker = await mountWorker(main, {
      host: mockHost({
        results: {
          'workspace.list': {
            workspaces: [{ id: 'w1', kind: 'worktree', name: 'x', path: mine, branch: 'main', hostId: null }],
            truncated: false
          }
        }
      })
    })
    const w = { workspaceId: 'w1' }

    const history = await worker.request('scm.history', { ...w, limit: 50 })
    assert.deepEqual(history.items.map((i) => i.subject), ['add c', 'rename and extend', 'base'])
    assert.equal(history.currentRef?.name, 'main')
    assert.equal(history.remoteRef?.name, 'origin/main')
    assert.equal(history.incoming, 1)
    assert.equal(history.outgoing, 2)
    assert.equal(history.mergeBase, history.items[2].hash)
    assert.equal(history.hasMore, false)
    // The head commit keeps its upstream pill even though it sits on a different commit here.
    assert.ok(history.items[0].refs.some((r) => r.name === 'main'))

    const small = await worker.request('scm.history', { ...w, limit: 1 })
    assert.equal(small.items.length, 1)
    assert.equal(small.hasMore, true)

    const renamed = await worker.request('scm.commitFiles', { ...w, hash: history.items[1].hash })
    assert.deepEqual(renamed.files, [{ path: 'b.txt', oldPath: 'a.txt', status: 'R', added: 1, removed: 0 }])
    const rootFiles = await worker.request('scm.commitFiles', { ...w, hash: history.items[2].hash })
    assert.deepEqual(rootFiles.files, [{ path: 'a.txt', status: 'A', added: 2, removed: 0 }])

    const patch = await worker.request('scm.commitFileDiff', { ...w, hash: history.items[0].hash, path: 'c.txt' })
    assert.ok(patch.text.includes('+c'))
    const rootPatch = await worker.request('scm.commitFileDiff', { ...w, hash: history.items[2].hash, path: 'a.txt' })
    assert.ok(rootPatch.text.includes('+one'))

    assert.equal((await worker.request('scm.remoteCommitUrl', { ...w, hash: history.items[0].hash })).url, null)
    await assert.rejects(worker.request('scm.commitFiles', { ...w, hash: '--output=/tmp/x' }))
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
