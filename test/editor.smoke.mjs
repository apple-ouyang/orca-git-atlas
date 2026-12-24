// Drives editor/commit-diff.html in jsdom against a mocked `orca` bridge and a stub document.
// Run it with `npm run test:panel` (it follows the panel test).
import { JSDOM, VirtualConsole } from 'jsdom'
import { readFileSync } from 'node:fs'

const html = readFileSync(new URL('../editor/atlas-view.html', import.meta.url), 'utf8')
const errors = []
const check = (cond, msg) => { if (!cond) errors.push('FAILED: ' + msg) }
const tick = () => new Promise((r) => setTimeout(r, 30))
const HASH = 'a'.repeat(40)

const diffText = [
  'diff --git a/src/a.ts b/src/a.ts', 'index 1..2 100644', '--- a/src/a.ts', '+++ b/src/a.ts',
  '@@ -10,5 +10,6 @@ function f()',
  ' keep one', '-const price = 10', '+const price = 12', '+const extra = 1', ' keep two',
  '\\ No newline at end of file'
].join('\n') + '\n'

function mount({ stubText, path = null, files = [], diffs = {}, extra = {} }) {
  const calls = []
  const vc = new VirtualConsole()
  vc.on('jsdomError', (e) => errors.push(String(e.detail || e.message)))
  let onDoc
  const dom = new JSDOM(html, {
    runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) {
      w.scrollTo = () => {}
      w.Element.prototype.scrollIntoView = function () { calls.push(['scrollIntoView', this.id]) }
      w.orca = {
        document: { onDidChange: (fn) => { onDoc = fn; return { dispose() {} } } },
        storage: { get: async () => null, set: async (k, v) => { calls.push(['storage.set', k, v]) } },
        plugin: {
          request: async (name, input) => {
            if (input && JSON.stringify(input, (k, v) => (v === undefined ? '__undefined__' : v)).includes('__undefined__')) errors.push('FAILED: request ' + name + ' carries undefined, which Orca rejects')
            calls.push([name, input])
            if (extra[name]) return extra[name](input)
            if (name === 'scm.commitInfo') return { hash: HASH, short: 'aaaaaaa', subject: 'Fix <i>price</i>', message: 'Fix <i>price</i>\n\nLonger body', author: 'Ada', email: 'a@x.io', timestamp: 1700000000, parents: ['b'.repeat(40)], refs: [] }
            if (name === 'scm.commitFiles') return { files }
            if (name === 'scm.commitFileDiff') { if (input.path === 'boom.ts') throw new Error('git exploded'); return diffs[input.path] ?? { text: diffText, truncated: false } }
            throw new Error('unexpected ' + name)
          }
        }
      }
    }
  })
  const w = dom.window
  return {
    w, d: w.document, calls,
    open: async (text) => { onDoc({ version: 1, readOnly: true, content: { kind: 'text', text } }); await tick(); await tick(); await tick() },
    click: async (sel, n = 0) => { const el = w.document.querySelectorAll(sel)[n]; if (!el) { errors.push('missing: ' + sel); return } el.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); await tick(); await tick() }
  }
}

const files = [
  { path: 'src/a.ts', status: 'M', added: 2, removed: 1 },
  { path: 'src/b.ts', status: 'R', oldPath: 'src/old.ts', added: 0, removed: 0 },
  { path: 'img.png', status: 'A' }
]
const stub = (path) => JSON.stringify({ v: 1, workspaceId: 'w1', hash: HASH, path })

// ---- all files (Open all changes together) ----
{
  const t = mount({ files, diffs: { 'img.png': { text: 'Binary files /dev/null and b/img.png differ\n', truncated: false } } })
  await t.open(stub(null))
  const { d } = t
  check(d.querySelector('.subject').textContent === 'Fix <i>price</i>' && d.querySelector('.subject i') === null, 'subject shown and escaped')
  check(d.querySelector('.meta').textContent.includes('Ada') && d.querySelector('.hash').textContent === 'aaaaaaa', 'author and short hash shown')
  check(d.querySelector('.body').textContent === 'Longer body', 'message body shown without repeating the subject')
  check(d.querySelectorAll('.file').length === 3, 'a section per file')
  check(d.querySelector('.sum').textContent.replace(/\s+/g, ' ').includes('3 files changed +2 −1'), 'summary totals: ' + d.querySelector('.sum').textContent)
  check([...d.querySelectorAll('.file')].every((f) => !f.classList.contains('collapsed')), 'every file is open when no path is given')
  check(d.querySelector('#f1 .path').textContent === 'src/old.ts → src/b.ts', 'a rename shows old and new path')

  // split view: the removed and added line sit on one row; context lines appear on both sides
  const rows = [...d.querySelectorAll('#f0 table.split tr:not(.hunk):not(.meta)')]
  check(rows.length === 4, 'split view aligns -/+ runs into rows (keep, pair, extra add, keep): ' + rows.length)
  const pair = rows[1]
  const cells = pair.querySelectorAll('td')
  check(cells[0].textContent === '11' && cells[1].textContent === 'const price = 10', 'left side holds the removed line with its number')
  check(cells[2].textContent === '11' && cells[3].textContent === 'const price = 12', 'right side holds the added line with its number')
  check(pair.querySelector('mark.d').textContent === '0' && pair.querySelector('mark.a').textContent === '2', 'intra-line highlight marks only the changed characters')
  check(rows[2].querySelector('td.code.empty') !== null && rows[2].querySelectorAll('td')[3].textContent === 'const extra = 1', 'an unpaired addition leaves the left side empty')
  check(rows[0].querySelectorAll('td')[0].textContent === '10' && rows[0].querySelectorAll('td')[2].textContent === '10', 'context line numbered on both sides')
  check(d.querySelector('#f0 tr.meta') !== null, 'no-newline marker kept')
  check(d.querySelector('#f2 .note').textContent.includes('No textual changes'), 'binary file explained')

  // inline mode
  await t.click('[data-mode="inline"]')
  check(d.querySelector('#f0 table.inline') !== null && d.querySelectorAll('#f0 table.inline tr:not(.hunk):not(.meta)').length === 5, 'inline view lists every line once')
  check(t.calls.some(([n, k, v]) => n === 'storage.set' && k === 'diffMode' && v === 'inline'), 'mode is remembered')
  const inlineAdd = d.querySelector('#f0 table.inline td.code.add')
  check(inlineAdd && inlineAdd.textContent === 'const price = 12', 'inline shows the added line')
  await t.click('[data-mode="split"]')
  check(d.querySelector('#f0 table.split') !== null, 'back to split')
}

// ---- opened on one file: others stay collapsed and unloaded ----
{
  const t = mount({ files })
  await t.open(stub('src/b.ts'))
  const { d } = t
  check(d.querySelector('#f1').classList.contains('collapsed') === false, 'the requested file is open')
  check(d.querySelector('#f0').classList.contains('collapsed') && d.querySelector('#f2').classList.contains('collapsed'), 'the other files are collapsed')
  const loaded = t.calls.filter(([n]) => n === 'scm.commitFileDiff').map(([, i]) => i.path)
  check(loaded.length === 1 && loaded[0] === 'src/b.ts', 'only the requested file is fetched up front: ' + loaded.join(','))
  check(t.calls.some(([n, id]) => n === 'scrollIntoView' && id === 'f1'), 'scrolls to the requested file')
  await t.click('#f0 .file-h')
  check(!d.querySelector('#f0').classList.contains('collapsed') && d.querySelector('#f0 table.diff') !== null, 'expanding a collapsed file loads its diff')
  await t.click('#f0 .file-h')
  check(d.querySelector('#f0').classList.contains('collapsed'), 'clicking again collapses it')
}

// ---- errors ----
{
  const t = mount({ files: [{ path: 'boom.ts', status: 'M', added: 1, removed: 0 }] })
  await t.open(stub(null))
  check(t.d.querySelector('#f0 .note.err').textContent === 'git exploded', 'a failing file diff shows its error, not a blank')
  await t.open('not json')
  check(t.d.querySelector('.note.err').textContent.includes('not a commit or pull request stub'), 'a bad stub is explained')
  await t.open(JSON.stringify({ v: 1, workspaceId: 'w1', hash: '--output=x', path: null }))
  check(t.d.querySelector('.note.err') !== null, 'a stub with an unsafe hash is refused')
}


// ---- a changed file in the working tree or the index (clicked in the Changes list) ----
{
  const diff = 'diff --git a/src/a.ts b/src/a.ts\nnew file mode 100644\n--- /dev/null\n+++ b/src/a.ts\n@@ -0,0 +1,2 @@\n+one\n+two\n'
  const t = mount({ extra: { 'scm.diff': (i) => ({ text: i.staged ? diff : diff.replace('+two\n', ''), truncated: false }) } })
  await t.open(JSON.stringify({ v: 1, workspaceId: 'w1', kind: 'work', path: 'src/a.ts', staged: true }))
  const { d } = t
  check(d.querySelector('.subject').textContent === 'a.ts' && d.querySelector('.meta').textContent.includes('Staged changes') && d.querySelector('.meta').textContent.includes('src/a.ts'), 'the header names the file and says staged')
  check(t.calls.some(([n, i]) => n === 'scm.diff' && i.path === 'src/a.ts' && i.staged === true) && !t.calls.some(([n]) => n === 'scm.commitInfo' || n === 'scm.commitFiles'), 'it asks for that file\'s diff, staged, and nothing about commits')
  check(d.querySelector('#f0 .st').textContent === 'A' && d.querySelector('#f0 .stat-add').textContent === '+2', 'letter and counts are worked out from the diff itself')
  check(d.querySelector('#f0 table.split') !== null, 'the diff is drawn in the same split view')
  await t.click('[data-act="refresh"]')
  check(t.calls.filter(([n]) => n === 'scm.diff').length === 2, 'Refresh reads the file again')
  await t.open(JSON.stringify({ v: 1, workspaceId: 'w1', kind: 'work', path: '--evil', staged: false }))
  check(t.d.querySelector('.note.err') !== null, 'a path that looks like an option is refused')
}

// ---- comparing a stash with HEAD or the working tree ----
{
  const A = 'c'.repeat(40), B = 'd'.repeat(40)
  const t = mount({ extra: {
    'scm.compareFiles': () => ({ files: [{ path: 'a.ts', status: 'M', added: 1, removed: 1 }] }),
    'scm.compareFileDiff': () => ({ text: diffText, truncated: false })
  } })
  await t.open(JSON.stringify({ v: 1, workspaceId: 'w1', kind: 'compare', from: A, to: B, fromLabel: 'HEAD', toLabel: 'stash@{0}' }))
  check(t.d.querySelector('.subject').textContent === 'HEAD compared with stash@{0}', 'the title names both sides: ' + t.d.querySelector('.subject')?.textContent)
  check(t.calls.some(([n, i]) => n === 'scm.compareFiles' && i.from === A && i.to === B) && t.calls.some(([n, i]) => n === 'scm.compareFileDiff' && i.path === 'a.ts' && i.from === A && i.to === B), 'files and diffs are read from the two commits')
  const w2 = mount({ extra: { 'scm.compareFiles': () => ({ files: [] }) } })
  await w2.open(JSON.stringify({ v: 1, workspaceId: 'w1', kind: 'compare', from: A, to: null, fromLabel: 'stash@{0}', toLabel: 'Working Tree' }))
  check(w2.calls.some(([n, i]) => n === 'scm.compareFiles' && i.from === A && !('to' in i)), 'no second commit means the working tree (the request leaves `to` out)')
  await w2.open(JSON.stringify({ v: 1, workspaceId: 'w1', kind: 'compare', from: '--output=x', to: null }))
  check(w2.d.querySelector('.note.err') !== null, 'a compare stub with a non-hash side is refused')
}

// ---- staging a hunk or chosen lines from the working-tree diff ----
{
  const text = diffText.replace('\\ No newline at end of file\n', '')
  const hunkList = [{ id: 'h1', header: '@@ -10,5 +10,6 @@ function f()', lines: [] }]
  const applied = []
  const t = mount({ extra: {
    'scm.diff': () => ({ text, truncated: false }),
    'scm.hunks': () => ({ hunks: hunkList }),
    'scm.hunkApply': (i) => { applied.push(i); return {} }
  } })
  await t.open(JSON.stringify({ v: 1, workspaceId: 'w1', kind: 'work', path: 'src/a.ts', staged: false }))
  const { d, w } = t
  // One block here (lines 1-3 of the hunk are a single run of changes): ➜ Revert and + Stage sit in the middle gutter.
  const buttons = [...d.querySelectorAll('td.mid button')].map((x) => x.title)
  check(buttons.join('|') === 'Revert Block|Stage Block', 'the gutter holds Revert and Stage for the block: ' + buttons)
  check(d.querySelectorAll('td.mid .blk').length === 1 && d.querySelector('tr.hunk .blk') === null, 'one button group per change block, none on the hunk header')
  await t.click('[data-bact="stage"]')
  check(applied.length === 1 && applied[0].action === 'stage' && applied[0].path === 'src/a.ts' && applied[0].staged === false && applied[0].edits[0].id === 'h1' && JSON.stringify(applied[0].edits[0].lines) === '[1,2,3]', 'Stage Block stages every line of the block: ' + JSON.stringify(applied[0]))
  check(t.calls.filter(([n]) => n === 'scm.diff').length === 2, 'the diff is read again afterwards')
  await t.click('[data-bact="discard"]')
  check(applied.length === 1 && d.querySelector('[data-bact="discard"]').classList.contains('sure'), 'Revert Block asks for a second click')
  await t.click('[data-bact="discard"]')
  check(applied.length === 2 && applied[1].action === 'discard', 'the second click reverts')

  // Select one added line by its number, then right-click.
  const rows = [...d.querySelectorAll('table.diff tr[data-l]')]
  check(rows.map((r) => r.dataset.l).join('|') === '1,2|3', 'only changed rows carry line indexes (the pair, then the extra add): ' + rows.map((r) => r.dataset.l))
  await t.click('table.diff tr[data-l="3"] td.no')
  const menuAt = async () => { d.querySelector('table.diff tr[data-l="3"] td.code').dispatchEvent(new w.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 })); await tick() }
  await menuAt()
  const labels = [...d.querySelectorAll('#cmenu button')].map((b) => b.textContent)
  check(labels.join('|') === 'Stage Selected Lines|Revert Selected Lines|Copy|Select All', 'right-click menu: ' + labels)
  d.querySelector('[data-cm="stage"]').dispatchEvent(new w.MouseEvent('click', { bubbles: true })); await tick(); await tick()
  const last = applied[applied.length - 1]
  check(last.action === 'stage' && JSON.stringify(last.edits) === '[{"id":"h1","lines":[3]}]' && d.getElementById('cmenu') === null, 'Stage Selected Lines sends just that line: ' + JSON.stringify(last))
  // A selection that spans the pair and the extra line sends all three indexes, sorted.
  const r = d.createRange(); r.setStartBefore(d.querySelector('tr[data-l="1,2"]')); r.setEndAfter(d.querySelector('tr[data-l="3"]'))
  w.getSelection().removeAllRanges(); w.getSelection().addRange(r)
  await menuAt()
  d.querySelector('[data-cm="discard"]').dispatchEvent(new w.MouseEvent('click', { bubbles: true })); await tick()
  check(d.getElementById('cmenu') !== null, 'reverting selected lines asks again before acting')
  d.querySelector('[data-cm="discard"]').dispatchEvent(new w.MouseEvent('click', { bubbles: true })); await tick(); await tick()
  const rev = applied[applied.length - 1]
  check(rev.action === 'discard' && JSON.stringify(rev.edits[0].lines) === '[1,2,3]', 'a multi-row selection sends every changed line: ' + JSON.stringify(rev))

  // Two runs of changes split by a context line are two blocks, each with its own buttons and its own lines.
  const two = 'diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1,5 +1,5 @@\n-a\n+A\n mid\n-b\n+B\n tail\n'
  const tb = mount({ extra: { 'scm.diff': () => ({ text: two, truncated: false }), 'scm.hunks': () => ({ hunks: [{ id: 'h9', header: '@@ -1,5 +1,5 @@', lines: [] }] }), 'scm.hunkApply': (i) => { applied.push(i); return {} } } })
  await tb.open(JSON.stringify({ v: 1, workspaceId: 'w1', kind: 'work', path: 'f', staged: false }))
  const groups = [...tb.d.querySelectorAll('.blk')]
  check(groups.length === 2, 'two blocks, two button groups: ' + groups.length)
  await tb.click('[data-bact="stage"]', 1)
  check(JSON.stringify(applied[applied.length - 1].edits) === '[{"id":"h9","lines":[3,4]}]', 'the second block stages only its own lines: ' + JSON.stringify(applied[applied.length - 1].edits))
  await tb.click('[data-mode="inline"]')
  check(tb.d.querySelectorAll('table.inline td.mid .blk').length === 2, 'inline view keeps the block buttons')

  // A failed apply is reported and the diff is read again.
  const failing = mount({ extra: { 'scm.diff': () => ({ text, truncated: false }), 'scm.hunks': () => ({ hunks: hunkList }), 'scm.hunkApply': () => { throw new Error('This change was edited since it was shown.') } } })
  await failing.open(JSON.stringify({ v: 1, workspaceId: 'w1', kind: 'work', path: 'src/a.ts', staged: false }))
  await failing.click('[data-bact="stage"]')
  check(failing.d.querySelector('.toast.bad')?.textContent.includes('edited since') && failing.calls.filter(([n]) => n === 'scm.diff').length === 2, 'a refused apply says why and refreshes')

  // Staged view: only Unstage; untracked file (no hunks) gets no controls.
  const st = mount({ extra: { 'scm.diff': () => ({ text, truncated: false }), 'scm.hunks': () => ({ hunks: hunkList }), 'scm.hunkApply': (i) => { applied.push(i); return {} } } })
  await st.open(JSON.stringify({ v: 1, workspaceId: 'w1', kind: 'work', path: 'src/a.ts', staged: true }))
  check([...st.d.querySelectorAll('td.mid button')].map((b) => b.title).join('|') === 'Unstage Block', 'the staged view offers Unstage only')
  await st.click('[data-bact="unstage"]')
  check(applied[applied.length - 1].action === 'unstage' && applied[applied.length - 1].staged === true, 'Unstage Block unstages')
  const none = mount({ extra: { 'scm.diff': () => ({ text, truncated: false }), 'scm.hunks': () => ({ hunks: [] }) } })
  await none.open(JSON.stringify({ v: 1, workspaceId: 'w1', kind: 'work', path: 'new.txt', staged: false }))
  check(none.d.querySelector('.blk') === null && none.d.querySelector('table.pick') === null, 'a file without hunks (untracked) has no staging controls')
}

// ---- the branch's changes over a base (opened from the create view) ----
{
  const t = mount({ extra: {
    'scm.rangeFiles': () => ({ files: [{ path: 'src/a.ts', status: 'M', added: 1, removed: 1 }, { path: 'b.ts', status: 'A', added: 3, removed: 0 }] }),
    'scm.rangeFileDiff': (i) => ({ text: diffText, truncated: false })
  } })
  await t.open(JSON.stringify({ v: 1, workspaceId: 'w1', kind: 'range', base: 'develop', path: 'b.ts' }))
  const { d } = t
  check(d.querySelector('.subject').textContent === 'Changes compared with develop', 'the header names the base')
  check(d.querySelectorAll('.file').length === 2 && d.querySelector('#f1').classList.contains('collapsed') === false && d.querySelector('#f0').classList.contains('collapsed'), 'opened on one file: just that one is expanded')
  check(t.calls.some(([n, i]) => n === 'scm.rangeFileDiff' && i.base === 'develop' && i.path === 'b.ts') && !t.calls.some(([n]) => n === 'scm.commitInfo' || n === 'scm.commitFileDiff'), 'it asks for the range, not a commit')
  await t.open(JSON.stringify({ v: 1, workspaceId: 'w1', kind: 'range', base: '--evil' }))
  check(t.d.querySelector('.note.err') !== null, 'an unsafe base is refused')
}

// ---- a pull request ----
{
  const PR_DIFF = 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -3,2 +3,2 @@\n keep\n-const n = 1\n+const n = 2\n'
  const makeDetail = (over = {}) => ({
    pr: { number: 7, title: 'Fix <b>login</b>', url: 'u', state: 'OPEN', draft: true, author: 'ada', head: 'feat/login', base: 'main', updatedAt: '2026-01-02T03:04:05Z', checks: 'failure', review: 'CHANGES_REQUESTED', ...over },
    body: '## Summary\n\nFixes the **login**.\n\n- one\n- [x] two\n\n<!-- template hint -->\n<img src=x onerror="window.pwned=1"> [bad](javascript:alert(1)) [ok](https://github.com/acme) `a<b>`',
    createdAt: '2026-01-01T00:00:00Z', mergeable: 'unknown', additions: 5, deletions: 3,
    files: [{ path: 'src/a.ts', additions: 1, deletions: 1, status: 'M' }, { path: 'img.png', additions: 0, deletions: 0, status: 'A' }, { path: 'gone.ts', additions: 0, deletions: 2, status: 'D' }],
    commits: [{ oid: 'abcdef1234', short: 'abcdef1', subject: 'first change', author: 'ada', date: '2026-01-01T01:00:00Z' }],
    reviews: [
      { author: 'bob', state: 'APPROVED', body: '', at: '2026-01-01T10:00:00Z' },
      { author: 'cy', state: 'CHANGES_REQUESTED', body: 'Please add a test.', at: '2026-01-01T11:00:00Z' },
      { author: 'bob', state: 'COMMENTED', body: 'Nice.', at: '2026-01-01T12:00:00Z' }
    ],
    comments: [],
    checks: [{ name: 'build', state: 'success', url: '' }, { name: 'lint', state: 'failure', url: '' }, { name: 'e2e', state: 'pending', url: '' }],
    labels: ['bug'], reviewers: ['dee']
  })
  const makeTl = (over = {}) => ({
    viewer: 'zed', permission: 'WRITE', canWrite: true, headGone: false, methods: ['merge', 'squash'], deleteBranchOnMerge: false, author: 'ada', createdAt: '2026-01-01T00:00:00Z',
    assignees: ['ada'], milestone: 'v2', reactions: [{ content: 'THUMBS_UP', count: 2 }], truncated: false,
    events: [
      { kind: 'commit', author: 'ada', at: '2026-01-01T01:00:00Z', oid: 'abcdef1234', short: 'abcdef1', subject: 'first change' },
      { kind: 'event', author: 'ada', at: '2026-01-01T02:00:00Z', text: 'marked this pull request as draft' },
      { kind: 'comment', author: 'cy', at: '2026-01-01T03:00:00Z', body: 'Looks **good** to me', reactions: [{ content: 'ROCKET', count: 1 }] },
      { kind: 'review', author: 'bob', at: '2026-01-01T04:00:00Z', state: 'APPROVED', body: '', comments: [{ path: 'src/a.ts', body: 'nit', line: 4 }] },
      { kind: 'event', author: 'zed', at: '2026-01-01T05:00:00Z', text: 'merged commit 02c121d into main' }
    ], ...over
  })
  const ok = () => ({ ok: true })
  const mountPr = (detailOver, tlOver, extra = {}) => {
    const state = { detail: makeDetail(detailOver), tl: makeTl(tlOver), detailCalls: 0 }
    const t = mount({
      extra: {
        'scm.prDetail': () => { state.detailCalls++; return state.detail },
        'scm.prTimeline': () => state.tl,
        'scm.prDiff': () => ({ files: { 'src/a.ts': PR_DIFF }, truncated: false }),
        'scm.prBrowser': () => ({ url: 'https://github.com/acme/app/pull/7' }),
        'scm.prMeta': () => ({ labels: [{ name: 'bug', color: 'd73a4a' }, { name: 'feat', color: '0e8a16' }], users: ['ada', 'bob', 'dee'], milestones: ['v2', 'v3'] }),
        'scm.prRevert': () => ({ number: 99, url: 'https://github.com/acme/app/pull/99' }), 'scm.prDeleteBranch': () => ({ branch: 'feat/login' }), 'scm.copy': () => ({ copied: true }), 'scm.prComment': ok, 'scm.prReview': ok, 'scm.prMerge': ok, 'scm.prSetState': ok, 'scm.prCheckout': () => ({}), 'scm.prEdit': ok, 'scm.openLink': () => ({ opened: true }),
        ...extra
      }
    })
    return Object.assign(t, { s: state })
  }
  const type = async (t, sel, value) => { const el = t.d.querySelector(sel); el.value = value; el.dispatchEvent(new t.w.Event('input', { bubbles: true })); await tick() }
  const called = (t, name) => t.calls.filter(([n]) => n === name)

  const t = mountPr()
  await t.open(JSON.stringify({ v: 1, workspaceId: 'w1', kind: 'pr', number: 7 }))
  const { d } = t
  check(d.querySelector('.subject').textContent === 'Fix <b>login</b>' && d.querySelector('.subject b') === null, 'the title is shown, escaped')
  check(d.querySelector('.stat').textContent === 'Draft' && d.querySelector('.stat.draft svg'), 'a draft pull request says Draft, with its icon')
  const line = [...d.querySelectorAll('.stline .meta-line > span')].map((x) => x.textContent).join(' ').replace(/\s+/g, ' ')
  check(/^#7 · \w*ada opened .+ · 1 comment$/.test(line), 'Orca\'s header line: "#7 · author opened … · N comments": ' + line)
  check(d.querySelector('.titlerow [data-act="copyLink"]') !== null, 'a copy button sits beside the title')
  await t.click('.titlerow [data-act="copyLink"]')
  check(called(t, 'scm.copy')[0]?.[1].text === 'u' && d.querySelector('.toast')?.textContent === 'Link copied' && d.querySelector('.notice') === null, 'it copies the pull request link and says so in a floating notification, not in the page')
  check(d.querySelector('.branches').textContent === 'main ← feat/login', 'base ← head shown: ' + d.querySelector('.branches').textContent)
  const props = d.querySelector('.props').textContent
  check(props.includes('bob') && props.includes('cy') && props.includes('dee') && props.includes('waiting'), 'reviewers: verdicts and who is awaited: ' + props)
  check(props.includes('bug') && props.includes('v2') && props.includes('ada') && props.includes('1 passed, 1 failed (lint), 1 running'), 'labels, milestone, assignees and checks shown')
  check([...d.querySelectorAll('.tabs button')].map((b) => b.textContent.replace(/\s+/g, ' ').trim()).join('|') === 'Conversation 2|Commits 1|Files changed 3', 'three tabs with counts: ' + d.querySelector('.tabs').textContent)
  check(d.querySelectorAll('.file').length === 0 && called(t, 'scm.prDiff').length === 0, 'file changes are not loaded until the Files tab is opened')

  // Markdown is rendered, and nothing in it can run.
  const desc = d.querySelector('.card .md')
  check(desc.querySelector('h2')?.textContent === 'Summary' && desc.querySelector('strong')?.textContent === 'login' && desc.querySelectorAll('li').length === 2, 'the description is rendered as Markdown')
  check(!desc.textContent.includes('template hint'), 'HTML comments from templates are dropped')
  check(d.querySelector('.md img') === null && t.w.pwned === undefined && !d.querySelector('[onerror]'), 'raw HTML in a description is shown as text, never run')
  const links = [...desc.querySelectorAll('a.md-link')]
  check(links.length === 1 && links[0].dataset.href === 'https://github.com/acme' && links[0].getAttribute('href') === '#', 'only https links become links, and none navigates the frame')
  check(desc.querySelector('code')?.textContent === 'a<b>', 'inline code is shown literally')
  check(d.querySelector('.reacts').textContent.includes('👍 2'), 'reactions show')
  await t.click('a.md-link')
  check(called(t, 'scm.openLink')[0]?.[1].url === 'https://github.com/acme', 'a link opens through the worker')

  // Timeline entries, like GitHub's.
  const tlText = d.querySelector('.timeline').textContent
  check(d.querySelectorAll('.timeline .row.commit').length === 1 && tlText.includes('first change') && tlText.includes('abcdef1'), 'commits appear in the timeline with subject and hash')
  await t.click('.timeline .row.commit')
  check(called(t, 'scm.commitDiffOpen').some(([, i]) => i.hash === 'abcdef1234'), 'clicking a commit in the conversation opens its full diff')
  check(tlText.includes('ada marked this pull request as draft') && tlText.includes('zed merged commit 02c121d into main'), 'events read as sentences')
  check(tlText.includes('Looks good to me') && d.querySelector('.timeline .card .md strong')?.textContent === 'good', 'comments render Markdown')
  check(tlText.includes('approved these changes') && tlText.includes('src/a.ts:4') && tlText.includes('nit'), 'reviews show their verdict and line comments')
  check(d.querySelector('.card-h .av.ini') !== null, 'people without a photo get a colored initial')

  // Commits tab.
  await t.click('[data-tab="commits"]')
  check(d.querySelectorAll('.row.commit').length === 1 && d.querySelector('.row.commit').textContent.includes('abcdef1'), 'the Commits tab lists the commits')
  await t.click('.row.commit')
  check(called(t, 'scm.commitDiffOpen').some(([, i]) => i.hash === 'abcdef1234'), 'clicking a commit in the Commits tab opens its full diff')

  // Files tab: loads on demand, split from one whole-PR diff.
  await t.click('[data-tab="files"]')
  await tick(); await tick()
  check(d.querySelectorAll('.file').length === 3 && d.querySelector('.sum').textContent.replace(/\s+/g, ' ').includes('3 files changed +1 −3'), 'files and totals come from the pull request')
  check(d.querySelector('#f0 table.split') !== null && d.querySelector('#f0 .stat-add') !== null, 'the file diff is shown, split from the whole-PR diff')
  check(d.querySelector('#f0').classList.contains('collapsed') === false && d.querySelector('#f1').classList.contains('collapsed') && d.querySelector('#f2').classList.contains('collapsed'), 'only the first file is expanded')
  check(d.querySelector('#expandAll') !== null && !d.querySelector('#expandAll').checked, 'Expand all is offered, unchecked')
  await t.click('#f1 .file-h')
  check(d.querySelector('#f1 .note').textContent.includes('No textual changes'), 'a file opened by hand shows its diff (or why it has none)')
  await t.click('#f1 .file-h')
  const all = d.querySelector('#expandAll'); all.checked = true; all.dispatchEvent(new t.w.Event('change', { bubbles: true })); await tick(); await tick()
  check([...d.querySelectorAll('.file')].every((f) => !f.classList.contains('collapsed')) && d.querySelector('#f2 .st').textContent === 'D' && d.querySelector('#expandAll').checked, 'Expand all opens every file, a deleted one marked D')
  const none = d.querySelector('#expandAll'); none.checked = false; none.dispatchEvent(new t.w.Event('change', { bubbles: true })); await tick()
  check([...d.querySelectorAll('.file')].every((f) => f.classList.contains('collapsed')), 'unchecking collapses them all')
  await t.click('#f0 .file-h')
  check(called(t, 'scm.prDiff').length === 1, 'the whole-PR diff is fetched once, not per file')
  await t.click('[data-mode="inline"]')
  check(d.querySelector('#f0 table.inline') !== null, 'inline mode works for pull requests too')
  check(t.calls.every(([n, i]) => n.startsWith('scm.pr') ? i.number === 7 && i.workspaceId === 'w1' : true) && !t.calls.some(([n]) => n === 'scm.commitInfo'), 'requests name the pull request, not a commit')

  await t.click('[data-act="browser"]')
  check(called(t, 'scm.prBrowser').length === 1, '"Open on GitHub" asks the worker to open the page')
  await t.click('[data-act="refresh"]')
  check(t.s.detailCalls === 2 && d.querySelectorAll('.file').length === 3, 'Refresh reloads the pull request and keeps the tab')

  // Comment, with the draft kept across a refresh.
  await t.click('[data-tab="conv"]')
  check(d.querySelector('#commentBtn').disabled, 'Comment is disabled while empty')
  await type(t, '[data-draft="comment"]', 'Thanks **all**')
  check(!d.querySelector('#commentBtn').disabled, 'typing enables Comment')
  await t.click('[data-act="refresh"]')
  check(d.querySelector('[data-draft="comment"]').value === 'Thanks **all**', 'a half-written comment survives a refresh')
  await t.click('#commentBtn')
  check(JSON.stringify(called(t, 'scm.prComment')[0]?.[1]) === JSON.stringify({ workspaceId: 'w1', number: 7, body: 'Thanks **all**' }), 'Comment sends the text')
  check(d.querySelector('[data-draft="comment"]').value === '' && [...d.querySelectorAll('.toast')].at(-1)?.textContent === 'Comment added.' && d.querySelector('.notice') === null, 'the box clears and the result is announced in a toast')

  // Review.
  await t.click('[data-act="reviewToggle"]')
  await type(t, '[data-draft="review"]', 'Needs work')
  const radio = d.querySelector('input[value="request-changes"]')
  radio.checked = true; radio.dispatchEvent(new t.w.Event('change', { bubbles: true }))
  await t.click('[data-act="review"]')
  check(JSON.stringify(called(t, 'scm.prReview')[0]?.[1]) === JSON.stringify({ workspaceId: 'w1', number: 7, event: 'request-changes', body: 'Needs work' }), 'the review is sent with its verdict')

  // Draft: Ready for review; metadata pickers; title.
  await t.click('[data-act="ready"]')
  check(called(t, 'scm.prSetState')[0]?.[1].action === 'ready', 'Ready for review')
  await t.click('[data-pick="labels"]')
  check(called(t, 'scm.prMeta').length === 1 && d.querySelectorAll('.opt').length === 2 && d.querySelector('.opt .tick').textContent === '✓', 'the label picker lists labels, ticking those applied')
  await t.click('[data-opt="feat"]')
  check(JSON.stringify(called(t, 'scm.prEdit')[0]?.[1].addLabels) === '["feat"]', 'choosing a label adds it')
  await t.click('[data-opt="bug"]')
  check(JSON.stringify(called(t, 'scm.prEdit')[1]?.[1].removeLabels) === '["bug"]', 'choosing an applied label removes it')
  await t.click('[data-pickclose]')
  await t.click('[data-pick="assignees"]'); await t.click('[data-opt="bob"]')
  check(JSON.stringify(called(t, 'scm.prEdit')[2]?.[1].addAssignees) === '["bob"]', 'assignees can be added')
  await t.click('[data-pickclose]')
  await t.click('[data-pick="reviewers"]')
  check(![...d.querySelectorAll('.opt')].some((o) => o.dataset.opt === 'ada'), 'the author cannot be asked to review their own pull request')
  await t.click('[data-opt="dee"]')
  check(JSON.stringify(called(t, 'scm.prEdit')[3]?.[1].removeReviewers) === '["dee"]', 'a requested reviewer can be removed')
  await t.click('[data-pickclose]')
  await t.click('[data-pick="milestone"]'); await t.click('[data-opt="v3"]')
  check(called(t, 'scm.prEdit')[4]?.[1].milestone === 'v3', 'milestone can be set')
  await t.click('[data-pickclose]')
  await t.click('[data-act="editTitle"]')
  d.querySelector('#titleInput').value = 'New title'
  await t.click('[data-act="saveTitle"]')
  check(called(t, 'scm.prEdit')[5]?.[1].title === 'New title', 'the title can be edited')
  await t.click('[data-act="editBody"]')
  await type(t, '[data-draft="body"]', 'Rewritten')
  await t.click('[data-act="saveBody"]')
  check(called(t, 'scm.prEdit')[6]?.[1].body === 'Rewritten', 'the description can be edited')

  // Merge: needs a second click, honours the chosen method.
  const m = mountPr({ draft: false, mergeable: 'yes', checks: 'success', review: 'APPROVED' }, { author: 'ada', viewer: 'zed' })
  await m.open(JSON.stringify({ v: 1, workspaceId: 'w1', kind: 'pr', number: 7 }))
  const sel = m.d.querySelector('#mergeMethod')
  sel.value = 'squash'; sel.dispatchEvent(new m.w.Event('change', { bubbles: true }))
  await m.click('[data-act="mergeAsk"]')
  check(called(m, 'scm.prMerge').length === 0 && m.d.querySelector('[data-act="merge"]') !== null, 'merging asks for a second click first')
  await m.click('[data-act="mergeCancel"]')
  await m.click('[data-act="mergeAsk"]')
  await m.click('[data-act="merge"]')
  check(JSON.stringify(called(m, 'scm.prMerge')[0]?.[1]) === JSON.stringify({ workspaceId: 'w1', number: 7, method: 'squash', deleteBranch: false, auto: false, admin: false }), 'merge sends the chosen method')
  await m.click('[data-act="draft"]')
  check(called(m, 'scm.prSetState').at(-1)?.[1].action === 'draft', 'Convert to draft')
  await m.click('[data-act="close"]')
  check(called(m, 'scm.prSetState').at(-1)?.[1].action === 'close', 'Close pull request')

  // The merge box follows what GitHub says about mergeability, in every state.
  const stateBox = async (over, tlOver, mergeState, extra = {}) => {
    const x = mountPr(over, tlOver)
    x.s.detail.mergeState = mergeState; Object.assign(x.s.detail, extra)
    await x.open(JSON.stringify({ v: 1, workspaceId: 'w1', kind: 'pr', number: 7 }))
    return x
  }
  const clean = await stateBox({ draft: false, checks: 'success' }, { permission: 'WRITE' }, 'CLEAN', { checks: [], mergeable: 'yes' })
  check(clean.d.querySelector('[data-act="mergeAsk"][data-mode="merge"]')?.textContent === 'Merge Pull Request' && clean.d.querySelector('.using') && clean.d.querySelector('#mergeMethod'), 'an open pull request has a Merge Pull Request button, "using method" and a method list')
  check(clean.d.querySelector('[data-act="checkout"]') !== null, 'an open pull request can be checked out')
  const behind = await stateBox({ draft: false }, {}, 'BEHIND', { mergeable: 'yes' })
  await behind.click('[data-act="updateBranch"]')
  check(called(behind, 'scm.prSetState')[0]?.[1].action === 'update' && behind.d.querySelector('[data-act="mergeAsk"]') !== null, 'a branch behind its base offers Update branch, and still merging')
  const blocked = await stateBox({ draft: false }, { permission: 'WRITE' }, 'BLOCKED', { mergeable: 'yes' })
  check(blocked.d.querySelector('[data-act="mergeAsk"][data-mode="merge"]') === null && blocked.d.querySelector('[data-act="mergeAsk"][data-mode="auto"]') !== null && blocked.d.querySelector('[data-mode="admin"]') === null, 'a blocked pull request offers auto-merge, and no admin override without admin rights')
  await blocked.click('[data-mode="auto"]'); await blocked.click('[data-act="merge"][data-mode="auto"]')
  check(called(blocked, 'scm.prMerge')[0]?.[1].auto === true && called(blocked, 'scm.prMerge')[0]?.[1].admin === false, 'auto-merge is requested after confirmation')
  const admin = await stateBox({ draft: false }, { permission: 'ADMIN' }, 'BLOCKED', { mergeable: 'yes' })
  await admin.click('[data-mode="admin"]'); await admin.click('[data-act="merge"][data-mode="admin"]')
  check(called(admin, 'scm.prMerge')[0]?.[1].admin === true, 'an admin can merge past requirements, after confirming')
  const auto = await stateBox({ draft: false }, {}, 'BLOCKED', { mergeable: 'yes', autoMerge: true })
  await auto.click('[data-act="autoOff"]')
  check(called(auto, 'scm.prSetState')[0]?.[1].action === 'autoOff' && auto.d.querySelector('[data-mode="auto"]') === null, 'with auto-merge on, it can be turned off')
  const unstable = await stateBox({ draft: false }, {}, 'UNSTABLE', { mergeable: 'yes' })
  check(unstable.d.querySelector('[data-act="mergeAsk"][data-mode="merge"]') !== null && unstable.d.querySelector('.mb-line.bad'), 'failing checks warn but do not hide Merge')
  const dirty = await stateBox({ draft: false }, {}, 'DIRTY', { mergeable: 'conflicts' })
  check(dirty.d.querySelector('[data-act="mergeAsk"]') === null && dirty.d.body.textContent.includes('conflicts that must be resolved'), 'conflicts hide Merge and say why')
  const draftBox = await stateBox({ draft: true }, {}, 'DRAFT')
  check(draftBox.d.querySelector('[data-act="ready"]') !== null && draftBox.d.querySelector('[data-act="mergeAsk"]') === null && draftBox.d.querySelector('[data-act="close"]') !== null, 'a draft offers Ready for review and Close, not Merge')
  await clean.click('[data-act="checkout"]')
  check(called(clean, 'scm.prCheckout').length === 1, 'Checkout asks the worker')

  // Someone's own pull request can only be commented on; read-only users cannot merge or edit.
  const own = mountPr({ draft: false }, { author: 'zed', viewer: 'zed' })
  await own.open(JSON.stringify({ v: 1, workspaceId: 'w1', kind: 'pr', number: 7 }))
  await own.click('[data-act="reviewToggle"]')
  check([...own.d.querySelectorAll('input[name="rev"]')].map((r) => r.value).join() === 'comment', 'you cannot approve your own pull request')
  const ro = mountPr({ draft: false, mergeable: 'yes' }, { canWrite: false, permission: 'READ', viewer: 'zed', author: 'ada' })
  await ro.open(JSON.stringify({ v: 1, workspaceId: 'w1', kind: 'pr', number: 7 }))
  check(ro.d.querySelector('[data-act="mergeAsk"]') === null && ro.d.querySelector('[data-pick]') === null && ro.d.querySelector('[data-act="close"]') === null, 'without write access there is no merge, picker or close')

  // Closed and merged states.
  const closed = mountPr({ state: 'CLOSED', draft: false })
  await closed.open(JSON.stringify({ v: 1, workspaceId: 'w1', kind: 'pr', number: 7 }))
  await closed.click('[data-act="reopen"]')
  check(called(closed, 'scm.prSetState')[0]?.[1].action === 'reopen', 'a closed pull request can be reopened')
  const merged = mountPr({ state: 'MERGED', draft: false })
  await merged.open(JSON.stringify({ v: 1, workspaceId: 'w1', kind: 'pr', number: 7 }))
  check(merged.d.querySelector('.stat').textContent === 'Merged' && merged.d.querySelector('.stat.merged') && merged.d.querySelector('[data-act="reopen"]') === null && merged.d.body.textContent.includes('Pull request successfully merged.'), 'a merged pull request says so and cannot be reopened')
  check(!/#(a371f7|8957e5|238636)/i.test(merged.d.documentElement.innerHTML) && merged.d.querySelector('.mergebox.merged') === null, 'no purple or green is used for merged')
  check(merged.d.querySelector('.row.ev .ic svg') !== null && !merged.d.body.textContent.includes('⑂') && merged.d.querySelector('.row.commit .ic svg') !== null, 'rows use drawn icons, not text glyphs')
  // Revert is on the merge row and takes a second click; Delete Branch is only for merged pull requests and also takes two.
  check(merged.d.querySelector('.row.ev [data-act="revertAsk"]') !== null, 'Revert sits on the merge row')
  await merged.click('[data-act="revertAsk"]')
  check(called(merged, 'scm.prRevert').length === 0, 'Revert asks first')
  await merged.click('[data-act="revert"]')
  check(called(merged, 'scm.prRevert').length === 1 && called(merged, 'scm.prOpen')[0]?.[1].number === 99, 'a revert opens the new pull request')
  await merged.click('[data-act="deleteAsk"]')
  check(called(merged, 'scm.prDeleteBranch').length === 0, 'Delete Branch asks first')
  await merged.click('[data-act="deleteBranch"]')
  check(called(merged, 'scm.prDeleteBranch').length === 1, 'Delete Branch deletes after confirmation')
  check(merged.d.querySelector('[data-act="deleteAsk"]') === null && merged.d.body.textContent.includes('branch has been deleted'), 'and the button goes away')
  check(t.d.querySelector('[data-act="deleteAsk"]') === null && closed.d.querySelector('[data-act="deleteAsk"]') === null && closed.d.querySelector('[data-act="revertAsk"]') === null, 'neither Delete Branch nor Revert shows on open or merely closed pull requests')
  const gone = mountPr({ state: 'MERGED', draft: false }, { headGone: true })
  await gone.open(JSON.stringify({ v: 1, workspaceId: 'w1', kind: 'pr', number: 7 }))
  check(gone.d.querySelector('[data-act="deleteAsk"]') === null, 'no Delete Branch when the branch is already gone (or is a fork\'s)')

  check(merged.d.querySelector('[data-act="checkout"]') === null && closed.d.querySelector('[data-act="checkout"]') === null, 'merged and closed pull requests are not checked out from here')

  // A failing action is reported, not swallowed; a failing conversation does not hide the files.
  const bad = mountPr({}, {}, { 'scm.prComment': () => { throw new Error('GitHub said no') } })
  await bad.open(JSON.stringify({ v: 1, workspaceId: 'w1', kind: 'pr', number: 7 }))
  await type(bad, '[data-draft="comment"]', 'x')
  await bad.click('#commentBtn')
  check(bad.d.querySelector('.notice.err')?.textContent === 'GitHub said no' && bad.d.querySelector('[data-draft="comment"]').value === 'x', 'an error is shown and the text is kept')
  const noTl = mountPr({}, {}, { 'scm.prTimeline': () => { throw new Error('missing scope') } })
  await noTl.open(JSON.stringify({ v: 1, workspaceId: 'w1', kind: 'pr', number: 7 }))
  check(noTl.d.querySelector('.note.err').textContent.includes('missing scope') && noTl.d.querySelector('.subject') !== null, 'a conversation that fails to load is explained, the rest still works')

  await t.open(JSON.stringify({ v: 1, workspaceId: 'w1', kind: 'pr', number: 0 }))
  check(t.d.querySelector('.note.err') !== null, 'a pull request stub with a bad number is refused')
  await t.open(JSON.stringify({ v: 1, workspaceId: 'w1', kind: 'pr', number: '7; rm' }))
  check(t.d.querySelector('.note.err') !== null, 'and so is a non-numeric one')
}

// ---- Git Atlas: File Blame & File History view ----
{
  const prevHash = 'b'.repeat(40)
  const t = mount({
    stubText: JSON.stringify({ v: 1, workspaceId: 'w1', kind: 'blame', path: 'src/a.ts', rev: 'HEAD', tab: 'blame' }),
    extra: {
      'scm.fileBlame': (i) => ({
        path: i.path,
        rev: i.rev === prevHash ? prevHash : HASH,
        truncated: false,
        lines: [
          { line: 1, content: 'const price = 12', hash: i.rev === prevHash ? prevHash : HASH, short: (i.rev === prevHash ? prevHash : HASH).slice(0, 7), author: 'Ada', email: 'a@x.io', timestamp: 1700000000, summary: 'Fix price', previousHash: i.rev === prevHash ? null : prevHash, previousFilename: 'src/a.ts', boundary: false, uncommitted: false, heat: 1 }
        ]
      }),
      'scm.fileHistory': () => ({
        entries: [{ hash: HASH, short: 'aaaaaaa', subject: 'Fix price', author: 'Ada', email: 'a@x.io', timestamp: 1700000000, path: 'src/a.ts', added: 2, removed: 1 }],
        hasMore: false
      }),
      'scm.commitDiffOpen': () => ({ opened: true })
    }
  })
  await t.open(JSON.stringify({ v: 1, workspaceId: 'w1', kind: 'blame', path: 'src/a.ts', rev: 'HEAD', tab: 'blame' }))
  check(t.d.querySelectorAll('table.blame tr').length === 1, 'File Blame renders annotated code lines with heatmap')
  await t.click('tr[data-act="blameSelect"]')
  check(t.d.querySelector('.blame-card') !== null && t.d.querySelector('[data-act="blameEarlier"]') !== null, 'clicking a line shows the GitLens commit card and Earlier change button')
  await t.click('[data-act="blameEarlier"]')
  check(t.calls.some(([n, i]) => n === 'scm.fileBlame' && i.rev === prevHash), 'Earlier change walks back to the previous commit')
  await t.click('[data-act="blameTab"][data-tab="history"]')
  check(t.d.querySelectorAll('.fh-item').length === 1, 'File History tab lists commits for the file')
  await t.click('.fh-head')
  check(t.d.querySelector('.fh-item table.diff') !== null, 'clicking a file history entry expands its diff in place')
}

// ---- Git Atlas: Full-width Commit Graph view ----
{
  const t = mount({
    stubText: JSON.stringify({ v: 1, workspaceId: 'w1', kind: 'graph', all: true, repoName: 'demo' }),
    files: [{ path: 'src/a.ts', status: 'M', added: 2, removed: 1 }],
    extra: {
      'scm.log': () => ({
        commits: [{ hash: HASH, short: 'aaaaaaa', author: 'Ada', date: '1 hour ago', refs: ['HEAD -> main'], parents: ['b'.repeat(40)], subject: 'Fix price' }],
        graph: [{ lane: 0, color: 0, top: [], bottom: [], width: 1 }]
      }),
      'scm.searchCommits': () => ({
        items: [{ hash: HASH, short: 'aaaaaaa', author: 'Ada', email: 'a@x.io', timestamp: 1700000000, refs: [], parents: [], subject: 'Fix price' }],
        hasMore: false
      }),
      'scm.commitDiffOpen': () => ({ opened: true }),
      'scm.fileBlameOpen': () => ({ opened: true })
    }
  })
  await t.open(JSON.stringify({ v: 1, workspaceId: 'w1', kind: 'graph', all: true, repoName: 'demo' }))
  await tick()
  check(t.d.querySelectorAll('.g-row').length === 1 && t.d.querySelector('.graph-inspector .gi-file') !== null, 'Full Commit Graph shows graph rows beside the commit inspector without replacing the graph')
  check(t.d.querySelector('.gi-diff table.diff') !== null, 'selecting a commit auto-loads its first changed file diff beside the graph')
}

// ---- Git Atlas: Working-tree inline editing + auto-save (and read-only enforcement on staged/committed) ----
{
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  let disk = ['line1', 'line2', 'const price = 12', 'const extra = 1', 'line5'].join('\n') + '\n'
  let diskHash = 'h0'
  const writes = []
  const makeDiff = () => {
    const ls = disk.replace(/\n$/, '').split('\n')
    const body = ls.map((l, idx) => idx === 2 ? `-const price = 10\n+${l}` : (idx === 3 ? `+${l}` : ` ${l}`)).join('\n')
    return `diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,4 +1,${ls.length} @@\n${body}\n`
  }
  const t = mount({
    extra: {
      'scm.diff': () => ({ text: makeDiff(), truncated: false }),
      'scm.hunks': () => ({ hunks: [] }),
      'scm.open': () => ({ opened: true }),
      'scm.readFile': (i) => i.staged ? { editable: false, reason: 'read_only' } : { editable: true, text: disk, eol: '\n', hash: diskHash },
      'scm.writeFile': (i) => {
        if (i.staged) throw new Error('Staged or committed views are read-only.')
        writes.push(i)
        disk = i.text
        diskHash = 'h' + writes.length
        return { saved: true, hash: diskHash }
      }
    }
  })
  await t.open(JSON.stringify({ v: 1, workspaceId: 'w1', kind: 'work', path: 'src/a.ts', staged: false }))
  const { d, w } = t

  // Split view: right-side cells are editable, left-side cells are read-only, save badge & Edit File button appear.
  const editCells = [...d.querySelectorAll('td.code.editable[data-edit-line]')]
  check(editCells.length === 5, 'working-tree split diff marks every right-side line editable: ' + editCells.length)
  check(editCells.every((c) => c.getAttribute('contenteditable') === 'plaintext-only'), 'editable cells use plaintext-only contenteditable')
  check(d.querySelectorAll('td.code.del[contenteditable]').length === 0, 'left-side deleted cells are never editable')
  check(d.querySelector('#saveBadge')?.textContent === 'Auto-save', 'save badge shows Auto-save initially')
  check(d.querySelector('[data-mode="edit"]') !== null, 'working-tree diff offers Edit File mode')

  // Typing in line 3 triggers debounced auto-save and updates badge to Saved.
  const line3 = d.querySelector('td.code.editable[data-edit-line="3"]')
  line3.textContent = 'const price = 99'
  line3.dispatchEvent(new w.Event('input', { bubbles: true }))
  check(d.querySelector('#saveBadge')?.textContent === 'Saving…', 'typing shows Saving… status')
  await wait(550)
  check(writes.length === 1 && writes[0].text.includes('const price = 99') && writes[0].expectedHash === 'h0', 'debounced auto-save writes updated file with expectedHash: ' + JSON.stringify(writes[0]))
  check(d.querySelector('#saveBadge')?.textContent === 'Saved', 'badge updates to Saved after write')

  // Pressing Enter splits the line and auto-saves immediately.
  const line3Again = d.querySelector('td.code.editable[data-edit-line="3"]')
  line3Again.focus()
  const rEnter = d.createRange()
  rEnter.setStart(line3Again.firstChild, 11)
  rEnter.collapse(true)
  w.getSelection().removeAllRanges(); w.getSelection().addRange(rEnter)
  line3Again.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  await tick(); await tick(); await tick()
  check(writes.length === 2 && disk.split('\n')[2] === 'const price' && disk.split('\n')[3] === ' = 99', 'Enter splits line and auto-saves immediately: ' + JSON.stringify(disk))

  // Inline mode: added & context lines are editable, deleted lines are NOT editable.
  await t.click('[data-mode="inline"]')
  check(d.querySelectorAll('table.inline td.code.editable[data-edit-line]').length > 0, 'inline working-tree view keeps current lines editable')
  check(d.querySelectorAll('table.inline td.code.del[contenteditable]').length === 0, 'inline deleted lines are never editable')

  // Full-file Edit mode edits the whole file and auto-saves.
  await t.click('[data-mode="edit"]')
  const ta = d.querySelector('#fullFileEditor')
  check(ta !== null && ta.value === disk, 'Edit File mode loads the full working-tree content')
  ta.value = 'completely replaced\nline two\n'
  ta.dispatchEvent(new w.Event('input', { bubbles: true }))
  ta.dispatchEvent(new w.FocusEvent('focusout', { bubbles: true }))
  await tick(); await tick()
  check(writes.length === 3 && disk === 'completely replaced\nline two\n', 'Edit File auto-saves on blur: ' + JSON.stringify(disk))

  // Open File button in working-tree header flushes pending edit and opens the source file in Orca.
  ta.value = 'flushed before open\n'
  ta.dispatchEvent(new w.Event('input', { bubbles: true }))
  await t.click('header [data-act="openFile"]')
  check(writes.length === 4 && disk === 'flushed before open\n', 'clicking Open File flushes pending edits before opening source file')
  const openCalls = t.calls.filter(([n]) => n === 'scm.open')
  check(openCalls.length === 1 && openCalls[0][1].workspaceId === 'w1' && openCalls[0][1].path === 'src/a.ts', 'Open File calls scm.open with exact workspaceId and path: ' + JSON.stringify(openCalls[0]))

  // Staged diff MUST be strictly read-only: no contenteditable, no Edit File, no save badge, no scm.readFile/writeFile calls,
  // while still allowing Open File to jump to the current file in Orca.
  const stagedCallsBefore = t.calls.length
  await t.open(JSON.stringify({ v: 1, workspaceId: 'w1', kind: 'work', path: 'src/a.ts', staged: true }))
  const stagedCalls = t.calls.slice(stagedCallsBefore)
  check(d.querySelectorAll('[contenteditable]').length === 0, 'staged diff has zero editable cells')
  check(d.querySelector('[data-mode="edit"]') === null && d.querySelector('#saveBadge') === null, 'staged diff hides Edit File and save badge')
  check(!stagedCalls.some(([n]) => n === 'scm.readFile' || n === 'scm.writeFile'), 'staged diff never calls scm.readFile or scm.writeFile')
  await t.click('header [data-act="openFile"]')
  check(t.calls.filter(([n]) => n === 'scm.open').length === 2, 'staged diff header Open File calls scm.open')

  // Commit diff MUST be strictly read-only too, and its per-file Open File button opens the file without toggling collapse.
  const commitCallsBefore = t.calls.length
  await t.open(JSON.stringify({ v: 1, workspaceId: 'w1', hash: HASH, path: 'src/a.ts' }))
  const commitCalls = t.calls.slice(commitCallsBefore)
  check(d.querySelectorAll('[contenteditable]').length === 0, 'commit diff has zero editable cells')
  check(d.querySelector('[data-mode="edit"]') === null && d.querySelector('#saveBadge') === null, 'commit diff hides Edit File and save badge')
  check(!commitCalls.some(([n]) => n === 'scm.readFile' || n === 'scm.writeFile'), 'commit diff never calls scm.readFile or scm.writeFile')
  const commitFileOpen = mount({
    files: [{ path: 'src/a.ts', status: 'M', added: 1, removed: 0 }, { path: 'gone.ts', status: 'D', added: 0, removed: 2 }],
    extra: { 'scm.open': () => ({ opened: true }) }
  })
  await commitFileOpen.open(JSON.stringify({ v: 1, workspaceId: 'w1', hash: HASH, path: null }))
  check(commitFileOpen.d.querySelector('#f0 .file-h [data-act="openFile"]') !== null, 'commit file header shows Open File for existing files')
  check(commitFileOpen.d.querySelector('#f1 .file-h [data-act="openFile"]') === null, 'commit file header hides Open File for deleted files')
  await commitFileOpen.click('#f0 .file-h [data-act="openFile"]')
  check(commitFileOpen.calls.some(([n, i]) => n === 'scm.open' && i.path === 'src/a.ts') && !commitFileOpen.d.querySelector('#f0').classList.contains('collapsed'), 'clicking Open File on commit file header opens source without collapsing section')
}

// ---- Git Atlas P0/P1: context expand, change nav, syntax highlight, conflict resolver, file history compare/restore, graph refs/menu, interactive rebase ----
{
  // 1. Context expand, change jump, syntax highlighting, and per-block conflict resolver.
  let disk = ['top', '<<<<<<< HEAD', 'const a = 1', '=======', 'const a = 2', '>>>>>>> branch', 'bot'].join('\n') + '\n'
  let diskHash = 'cf0'
  const diffContexts = []
  const stagedPaths = []
  const t = mount({
    extra: {
      'scm.diff': (i) => { diffContexts.push(i.context ?? 3); return { text: diffText, truncated: false } },
      'scm.hunks': () => ({ hunks: [] }),
      'scm.readFile': () => ({ editable: true, text: disk, eol: '\n', hash: diskHash }),
      'scm.writeFile': (i) => { disk = i.text; diskHash = 'cf1'; return { saved: true, hash: diskHash } },
      'scm.stage': (i) => { stagedPaths.push(i.paths); return {} }
    }
  })
  await t.open(JSON.stringify({ v: 1, workspaceId: 'w1', kind: 'work', path: 'src/a.ts', staged: false }))
  check(t.d.querySelector('.syn-kw') !== null, 'syntax highlighter marks language keywords in code cells')
  check(t.d.querySelectorAll('.cf-block').length === 1, 'conflict panel renders per-block Accept Current/Incoming/Both controls')
  await t.click('[data-act="navChange"][data-dir="1"]')
  check(t.d.querySelector('tr.chg-start.chg-focus') !== null, 'Next Change button focuses the first change block')
  await t.click('[data-act="expandCtx"][data-step="20"]')
  check(diffContexts.includes(23), 'Expand +20 requests diff with context=23: ' + diffContexts.join(','))
  await t.click('[data-act="resolveBlock"][data-choice="both"]')
  await tick()
  check(disk === 'top\nconst a = 1\nconst a = 2\nbot\n', 'Accept Both resolves conflict markers and auto-saves: ' + JSON.stringify(disk))
  check(t.d.querySelector('[data-act="stageResolved"]') !== null, 'after resolving last conflict, Stage Resolved File button appears')
  await t.click('[data-act="stageResolved"]')
  check(stagedPaths.length === 1 && stagedPaths[0][0] === 'src/a.ts', 'Stage Resolved File stages the path')

  // 2. File History two-revision compare and 2-click restore.
  const H2 = 'c'.repeat(40)
  const restored = []
  const fh = mount({
    extra: {
      'scm.fileBlame': () => ({ path: 'src/a.ts', rev: HASH, truncated: false, lines: [] }),
      'scm.fileHistory': () => ({
        entries: [
          { hash: HASH, short: 'aaaaaaa', subject: 'newer', author: 'Ada', email: 'a@x.io', timestamp: 1700000100, path: 'src/a.ts', added: 1, removed: 0 },
          { hash: H2, short: 'ccccccc', subject: 'older', author: 'Ada', email: 'a@x.io', timestamp: 1700000000, path: 'src/a.ts', added: 2, removed: 0 }
        ],
        hasMore: false
      }),
      'scm.compareFileDiff': () => ({ text: diffText, truncated: false }),
      'scm.restoreFileAt': (i) => { restored.push(i); return {} }
    }
  })
  await fh.open(JSON.stringify({ v: 1, workspaceId: 'w1', kind: 'blame', path: 'src/a.ts', rev: 'HEAD', tab: 'history' }))
  await fh.click('[data-act="fhCompare"]', 0)
  await fh.click('[data-act="fhCompare"]', 1)
  check(fh.calls.some(([n, i]) => n === 'scm.compareFileDiff' && i.from === H2 && i.to === HASH), 'File History compares two selected revisions oldest->newest')
  check(fh.d.querySelector('.fh-cmp-diff table.diff') !== null, 'File History renders the two-revision comparison diff')
  await fh.click('[data-act="fhRestore"]', 1)
  check(restored.length === 0, 'Restore requires confirmation click')
  await fh.click('[data-act="fhRestore"]', 1)
  check(restored.length === 1 && restored[0].hash === H2 && restored[0].path === 'src/a.ts', 'confirmed Restore calls scm.restoreFileAt')

  // 3. Commit Graph refs multi-select filter, full-message copy, and interactive hover popover.
  const logInputs = []
  const copiedTexts = []
  const fullGraphMsg = 'Fix price\n\nDetailed body line 1\nDetailed body line 2'
  const gr = mount({
    files: [{ path: 'src/a.ts', status: 'M', added: 1, removed: 0 }],
    extra: {
      'scm.log': (i) => { logInputs.push(i); return { commits: [{ hash: HASH, short: 'aaaaaaa', author: 'Ada', email: 'a@x.io', timestamp: 1700000000, committerTimestamp: 1700086400, date: '1h ago', refs: ['HEAD -> main'], parents: [H2], subject: 'Fix price', message: fullGraphMsg }], graph: [{ lane: 0, color: 0, top: [], bottom: [], width: 1 }] } },
      'scm.commitInfo': () => ({ hash: HASH, short: 'aaaaaaa', author: 'Ada', email: 'a@x.io', timestamp: 1700000000, committerTimestamp: 1700086400, parents: [H2], refs: [], subject: 'Fix price', message: fullGraphMsg }),
      'scm.copy': (i) => { copiedTexts.push(i.text); return { copied: true } },
      'scm.branches': () => ({ branches: [{ name: 'main', current: true }, { name: 'topic', current: false }] }),
      'scm.refs': () => ({ remotes: ['origin'], remoteBranches: ['origin/main'], tags: ['v1.0.0'] }),
      'scm.rebaseOpen': () => ({ opened: true })
    }
  })
  await gr.open(JSON.stringify({ v: 1, workspaceId: 'w1', kind: 'graph', all: true, repoName: 'demo' }))
  await gr.click('[data-act="graphRefToggle"]')
  const cb = gr.d.querySelector('input[data-graph-ref="topic"]')
  check(cb !== null, 'Commit Graph Refs popover lists branches for multi-select filtering')
  cb.checked = true; cb.dispatchEvent(new gr.w.Event('change', { bubbles: true })); await tick(); await tick()
  check(logInputs.some((i) => Array.isArray(i.refs) && i.refs.includes('topic')), 'checking a ref reloads scm.log with refs filter')
  check(gr.d.querySelector('[data-act="copyCommitMsg"]') !== null, 'Commit Graph inspector renders Copy Commit Message button')
  await gr.click('[data-act="copyCommitMsg"]')
  check(copiedTexts.at(-1) === fullGraphMsg, 'Commit Graph inspector Copy Commit Message copies full multi-line message')
  gr.d.querySelector('.g-row').dispatchEvent(new gr.w.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }))
  await tick()
  check(gr.d.querySelector('#cmenu [data-gcm="copyMsg"]') !== null, 'Commit Graph row context menu includes Copy Commit Message')
  await gr.click('#cmenu [data-gcm="copyMsg"]')
  check(copiedTexts.at(-1) === fullGraphMsg, 'Commit Graph context menu Copy Commit Message copies full multi-line message, not just subject')
  gr.d.querySelector('.g-row').dispatchEvent(new gr.w.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }))
  await tick()
  check(gr.d.querySelector('#cmenu [data-gcm="rebaseFrom"]') !== null, 'Commit Graph row right-click opens full GitLens context menu')
  await gr.click('#cmenu [data-gcm="rebaseFrom"]')
  check(gr.calls.some(([n, i]) => n === 'scm.rebaseOpen' && i.base === H2), 'Interactive Rebase from Parent opens rebase stub from parent commit')

  // Interactive hover popover in Commit Graph matches GitLens Commit Graph webview (500ms showDelay), stays open on hover, and copies partial selection.
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  const gSub = gr.d.querySelector('.g-row .g-sub')
  gSub.dispatchEvent(new gr.w.MouseEvent('mouseover', { bubbles: true }))
  await wait(300)
  const gTip = gr.d.getElementById('tip')
  check(!gTip.classList.contains('on'), 'Commit Graph subject hover does not open popover prematurely at 300ms')
  await wait(260)
  check(gTip.classList.contains('on') && gTip.classList.contains('interactive'), 'Commit Graph subject hover opens interactive message popover after 500ms delay')
  const gHead = gTip.querySelector('.tip-head')
  const gBody = gTip.querySelector('.tip-body')
  check(gHead && gHead.textContent.includes('aaaaaaa') && gHead.textContent.includes('Ada') && gHead.textContent.includes('main') && gHead.textContent.includes('committed'), 'Commit Graph popover header shows short SHA, author, refs, and committer time')
  await tick()
  check(gHead && gHead.textContent.includes('1 file') && gHead.textContent.includes('+1'), 'Commit Graph popover header shows file change stats')
  check(gBody && gBody.textContent === fullGraphMsg, 'Commit Graph hover popover displays full multi-line message')
  gSub.dispatchEvent(new gr.w.MouseEvent('mouseout', { bubbles: true, relatedTarget: gTip }))
  gTip.dispatchEvent(new gr.w.MouseEvent('mouseenter', { bubbles: false }))
  await wait(350)
  check(gTip.classList.contains('on'), 'Commit Graph hover popover stays open when hovered')
  const gRange = gr.d.createRange()
  gRange.setStart(gBody.firstChild, 0); gRange.setEnd(gBody.firstChild, 9)
  const gSel = gr.w.getSelection()
  gSel.removeAllRanges(); gSel.addRange(gRange)
  gTip.querySelector('[data-tip-act="copy"]').dispatchEvent(new gr.w.MouseEvent('click', { bubbles: true }))
  await tick()
  check(copiedTexts.at(-1) === 'Fix price' && !gTip.classList.contains('on'), 'Commit Graph popover Copy copies partial selection and immediately closes popover')
  gSub.dispatchEvent(new gr.w.MouseEvent('mouseover', { bubbles: true }))
  await wait(560)
  check(gTip.classList.contains('on'), 'Commit Graph popover re-opens on hover after 500ms')
  gTip.querySelector('[data-tip-act="copySha"]').dispatchEvent(new gr.w.MouseEvent('click', { bubbles: true }))
  await tick()
  check(copiedTexts.at(-1) === HASH && !gTip.classList.contains('on'), 'Commit Graph popover Copy SHA copies full hash and closes popover')
  gSub.dispatchEvent(new gr.w.MouseEvent('mouseover', { bubbles: true }))
  await wait(560)
  gr.w.dispatchEvent(new gr.w.Event('blur'))
  check(!gTip.classList.contains('on'), 'window blur closes Commit Graph popover')

  // 4. Visual Interactive Rebase editor.
  const rbSent = []
  const rb = mount({
    extra: {
      'scm.rebaseCommits': () => ({
        base: H2, isRoot: false, branch: 'main',
        commits: [
          { hash: HASH, short: 'aaaaaaa', subject: 'first', message: 'first', author: 'Ada', email: 'a@x.io', timestamp: 1700000000, parents: [H2], refs: [] },
          { hash: 'd'.repeat(40), short: 'ddddddd', subject: 'second', message: 'second', author: 'Ada', email: 'a@x.io', timestamp: 1700000100, parents: [HASH], refs: [] }
        ]
      }),
      'scm.interactiveRebase': (i) => { rbSent.push(i); return { status: {}, conflicts: false } }
    }
  })
  await rb.open(JSON.stringify({ v: 1, workspaceId: 'w1', kind: 'rebase', base: H2 }))
  check(rb.d.querySelectorAll('.rb-row').length === 2, 'Interactive Rebase lists commits in rebase range')
  const sel0 = rb.d.querySelector('select[data-rb-act="0"]')
  sel0.value = 'reword'; sel0.dispatchEvent(new rb.w.Event('change', { bubbles: true })); await tick()
  const taMsg = rb.d.querySelector('textarea[data-rb-msg="0"]')
  check(taMsg !== null, 'choosing reword displays inline commit message textarea')
  taMsg.value = 'rewritten title'; taMsg.dispatchEvent(new rb.w.Event('input', { bubbles: true }))
  await rb.click('[data-act="rbMove"][data-idx="1"][data-dir="-1"]')
  await rb.click('[data-act="rebaseStart"]')
  check(rbSent.length === 1 && rbSent[0].entries[0].hash === 'd'.repeat(40) && rbSent[0].entries[1].action === 'reword' && rbSent[0].entries[1].message === 'rewritten title', 'Start Rebase sends reordered & reworded plan: ' + JSON.stringify(rbSent[0]))
}

console.log(errors.length ? errors.join('\n') : 'editor smoke OK')
process.exit(errors.length ? 1 : 0)
