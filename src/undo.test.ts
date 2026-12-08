// Contributor avatars and Undo Commit. Photos come from a fake `fetch`, so nothing leaves the machine.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { avatarUrl, fetchAvatar } from './avatars'
import * as main from './worker'

const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const PNG = Buffer.from('89504e470d0a1a0a', 'hex')

test('picks GitHub for noreply addresses and Gravatar (a generated avatar when unknown) for everything else', () => {
  const md5 = createHash('md5').update('ada@example.com').digest('hex')
  assert.equal(avatarUrl('  Ada@Example.com '), `https://www.gravatar.com/avatar/${md5}?s=64&d=robohash`)
  assert.equal(avatarUrl('12345+ada@users.noreply.github.com'), 'https://avatars.githubusercontent.com/u/12345?s=64')
  assert.equal(avatarUrl('ada@users.noreply.github.com'), 'https://github.com/ada.png?size=64')
  assert.equal(avatarUrl('not an email'), null)
  assert.equal(avatarUrl(''), null)
})

test('turns a photo into a data URI and refuses everything that is not a small image', async () => {
  const reply = (body: Uint8Array | string, init: ResponseInit) => (async () => new Response(body as BodyInit, init)) as unknown as typeof fetch
  assert.equal(await fetchAvatar('https://x', reply(PNG, { headers: { 'content-type': 'image/png' } })), `data:image/png;base64,${PNG.toString('base64')}`)
  assert.equal(await fetchAvatar('https://x', reply('', { status: 404 })), null)
  assert.equal(await fetchAvatar('https://x', reply('<html>', { headers: { 'content-type': 'text/html' } })), null)
  assert.equal(await fetchAvatar('https://x', reply(new Uint8Array(200_000), { headers: { 'content-type': 'image/png' } })), null)
  assert.equal(await fetchAvatar('https://x', (async () => { throw new Error('offline') }) as unknown as typeof fetch), null)
})

test('fetches each author once, remembers "no photo", and never contacts anyone for a bad address', async () => {
  const realFetch = globalThis.fetch
  const urls: string[] = []
  globalThis.fetch = (async (url: string) => {
    urls.push(String(url))
    return String(url).includes('nophoto')
      ? new Response('', { status: 404 })
      : new Response(PNG, { headers: { 'content-type': 'image/png' } })
  }) as unknown as typeof fetch
  try {
    const worker = await mountWorker(main, { host: mockHost() })
    const first = await worker.request('scm.avatars', { emails: ['a@users.noreply.github.com', 'nophoto@gravatar.test', 'junk', 'A@users.noreply.github.com'] })
    assert.ok(first.avatars['a@users.noreply.github.com']?.startsWith('data:image/png;base64,'))
    assert.equal(first.avatars['junk'], null)
    assert.equal(urls.length, 2, 'two real addresses fetched, the duplicate and the junk one not')
    // The "no photo" answer is remembered too: asking again fetches nothing.
    await worker.request('scm.avatars', { emails: ['nophoto@gravatar.test', 'a@users.noreply.github.com'] })
    assert.equal(urls.length, 2)
    await worker.deactivate()
  } finally {
    globalThis.fetch = realFetch
  }
})

function repo() {
  const root = mkdtempSync(join(tmpdir(), 'scm-undo-'))
  const remote = join(root, 'remote.git')
  const dir = join(root, 'repo')
  sh(root, 'init', '-q', '--bare', '-b', 'main', remote)
  sh(root, 'clone', '-q', remote, dir)
  for (const [k, v] of [['user.email', 't@x.io'], ['user.name', 'T']]) sh(dir, 'config', k, v)
  return { root, dir }
}
const mount = (dir: string) => mountWorker(main, {
  host: mockHost({ results: { 'workspace.list': { workspaces: [{ id: 'w1', kind: 'worktree', name: 'x', path: dir, branch: 'main', hostId: null }], truncated: false } } })
})
const commit = (dir: string, file: string, text: string, message: string) => {
  writeFileSync(join(dir, file), text)
  sh(dir, 'add', file)
  sh(dir, 'commit', '-q', '-m', message)
  return sh(dir, 'rev-parse', 'HEAD').trim()
}

test('undoes the latest commit softly: changes stay staged, the message comes back, history moves back one', async () => {
  const { root, dir } = repo()
  try {
    commit(dir, 'a.txt', 'one\n', 'base')
    const second = commit(dir, 'b.txt', 'two\n', 'add b\n\nbecause reasons')
    const worker = await mount(dir)

    // A stale click (some other hash) must not undo whatever is at HEAD now.
    await assert.rejects(worker.request('scm.undoCommit', { workspaceId: 'w1', hash: 'f'.repeat(40) }), /changed/)
    assert.equal(sh(dir, 'rev-parse', 'HEAD').trim(), second)

    const result = await worker.request('scm.undoCommit', { workspaceId: 'w1', hash: second })
    assert.equal(result.undone, true)
    assert.equal(result.message, 'add b\n\nbecause reasons')
    assert.deepEqual(result.status?.staged.map((e) => `${e.letter}:${e.path}`), ['A:b.txt'])
    assert.equal(sh(dir, 'log', '--format=%s').trim(), 'base')
    assert.equal(sh(dir, 'status', '--porcelain').trim(), 'A  b.txt', 'the file is still there, staged')
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('refuses to undo a pushed commit unless forced, and a merge, and mid-operation', async () => {
  const { root, dir } = repo()
  try {
    commit(dir, 'a.txt', 'one\n', 'base')
    sh(dir, 'push', '-q', '-u', 'origin', 'main')
    const pushed = commit(dir, 'b.txt', 'two\n', 'pushed work')
    sh(dir, 'push', '-q')
    const worker = await mount(dir)

    const asked = await worker.request('scm.undoCommit', { workspaceId: 'w1', hash: pushed })
    assert.deepEqual([asked.undone, asked.pushed, asked.message], [false, true, 'pushed work'])
    assert.equal(sh(dir, 'rev-parse', 'HEAD').trim(), pushed, 'nothing moved')

    // A local-only commit on top is not pushed, so it undoes without asking.
    const local = commit(dir, 'c.txt', 'three\n', 'local work')
    assert.equal((await worker.request('scm.undoCommit', { workspaceId: 'w1', hash: local })).undone, true)

    const forced = await worker.request('scm.undoCommit', { workspaceId: 'w1', hash: pushed, force: true })
    assert.deepEqual([forced.undone, forced.pushed], [true, true])
    assert.equal(sh(dir, 'log', '--format=%s').trim(), 'base')

    // Mid-merge: refuse. (MERGE_HEAD is what git itself leaves behind.)
    writeFileSync(join(dir, '.git', 'MERGE_HEAD'), sh(dir, 'rev-parse', 'HEAD'))
    await assert.rejects(worker.request('scm.undoCommit', { workspaceId: 'w1', hash: sh(dir, 'rev-parse', 'HEAD').trim() }), /merge/i)
    rmSync(join(dir, '.git', 'MERGE_HEAD'))

    // A real merge commit: refuse.
    sh(dir, 'switch', '-q', '-c', 'side')
    commit(dir, 's.txt', 's\n', 'side work')
    sh(dir, 'switch', '-q', 'main')
    commit(dir, 'm.txt', 'm\n', 'main work')
    sh(dir, 'merge', '-q', '--no-ff', '-m', 'merge side', 'side')
    const merge = sh(dir, 'rev-parse', 'HEAD').trim()
    await assert.rejects(worker.request('scm.undoCommit', { workspaceId: 'w1', hash: merge }), /merge commit/)
    assert.equal(sh(dir, 'rev-parse', 'HEAD').trim(), merge)
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('undoes the very first commit: the branch becomes unborn and everything is staged', async () => {
  const { root, dir } = repo()
  try {
    const first = commit(dir, 'a.txt', 'one\n', 'first and only')
    const worker = await mount(dir)
    const result = await worker.request('scm.undoCommit', { workspaceId: 'w1', hash: first })
    assert.equal(result.undone, true)
    assert.deepEqual(result.status?.staged.map((e) => e.path), ['a.txt'])
    assert.ok(existsSync(join(dir, 'a.txt')))
    assert.throws(() => sh(dir, 'rev-parse', '--verify', '-q', 'HEAD'))
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
