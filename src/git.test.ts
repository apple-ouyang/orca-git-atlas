// Parser and path-safety tests: pure, no Git needed.
import { assert, test } from 'orca/testing'
import { assertSafeBranch, assertSafePaths, parseStatus } from './git'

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
