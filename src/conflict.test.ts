// Conflict resolution against real merges in a throwaway repo.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

/** Two branches that both edit a.txt, and one that deletes b.txt while the other edits it. */
function conflictedRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'scm-conflict-'))
  sh(dir, 'init', '-q', '-b', 'main')
  sh(dir, 'config', 'user.email', 't@example.com')
  sh(dir, 'config', 'user.name', 'T')
  writeFileSync(join(dir, 'a.txt'), 'base\n')
  writeFileSync(join(dir, 'b.txt'), 'base\n')
  sh(dir, 'add', '.')
  sh(dir, 'commit', '-q', '-m', 'base')
  sh(dir, 'switch', '-q', '-c', 'topic')
  writeFileSync(join(dir, 'a.txt'), 'topic\n')
  sh(dir, 'rm', '-q', 'b.txt')
  sh(dir, 'commit', '-q', '-am', 'topic change')
  sh(dir, 'switch', '-q', 'main')
  writeFileSync(join(dir, 'a.txt'), 'main\n')
  writeFileSync(join(dir, 'b.txt'), 'main edit\n')
  sh(dir, 'commit', '-q', '-am', 'main change')
  try {
    sh(dir, 'merge', 'topic')
  } catch {
    // The merge stops with conflicts; that is the state under test.
  }
  return dir
}

async function mount(dir: string) {
  return mountWorker(main, {
    host: mockHost({
      results: {
        'workspace.list': {
          workspaces: [{ id: 'w1', kind: 'worktree', name: 'x', path: dir, branch: 'main', hostId: null }],
          truncated: false
        }
      }
    })
  })
}

test('resolves both sides, accepts a deletion, then finishes the merge without a message', async () => {
  const dir = conflictedRepo()
  try {
    const worker = await mount(dir)
    const w = { workspaceId: 'w1' }
    let status = await worker.request('scm.status', w)
    assert.equal(status.operation, 'merge')
    assert.deepEqual(status.conflicts.map((e) => e.path).sort(), ['a.txt', 'b.txt'])

    status = await worker.request('scm.resolve', { ...w, paths: ['a.txt'], side: 'theirs' })
    assert.equal(readFileSync(join(dir, 'a.txt'), 'utf8'), 'topic\n')
    assert.deepEqual(status.conflicts.map((e) => e.path), ['b.txt'])

    // topic deleted b.txt, so taking their side removes the file.
    status = await worker.request('scm.resolve', { ...w, paths: ['b.txt'], side: 'theirs' })
    assert.equal(existsSync(join(dir, 'b.txt')), false)
    assert.deepEqual(status.conflicts, [])

    status = await worker.request('scm.commit', { ...w, message: '', amend: false })
    assert.equal(status.operation, null)
    assert.ok(sh(dir, 'log', '-1', '--format=%s').startsWith('Merge branch'))
    await worker.deactivate()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('keeps our side of a modify/delete conflict, and aborts a merge', async () => {
  const dir = conflictedRepo()
  try {
    const worker = await mount(dir)
    const w = { workspaceId: 'w1' }
    await worker.request('scm.resolve', { ...w, paths: ['b.txt'], side: 'ours' })
    assert.equal(readFileSync(join(dir, 'b.txt'), 'utf8'), 'main edit\n')

    const status = await worker.request('scm.abort', w)
    assert.equal(status.operation, null)
    assert.deepEqual([status.staged, status.changes, status.conflicts], [[], [], []])
    assert.equal(readFileSync(join(dir, 'a.txt'), 'utf8'), 'main\n')

    await assert.rejects(worker.request('scm.abort', w))
    await worker.deactivate()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
