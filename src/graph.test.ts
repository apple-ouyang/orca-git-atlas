// Graph lane layout: a straight line, then a merge with a side branch.
import { assert, test } from 'orca/testing'
import { layoutGraph } from './graph'

test('keeps a linear history in one lane', () => {
  const rows = layoutGraph([
    { hash: 'c', parents: ['b'] },
    { hash: 'b', parents: ['a'] },
    { hash: 'a', parents: [] }
  ])
  assert.deepEqual(rows.map((r) => r.lane), [0, 0, 0])
  assert.deepEqual(rows.map((r) => r.width), [1, 1, 1])
  // The newest commit has nothing above it; the root has nothing below it.
  assert.deepEqual(rows[0].top, [])
  assert.deepEqual(rows[2].bottom, [])
})

test('opens a lane for a merge parent and closes it where the branches meet', () => {
  // M merges A (first parent) and B; both descend from R.
  const rows = layoutGraph([
    { hash: 'M', parents: ['A', 'B'] },
    { hash: 'A', parents: ['R'] },
    { hash: 'B', parents: ['R'] },
    { hash: 'R', parents: [] }
  ])
  assert.deepEqual(rows.map((r) => r.lane), [0, 0, 1, 0])
  // M's dot sends one line straight down and one out to lane 1.
  assert.deepEqual(rows[0].bottom.map((s) => [s.from, s.to]), [[0, 0], [0, 1]])
  // A: lane 1 (waiting for B) passes straight through its row.
  assert.ok(rows[1].top.some((s) => s.from === 1 && s.to === 1))
  assert.ok(rows[1].bottom.some((s) => s.from === 1 && s.to === 1))
  // B rejoins R in lane 0, so its lower half bends from lane 1 to lane 0.
  assert.deepEqual(rows[2].bottom.map((s) => [s.from, s.to]), [[0, 0], [1, 0]])
  // R receives both lanes and ends the graph.
  assert.deepEqual(rows[3].top.map((s) => [s.from, s.to]), [[0, 0]])
  assert.equal(rows[3].width, 1)
  // The side branch keeps its own colour for its whole run.
  assert.notEqual(rows[0].bottom[1].color, rows[0].bottom[0].color)
})
