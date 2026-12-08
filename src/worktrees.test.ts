// Worktree detection: the porcelain parser, then the worker against a repo with a linked worktree.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { parseWorktreeList } from './worktrees'
import * as main from './worker'

const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

test('parses main, linked, detached, locked and bare worktree records', () => {
  const raw = [
    'worktree /r/main\nHEAD aaaaaaaaaaaa\nbranch refs/heads/main',
    'worktree /r/wt\nHEAD bbbbbbbbbbbb\nbranch refs/heads/feat/x\nlocked in use',
    'worktree /r/old\nHEAD cccccccccccc\ndetached\nprunable gitdir file points to non-existent location',
    'worktree /r/bare.git\nbare'
  ].join('\n\n') + '\n'
  const list = parseWorktreeList(raw)
  assert.deepEqual(list.map((w) => w.path), ['/r/main', '/r/wt', '/r/old', '/r/bare.git'])
  assert.equal(list[0].branch, 'main')
  assert.equal(list[1].branch, 'feat/x')
  assert.equal(list[1].locked, true)
  assert.deepEqual([list[2].detached, list[2].prunable, list[2].branch], [true, true, null])
  assert.equal(list[3].bare, true)
})

test('finds linked worktrees, marks the current one, counts changes and maps Orca workspaces', async () => {
  const root = mkdtempSync(join(tmpdir(), 'scm-wt-'))
  try {
    const main1 = join(root, 'main')
    const linked = join(root, 'linked')
    sh(root, 'init', '-q', '-b', 'main', main1)
    sh(main1, 'config', 'user.email', 't@example.com')
    sh(main1, 'config', 'user.name', 'T')
    writeFileSync(join(main1, 'a.txt'), 'one\n')
    sh(main1, 'add', '.')
    sh(main1, 'commit', '-q', '-m', 'base')
    sh(main1, 'worktree', 'add', '-q', '-b', 'topic', linked)
    writeFileSync(join(linked, 'new.txt'), 'x\n')
    writeFileSync(join(linked, 'new2.txt'), 'y\n')

    const worker = await mountWorker(main, {
      host: mockHost({
        results: {
          // Only the linked worktree is open in Orca, so the main one has no workspace to switch to.
          'workspace.list': {
            workspaces: [{ id: 'w-linked', kind: 'worktree', name: 'topic', path: linked, branch: 'topic', hostId: null }],
            truncated: false
          },
          'workspace.open': { opened: true }
        }
      })
    })

    const { worktrees } = await worker.request('scm.worktrees', { workspaceId: 'w-linked' })
    assert.equal(worktrees.length, 2)
    const [first, second] = worktrees
    assert.deepEqual([first.isMain, first.branch, first.isCurrent, first.workspaceId, first.changes], [true, 'main', false, null, 0])
    assert.deepEqual([second.isMain, second.branch, second.isCurrent, second.workspaceId, second.changes], [false, 'topic', true, 'w-linked', 2])
    assert.equal(realpathSync(second.path), realpathSync(linked))

    assert.deepEqual(await worker.request('scm.worktreeOpen', { workspaceId: 'w-linked', target: 'w-linked' }), { opened: true })
    await assert.rejects(worker.request('scm.worktreeOpen', { workspaceId: 'w-linked', target: 'not-a-workspace' }))
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
