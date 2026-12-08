// Integration tests for Git Atlas's GitLens-aligned worker handlers:
// searchCommits, fileHistory, fileBlame, fileBlameOpen, graphOpen, listFiles, and branch-ref compareOpen.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

const sh = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

function makeRepo() {
  const root = mkdtempSync(join(tmpdir(), 'git-atlas-'))
  const dir = join(root, 'demo')
  sh(root, 'init', '-q', '-b', 'main', dir)
  sh(dir, 'config', 'user.email', 'ada@example.com')
  sh(dir, 'config', 'user.name', 'Ada')
  writeFileSync(join(dir, 'app.ts'), 'export const version = 1\nexport const name = "atlas"\n')
  sh(dir, 'add', '.')
  sh(dir, 'commit', '-q', '-m', 'feat: initial version')
  const firstHash = sh(dir, 'rev-parse', 'HEAD').trim()

  sh(dir, 'checkout', '-q', '-b', 'feature/blame')
  sh(dir, 'config', 'user.email', 'bob@example.com')
  sh(dir, 'config', 'user.name', 'Bob')
  writeFileSync(join(dir, 'app.ts'), 'export const version = 2\nexport const name = "atlas"\nexport const token = "ok"\n')
  sh(dir, 'add', '.')
  sh(dir, 'commit', '-q', '-m', 'fix: bump version and add token')
  const secondHash = sh(dir, 'rev-parse', 'HEAD').trim()
  return { root, dir, firstHash, secondHash }
}

test('searches commits by message, author, file, change, and SHA, and compares branches by name', async () => {
  const { root, dir, firstHash, secondHash } = makeRepo()
  try {
    const host = mockHost({
      results: {
        'workspace.list': {
          workspaces: [{ id: 'w1', kind: 'worktree', name: 'demo', path: dir, branch: 'feature/blame', hostId: null }],
          truncated: false
        },
        'editor.open': { opened: true }
      }
    })
    const worker = await mountWorker(main, { host })

    const byAuthor = await worker.request('scm.searchCommits', { workspaceId: 'w1', query: '@Bob' })
    assert.equal(byAuthor.items.length, 1)
    assert.equal(byAuthor.items[0].hash, secondHash)

    const byChange = await worker.request('scm.searchCommits', { workspaceId: 'w1', query: 'change:token' })
    assert.equal(byChange.items.length, 1)
    assert.equal(byChange.items[0].hash, secondHash)

    const bySha = await worker.request('scm.searchCommits', { workspaceId: 'w1', query: firstHash.slice(0, 7) })
    assert.equal(bySha.items[0].hash, firstHash)

    const files = await worker.request('scm.listFiles', { workspaceId: 'w1', query: 'app' })
    assert.deepEqual(files.files, ['app.ts'])

    const history = await worker.request('scm.fileHistory', { workspaceId: 'w1', path: 'app.ts' })
    assert.equal(history.entries.length, 2)
    assert.equal(history.entries[0].hash, secondHash)
    assert.equal(history.entries[1].hash, firstHash)

    const blame = await worker.request('scm.fileBlame', { workspaceId: 'w1', path: 'app.ts' })
    assert.equal(blame.lines.length, 3)
    assert.equal(blame.lines[0].author, 'Bob')
    assert.equal(blame.lines[1].author, 'Ada')
    assert.equal(blame.lines[2].author, 'Bob')

    await worker.request('scm.fileBlameOpen', { workspaceId: 'w1', path: 'app.ts', tab: 'blame' })
    await worker.request('scm.graphOpen', { workspaceId: 'w1', all: true })
    await worker.request('scm.compareOpen', { workspaceId: 'w1', from: 'main', to: 'feature/blame', fromLabel: 'main', toLabel: 'feature/blame' })

    const opened = host.callsOf('editor.open') as { path: string }[]
    assert.equal(opened.length, 3)
    const blameStub = JSON.parse(readFileSync(join(dir, opened[0].path), 'utf8'))
    assert.equal(blameStub.kind, 'blame')
    assert.equal(blameStub.path, 'app.ts')
    const graphStub = JSON.parse(readFileSync(join(dir, opened[1].path), 'utf8'))
    assert.equal(graphStub.kind, 'graph')
    const cmpStub = JSON.parse(readFileSync(join(dir, opened[2].path), 'utf8'))
    assert.equal(cmpStub.kind, 'compare')
    assert.equal(cmpStub.from, firstHash)
    assert.equal(cmpStub.to, secondHash)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
