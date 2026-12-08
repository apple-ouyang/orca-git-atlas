// Opening a commit's diff in the editor: the stub file, where it lives, and the editor.open call.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

function repo(): { root: string; dir: string; hash: string } {
  const root = mkdtempSync(join(tmpdir(), 'scm-open-'))
  const dir = join(root, 'repo')
  sh(root, 'init', '-q', '-b', 'main', dir)
  sh(dir, 'config', 'user.email', 't@example.com')
  sh(dir, 'config', 'user.name', 'T')
  mkdirSync(join(dir, 'a'))
  mkdirSync(join(dir, 'b'))
  writeFileSync(join(dir, 'a', 'x.ts'), 'one\n')
  writeFileSync(join(dir, 'b', 'x.ts'), 'two\n')
  sh(dir, 'add', '.')
  sh(dir, 'commit', '-q', '-m', 'add files\n\nlonger body')
  return { root, dir, hash: sh(dir, 'rev-parse', 'HEAD').trim() }
}

const mount = (workspaces: { id: string; path: string }[]) => {
  const host = mockHost({
    results: {
      'workspace.list': { workspaces: workspaces.map((w) => ({ ...w, kind: 'worktree', name: 'x', branch: 'main', hostId: null })), truncated: false },
      'editor.open': { opened: true }
    }
  })
  return mountWorker(main, { host }).then((worker) => ({ worker, host }))
}

test('opens a commit diff through a stub inside .git, and returns the commit details', async () => {
  const { root, dir, hash } = repo()
  try {
    const { worker, host } = await mount([{ id: 'w1', path: dir }])
    const info = await worker.request('scm.commitInfo', { workspaceId: 'w1', hash })
    assert.deepEqual([info.subject, info.author, info.message], ['add files', 'T', 'add files\n\nlonger body'])

    assert.deepEqual(await worker.request('scm.commitDiffOpen', { workspaceId: 'w1', hash, path: 'a/x.ts' }), { opened: true })
    const [open] = host.callsOf('editor.open') as { workspaceId: string; path: string }[]
    assert.equal(open.workspaceId, 'w1')
    assert.equal(open.path, join('.git', 'orca-git-atlas', `x.ts @ ${hash.slice(0, 7)}.gitatlas`))
    assert.deepEqual(JSON.parse(readFileSync(join(dir, open.path), 'utf8')), { v: 1, workspaceId: 'w1', hash, path: 'a/x.ts' })

    // The stub lives where git never lists it, and the repo stays clean.
    assert.equal(sh(dir, 'status', '--porcelain').trim(), '')

    // Same basename in another folder must get its own stub, or one tab would show the other's file.
    await worker.request('scm.commitDiffOpen', { workspaceId: 'w1', hash, path: 'b/x.ts' })
    const paths = (host.callsOf('editor.open') as { path: string }[]).map((c) => c.path)
    assert.equal(new Set(paths).size, 2)
    assert.equal(JSON.parse(readFileSync(join(dir, paths[1]), 'utf8')).path, 'b/x.ts')
    // Reopening the first file reuses its stub rather than minting another.
    await worker.request('scm.commitDiffOpen', { workspaceId: 'w1', hash, path: 'a/x.ts' })
    assert.equal((host.callsOf('editor.open') as { path: string }[])[2].path, paths[0])

    // No path: the "all files" stub.
    await worker.request('scm.commitDiffOpen', { workspaceId: 'w1', hash })
    const all = (host.callsOf('editor.open') as { path: string }[])[3].path
    assert.ok(all.endsWith(`all files @ ${hash.slice(0, 7)}.gitatlas`))
    assert.equal(JSON.parse(readFileSync(join(dir, all), 'utf8')).path, null)

    await assert.rejects(worker.request('scm.commitDiffOpen', { workspaceId: 'w1', hash: '--output=x' }))
    await assert.rejects(worker.request('scm.commitDiffOpen', { workspaceId: 'w1', hash, path: '../etc/passwd' }))
    await assert.rejects(worker.request('scm.commitDiffOpen', { workspaceId: 'w1', hash: 'f'.repeat(40) }))
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('in a linked worktree, whose .git is a file, the stub goes in a folder git ignores', async () => {
  const { root, dir, hash } = repo()
  try {
    const linked = join(root, 'linked')
    sh(dir, 'worktree', 'add', '-q', '-b', 'topic', linked)
    const { worker, host } = await mount([{ id: 'wl', path: linked }])
    await worker.request('scm.commitDiffOpen', { workspaceId: 'wl', hash, path: 'a/x.ts' })
    const [open] = host.callsOf('editor.open') as { path: string }[]
    assert.equal(open.path, join('.orca-git-atlas', `x.ts @ ${hash.slice(0, 7)}.gitatlas`))
    assert.ok(existsSync(join(linked, open.path)))
    // Excluded locally, so neither worktree sees an untracked folder.
    assert.equal(sh(linked, 'status', '--porcelain').trim(), '')
    assert.equal(sh(dir, 'status', '--porcelain').trim(), '')
    // Opening again must not append the exclude rule twice.
    await worker.request('scm.commitDiffOpen', { workspaceId: 'wl', hash })
    const exclude = readFileSync(join(dir, '.git', 'info', 'exclude'), 'utf8')
    assert.equal(exclude.split('\n').filter((l) => l === '/.orca-git-atlas/').length, 1)
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

const WEEKS_AGO = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)

test('refuses a stub folder that a hostile checkout made a symlink, and never touches what it points at', async () => {
  const { root, dir, hash } = repo()
  try {
    const linked = join(root, 'linked')
    sh(dir, 'worktree', 'add', '-q', '-b', 'topic', linked)
    // The "victim": an ordinary folder outside the repo holding an old file the sweep would delete.
    const victim = join(root, 'victim')
    mkdirSync(victim)
    writeFileSync(join(victim, 'precious.txt'), 'do not delete')
    utimesSync(join(victim, 'precious.txt'), WEEKS_AGO, WEEKS_AGO)
    symlinkSync(victim, join(linked, '.orca-git-atlas'))

    const { worker, host } = await mount([{ id: 'wl', path: linked }])
    await assert.rejects(worker.request('scm.commitDiffOpen', { workspaceId: 'wl', hash, path: 'a/x.ts' }), /plain folder/)
    assert.deepEqual(readdirSync(victim), ['precious.txt'])
    assert.equal(readFileSync(join(victim, 'precious.txt'), 'utf8'), 'do not delete')
    assert.equal(host.callsOf('editor.open').length, 0)
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('sweeps only its own old stubs, and writes around a link planted in a stub\'s place', async () => {
  const { root, dir, hash } = repo()
  try {
    const stubs = join(dir, '.git', 'orca-git-atlas')
    mkdirSync(stubs, { recursive: true })
    const old = (name: string) => { writeFileSync(join(stubs, name), 'x'); utimesSync(join(stubs, name), WEEKS_AGO, WEEKS_AGO) }
    old('stale @ 0000000.gitatlas')
    old('keep-me.txt')
    // A link where the stub for this exact commit and file would go: it must not be written through.
    const target = join(root, 'target.txt')
    writeFileSync(target, 'untouched')
    symlinkSync(target, join(stubs, `x.ts @ ${hash.slice(0, 7)}.gitatlas`))

    const { worker, host } = await mount([{ id: 'w1', path: dir }])
    await worker.request('scm.commitDiffOpen', { workspaceId: 'w1', hash, path: 'a/x.ts' })
    assert.equal(readFileSync(target, 'utf8'), 'untouched')
    assert.ok(!existsSync(join(stubs, 'stale @ 0000000.gitatlas')), 'old stub swept')
    assert.ok(existsSync(join(stubs, 'keep-me.txt')), 'a file that is not a stub is never swept')
    const [open] = host.callsOf('editor.open') as { path: string }[]
    assert.ok(open.path.endsWith('(2).gitatlas'), 'skips the planted link and uses the next name: ' + open.path)
    assert.equal(JSON.parse(readFileSync(join(dir, open.path), 'utf8')).path, 'a/x.ts')
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
