import { assert, test } from 'orca/testing'
import { parseFileHistory, parsePorcelainBlame } from './blame'

const H1 = 'a'.repeat(40)
const H2 = 'b'.repeat(40)
const Z = '0'.repeat(40)

test('parses git blame --porcelain with repeated commit metadata, previous hash, and heatmap scores', () => {
  const sample = [
    `${H1} 1 1 2`,
    'author Ada Lovelace',
    'author-mail <ada@example.com>',
    'author-time 1700000000',
    'summary Initial import',
    'boundary',
    'filename src/a.ts',
    '\tconst a = 1',
    `${H1} 2 2`,
    '\tconst b = 2',
    `${H2} 3 3 1`,
    'author Bob',
    'author-mail <bob@example.com>',
    'author-time 1700100000',
    'summary Update c',
    `previous ${H1} src/old.ts`,
    'filename src/a.ts',
    '\tconst c = 3',
    `${Z} 4 4 1`,
    'author Not Committed Yet',
    'author-mail <not.committed.yet>',
    'author-time 1700200000',
    'summary Version of src/a.ts from index',
    'filename src/a.ts',
    '\tconst d = 4'
  ].join('\n')

  const lines = parsePorcelainBlame(sample)
  assert.equal(lines.length, 4)
  assert.equal(lines[0].author, 'Ada Lovelace')
  assert.equal(lines[0].email, 'ada@example.com')
  assert.equal(lines[0].boundary, true)
  assert.equal(lines[0].heat, 0)
  assert.equal(lines[1].author, 'Ada Lovelace')
  assert.equal(lines[1].content, 'const b = 2')
  assert.equal(lines[2].previousHash, H1)
  assert.equal(lines[2].previousFilename, 'src/old.ts')
  assert.equal(lines[2].heat, 1)
  assert.equal(lines[3].uncommitted, true)
  assert.equal(lines[3].short, 'working')
  assert.equal(lines[3].heat, 1)
})

test('parses single-file history with --follow renames and binary numstat', () => {
  const sample = [
    `\x1e${H2}\x1fBob\x1fbob@example.com\x1f1700100000\x1fRename and tweak\x1f`,
    '5\t2\tsrc/{old.ts => new.ts}',
    `\x1e${H1}\x1fAda\x1fada@example.com\x1f1700000000\x1fAdd file\x1f`,
    '-\t-\tsrc/old.ts'
  ].join('\n')

  const hist = parseFileHistory(sample, 'src/new.ts')
  assert.equal(hist.length, 2)
  assert.equal(hist[0].hash, H2)
  assert.equal(hist[0].path, 'src/new.ts')
  assert.equal(hist[0].added, 5)
  assert.equal(hist[0].removed, 2)
  assert.equal(hist[1].path, 'src/old.ts')
  assert.equal(hist[1].added, undefined)
  assert.equal(hist[1].removed, undefined)
})
