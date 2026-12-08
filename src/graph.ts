// Lane layout for the commit graph. Pure: the worker computes it so it can be tested without a UI.
// Commits must arrive children-before-parents (`git log --topo-order`).
import type { ScmGraphRow } from 'orca'

/** How many lane colours the panel's palette cycles through. */
const COLORS = 8

type Segment = { from: number; to: number; color: number }

/**
 * One row per commit. `top` draws the upper half of the row (lanes arriving at the dot or passing
 * through), `bottom` the lower half (lanes leaving the dot toward parents, or passing through).
 * Lane numbers are columns; the panel turns them into x positions.
 */
export function layoutGraph(commits: { hash: string; parents: string[] }[]): ScmGraphRow[] {
  let lanes: (string | null)[] = []
  let laneColors: number[] = []
  let nextColor = 0
  const rows: ScmGraphRow[] = []

  for (const commit of commits) {
    const before = lanes.slice()
    const beforeColors = laneColors.slice()

    let lane = before.indexOf(commit.hash)
    let color: number
    if (lane === -1) {
      // A branch tip nobody has pointed at yet: it opens a new lane.
      lane = before.indexOf(null)
      if (lane === -1) lane = before.length
      color = nextColor++ % COLORS
    } else {
      color = beforeColors[lane]
    }

    const top: Segment[] = []
    const bottom: Segment[] = []
    for (let i = 0; i < before.length; i++) {
      if (before[i] === null) continue
      // Every lane waiting for this commit converges on the dot; the others run straight through.
      const arrives = before[i] === commit.hash
      top.push({ from: i, to: arrives ? lane : i, color: beforeColors[i] })
      if (!arrives) bottom.push({ from: i, to: i, color: beforeColors[i] })
    }

    const after = before.map((hash) => (hash === commit.hash ? null : hash))
    const afterColors = beforeColors.slice()
    commit.parents.forEach((parent, index) => {
      let target = after.indexOf(parent)
      if (target === -1) {
        // The first parent carries on in the commit's own lane, so a straight history stays straight.
        target = index === 0 ? lane : after.indexOf(null)
        if (target === -1) target = after.length
        after[target] = parent
        afterColors[target] = index === 0 ? color : nextColor++ % COLORS
      }
      bottom.push({ from: lane, to: target, color: afterColors[target] })
    })

    while (after.length > 0 && after[after.length - 1] === null) {
      after.pop()
      afterColors.pop()
    }
    lanes = after
    laneColors = afterColors
    const width = Math.max(before.length, after.length, lane + 1)
    rows.push({ lane, color, top, bottom, width })
  }
  return rows
}
