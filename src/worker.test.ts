// Runs the worker against a real throwaway Git repository, answering workspace.list with its path.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

function sh(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' })
}

test('stage, diff, commit, unstage and discard against a real repo', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'scm-test-'))
  try {
    sh(dir, 'init', '-q', '-b', 'main')
    sh(dir, 'config', 'user.email', 't@example.com')
    sh(dir, 'config', 'user.name', 'T')
    writeFileSync(join(dir, 'a.txt'), 'one\n')
    sh(dir, 'add', 'a.txt')
    sh(dir, 'commit', '-q', '-m', 'init')

    const host = mockHost({
      results: {
        'workspace.list': {
          workspaces: [{ id: 'w1', kind: 'worktree', name: 'x', path: dir, branch: 'main', hostId: null }],
          truncated: false
        }
      }
    })
    const worker = await mountWorker(main, { host })

    writeFileSync(join(dir, 'a.txt'), 'one\ntwo\n')
    writeFileSync(join(dir, 'new.txt'), 'hello\n')
    let status = await worker.request('scm.status', { workspaceId: 'w1' })
    assert.deepEqual(status.changes.map((e) => `${e.letter}:${e.path}`), ['M:a.txt', 'U:new.txt'])

    const diff = await worker.request('scm.diff', { workspaceId: 'w1', path: 'new.txt', staged: false })
    assert.ok(diff.text.includes('+hello'))

    status = await worker.request('scm.stage', { workspaceId: 'w1', paths: ['a.txt'] })
    assert.deepEqual(status.staged.map((e) => e.path), ['a.txt'])

    status = await worker.request('scm.commit', { workspaceId: 'w1', message: 'add two', amend: false })
    assert.deepEqual(status.staged, [])
    assert.equal(sh(dir, 'log', '-1', '--format=%s').trim(), 'add two')

    status = await worker.request('scm.discard', { workspaceId: 'w1', paths: ['new.txt'] })
    assert.deepEqual(status.changes, [])

    status = await worker.request('scm.checkout', { workspaceId: 'w1', name: 'topic', create: true })
    assert.equal(status.branch, 'topic')
    await worker.deactivate()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('collapses untracked folders, skips dir diff, and discards untracked folders with -d', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'scm-untracked-dir-'))
  try {
    sh(dir, 'init', '-q', '-b', 'main')
    sh(dir, 'config', 'user.email', 't@example.com')
    sh(dir, 'config', 'user.name', 'T')
    writeFileSync(join(dir, 'a.txt'), 'one\n')
    sh(dir, 'add', 'a.txt')
    sh(dir, 'commit', '-q', '-m', 'init')

    mkdirSync(join(dir, 'nested', 'sub'), { recursive: true })
    writeFileSync(join(dir, 'nested', 'one.txt'), '1\n')
    writeFileSync(join(dir, 'nested', 'sub', 'two.txt'), '2\n')

    const host = mockHost({
      results: {
        'workspace.list': {
          workspaces: [{ id: 'w1', kind: 'worktree', name: 'x', path: dir, branch: 'main', hostId: null }],
          truncated: false
        }
      }
    })
    const worker = await mountWorker(main, { host })

    const st = await worker.request('scm.status', { workspaceId: 'w1' })
    assert.deepEqual(st.changes.map((e) => `${e.letter}:${e.path}`), ['U:nested/'])

    const diff = await worker.request('scm.diff', { workspaceId: 'w1', path: 'nested/', staged: false })
    assert.deepEqual(diff, { text: '', truncated: false })

    const after = await worker.request('scm.discard', { workspaceId: 'w1', paths: ['nested/'] })
    assert.deepEqual(after.changes, [])
    await worker.deactivate()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
