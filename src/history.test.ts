// History and stash tests: parser unit tests plus the worker against a real throwaway repo.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { assertSafeHash, assertStashIndex, parseLog, parseStashes } from './history'
import * as main from './worker'

const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' })

test('parses log records with refs and stash list rows', () => {
  const log = parseLog(
    'a'.repeat(40) + '\x1fabc1234\x1fAda\x1fa@x.io\x1f1700000000\x1f1700000900\x1f2 hours ago\x1fHEAD -> main, origin/main\x1f' + 'b'.repeat(40) + '\x1fFix bug\n\nMore details\x1e\n' +
      'b'.repeat(40) + '\x1fdef5678\x1fBob\x1fb@x.io\x1f1690000000\x1f1690000000\x1f3 days ago\x1f\x1f\x1fInitial\x1e\n'
  )
  assert.equal(log.length, 2)
  assert.deepEqual(log[0].parents, ['b'.repeat(40)])
  assert.deepEqual(log[1].parents, [])
  assert.deepEqual(log[0].refs, ['HEAD -> main', 'origin/main'])
  assert.equal(log[0].subject, 'Fix bug')
  assert.equal(log[0].message, 'Fix bug\n\nMore details')
  assert.equal(log[0].email, 'a@x.io')
  assert.equal(log[0].timestamp, 1700000000)
  assert.equal(log[0].committerTimestamp, 1700000900)
  assert.deepEqual(log[1].refs, [])

  const stashes = parseStashes(
    `stash@{0}\x1fOn main: wip: login\x1f5 minutes ago\x1f${'a'.repeat(40)}\x1e\nstash@{1}\x1fWIP on main: abc1234 msg\x1f1 day ago\x1f${'b'.repeat(40)}\x1e\n`
  )
  assert.deepEqual(stashes.map((s) => [s.index, s.message]), [[0, 'wip: login'], [1, 'abc1234 msg']])
  assert.deepEqual(stashes.map((s) => s.hash), ['a'.repeat(40), 'b'.repeat(40)])
})

test('refuses commit ids and stash indexes that are not plain', () => {
  assert.throws(() => assertSafeHash('--output=/tmp/x'))
  assert.throws(() => assertSafeHash('HEAD'))
  assertSafeHash('abc1234')
  assert.throws(() => assertStashIndex(-1))
  assert.throws(() => assertStashIndex(1.5))
  assertStashIndex(0)
})

test('stashes, lists, pops and shows history against a real repo', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'scm-hist-'))
  try {
    sh(dir, 'init', '-q', '-b', 'main')
    sh(dir, 'config', 'user.email', 't@example.com')
    sh(dir, 'config', 'user.name', 'T')
    const worker = await mountWorker(main, {
      host: mockHost({
        results: {
          'workspace.list': {
            workspaces: [{ id: 'w1', kind: 'worktree', name: 'x', path: dir, branch: 'main', hostId: null }],
            truncated: false
          }
        }
      })
    })
    const w = { workspaceId: 'w1' }

    // An unborn branch has no history; that is an empty list, not an error.
    assert.deepEqual((await worker.request('scm.log', { ...w, limit: 30, skip: 0 })).commits, [])

    writeFileSync(join(dir, 'a.txt'), 'one\n')
    sh(dir, 'add', 'a.txt')
    sh(dir, 'commit', '-q', '-m', 'first')
    writeFileSync(join(dir, 'a.txt'), 'one\ntwo\n')
    writeFileSync(join(dir, 'new.txt'), 'untracked\n')

    let status = await worker.request('scm.stashPush', { ...w, message: 'my note' })
    assert.deepEqual([status.staged, status.changes], [[], []])
    const { stashes } = await worker.request('scm.stashes', w)
    assert.deepEqual(stashes.map((s) => s.message), ['my note'])

    status = await worker.request('scm.stashApply', { ...w, index: 0, action: 'pop' })
    assert.deepEqual(status.changes.map((e) => e.path), ['a.txt', 'new.txt'])
    assert.equal(readFileSync(join(dir, 'a.txt'), 'utf8'), 'one\ntwo\n')
    assert.deepEqual((await worker.request('scm.stashes', w)).stashes, [])

    const { commits } = await worker.request('scm.log', { ...w, limit: 30, skip: 0 })
    assert.deepEqual(commits.map((c) => c.subject), ['first'])
    const shown = await worker.request('scm.show', { ...w, hash: commits[0].hash })
    assert.ok(shown.text.includes('+one'))
    await worker.deactivate()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
