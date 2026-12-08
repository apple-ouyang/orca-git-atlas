import { assert, test } from 'orca/testing'
import { assertSafeCompareRef, buildSearchLogArgs, isSafeSearchFile, parseSearchQuery } from './search'

test('parses GitLens search qualifiers: message, author, file, change, and #sha', () => {
  const q = parseSearchQuery('message:"fix login" @ada file:src/auth.ts ~sessionToken')
  assert.deepEqual(q.messages, ['fix login'])
  assert.deepEqual(q.authors, ['ada'])
  assert.deepEqual(q.files, ['src/auth.ts'])
  assert.deepEqual(q.changes, ['sessionToken'])
  assert.equal(q.sha, null)

  const shaQ = parseSearchQuery('a1b2c3d4')
  assert.equal(shaQ.sha, 'a1b2c3d4')
  assert.deepEqual(shaQ.messages, [])

  const hashQ = parseSearchQuery('#deadbeef author:bob')
  assert.equal(hashQ.sha, 'deadbeef')
  assert.deepEqual(hashQ.authors, ['bob'])
})

test('builds safe git log args and filters unsafe pathspecs', () => {
  const q = parseSearchQuery('author:--evil file:--upload-pack=x file:src/app.ts change:foo bar baz')
  const args = buildSearchLogArgs(q, 50, '%H')
  assert.ok(args.includes('--author=--evil'))
  assert.ok(args.includes('-Sfoo'))
  assert.ok(args.includes('--grep=bar'))
  assert.ok(args.includes('--grep=baz'))
  assert.ok(args.includes('--all-match'))
  assert.deepEqual(args.slice(-2), ['--', 'src/app.ts'])
  assert.equal(isSafeSearchFile('../etc/passwd'), false)
  assert.equal(isSafeSearchFile('-flag'), false)
  assert.equal(isSafeSearchFile('src/ok/file.ts'), true)
})

test('assertSafeCompareRef allows branches, remotes, tags, HEAD, and SHAs while rejecting flags and ranges', () => {
  assert.equal(assertSafeCompareRef('HEAD'), 'HEAD')
  assert.equal(assertSafeCompareRef('main'), 'main')
  assert.equal(assertSafeCompareRef('origin/feat/search-compare'), 'origin/feat/search-compare')
  assert.equal(assertSafeCompareRef('v1.2.3'), 'v1.2.3')
  assert.equal(assertSafeCompareRef('a1b2c3d4e5f607'), 'a1b2c3d4e5f607')
  assert.throws(() => assertSafeCompareRef('--all'))
  assert.throws(() => assertSafeCompareRef('main..HEAD'))
  assert.throws(() => assertSafeCompareRef('a b'))
  assert.throws(() => assertSafeCompareRef(''))
})
