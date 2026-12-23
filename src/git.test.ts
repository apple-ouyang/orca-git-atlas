// Parser and path-safety tests: pure, no Git needed.
import { assert, test } from 'orca/testing'
import { assertSafeBranch, assertSafePaths, capStatus, isDirEntryPath, parseStatus } from './git'

test('splits staged, unstaged and untracked rows', () => {
  const raw = '## main...origin/main [ahead 2, behind 1]\0M  a.ts\0 M b.ts\0MM c.ts\0?? new.txt\0'
  const s = parseStatus(raw)
  assert.equal(s.branch, 'main')
  assert.equal(s.upstream, 'origin/main')
  assert.equal(s.ahead, 2)
  assert.equal(s.behind, 1)
  assert.deepEqual(s.staged.map((e) => e.path), ['a.ts', 'c.ts'])
  assert.deepEqual(s.changes.map((e) => e.path), ['b.ts', 'c.ts', 'new.txt'])
  assert.equal(s.changes[2].letter, 'U')
})

test('reads a rename with its source path and conflicts', () => {
  const s = parseStatus('## topic\0R  new.ts\0old.ts\0UU both.ts\0')
  assert.equal(s.upstream, null)
  assert.deepEqual(s.staged, [{ path: 'new.ts', from: 'old.ts', letter: 'R' }])
  assert.deepEqual(s.conflicts, [{ path: 'both.ts', letter: '!' }])
})

test('reads a branch with no commits yet', () => {
  assert.equal(parseStatus('## No commits yet on trunk\0').branch, 'trunk')
})

test('refuses paths and branch names Git would read as options', () => {
  assert.throws(() => assertSafePaths(['--force']))
  assert.throws(() => assertSafePaths(['/etc/passwd']))
  assert.throws(() => assertSafePaths(['a/../../b']))
  assert.throws(() => assertSafePaths([]))
  assertSafePaths(['src/ok file.ts'])
  assert.throws(() => assertSafeBranch('-D'))
  assert.throws(() => assertSafeBranch('a b'))
  assertSafeBranch('feature/login')
})

test('capStatus keeps conflicts, staged, and tracked changes first and enforces UTF-8 byte budget', () => {
  assert.equal(isDirEntryPath('data/experiments/'), true)
  assert.equal(isDirEntryPath('data/experiments/a.txt'), false)

  const small = parseStatus('## main\0 M a.ts\0?? dir/\0')
  assert.equal(capStatus(small, 10_000), small)

  const big = {
    branch: 'main',
    upstream: 'origin/main',
    ahead: 0,
    behind: 0,
    conflicts: [{ path: '冲突.ts', letter: '!' }],
    staged: [{ path: 'staged.ts', letter: 'M' }],
    changes: [
      { path: 'tracked.ts', letter: 'M' },
      ...Array.from({ length: 40 }, (_, i) => ({ path: `未跟踪目录/file-${i}-${'x'.repeat(20)}.txt`, letter: 'U' }))
    ],
    operation: null
  }
  const budget = 600
  const capped = capStatus(big, budget)
  assert.equal(capped.truncated, true)
  assert.deepEqual(capped.totalCounts, { staged: 1, changes: 41, conflicts: 1 })
  assert.ok(Buffer.byteLength(JSON.stringify(capped), 'utf8') <= budget, 'serialized JSON must fit within byte budget')
  assert.deepEqual(capped.conflicts.map((e) => e.path), ['冲突.ts'])
  assert.deepEqual(capped.staged.map((e) => e.path), ['staged.ts'])
  assert.equal(capped.changes[0].path, 'tracked.ts')
  assert.ok(capped.changes.length < big.changes.length)
})
