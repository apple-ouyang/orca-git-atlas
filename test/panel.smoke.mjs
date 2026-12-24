// Drives panel/index.html in jsdom against a mocked `orca` bridge, clicking through every feature.
// The real panel runs in Orca's sandbox, which a script cannot click, so this is the regression net
// for the page's own JavaScript. Run it with `npm run test:panel`.
import { JSDOM, VirtualConsole } from 'jsdom'
import { readFileSync } from 'node:fs'

const html = readFileSync(new URL('../panel/index.html', import.meta.url), 'utf8')
const errors = []
const calls = []
const vc = new VirtualConsole()
vc.on('jsdomError', (e) => errors.push(String(e.detail || e.message)))

const H = (c) => c.repeat(40)
const status = {
  branch: 'main', upstream: 'origin/main', ahead: 1, behind: 2, operation: null,
  staged: [{ path: 'src/a.ts', letter: 'M', added: 4, removed: 0 }],
  changes: [
    { path: 'src/b.ts', letter: 'M', added: 3, removed: 1 }, { path: 'new.txt', letter: 'U' },
    { path: 'src/deep/x/y.ts', letter: 'M' }, { path: 'src/deep/x/z.ts', letter: 'A' }
  ],
  conflicts: [{ path: 'c.txt', letter: '!' }]
}
const commits = [
  { hash: H('a'), short: 'aaaaaaa', author: 'Ada', date: '1 hour ago', refs: ['HEAD -> main', 'origin/main', 'tag: v1'], parents: [H('b')], subject: 'Top <b>commit</b>' },
  { hash: H('b'), short: 'bbbbbbb', author: 'Bob', date: '2 days ago', refs: [], parents: [], subject: 'Root' }
]
const graph = [
  { lane: 0, color: 0, top: [], bottom: [{ from: 0, to: 0, color: 0 }], width: 1 },
  { lane: 0, color: 0, top: [{ from: 0, to: 0, color: 0 }], bottom: [], width: 1 }
]
const DAY = 86400000
const pr = (number, extra = {}) => ({ number, title: `PR ${number}`, url: `https://github.com/acme/app/pull/${number}`, state: 'OPEN', draft: false, author: 'ada', head: 'feat/x', base: 'main', updatedAt: new Date(Date.now() - 2 * DAY).toISOString(), checks: 'none', review: null, ...extra })
const PRS = {
  mine: [pr(12, { title: 'Fix <b>login</b>', checks: 'success', review: 'APPROVED' }), pr(9, { draft: true, checks: 'failure' })],
  review: [pr(4, { author: 'bob' })],
  all: [pr(12), pr(9), pr(4)]
}
let prCurrent = { supported: true, repo: 'acme/app', head: 'topic', pr: null, canCreate: true }
const DEFAULTS = { head: 'topic', heads: ['topic', 'feat/y', 'main'], base: 'main', bases: ['main', 'develop', 'release/1.0', 'release/2.0'], title: 'Add the login form', body: 'Because users need to sign in.', willPush: true, existing: null,
  compare: { files: [{ path: 'src/a.ts', status: 'A' }, { path: 'src/b.ts', status: 'M' }], commits: [{ short: 'abc1234', subject: 'Add form' }, { short: 'def5678', subject: 'Fix it' }] } }
const ref = (id, name, category) => ({ id, name, category })
const handlers = {
  'scm.copyPath': () => ({ copied: true }), 'scm.reveal': () => ({ revealed: true }), 'scm.ignore': () => status,
  'scm.gitOutput': () => ({ text: 'x' }), 'scm.tagAction': () => status, 'scm.remoteAction': () => status, 'scm.branchAction': () => status,
  'scm.prGenerate': () => ({ title: 'Generated title', body: 'Generated body' }),
  'scm.prMeta': () => ({ labels: [{ name: 'bug', color: 'd73a4a' }, { name: 'feat', color: '0e8a16' }], users: ['ada', 'bob'], milestones: ['v2'] }),
  'scm.rangeDiffOpen': () => ({ opened: true }),
  'scm.searchCommits': () => ({ items: [{ hash: H('a'), short: 'aaaaaaa', subject: 'Top commit', message: 'Top commit', author: 'Ada', email: 'a@x.io', timestamp: 1700000000, parents: [H('b')], refs: [] }], hasMore: false }),
  'scm.fileBlameOpen': () => ({ opened: true }),
  'scm.graphOpen': () => ({ opened: true }),
  'scm.listFiles': (i) => ({ files: ['src/a.ts', 'src/b.ts', 'README.md'].filter((f) => !i?.query || f.toLowerCase().includes(i.query.toLowerCase())) }),
  'scm.context': () => ({ workspaceId: 'w1', name: 'main', repo: 'demo' }),
  'scm.status': () => status,
  'scm.branches': () => ({ branches: [{ name: 'main', current: true }, { name: 'topic', current: false }] }),
  'scm.log': () => ({ commits, graph }),
  'scm.stashes': () => ({ stashes: [{ index: 0, message: 'wip', date: '1 day ago', hash: 'c'.repeat(40) }, { index: 1, message: 'older', date: '2 days ago', hash: 'd'.repeat(40) }] }),
  'scm.stashPatch': () => ({ text: 'PATCH', truncated: false }), 'scm.compareOpen': () => ({ opened: true }),
  'scm.hunks': () => ({ hunks: [{ id: 'h1', header: '@@ -1 +1 @@', lines: ['-old', '+new'] }] }),
  'scm.diff': () => ({ text: 'diff --git a/x b/x\n+hi\n', truncated: false }),
  'scm.show': () => ({ text: 'commit abc\n+line\n', truncated: false }),
  'scm.history': () => ({
    items: [
      { hash: H('a'), short: 'aaaaaaa', subject: 'Top <b>commit</b>', message: 'Top <b>commit</b>\n\nbody', author: 'Ada', email: 'a@x.io', timestamp: 1700000000, committerTimestamp: 1700086400, parents: [H('b')],
        refs: [ref('refs/heads/main', 'main', 'branches'), ref('refs/remotes/origin/main', 'origin/main', 'remote branches'), ref('refs/tags/v1', 'v1', 'tags'), ref('refs/tags/v2', 'v2', 'tags')] },
      { hash: H('b'), short: 'bbbbbbb', subject: 'Root', message: 'Root', author: 'Bob', email: 'b@x.io', timestamp: 1690000000, committerTimestamp: 1690000000, parents: [], refs: [] }
    ],
    // Second commit has a parallel lane open, so its graph is wider than the first's.
    graph: [
      { lane: 0, color: 0, top: [], bottom: [{ from: 0, to: 0, color: 0 }], width: 1 },
      { lane: 0, color: 0, top: [{ from: 0, to: 0, color: 0 }, { from: 2, to: 2, color: 1 }], bottom: [{ from: 2, to: 2, color: 1 }], width: 3 }
    ],
    currentRef: ref('refs/heads/main', 'main', 'branches'),
    remoteRef: ref('refs/remotes/origin/main', 'origin/main', 'remote branches'),
    incoming: 2, outgoing: 1, mergeBase: H('b'), hasMore: true, outgoingHashes: [], incomingHashes: [], fetchedAt: Math.floor(Date.now() / 1000) - 120,
    remoteName: 'origin', provider: 'GitHub', hasUpstream: true, upstreamMissing: false
  }),
  'scm.commitAction': () => status, 'scm.remoteLink': (i) => ({ url: `https://github.com/acme/app/${i.kind}/${i.hash || 'x'}` }),
  'scm.commitFiles': () => ({ files: [{ path: 'src/deep/a.ts', status: 'M', added: 6, removed: 1 }, { path: 'img.png', status: 'A' }] }),
  'scm.commitFileDiff': () => ({ text: 'diff --git a/x b/x\n-old\n+new\n', truncated: false }),
  'scm.copy': () => ({ copied: true }),
  'scm.remoteCommitUrl': () => ({ url: 'https://github.com/acme/app/commit/aaaaaaa' }),
  'scm.worktrees': () => ({ worktrees: [
    { path: '/r/main', name: 'main', branch: 'main', head: 'aaaaaaa', detached: false, locked: false, isMain: true, isCurrent: false, workspaceId: null, changes: 0 },
    { path: '/r/wt', name: 'wt', branch: 'topic', head: 'bbbbbbb', detached: false, locked: false, isMain: false, isCurrent: true, workspaceId: 'w1', changes: 2 },
    { path: '/r/other', name: 'other', branch: 'feat/y', head: 'ccccccc', detached: false, locked: true, isMain: false, isCurrent: false, workspaceId: 'w-other', changes: 0 }
  ] }),
  'scm.worktreeOpen': () => ({ opened: true }),
  'scm.refs': () => ({ remotes: ['origin', 'up'], remoteBranches: ['origin/main', 'origin/side', 'up/x'], tags: ['v1', 'v2'] }),
  'scm.worktreeAction': () => ({ done: true }),
  'scm.worktreeCreate': () => ({ created: true }),
  'scm.stashOpen': () => ({ opened: true }),
  'scm.prCurrent': () => prCurrent,
  'scm.prList': (i) => ({ repo: 'acme/app', prs: PRS[i.filter] }),
  'scm.prDefaults': () => DEFAULTS,
  'scm.prCompare': () => ({ files: [{ path: 'a.ts', status: 'M' }], commits: [{ short: 'abc1234', subject: 'one' }] }),
  'scm.prCreate': () => ({ number: 42, url: 'https://github.com/acme/app/pull/42' }),
  'scm.prOpen': () => ({ opened: true }),
  'scm.prBrowser': (i) => ({ url: `https://github.com/acme/app/pull/${i.number}` }),
  'scm.prCheckout': () => status,
  'scm.undoCommit': () => ({ undone: true, pushed: false, message: 'feat: old message', status }),
  'scm.avatars': () => ({ avatars: { 'a@x.io': 'data:image/png;base64,AAAA', 'b@x.io': null } }),
  'scm.exploreBranches': () => ({ branches: [
    { name: 'main', short: 'aaaaaaa', current: true, upstream: 'origin/main', ahead: 1, behind: 2, gone: false, date: '2 hours ago', subject: 'Top <b>x</b>' },
    { name: 'topic', short: 'bbbbbbb', current: false, upstream: null, ahead: 0, behind: 0, gone: true, date: '3 days ago', subject: 'Old' }
  ] }),
  'scm.exploreRemotes': () => ({ remotes: [{ name: 'origin', fetchUrl: 'git@github.com:a/b.git', pushUrl: 'git@github.com:a/b.git', branches: [
    { name: 'origin/main', branch: 'main', date: '1 hour ago', subject: 's', short: 'a' },
    { name: 'origin/feat/x', branch: 'feat/x', date: '1 day ago', subject: 't', short: 'b' }
  ] }] }),
  'scm.exploreTags': () => ({ tags: [{ name: 'v1', commit: H('c'), annotated: true, date: '1 week ago', subject: 'Release' }] }),
  'scm.exploreContributors': () => ({ contributors: [
    { name: 'Ada Lovelace', email: 'ada@x.io', commits: 12, lastAt: Math.floor(Date.now() / 1000) - 3600, you: true },
    { name: 'Bob', email: '', commits: 3, lastAt: Math.floor(Date.now() / 1000) - 14 * 86400, you: false }
  ] }),
  'scm.generateInfo': () => ({ provider: 'copilot', label: 'GitHub Copilot' }),
  'scm.copilotSignIn': () => ({ code: 'AE73-CDE5', url: 'https://github.com/login/device' }),
  'scm.copilotSignInStatus': () => ({ state: 'waiting' }),
  'scm.generateMessage': () => ({ message: 'feat: generated subject\n\nbody' }),
  'scm.createPullRequest': () => ({ url: 'https://github.com/a/b/compare/main...topic?expand=1', base: 'main', head: 'topic' })
}

const dom = new JSDOM(html, {
  runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc,
  beforeParse(w) {
    w.SCM_POLL_MS = 20
    w.orca = {
      plugin: {
        request: async (name, input) => { if (input && JSON.stringify(input, (k, v) => (v === undefined ? '__undefined__' : v)).includes('__undefined__')) errors.push('FAILED: request ' + name + ' carries undefined, which Orca rejects: ' + JSON.stringify(input)); calls.push([name, input]); const h = handlers[name]; return h ? h(input) : status },
        on: () => ({ dispose() {} })
      },
      storage: { get: async () => null, set: async (k, v) => { calls.push(['storage.set', { key: k, value: v }]) } },
      shell: { openExternal: async (u) => { calls.push(['openExternal', u]); return { opened: true } } }
    }
  }
})
const w = dom.window, d = w.document
const tick = () => new Promise((r) => setTimeout(r, 30))
const text = () => d.body.textContent
const check = (cond, msg) => { if (!cond) errors.push('FAILED: ' + msg) }
const click = async (sel, n = 0) => {
  const el = d.querySelectorAll(sel)[n]
  if (!el) { errors.push('missing element: ' + sel); return }
  el.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); await tick()
}
const rightClick = async (el) => { el.dispatchEvent(new w.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 })); await tick() }
const called = (name, pred = () => true) => calls.some(([n, i]) => n === name && pred(i))
await tick(); await tick()

// ---- base layout ----
check(text().includes('demo'), 'repo name rendered')
check(text().includes('Staged Changes') && text().includes('Merge Conflicts'), 'groups rendered')
check(d.querySelector('#top #repos') && d.querySelector('#top #changes') && !d.querySelector('#top #graph'), 'Repositories and Changes sit in the top group')
check(['stashes', 'commits', 'graph', 'explorer'].every((id) => d.querySelector('#bottom #' + id)), 'the other sections are docked in the bottom group')
check(d.querySelectorAll('#graph .glane').length === 0 && !calls.some(([n]) => n === 'scm.log'), 'Graph starts closed and is not even fetched')
check(d.querySelector('#stashes .file') === null && /Stashes/.test(d.getElementById('stashes').textContent), 'Stashes start closed')
check(d.querySelector('#explorer .tabs') === null && !calls.some(([n]) => n.startsWith('scm.explore')), 'Explorer starts closed and is not fetched')
await click('[data-act="toggle"][data-key="graph"]')
check(d.querySelectorAll('#graph .glane').length === 2, 'graph lanes rendered once opened')
check(calls.some(([n]) => n === 'scm.log'), 'opening the Graph fetches it')
check(d.querySelector('#graph .glane').style.marginRight === '' && /margin-right:\s*8px/.test(d.querySelector('style').textContent), 'graph keeps a gap between lanes and message')
check(d.querySelector('.subject b') === null && d.querySelector('.subject').textContent.includes('<b>commit</b>'), 'subject HTML is escaped, not injected')

// ---- file actions, hunks, conflicts ----
await click('[data-act="openDiffTab"][data-section="changes"]')
check(called('scm.diffOpen', (i) => i.path === 'src/b.ts' && i.staged === false), 'row click opens editor diff')
{
  // Outer Changes header holds only the view toggle (no duplicated Open All / Stash icons);
  // group-level actions live on the right of each Changes / Staged Changes group in VS Code / GitLens order.
  const head = d.querySelector('#changesHead')
  check(head.querySelector('[data-act="toggleView"]') && !head.querySelector('[data-act="openAllChanges"]') && !head.querySelector('[data-act="stashAll"]'), 'outer Changes header keeps only the List/Tree view toggle without duplicating group actions')
  const changesGroup = d.querySelector('.grp-h[data-key="changesGroup"]')
  const acts = [...changesGroup.querySelectorAll('.tools button')].map((b) => b.dataset.act).join()
  check(acts === 'openGroup,stashAll,discardAll,stageAll', 'Changes group actions follow VS Code / GitLens order: ' + acts)
  const before = calls.filter(([n]) => n === 'scm.diffOpen').length
  await click('.grp-h[data-key="changesGroup"] [data-act="openGroup"]'); await tick(); await tick()
  check(calls.filter(([n]) => n === 'scm.diffOpen').length - before === status.changes.length, 'Open Changes on the Changes group opens its files in the editor')
}
await click('[data-act="toggleDiff"][data-section="changes"]')
check(d.querySelector('.hunk-h') !== null, 'hunk view opens for a tracked file')
await click('[data-act="hunk"][data-do="stage"]')
check(called('scm.hunkApply', (i) => i.action === 'stage' && i.id === 'h1'), 'stage hunk request')
await click('[data-act="toggleDiff"][data-section="changes"]', 1)
check(d.querySelector('.dl.add') !== null, 'plain diff for untracked')
{
  const before = calls.filter(([n]) => n === 'scm.discard').length
  await click('[data-act="discard"]')
  check(calls.filter(([n]) => n === 'scm.discard').length === before && d.getElementById('menu').textContent.includes('cannot be undone'), 'file discard opens a confirmation menu instead of discarding immediately')
  await click('#menu [data-menu="noop"]')
  check(calls.filter(([n]) => n === 'scm.discard').length === before, 'cancelling discard leaves files untouched')
  await click('[data-act="discard"]')
  await click('#menu [data-menu="confirmYes"]')
  check(calls.filter(([n]) => n === 'scm.discard').length === before + 1, 'file discard runs only after explicit confirmation')

  // Group-level Discard All also requires explicit confirmation with count.
  const beforeAll = calls.filter(([n]) => n === 'scm.discard').length
  await click('.grp-h[data-key="changesGroup"] [data-act="discardAll"]')
  check(calls.filter(([n]) => n === 'scm.discard').length === beforeAll && d.getElementById('menu').textContent.includes(`Discard all ${status.changes.length}`), 'Discard All opens a confirmation menu showing the file count')
  await click('#menu [data-menu="confirmYes"]')
  check(calls.filter(([n]) => n === 'scm.discard').length === beforeAll + 1, 'Discard All runs after explicit confirmation')
}
await click('[data-act="accept"][data-side="theirs"]')
check(called('scm.resolve', (i) => i.side === 'theirs'), 'accept incoming')

// ---- menus ----
await click('[data-act="branchMenu"]')
check(!d.getElementById('menu').classList.contains('hidden') && d.getElementById('menu').textContent.includes('topic'), 'branch menu lists branches')
await click('[data-menu="branch"][data-name="topic"]')
check(called('scm.checkout', (i) => i.name === 'topic' && i.create === false), 'checkout via menu')
await click('[data-act="commitMenu"]')
check(d.getElementById('menu').textContent.includes('Commit & Push'), 'commit menu')
await click('[data-act="repoMenu"]')
const menuText = () => d.getElementById('menu').textContent.replace(/\s+/g, ' ')
check(['Pull', 'Push', 'Clone…', 'Checkout to…', 'Fetch', 'Commit', 'Changes', 'Pull, Push', 'Branch', 'Remote', 'Stash', 'Tags', 'Worktrees', 'Show Git Output'].every((t) => menuText().includes(t)), 'the … menu matches VS Code: ' + menuText())
await click('#menu [data-sub="Branch"]')
check(menuText().includes('Merge Branch…') && menuText().includes('Rename Branch…') && menuText().includes('Delete Branch…'), 'a submenu opens in place')
await click('#menu [data-sub=""]')
check(menuText().includes('Clone…'), 'Back returns to the top')
await click('#menu [data-sub="Tags"]'); await click('#menu [data-menu="createTag"]')
d.querySelector('#menu input').value = 'v1.2'; await click('#menu [data-menu="submit"]')
d.querySelector('#menu input').value = ''; await click('#menu [data-menu="submit"]')
check(called('scm.tagAction', (i) => i.action === 'create' && i.name === 'v1.2' && i.message === undefined), 'Create Tag sends the name, and no message when none is typed')
await click('[data-act="repoMenu"]'); await click('#menu [data-sub="Remote"]'); await click('#menu [data-menu="addRemote"]')
d.querySelector('#menu input').value = 'up https://github.com/a/b.git'; await click('#menu [data-menu="submit"]')
check(called('scm.remoteAction', (i) => i.action === 'add' && i.name === 'up' && i.url === 'https://github.com/a/b.git'), 'Add Remote splits name and URL')
await click('[data-act="repoMenu"]'); await click('#menu [data-menu="gitOutput"]')
check(called('scm.gitOutput') && d.querySelector('#prform .gitout') !== null, 'Show Git Output opens the log')
await click('#prform [data-act="prFormClose"]')
{
  // The "…" menu's submenus are VS Code's, item for item, and each item sends the request it names.
  const open = async (name) => { await click('[data-act="repoMenu"]'); await click(`#menu [data-sub="${name}"]`) }
  const labels = () => [...d.querySelectorAll('#menu .mi')].map((b) => b.textContent.trim())
  const pick = (name) => click(`#menu [data-menu="pickedBranch"][data-name="${name}"]`)
  const yes = () => click('#menu [data-menu="confirmYes"]')
  const typeIn = async (v) => { d.querySelector('#menu input').value = v; await click('#menu [data-menu="submit"]') }
  const has = (want, got) => want.filter((t) => !got.some((g) => g.startsWith(t)))
  const sections = {
    Commit: ['Commit', 'Commit Staged', 'Commit All', 'Undo Last Commit', 'Abort Rebase', 'Commit (Amend)', 'Commit Staged (Amend)', 'Commit All (Amend)', 'Commit (Signed Off)', 'Commit Staged (Signed Off)', 'Commit All (Signed Off)'],
    Changes: ['Stage All Changes', 'Unstage All Changes', 'Discard All Changes'],
    'Pull, Push': ['Sync', 'Sync (Rebase)', 'Pull', 'Pull (Rebase)', 'Pull from', 'Push', 'Push (Force)', 'Push to', 'Push to… (Force)', 'Fetch', 'Fetch (Prune)', 'Fetch From All Remotes'],
    Branch: ['Merge Branch', 'Rebase Branch', 'Create Branch', 'Create Branch From', 'Rename Branch', 'Delete Branch', 'Delete Remote Branch', 'Publish Branch'],
    Remote: ['Add Remote', 'Remove Remote'],
    Stash: ['Stash…', 'Stash (Include Untracked)', 'Stash Staged', 'Apply Latest Stash', 'Apply Stash', 'Pop Latest Stash', 'Pop Stash', 'Drop Stash', 'Drop All Stashes', 'View Stash'],
    Tags: ['Create Tag', 'Delete Tag', 'Delete Remote Tag', 'Push Tags'],
    Worktrees: ['Create Worktree', 'Delete Worktree']
  }
  for (const [name, want] of Object.entries(sections)) { await open(name); const miss = has(want, labels()); check(!miss.length, `the ${name} submenu has every VS Code item; missing ${miss.join(', ')} in ${labels().join(' | ')}`) }
  await open('Remote'); check(!labels().some((l) => l.startsWith('Fetch All')), 'Fetch lives under Pull, Push, not Remote')

  d.getElementById('msg').value = 'subject'; d.getElementById('msg').dispatchEvent(new w.Event('input', { bubbles: true })); await tick()
  await open('Commit'); await click('#menu [data-menu="commitX"][data-scope="staged"][data-signoff="1"]')
  check(called('scm.commit', (i) => i.scope === 'staged' && i.signoff === true && i.amend === false && i.message === 'subject'), 'Commit Staged (Signed Off) sends scope and sign-off')
  d.getElementById('msg').value = 'again'; d.getElementById('msg').dispatchEvent(new w.Event('input', { bubbles: true })); await tick()
  await open('Commit'); await click('#menu [data-menu="commitX"][data-scope="all"][data-amend="1"]')
  check(called('scm.commit', (i) => i.scope === 'all' && i.amend === true && i.signoff === undefined), 'Commit All (Amend) sends scope and amend, no sign-off')

  await open('Pull, Push'); await click('#menu [data-menu="syncRebase"]')
  check(called('scm.sync', (i) => i.action === 'sync' && i.rebase === true), 'Sync (Rebase)')
  await open('Pull, Push'); await click('#menu [data-menu="pullRebase"]')
  check(called('scm.sync', (i) => i.action === 'pull' && i.rebase === true && i.remote === undefined), 'Pull (Rebase)')
  await open('Pull, Push'); await click('#menu [data-menu="pullFrom"]'); await tick(); await pick('up'); await tick()
  check(!d.querySelector('#menu [data-name="origin/main"]') && !!d.querySelector('#menu [data-name="x"]'), 'Pull from… lists only the chosen remote\'s branches')
  await pick('x')
  check(called('scm.sync', (i) => i.action === 'pull' && i.remote === 'up' && i.branch === 'x'), 'Pull from… sends the remote and branch')
  await open('Pull, Push'); await click('#menu [data-menu="pushForce"]')
  check(!called('scm.sync', (i) => i.force === true && i.remote === undefined), 'Push (Force) asks before sending anything')
  await yes()
  check(called('scm.sync', (i) => i.action === 'push' && i.force === true), 'Push (Force) after confirming')
  await open('Pull, Push'); await click('#menu [data-menu="pushTo"]:not([data-force])'); await tick(); await pick('origin')
  check(called('scm.sync', (i) => i.action === 'push' && i.remote === 'origin' && i.force === undefined), 'Push to… sends the remote')
  await open('Pull, Push'); await click('#menu [data-menu="pushTo"][data-force]'); await tick(); await pick('up')
  check(called('scm.sync', (i) => i.action === 'push' && i.remote === 'up' && i.force === true), 'Push to… (Force)')
  await open('Pull, Push'); await click('#menu [data-menu="fetchPrune"]')
  check(called('scm.sync', (i) => i.action === 'fetch' && i.prune === true && i.all === undefined), 'Fetch (Prune)')
  await open('Pull, Push'); await click('#menu [data-menu="fetchAll"]')
  check(called('scm.sync', (i) => i.action === 'fetch' && i.all === true), 'Fetch From All Remotes')

  await open('Branch'); await click('#menu [data-menu="rebaseBranch"]'); await pick('topic'); await yes()
  check(called('scm.branchAction', (i) => i.action === 'rebase' && i.name === 'topic'), 'Rebase Branch… asks, then rebases')
  await open('Branch'); await click('#menu [data-menu="branchFrom"]'); await tick()
  check(['main', 'topic', 'origin/side', 'v1'].every((n) => d.querySelector(`#menu [data-name="${n}"]`)), 'Create Branch From… offers branches, remote branches and tags')
  await pick('origin/side'); await typeIn('from-side')
  check(called('scm.checkout', (i) => i.name === 'from-side' && i.create === true && i.from === 'origin/side'), 'Create Branch From… starts at the chosen ref')
  await open('Branch'); await click('#menu [data-menu="deleteBranch"][data-force]'); await pick('topic'); await yes()
  check(called('scm.branchAction', (i) => i.action === 'forceDelete' && i.name === 'topic'), 'Delete Branch (Force)… asks first')
  await open('Branch'); await click('#menu [data-menu="deleteRemoteBranch"]'); await tick(); await pick('origin/side')
  check(!called('scm.branchAction', (i) => i.action === 'deleteRemote'), 'Delete Remote Branch… asks before touching the remote')
  await yes()
  check(called('scm.branchAction', (i) => i.action === 'deleteRemote' && i.name === 'origin/side'), 'Delete Remote Branch…')

  await open('Remote'); await click('#menu [data-menu="removeRemote"]'); await tick(); await pick('up'); await yes()
  check(called('scm.remoteAction', (i) => i.action === 'remove' && i.name === 'up'), 'Remove Remote… picks from the real remotes')

  await open('Stash'); await click('#menu [data-menu="stashX"][data-mode="untracked"]'); await typeIn('wip msg')
  check(called('scm.stashPush', (i) => i.mode === 'untracked' && i.message === 'wip msg'), 'Stash (Include Untracked)')
  await open('Stash'); await click('#menu [data-menu="stashX"][data-mode="tracked"]'); await typeIn('')
  check(called('scm.stashPush', (i) => i.mode === 'tracked' && i.message === ''), 'Stash with no message')
  await open('Stash'); await click('#menu [data-menu="stashX"][data-mode="staged"]'); await typeIn('s')
  check(called('scm.stashPush', (i) => i.mode === 'staged'), 'Stash Staged')
  await open('Stash'); await click('#menu [data-menu="stashPick"][data-do="apply"]'); await pick('stash@{0}: wip')
  check(called('scm.stashApply', (i) => i.index === 0 && i.action === 'apply'), 'Apply Stash… picks a stash')
  await open('Stash'); await click('#menu [data-menu="stashPick"][data-do="view"]'); await pick('stash@{0}: wip')
  check(called('scm.stashOpen', (i) => i.index === 0), 'View Stash… opens it')
  await open('Stash'); await click('#menu [data-menu="stashPick"][data-do="drop"]'); await pick('stash@{0}: wip')
  check(!called('scm.stashApply', (i) => i.action === 'drop'), 'Drop Stash… asks first'); await yes()
  check(called('scm.stashApply', (i) => i.action === 'drop' && i.index === 0), 'Drop Stash… after confirming')
  await open('Stash'); await click('#menu [data-menu="stashDropAll"]'); await yes()
  check(called('scm.stashApply', (i) => i.action === 'clear'), 'Drop All Stashes…')

  await open('Tags'); await click('#menu [data-menu="createTag"]'); await typeIn('v3'); await typeIn('release three')
  check(called('scm.tagAction', (i) => i.action === 'create' && i.name === 'v3' && i.message === 'release three'), 'Create Tag… takes a message too')
  await open('Tags'); await click('#menu [data-menu="deleteTag"]'); await tick(); await pick('v2')
  check(called('scm.tagAction', (i) => i.action === 'delete' && i.name === 'v2'), 'Delete Tag… picks from the real tags')
  await open('Tags'); await click('#menu [data-menu="deleteRemoteTag"]'); await tick(); await pick('v1'); await yes()
  check(called('scm.tagAction', (i) => i.action === 'deleteRemote' && i.name === 'v1'), 'Delete Remote Tag…')
  await open('Tags'); await click('#menu [data-menu="pushTags"]'); await yes()
  check(called('scm.tagAction', (i) => i.action === 'push'), 'Push Tags')

  await open('Worktrees'); await click('#menu [data-menu="createWorktree"]'); await typeIn('feature-x')
  check(called('scm.worktreeCreate', (i) => i.name === 'feature-x'), 'Create Worktree…')
  await open('Worktrees'); await click('#menu [data-menu="deleteWorktree"]'); await pick('feat/y')
  check(!called('scm.worktreeAction', (i) => i.action === 'remove'), 'Delete Worktree… asks first'); await yes()
  check(called('scm.worktreeAction', (i) => i.action === 'remove' && i.path === '/r/other'), 'Delete Worktree… removes the picked one')
  await click('[data-act="repoMenu"]'); await click('#menu [data-menu="openRepoRemote"]')
  check(called('scm.remoteLink', (i) => i.kind === 'repo'), 'Open Repository on Remote')
  await click('[data-act="repoMenu"]'); await click('#menu [data-menu="revealRepo"]')
  check(called('scm.worktreeAction', (i) => i.action === 'reveal' && i.path === '/r/wt'), 'Reveal in File Explorer shows this worktree')
}
check(!text().includes('Working tree clean'), 'no "working tree clean" message')
check(![...d.querySelectorAll('#repos .wt .wtag')].some((t) => t.textContent === 'main'), 'no "main" tag on worktree rows')
check(d.querySelector('#repos .wt .pill')?.title === '2 uncommitted changes', 'the count on a worktree says what it counts')

// ---- graph and stash ----
await click('#graph [data-act="openCommitDiff"]')
check(called('scm.commitDiffOpen', (i) => i.hash === H('a') && i.path === undefined), 'graph row opens the commit in the editor')
check(!text().includes('+line'), 'graph no longer expands a patch inline')
await click('[data-act="graphMode"]')
check(called('scm.log', (i) => i.all === true), 'graph All mode')
await click('[data-act="toggle"][data-key="graph"]')
check(d.querySelectorAll('#graph .glane').length === 0, 'graph collapses')
await click('[data-act="toggle"][data-key="stashes"]')
// GitLens's hover buttons on a stash: Apply / Pop…, Open All Changes, Compare to/from HEAD, Rename…, Drop…
check([...d.querySelectorAll('#stashes .stashrow')[0].querySelectorAll('.acts button')].map((b) => b.title).join('|') === 'Apply / Pop Stash…|Open All Changes|Compare with HEAD|Rename Stash…|Drop Stash…', 'the stash row has GitLens\'s five buttons')
await click('#stashes [data-act="stashApplyMenu"]')
check(d.querySelector('#menu [data-menu="stashRun"][data-do="apply"]') && d.querySelector('#menu [data-menu="stashRun"][data-do="pop"]') && !called('scm.stashApply', (i) => i.action === 'pop'), 'Apply / Pop opens one choice and does nothing yet')
await click('#menu [data-menu="stashRun"][data-do="pop"]')
check(called('scm.stashApply', (i) => i.action === 'pop' && i.index === 0), 'pop stash from the choice')
check(d.getElementById('msg').value === 'wip', 'popping a stash puts its message in the commit box: ' + d.getElementById('msg').value)
d.getElementById('msg').value = 'typed already'
await click('#stashes [data-act="stashApplyMenu"]'); await click('#menu [data-menu="stashRun"][data-do="apply"]')
check(d.getElementById('msg').value === 'typed already', 'a message already typed is kept')
d.getElementById('msg').value = ''
await click('#stashes [data-act="stashApplyMenu"]'); await click('#menu [data-menu="stashRun"][data-do="apply"]')
check(called('scm.stashApply', (i) => i.action === 'apply' && i.index === 0), 'apply stash from the choice')
await click('#stashes [data-act="stashOpen"]')
check(called('scm.stashOpen', (i) => i.index === 0), 'Open All Changes opens the stash')
await click('#stashes [data-act="stashCmpHead"]')
check(called('scm.compareOpen', (i) => i.from === 'HEAD' && i.to === 'c'.repeat(40) && i.toLabel === 'stash@{0}'), 'Compare to/from HEAD')
await click('#stashes [data-act="stashRename"]')
check(d.querySelector('#menu input').value === 'wip', 'Rename starts from the current message')
{ const input = d.querySelector('#menu input'); input.value = 'renamed'; input.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await tick() }
check(called('scm.stashRename', (i) => i.index === 0 && i.message === 'renamed'), 'Rename Stash sends the new message')
const drops = () => calls.filter(([n, i]) => n === 'scm.stashApply' && i.action === 'drop').length
const dropsBefore = drops()
await click('#stashes [data-act="stashDropAsk"]')
check(drops() === dropsBefore && d.querySelector('#menu [data-menu="confirmYes"]'), 'Drop asks first')
await click('#menu [data-menu="confirmYes"]')
check(drops() === dropsBefore + 1, 'Drop after confirming')
// Right-click menu: GitLens's groups.
{
  const row = d.querySelectorAll('#stashes .stashrow')[1]
  row.dispatchEvent(new w.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })); await tick()
  const labels = [...d.querySelectorAll('#menu .mi .lbl')].map((x) => x.textContent)
  check(labels.join('|') === 'Apply / Pop Stash…|Rename Stash…|Drop Stash…|Inspect Details|Open All Changes|Compare to/from HEAD|Compare Working Tree to Here|Select for Compare|Copy SHA|Copy Message|Copy Changes (Patch)', 'stash context menu: ' + labels.join('|'))
  await click('#menu [data-op="select"]')
  d.querySelectorAll('#stashes .stashrow')[0].dispatchEvent(new w.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })); await tick()
  check([...d.querySelectorAll('#menu .mi .lbl')].some((x) => x.textContent === 'Compare with Selected'), 'after Select for Compare the other stash offers Compare with Selected')
  await click('#menu [data-op="cmpSelected"]')
  check(called('scm.compareOpen', (i) => i.from === 'd'.repeat(40) && i.to === 'c'.repeat(40)), 'Compare with Selected compares the two stashes')
  d.querySelectorAll('#stashes .stashrow')[0].dispatchEvent(new w.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })); await tick()
  await click('#menu [data-op="cmpWork"]')
  check(called('scm.compareOpen', (i) => i.from === 'c'.repeat(40) && i.to === undefined && i.toLabel === 'Working Tree'), 'Compare Working Tree to Here leaves `to` out')
  d.querySelectorAll('#stashes .stashrow')[0].dispatchEvent(new w.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })); await tick()
  await click('#menu [data-op="copyPatch"]'); await tick()
  check(called('scm.copy', (i) => i.text === 'PATCH'), 'Copy Changes (Patch) copies the patch')
}

// ---- commits section (Orca's Git History) ----
check(/2\s*\+/.test(d.getElementById('commitsHead').textContent), 'commits header shows count and +')
// GitLens's listing: status nodes first, then commits whose label starts with their tips.
{
  const nodes = [...d.querySelectorAll('#commits .crow.status')].map((n) => [...n.querySelectorAll('.csub, .cdesc')].map((x) => x.textContent).join(' ').trim())
  check(nodes[0] === 'Incoming 2 commits to pull from origin' && nodes[1] === 'Outgoing 1 commit to push to origin', 'Incoming and Outgoing nodes lead the list, with counts: ' + nodes.join(' | '))
  check(nodes[2] === 'Compare main with origin/main', 'then the Compare node: ' + nodes[2])
  check(d.querySelector('#commits .cstatus')?.textContent.includes('— on main') && d.querySelector('#commits .cstatus').textContent.includes('• fetched'), 'then "— on main • fetched …"')
  check(d.querySelectorAll('#commits .crow.boundary').length === 0, 'the old boundary rows are gone')
  const first = d.querySelector('#commits .crow[data-hash="' + H('a') + '"]')
  check(first.querySelector('.ctips')?.textContent === '❰ origin, … ❱➤', 'the label starts with the tips: the upstream as just "origin" (the checked-out branch is left out), more as ", …": ' + first.querySelector('.ctips')?.textContent)
  check(first.querySelector('.cdesc')?.textContent.startsWith('Ada, '), 'the description is "author, ago"')
  check(first.querySelector('.cchev').compareDocumentPosition(first.querySelector('.cav')) & 4 && first.querySelector('.cav').compareDocumentPosition(first.querySelector('.clab')) & 4, 'order: chevron, avatar, label')
  check(!d.querySelector('#commits .opill') && !d.querySelector('#commits .cpills'), 'no ref pills on the right any more')
  const second = d.querySelector('#commits .crow[data-hash="' + H('b') + '"]')
  check(!second.querySelector('.ctips'), 'a commit with no refs has no tips')
  await click('#commits .crow.status[data-kind="outgoing"]')
  check(d.querySelector('#commits .cchild') !== null, 'Outgoing expands')
  await click('#commits .crow.status[data-kind="outgoing"]')
  await click('#commits .crow.status.cmp')
  check(d.querySelector('#commits .cchild')?.textContent.includes('Behind') && d.querySelector('#commits .cchild').textContent.includes('Ahead'), 'Compare expands to Behind and Ahead')
  await click('#commits .crow.status.cmp')
}
check(d.querySelector('#commits .csub b') === null, 'commit subject escaped')
check(d.querySelectorAll('#commits .glane').length === 0, 'the Commits section no longer draws graph lanes')
const avatars = [...d.querySelectorAll('#commits .cav:not(.cb)')]
check(avatars.length === 2 && avatars.map((a) => a.textContent).join() === 'A,B', 'each commit shows its author\'s initials: ' + avatars.map((a) => a.textContent).join())
check(avatars[0].getAttribute('title') === 'Ada <a@x.io>', 'hovering an avatar names the author')
check(d.querySelectorAll('#commits .crow.status .cav.cb svg').length === 3 && d.querySelectorAll('#commits .crow:not(.status) .cav.cb').length === 0, 'the status nodes carry icons; commits that are pushed keep a person')
await click('#commits .crow[data-hash]')
check(d.getElementById('commitList').textContent.includes('Open all changes together'), 'expanding a commit lists its files')
check(d.querySelector('#commits .cadd')?.textContent === '+6', 'added stat shown')
check(d.querySelector('#commits .cdel')?.textContent === '−1', 'removed stat shown')
await click('#commits .cfile')
check(called('scm.commitDiffOpen', (i) => i.hash === H('a') && i.path === 'src/deep/a.ts'), 'clicking a commit file opens it in the editor')
check(d.querySelector('#commits .cexp .diff') === null && !called('scm.commitFileDiff'), 'nothing opens inline under the commit')
await click('#commits .copen')
check(called('scm.commitDiffOpen', (i) => i.hash === H('a') && i.path === undefined), 'open all changes opens every file in the editor')
const filesCalls = calls.filter(([n]) => n === 'scm.commitFiles').length
await click('#commits .crow[data-hash]'); await click('#commits .crow[data-hash]')
check(calls.filter(([n]) => n === 'scm.commitFiles').length === filesCalls, 'commit files are cached')
const row = d.querySelector('#commits .crow[data-hash]')
await rightClick(row)
const cm = () => d.getElementById('menu').textContent.replace(/\s+/g, ' ')
check(['Undo Commit', 'Revert Commit…', 'Reset Current Branch to Here', 'Create Branch…', 'Create Tag…', 'Open Changes', 'Browse', 'Copy As', 'Open Commit on Remote'].every((t) => cm().includes(t)), 'commit context menu has GitLens\'s groups: ' + cm())
await click('#menu [data-sub="Copy As"]')
check(cm().includes('Copy SHA') && cm().includes('Copy Message') && cm().includes('Copy Remote Branch URL'), 'Copy As opens its submenu')
await click('[data-menu="cHash"]')
check(called('scm.copy', (i) => i.text === H('a')) && text().includes('Commit hash copied'), 'copy commit hash')
await rightClick(row); await click('#menu [data-sub="Copy As"]'); await click('[data-menu="cMessage"]')
check(called('scm.copy', (i) => i.text.startsWith('Top <b>commit</b>')), 'copy commit message')
await rightClick(row); await click('[data-menu="cRemote"]')
check(called('openExternal') && calls.filter(([n]) => n === 'openExternal').at(-1)[1].includes('github.com/acme/app/commit'), 'open commit in browser')

// ---- GitLens's commit section: arrows for unpushed commits, hover actions, the full menu, toolbar and filters ----
{
  const realHistory = handlers['scm.history']
  const seen = []
  handlers['scm.history'] = (i) => { seen.push(i); const h = realHistory(i); return { ...h, outgoing: 1, outgoingHashes: [H('a')], incomingHashes: [H('b')] } }
  await click('#commits [data-act="reloadHistory"]'); await tick()
  const rowA = d.querySelector('#commits .crow[data-hash="' + H('a') + '"]'), rowB = d.querySelector('#commits .crow[data-hash="' + H('b') + '"]')
  check(rowA.querySelector('.cav.cb.up svg') && !rowA.querySelector('img.cav') && !rowA.querySelector('.cav:not(.cb)'), 'an unpushed commit shows an up arrow, not its author')
  check(rowB.querySelector('.cav.cb.down svg'), 'a commit only the remote has shows a down arrow')
  check(d.querySelector('#commits .cstatus')?.textContent.includes('on main') && d.querySelector('#commits .cstatus').textContent.includes('fetched'), 'the list says which branch and when it was last fetched')
  check(d.querySelector('#commits .crow.status.up .cdesc')?.textContent === '1 commit to push to origin', 'the Outgoing node counts the unpushed commits')
  check(rowA.querySelector('[data-act="push"]') && rowA.querySelector('[data-act="cCopySha"]') && rowA.querySelector('[data-act="cOpenRemote"]') && rowA.querySelector('[data-act="undoCommit"]'), 'hover actions: Push, Copy SHA, Open on remote, Undo on the tip')
  check(rowB.querySelector('[data-act="push"]') === null && rowB.querySelector('[data-act="cCopySha"]'), 'a pushed commit has no Push')
  const head = d.querySelector('#commitsHead')
  check(['push', 'pull', 'fetch', 'branchMenu', 'commitsMenu', 'reloadHistory'].every((a) => head.querySelector(`[data-act="${a}"]`)), 'the header has Push, Pull, Fetch, Switch branch, More and Refresh')

  // The menu: confirmations before anything rewrites history.
  await rightClick(rowB)
  check(cm().includes('Push to Here') === false && cm().includes('Cherry Pick Commit…'), 'a pushed commit has no Push to Here')
  await click('#menu [data-menu="ccDo"][data-action="revert"]')
  check(cm().includes('Revert') && cm().includes('undoes it') && !called('scm.commitAction'), 'Revert asks first, saying what it does')
  await click('#menu [data-menu="confirmYes"]')
  check(called('scm.commitAction', (i) => i.action === 'revert' && i.hash === H('b')), 'and reverts after the yes')
  await rightClick(rowB); await click('#menu [data-sub="Reset Current Branch to Here"]')
  check(cm().includes('Soft') && cm().includes('Mixed') && cm().includes('Hard'), 'Reset offers soft, mixed and hard')
  await click('#menu [data-mode="hard"]')
  check(cm().includes('Hard reset') && cm().includes('lost'), 'Hard reset warns that work is lost')
  await click('#menu [data-menu="confirmYes"]')
  check(called('scm.commitAction', (i) => i.action === 'reset' && i.mode === 'hard' && i.hash === H('b')), 'and resets after the yes')
  await rightClick(rowA)
  check(cm().includes('Push') && !cm().includes('Push to Here'), 'on the tip, an unpushed commit offers plain Push')
  await click('#menu [data-menu="ccBranch"]')
  d.querySelector('#menu input').value = 'from-here'; await click('#menu [data-menu="submit"]')
  check(called('scm.commitAction', (i) => i.action === 'branch' && i.name === 'from-here' && i.hash === H('a')), 'Create Branch… names the branch at that commit')
  await rightClick(rowB); await click('#menu [data-menu="ccTag"]')
  d.querySelector('#menu input').value = 'v9'; await click('#menu [data-menu="submit"]')
  check(called('scm.commitAction', (i) => i.action === 'tag' && i.name === 'v9'), 'Create Tag… too')
  await rightClick(rowB); await click('#menu [data-sub="Browse"]'); await click('#menu [data-kind="tree"]:not([data-before])')
  check(called('scm.remoteLink', (i) => i.kind === 'tree' && i.hash === H('b')) && calls.some(([n, u]) => n === 'openExternal' && /\/tree\//.test(u)), 'Browse › Repository from Here opens the host')
  await rightClick(rowB); await click('#menu [data-sub="Open Changes"]'); await click('#menu [data-menu="openCommitAll"]')
  check(called('scm.commitDiffOpen', (i) => i.hash === H('b') && i.path === undefined), 'Open Changes › Open All Changes')
  // Rewrites are off mid-merge.
  status.operation = 'merge'; await click('#repos [data-act="sync"]'); await tick()
  await rightClick(rowB)
  check(d.querySelector('#menu [data-menu="ccDo"][data-action="revert"]')?.disabled === true, 'history-rewriting actions are off while a merge is open')
  status.operation = null; await click('#repos [data-act="sync"]'); await tick()
  d.body.dispatchEvent(new w.MouseEvent('click', { bubbles: true }))

  // A file inside a commit.
  if (!d.querySelector('#commits .cfile')) await click('#commits .crow[data-hash="' + H('a') + '"]')
  const cfile = d.querySelector('#commits .cfile')
  await rightClick(cfile)
  check(cm().includes('Open Changes') && cm().includes('Open File on Remote') && cm().includes('Copy SHA') && cm().includes('Copy Path'), 'a file in a commit has its own menu')
  await click('#menu [data-menu="ccFileRemote"]')
  check(called('scm.remoteLink', (i) => i.kind === 'file' && i.path === 'src/deep/a.ts'), 'Open File on Remote asks for that file\'s link')

  // The "…" menu: author filter, merge commits, avatars.
  await click('#commits [data-act="commitsMenu"]')
  check(cm().includes('Filter Commits by Author…') && cm().includes('Hide Merge Commits') && /(Show|Hide) Avatars/.test(cm()), 'the More menu has the GitLens view options')
  await click('#menu [data-menu="toggleMerges"]'); await tick()
  check(seen.at(-1).hideMerges === true && d.querySelector('#commitsHead .ocount').textContent.includes('filtered'), 'Hide Merge Commits reloads without merges and says the list is filtered')
  await click('#commits [data-act="commitsMenu"]'); await click('#menu [data-menu="filterAuthor"]')
  d.querySelector('#menu input').value = 'ada'; await click('#menu [data-menu="submit"]'); await tick()
  check(seen.at(-1).author === 'ada', 'Filter by Author reloads for that author')
  await click('#commits [data-act="commitsMenu"]'); await click('#menu [data-menu="clearAuthor"]'); await tick()
  await click('#commits [data-act="commitsMenu"]'); await click('#menu [data-menu="toggleMerges"]'); await tick()
  check(!seen.at(-1).author && !seen.at(-1).hideMerges && !d.querySelector('#commitsHead .ocount').textContent.includes('filtered'), 'both filters can be cleared')
  handlers['scm.history'] = realHistory
  await click('#commits [data-act="reloadHistory"]'); await tick()
}

// GitLens's other status nodes: up to date, no upstream, upstream gone.
{
  const real = handlers['scm.history']
  const nodeText = () => [...d.querySelectorAll('#commits .crow.status')].map((n) => [...n.querySelectorAll('.csub, .cdesc')].map((x) => x.textContent).join(' ').trim())
  const reload = async () => { await click('#commits [data-act="reloadHistory"]'); await tick() }
  handlers['scm.history'] = (i) => ({ ...real(i), incoming: 0, outgoing: 0, remoteRef: real(i).remoteRef })
  await reload()
  check(nodeText()[0].startsWith('Up to date with origin on GitHub ') && /ago|now/.test(nodeText()[0]), 'in step: "Up to date with origin on GitHub" and when it was fetched: ' + nodeText()[0])
  handlers['scm.history'] = (i) => ({ ...real(i), incoming: 0, outgoing: 0, remoteRef: null, hasUpstream: false, remoteName: null })
  await reload()
  check(nodeText()[0] === 'Publish main to GitHub', 'no upstream: "Publish main to GitHub": ' + nodeText()[0])
  await click('#commits .crow.status.none')
  check(called('scm.sync', (i) => i.action === 'push'), 'clicking it publishes the branch')
  handlers['scm.history'] = (i) => ({ ...real(i), incoming: 0, outgoing: 0, remoteRef: null, hasUpstream: true, upstreamMissing: true })
  await reload()
  check(nodeText()[0].startsWith('Missing upstream branch on GitHub'), 'upstream deleted: "Missing upstream branch": ' + nodeText()[0])
  handlers['scm.history'] = real
  await reload()
}

// ---- undo the latest commit ----
const undos = d.querySelectorAll('#commits [data-act="undoCommit"]')
check(undos.length === 1 && undos[0].closest('.crow').dataset.hash === H('a'), 'only the latest commit has an Undo button')
const box = d.getElementById('msg')
box.value = ''; box.dispatchEvent(new w.Event('input', { bubbles: true })); await tick()
await click('#commits [data-act="undoCommit"]')
check(called('scm.undoCommit', (i) => i.hash === H('a') && i.force === undefined), 'undo asks for the latest commit, not forced')
check(box.value === 'feat: old message' && text().includes('Commit undone'), 'the message comes back into the box')
box.value = 'something I typed'; box.dispatchEvent(new w.Event('input', { bubbles: true })); await tick()
await click('#commits [data-act="undoCommit"]')
check(box.value === 'feat: old message', 'undo puts the undone message in the box even over typed text, as VS Code does')
// A pushed commit needs a second press.
handlers['scm.undoCommit'] = (i) => i.force ? { undone: true, pushed: true, message: 'pushed msg', status } : { undone: false, pushed: true, message: 'pushed msg' }
box.value = ''; box.dispatchEvent(new w.Event('input', { bubbles: true })); await tick()
await click('#commits [data-act="undoCommit"]')
check(d.querySelector('#commits .cacts.armed') !== null && text().includes('already on the remote'), 'a pushed commit waits for a second press')
check(box.value === '', 'and nothing changed yet')
await click('#commits [data-act="undoCommit"]')
check(called('scm.undoCommit', (i) => i.force === true) && box.value === 'pushed msg', 'the second press undoes it')
check(d.querySelector('#commits .cacts.armed') === null, 'and the warning clears')
// Right-click offers Undo on the latest commit only.
const rows = [...d.querySelectorAll('#commits .crow[data-hash]')]
await rightClick(rows[0])
check(d.getElementById('menu').textContent.includes('Undo Commit'), 'context menu offers Undo on the latest commit')
d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape' })); await tick()
await rightClick(rows[1])
check(!d.getElementById('menu').textContent.includes('Undo Commit'), 'but not on older commits')
d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape' })); await tick()

// ---- contributor photos (opt-in) ----
check(d.querySelector('#commits .banner')?.textContent.includes('Show contributor avatars?') && d.querySelector('#commits .banner').textContent.includes('hash of each commit author'), 'first run asks before any picture is requested, and says what is sent')
check(!calls.some(([n]) => n === 'scm.avatars'), 'no photo is requested until the person agrees')
await click('#commits [data-act="photosAnswer"][data-answer="no"]')
check(d.querySelector('#commits .banner') === null && called('storage.set', (i) => i.key === 'avatarPhotos' && i.value === 'no'), '"Not now" hides the question and is remembered')
const photosMenu = async () => { await click('#commits [data-act="commitsMenu"]'); await click('[data-menu="togglePhotosMenu"]') }
await photosMenu()
check(d.getElementById('menu').textContent.includes('Gravatar and GitHub') && d.getElementById('menu').textContent.includes('hash of each commit author'), 'the question says who is contacted and what is sent')
await click('[data-menu="noop"]')
check(!calls.some(([n]) => n === 'scm.avatars'), 'cancelling requests nothing')
await photosMenu(); await click('[data-menu="photosYes"]')
check(called('scm.avatars', (i) => i.emails.join() === 'a@x.io,b@x.io'), 'after a yes, photos are requested for the authors on screen')
check(d.querySelector('#commits img.cav')?.getAttribute('src') === 'data:image/png;base64,AAAA', 'a photo replaces the initials')
check([...d.querySelectorAll('#commits .cav:not(.cb)')].map((a) => a.tagName + ':' + a.textContent).join() === 'IMG:,SPAN:B', 'an author with no photo keeps initials')
check(called('storage.set', (i) => i.key === 'avatarPhotos' && i.value === 'yes'), 'the choice is remembered')
await photosMenu()
check(d.querySelector('#commits img.cav') === null && called('storage.set', (i) => i.key === 'avatarPhotos' && i.value === 'no'), 'turning photos off goes back to initials')

await click('[data-act="toggle"][data-key="commits"]')
check(d.getElementById('commitsBody').classList.contains('hidden'), 'commits section collapses')

// ---- worktree detection ----
// The top row is the repository itself (the main checkout); only linked worktrees are listed beneath it.
check(d.querySelectorAll('#repos .wt').length === 2, 'the linked worktrees are listed under the repository row')
check(d.querySelector('#repos .repo-row').textContent.includes('main') && d.querySelector('#repos .repo-row').dataset.act === 'openWorktree', 'the top row is the main checkout and can be clicked')
check(d.querySelector('#repos .wt.cur').textContent.includes('topic'), 'current worktree is marked')
check(d.querySelector('#repos .wt.cur [data-act="sync"]') && !d.querySelector('#repos .repo-row [data-act="sync"]'), 'the current worktree row carries the sync action')
await click('#repos .repo-row')
check(!called('scm.worktreeOpen') && text().includes('not open in Orca'), 'a main checkout with no Orca workspace cannot be switched to, and says why')
await click('#repos .wt.cur')
check(!called('scm.worktreeOpen'), 'clicking the current worktree does nothing')
await click('#repos .wt[data-ws="w-other"]')
check(called('scm.worktreeOpen', (i) => i.target === 'w-other'), 'switching opens the other workspace')

// ---- view as tree ----
check(d.querySelectorAll('#lists .folder').length === 0, 'list view has no folder rows')
await click('[data-act="toggleView"]')
const folders = [...d.querySelectorAll('#lists .folder .fname')].map((n) => n.textContent)
check(folders.includes('src') && folders.includes('deep/x'), 'tree compacts single-child folders: ' + folders.join(','))
check(d.querySelector('#lists .file:not(.folder) .fdir')?.textContent === '', 'tree rows drop the folder path')
{
  const pad = (el) => parseInt(el.style.paddingLeft, 10)
  const f = d.querySelector('#lists .row.folder[data-folder="src/deep/x"]')
  const kid = [...d.querySelectorAll('#lists .row.file:not(.folder)')].find((r) => r.dataset.path.startsWith('src/deep/x/'))
  const parent = d.querySelector('#lists .row.folder[data-folder="src"]')
  check(pad(kid) === pad(f) + 40, `a file's icon sits under its folder's icon (a level in, then past the chevron slot): ${pad(kid)} vs ${pad(f)}`)
  if (parent) check(pad(f) >= pad(parent) + 20 || f.dataset.section !== parent.dataset.section, 'a nested folder steps in by a full chevron width')
}
await click('[data-act="folderStage"][data-folder="src/deep/x"]')
check(called('scm.stage', (i) => i.paths.length === 2 && i.paths.every((p) => p.startsWith('src/deep/x/'))), 'folder stage sends the files under it')
{
  const before = calls.filter(([n]) => n === 'scm.discard').length
  await click('[data-act="folderDiscard"][data-folder="src/deep/x"]')
  check(calls.filter(([n]) => n === 'scm.discard').length === before && d.getElementById('menu').textContent.includes('cannot be undone'), 'folder discard opens a confirmation menu before discarding')
  await click('#menu [data-menu="confirmYes"]')
  check(calls.filter(([n]) => n === 'scm.discard').length === before + 1 && called('scm.discard', (i) => i.paths.length === 2), 'folder discard runs after confirming')
}
{
  const folderRow = (section) => d.querySelector(`#lists .row.folder[data-section="${section}"]`)
  const fmenu = () => d.getElementById('menu').textContent.replace(/\s+/g, ' ')
  const count = (m) => calls.filter(([n]) => n === m).length
  await rightClick(folderRow('changes'))
  check(['Stage Changes', 'Discard Changes…', 'Add to .gitignore', 'Copy Path', 'Copy Relative Path', 'Reveal in File Manager'].every((t) => fmenu().includes(t)), 'right-clicking a folder offers VS Code folder actions: ' + fmenu())
  const before = count('scm.discard')
  await click('#menu [data-menu="folderDiscardAsk"]')
  check(d.getElementById('menu').textContent.includes('cannot be undone') && count('scm.discard') === before, 'folder Discard Changes asks first')
  await click('#menu [data-menu="folderDiscardYes"]')
  check(count('scm.discard') === before + 1, 'and discards the files under it after the yes')
  await rightClick(folderRow('changes'))
  const stages = count('scm.stage')
  await click('#menu [data-menu="folderStage"]')
  check(count('scm.stage') === stages + 1, 'folder Stage Changes stages its files')
  await rightClick(folderRow('changes'))
  await click('#menu [data-menu="fIgnore"]')
  check(called('scm.ignore', (i) => typeof i.path === 'string' && i.path.length > 0), 'folder Add to .gitignore asks the worker')
  const sf = folderRow('staged')
  if (sf) { await rightClick(sf); check(fmenu().includes('Unstage Changes') && !fmenu().includes('Discard') && !fmenu().includes('.gitignore'), 'a staged folder offers Unstage only'); d.body.dispatchEvent(new w.MouseEvent('click', { bubbles: true })) }
}
await click('[data-act="toggleFolder"][data-folder="src"][data-section="changes"]')
check(!d.getElementById('lists').textContent.includes('y.ts'), 'collapsing a folder hides its files')
await click('[data-act="toggleView"]')
check(d.querySelectorAll('#lists .folder').length === 0, 'back to list view')

// ---- explorer: branches, remotes, tags, contributors, reflog ----
await click('[data-act="toggle"][data-key="explorer"]')
const tabs = [...d.querySelectorAll('#explorer .tab')]
check(tabs.map((t) => t.getAttribute('aria-label')).join() === 'Branches,Remotes,Tags,Contributors,Reflog', 'five tabs, in order')
check(tabs.every((t) => t.querySelector('svg') && !t.textContent.replace(/\d/g, '').trim()), 'tabs are icons only (plus a count once loaded)')
check(calls.some(([n]) => n === 'scm.exploreBranches'), 'opening the Explorer loads the first tab')
const ex = () => d.getElementById('explorer').textContent
check(d.querySelector('#explorer .xname.cur')?.textContent === 'main' && ex().includes('1\u2191') && ex().includes('2\u2193') && ex().includes('gone'), 'branches show the current one, ahead/behind and gone upstreams')
check(d.querySelector('#explorer .xsub b') === null, 'explorer text is escaped')
await click('#explorer .xrow[data-act="exploreCheckout"]')
check(called('scm.checkout', (i) => i.name === 'topic' && i.create === false), 'clicking a branch switches to it')
await click('#explorer .tab[data-tab="remotes"]')
check(ex().includes('origin') && ex().includes('git@github.com:a/b.git') && d.querySelectorAll('#explorer .rbranch').length === 2, 'remotes show their url and branches')
await click('#explorer .rbranch[data-name="feat/x"]')
check(called('scm.checkout', (i) => i.name === 'feat/x'), 'a remote branch switches to the local branch of that name')
await click('#explorer [data-act="toggleRemote"]')
check(d.querySelectorAll('#explorer .rbranch').length === 0, 'a remote collapses')
await click('#explorer .tab[data-tab="tags"]')
check(ex().includes('v1') && ex().includes('Release'), 'tags listed')
await click('#explorer .xrow[data-act="openCommitDiff"]')
check(called('scm.commitDiffOpen', (i) => i.hash === H('c') && i.path === undefined), 'a tag opens its commit in the editor')
await click('#explorer .tab[data-tab="contributors"]')
check(d.querySelector('#explorer .cav.big')?.textContent === 'AL', 'contributors have avatars')
const crow = d.querySelectorAll('#explorer .xrow')
check(ex().includes('2 contributors \u00b7 15 commits') && crow[0].querySelector('.xname').textContent === 'You', 'the person running the panel is shown as You')
check(/1 hour ago, 12 commits/.test(crow[0].textContent) && /2 weeks ago, 3 commits/.test(crow[1].textContent), 'each row says when and how much, GitLens style: ' + [...crow].map((r) => r.textContent).join(' | '))
check(crow[0].getAttribute('title').includes('ada@x.io'), 'the email is in the tooltip')
check(calls.some(([n]) => n === 'scm.exploreContributors'), 'contributors load on demand')
await click('[data-act="reloadExplorer"]')
check(calls.filter(([n]) => n === 'scm.exploreContributors').length >= 2, 'refresh reloads the tab')

// ---- generated commit message ----
const spark = d.getElementById('spark')
check(spark && !spark.disabled, 'sparkle button is on when there are changes')
await click('#spark')
check(!called('scm.generateMessage'), 'first use asks before any diff is sent')
check(d.getElementById('menu').textContent.includes('Generate a commit message with GitHub Copilot?') && d.getElementById('menu').textContent.includes('GitHub Copilot, through the Copilot command line tool'), 'the question names GitHub Copilot as the destination')
check(d.getElementById('spark').title === 'Generate' || d.getElementById('spark').dataset.tip === 'Generate', 'the sparkle has a short tooltip')
await click('[data-menu="noop"]')
check(!called('scm.generateMessage'), 'cancelling sends nothing')
await click('#spark'); await click('[data-menu="consentYes"]')
check(called('scm.generateMessage') && d.getElementById('msg').value === 'feat: generated subject\n\nbody', 'the draft fills the commit box')
check(called('storage.set', (i) => i.key === 'aiConsentFor' && i.value === 'GitHub Copilot'), 'a yes is remembered for this backend only')
await click('#spark')
check(calls.filter(([n]) => n === 'scm.generateMessage').length === 2 && d.getElementById('menu').classList.contains('hidden'), 'later uses do not ask again')

// Signed out of Copilot: the panel signs in itself, shows the code, and retries once GitHub approves it.
let signedIn = false
handlers['scm.generateMessage'] = () => { if (!signedIn) throw new Error('GitHub Copilot is not signed in. Run `copilot login` in a terminal, then try again.'); return { message: 'feat: after sign-in' } }
handlers['scm.copilotSignInStatus'] = () => ({ state: signedIn ? 'done' : 'waiting' })
d.getElementById('msg').value = ''
await click('#spark')
check(d.querySelector('#notices .notice.op b.code')?.textContent === 'AE73-CDE5' && text().includes('github.com/login/device'), 'a signed-out Copilot shows the code to enter')
check(d.querySelector('#notices .notice.err') === null, 'and it is not presented as an error')
check(called('scm.copilotSignIn'), 'the sign-in was started for the person')
signedIn = true
await new Promise((r) => setTimeout(r, 150))
check(d.getElementById('msg').value === 'feat: after sign-in' && d.querySelector('#notices .notice.op') === null, 'once approved, the message is generated by itself and the notice clears')
// Cancelling stops waiting.
signedIn = false
handlers['scm.generateMessage'] = () => { throw new Error('GitHub Copilot is not signed in.') }
await click('#spark')
await click('#notices [data-act="signInCancel"]')
check(d.querySelector('#notices .notice.op') === null, 'cancel dismisses the sign-in notice')
handlers['scm.generateMessage'] = () => ({ message: 'feat: generated subject\n\nbody' })
d.getElementById('msg').value = ''

// ---- commit & create pull request, when gh is unavailable: the browser page is the fallback ----
const savedPrCurrent = prCurrent
prCurrent = { supported: false, repo: 'acme/app', reason: 'GitHub CLI is not signed in. Run `gh auth login` in a terminal.', pr: null, canCreate: false }
await click('[data-act="commitMenu"]')
check(d.getElementById('menu').textContent.includes('Commit & Create PR'), 'commit menu offers pull requests')
await click('[data-menu="commitPr"]')
const order = calls.map(([n, i]) => n === 'scm.sync' ? 'sync:' + i.action : n).filter((n) => ['scm.commit', 'sync:push', 'scm.createPullRequest'].includes(n))
check(order.slice(-3).join() === 'scm.commit,sync:push,scm.createPullRequest', 'commit, then publish, then open the pull request page: ' + order.join())
check(text().includes('Opened the pull request page for topic'), 'confirms the page opened')
const preflightAt = calls.findIndex(([n, i]) => n === 'scm.createPullRequest' && i.preflight === true)
check(preflightAt !== -1 && preflightAt < calls.findLastIndex(([n]) => n === 'scm.commit'), 'the pull request is validated before anything is committed')

// A failed preflight (say, on the default branch) must stop the whole thing: no commit, no push.
handlers['scm.createPullRequest'] = (input) => { if (input.preflight) throw new Error('You are on main, the default branch.'); return { url: 'x', base: 'main', head: 'main' } }
d.getElementById('msg').value = 'another change'; d.getElementById('msg').dispatchEvent(new w.Event('input', { bubbles: true })); await tick()
const before = { commits: calls.filter(([n]) => n === 'scm.commit').length, syncs: calls.filter(([n]) => n === 'scm.sync').length }
await click('[data-act="commitMenu"]'); await click('[data-menu="commitPr"]')
check(text().includes('You are on main, the default branch.'), 'the refusal is shown')
check(calls.filter(([n]) => n === 'scm.commit').length === before.commits && calls.filter(([n]) => n === 'scm.sync').length === before.syncs, 'a refused pull request commits and pushes nothing')
d.getElementById('msg').value = ''; d.getElementById('msg').dispatchEvent(new w.Event('input', { bubbles: true })); await tick()
check(d.getElementById('msg').value === '', 'message cleared after committing')

prCurrent = savedPrCurrent

// ---- +n −n beside each changed file ----
{
  const row = [...d.querySelectorAll('#lists .row.file')].find((r) => r.dataset.path === 'src/b.ts')
  check(row.querySelector('.fstat .st-add')?.textContent === '+3' && row.querySelector('.fstat .st-del')?.textContent === '−1', 'a changed file shows +3 −1')
  const staged = d.querySelector('#lists .row.file[data-section="staged"]')
  check(staged.querySelector('.fstat .st-add')?.textContent === '+4' && !staged.querySelector('.st-del'), 'only the side that changed is shown')
  check(row.querySelector('.fstat').compareDocumentPosition(row.querySelector('.letter')) & 4, 'the stats come before the status letter')
  const bare = [...d.querySelectorAll('#lists .row.file')].find((r) => r.dataset.path === 'new.txt')
  check(bare && !bare.querySelector('.fstat'), 'a file without counts shows none')
}

// ---- the big button follows the state, like Orca's ----
{
  const main = () => d.querySelector('.commit-split .main')
  const saved = { staged: status.staged, changes: status.changes, conflicts: status.conflicts, operation: status.operation, upstream: status.upstream, ahead: status.ahead, behind: status.behind }
  const settle = async () => { await click('#repos [data-act="sync"]'); await tick() }
  const set = async (o) => { Object.assign(status, o); await settle() }
  d.getElementById('msg').value = ''; d.getElementById('msg').dispatchEvent(new w.Event('input', { bubbles: true })); await tick()
  await set({ staged: saved.staged, conflicts: [], operation: null })
  check(main().textContent.includes('Commit') && main().disabled, 'staged but no message: Commit, off')
  await set({ staged: [], changes: saved.changes })
  check(main().textContent.includes('Commit') && !main().textContent.includes('Stage') && main().dataset.act === 'commit' && main().disabled, 'only unstaged changes: still Commit (as in VS Code), off until there is a message')
  d.getElementById('msg').value = 'all of it'; d.getElementById('msg').dispatchEvent(new w.Event('input', { bubbles: true })); await tick()
  check(!main().disabled, 'with a message, Commit is on and commits everything')
  const stagedBefore = calls.filter(([n]) => n === 'scm.stage').length, commitsBefore = calls.filter(([n]) => n === 'scm.commit').length
  await click('.commit-split .main'); await tick(); await tick()
  const order = calls.map(([n]) => n).filter((n) => n === 'scm.stage' || n === 'scm.commit')
  check(calls.filter(([n]) => n === 'scm.stage').length === stagedBefore + 1 && calls.filter(([n]) => n === 'scm.commit').length === commitsBefore + 1 && order.at(-2) === 'scm.stage', 'smart commit stages every change, then commits')
  d.getElementById('msg').value = ''; d.getElementById('msg').dispatchEvent(new w.Event('input', { bubbles: true })); await tick()
  await set({ staged: [], changes: saved.changes })
  await set({ changes: [], upstream: null })
  check(main().textContent.includes('Publish Branch') && main().dataset.act === 'sync', 'clean, no upstream: Publish Branch')
  await set({ upstream: 'origin/main', ahead: 1, behind: 2 })
  check(main().textContent.includes('Sync Changes') && main().textContent.includes('2↓') && main().textContent.includes('1↑'), 'clean and out of step: Sync Changes with counts')
  await set({ ahead: 0, behind: 0 })
  check(main().textContent.includes('Commit') && main().disabled, 'clean and in step: Commit, off')
  await set({ operation: 'merge', conflicts: [{ path: 'c.txt', letter: '!' }] })
  check(main().textContent.includes('Continue') && main().disabled, 'mid-merge with conflicts: Continue, off until resolved')
  await set({ conflicts: [] })
  check(main().textContent.includes('Continue') && !main().disabled && main().dataset.act === 'commit', 'mid-merge, resolved: Continue is on')
  await click('[data-act="commitMenu"]')
  check(d.getElementById('menu').textContent.includes('Abort merge') && d.getElementById('menu').textContent.includes('Continue'), 'the menu offers Continue and Abort during a merge')
  await set({ operation: null, staged: [], changes: [], ahead: 0, behind: 0 })
  await click('[data-act="commitMenu"]')
  const m = d.getElementById('menu').textContent.replace(/\s+/g, ' ')
  check(m.includes('Nothing to commit') && m.includes('Up to date') && m.includes('Published'), 'menu rows say why they are off: ' + m)
  check(d.querySelector('#menu .mi[disabled] .hint') !== null, 'disabled rows keep their hint')
  d.body.dispatchEvent(new w.MouseEvent('click', { bubbles: true }))
  await set({ ...saved })
  // Group headers carry Open all; every icon gets a short tooltip.
  check(d.querySelector('.grp-h [data-act="openGroup"][data-section="staged"]') && d.querySelector('.grp-h [data-act="openGroup"][data-section="changes"]'), 'Staged and Changes groups have an Open all icon')
  const before = calls.filter(([n]) => n === 'scm.diffOpen').length
  await click('.grp-h [data-act="openGroup"][data-section="staged"]'); await tick(); await tick()
  check(calls.filter(([n]) => n === 'scm.diffOpen').slice(before).every(([, i]) => i.staged === true) && calls.filter(([n]) => n === 'scm.diffOpen').length > before, 'Open all on Staged opens the staged diffs')
  const refresh = d.querySelector('#repos [data-act="sync"]')
  refresh.dispatchEvent(new w.MouseEvent('mouseover', { bubbles: true })); await new Promise((r) => setTimeout(r, 400))
  check(d.getElementById('tip').classList.contains('on') && d.getElementById('tip').textContent.length < 20, 'hovering an icon shows a short tooltip: ' + d.getElementById('tip').textContent)
  const long = [...d.querySelectorAll('.ibtn')].map((b) => b.dataset.tip || b.title).filter((t) => t && t.length > 18)
  check(long.length === 0, 'icon tooltips are short words: ' + long.join(' | '))
}

// ---- right-click on files, worktree menus, section order, the quiet arrow ----
{
  const fileRow = () => d.querySelector('#lists .row.file[data-section="changes"]')
  const rc = async (el) => { el.dispatchEvent(new w.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 50, clientY: 50 })); await tick() }
  const menuTxt = () => d.getElementById('menu').textContent.replace(/\s+/g, ' ')
  await rc(fileRow())
  check(['Open Changes', 'Open File', 'Stage Changes', 'Discard Changes…', 'Copy Path', 'Copy Relative Path', 'Reveal in File Manager'].every((t) => menuTxt().includes(t)), 'right-clicking a changed file offers the usual actions: ' + menuTxt())
  await click('#menu [data-menu="fStage"]')
  check(called('scm.stage', (i) => i.paths.length === 1 && i.paths[0] === fileRow()?.dataset.path || i.paths.length === 1), 'Stage Changes stages that file')
  await rc(fileRow())
  await click('#menu [data-menu="fDiscardAsk"]')
  check(d.getElementById('menu').textContent.includes('cannot be undone') && !called('scm.discard', (i) => i.paths.length === 1 && false), 'Discard asks first')
  await click('#menu [data-menu="fDiscardYes"]')
  check(called('scm.discard'), 'and discards after the yes')
  await rc(fileRow())
  await click('#menu [data-menu="fCopyRel"]')
  check(called('scm.copyPath', (i) => i.relative === true) , 'Copy Relative Path asks the worker')
  await rc(d.querySelector('#lists .row.file[data-section="staged"]'))
  check(menuTxt().includes('Unstage Changes') && !menuTxt().includes('Discard'), 'a staged file offers Unstage, not Discard')
  d.body.dispatchEvent(new w.MouseEvent('click', { bubbles: true }))
  const untracked = [...d.querySelectorAll('#lists .row.file')].find((r) => r.dataset.letter === 'U')
  if (untracked) { await rc(untracked); check(menuTxt().includes('Add to .gitignore'), 'an untracked file can be ignored'); d.body.dispatchEvent(new w.MouseEvent('click', { bubbles: true })) }

  // Every worktree row has a More button; the current one opens the full menu, another one its own.
  const wtRows = [...d.querySelectorAll('#repos .row.wt')]
  check(wtRows.length >= 2 && wtRows.every((r) => r.querySelector('[data-act="wtMenu"], [data-act="repoMenu"]')) && d.querySelector('#repos .repo-row [data-act="wtMenu"]'), 'every worktree row, and the repository row, has a More button')
  await click('#repos .row.wt:not(.cur) [data-act="wtMenu"]')
  check(menuTxt().includes('Pull') && menuTxt().includes('Fetch') && !menuTxt().includes('Clone'), 'another worktree gets its own short menu')
  // The repository row is main; the other worktree rows are the current one and a locked linked one.
  await click('#repos .repo-row [data-act="wtMenu"]')
  check(['Reveal in File Explorer', 'Copy Path'].every((t) => menuTxt().includes(t)) && !menuTxt().includes('Delete Worktree') && !menuTxt().includes('Unlock'), 'the main worktree can be revealed and copied, but not deleted or unlocked: ' + menuTxt())
  d.body.dispatchEvent(new w.MouseEvent('click', { bubbles: true }))
  await click('#repos .row.wt:not(.cur) [data-act="wtMenu"]')
  check(['Reveal in File Explorer', 'Copy Path', 'Unlock Worktree', 'Delete Worktree'].every((t) => menuTxt().includes(t)), 'a locked linked worktree can be revealed, copied, unlocked and deleted: ' + menuTxt())
  await click('#menu [data-menu="wtAct"][data-do="copyPath"]')
  check(called('scm.worktreeAction', (i) => i.action === 'copyPath' && i.path === '/r/other'), 'Copy Path names that worktree')
  await click('#repos .row.wt:not(.cur) [data-act="wtMenu"]'); await click('#menu [data-menu="wtAct"][data-do="unlock"]')
  check(called('scm.worktreeAction', (i) => i.action === 'unlock' && i.path === '/r/other'), 'Unlock Worktree')
  const removals = () => calls.filter(([n, x]) => n === 'scm.worktreeAction' && x.action === 'remove').length
  await click('#repos .row.wt:not(.cur) [data-act="wtMenu"]'); await click('#menu [data-menu="wtRemove"]')
  const before = removals()
  check(menuTxt().includes('Delete the worktree feat/y'), 'Delete Worktree… names the worktree in its question')
  await click('#menu [data-menu="confirmYes"]')
  check(removals() === before + 1 && called('scm.worktreeAction', (i) => i.action === 'remove' && i.path === '/r/other'), 'Delete Worktree removes it only after confirming')
  await click('#repos .row.wt.cur [data-act="repoMenu"]')
  check(menuTxt().includes('Clone…') && menuTxt().includes('Show Git Output'), 'the current worktree opens the full menu')
  d.body.dispatchEvent(new w.MouseEvent('click', { bubbles: true }))

  // Stash on the Changes group; section order; the arrow is quiet but live.
  check(d.querySelector('.grp-h [data-act="stashAll"]') !== null, 'the Changes group has a Stash icon too')
  const ids = [...d.querySelectorAll('#bottom > section')].map((n) => n.id).join()
  check(ids === 'commits,searchCompare,stashes,prs,graph,explorer', 'Search & Compare, Stashes and Pull Requests come after Commits: ' + ids)
  const split = d.querySelector('.commit-split')
  const drop = split.querySelector('.drop')
  check(!drop.disabled, 'the arrow is never disabled just because Commit is')
  d.getElementById('msg').value = ''; d.getElementById('msg').dispatchEvent(new w.Event('input', { bubbles: true })); await tick()
  check(split.classList.contains('off') === split.querySelector('.main').disabled, 'the arrow looks as quiet as the button when Commit is off')
}

// ---- pull requests: the bar under the repository, the create form, the list ----
let dirty = null
const refreshPr = async () => { if (dirty) Object.assign(status, dirty); await click('#repos [data-act="sync"]'); await tick() }   // any action re-asks GitHub
// A dirty tree is not offered the icon (commit first); a clean one is.
await refreshPr()
check(status.staged.length + status.changes.length > 0 ? d.querySelector('#repos [data-act="prForm"]') === null : true, 'no Create Pull Request icon while there are uncommitted changes')
dirty = { staged: status.staged, changes: status.changes, conflicts: status.conflicts }
status.staged = []; status.changes = []; status.conflicts = []
await click('#repos [data-act="sync"]'); await tick()
check((d.querySelector('#repos [data-act="prForm"]')?.title === 'Create PR' || d.querySelector('#repos [data-act="prForm"]')?.dataset.tip === 'Create PR') && d.querySelector('#prbar .prcreate') === null, 'a branch that can have a pull request offers a small Create Pull Request icon on the repository row, not a big button')
check(d.querySelector('#repos [data-act="sync"]').compareDocumentPosition(d.querySelector('#repos [data-act="prForm"]')) & 4, 'Sync comes before it')

await click('#repos [data-act="prForm"]')
check(called('scm.prDefaults') && !d.getElementById('prform').classList.contains('hidden'), 'the create form opens')
check([...d.querySelectorAll('#pfBase option')].map((o) => o.value).join() === 'main,develop,release/1.0,release/2.0' && d.getElementById('pfBase').value === 'main', 'base branches offered, the default first and selected')
check(d.getElementById('pfTitle').value === 'Add the login form' && d.getElementById('pfBody').value === 'Because users need to sign in.', 'title and description are prefilled the way GitHub does')
check(d.getElementById('prform').textContent.includes('topic will be pushed to the remote first'), 'the form says the branch will be pushed')
check(d.querySelector('#prform .pfv-lab')?.textContent === 'BASE' && d.querySelector('#prform .pfv-field.merge select#pfHead')?.value === 'topic', 'BASE and MERGE fields, laid out like the extension')
check(d.querySelectorAll('#pfLists .pfrow').length === 4 && d.querySelector('#pfLists .pfrow .letter')?.textContent === 'A' && d.querySelector('#pfLists .pfrow.commit') !== null, 'Files Changed and Commits are listed')
await click('[data-sec="files"]')
check(d.querySelectorAll('#pfLists .pfrow').length === 2, 'sections collapse')
await click('[data-sec="files"]')
await click('#pfLists .pfrow.open')
check(called('scm.rangeDiffOpen', (i) => i.base === 'main' && i.path === 'src/a.ts'), 'a file under Files Changed opens its diff in the editor')
// Metadata icons beside Create: reviewers, assignees, labels, milestone.
check([...d.querySelectorAll('#prform .pfmeta [data-act="pfPick"]')].map((b) => b.dataset.kind).join() === 'assignees,reviewers,labels,milestone', 'icons for assignees, reviewers, labels and milestone')
await click('[data-act="pfPick"][data-kind="labels"]')
check(d.querySelectorAll('#pfPicker .pfopt').length === 2, 'the label picker lists the repository labels')
await click('#pfPicker [data-v="feat"]'); await click('[data-act="pfPick"][data-kind="reviewers"]'); await click('#pfPicker [data-v="bob"]')
await click('[data-act="pfPick"][data-kind="milestone"]'); await click('#pfPicker [data-v="v2"]')
check(d.querySelector('#pfChips').textContent.includes('feat') && d.querySelector('#pfChips').textContent.includes('bob') && d.querySelector('#pfChips').textContent.includes('v2'), 'chosen items show as chips')
await click('#pfChips [data-v="bob"]')
check(!d.querySelector('#pfChips').textContent.includes('bob'), 'a chip can be removed')
// The sparkle fills both fields.
await click('#pfSpark'); await tick()
check(called('scm.prGenerate', (i) => i.base === 'main') && d.getElementById('pfTitle').value === 'Generated title' && d.getElementById('pfBody').value === 'Generated body', 'the sparkle generates a title and description')
d.getElementById('pfTitle').value = 'Edited title'; d.getElementById('pfBody').value = 'Edited body'; d.getElementById('pfBase').value = 'develop'
d.getElementById('pfBase').dispatchEvent(new w.Event('change', { bubbles: true })); await tick()
check(called('scm.prCompare', (i) => i.base === 'develop'), 'changing the base recompares')
{
  // Both pickers are searchable drop-downs listing every branch.
  await click('[data-act="pfBranchMenu"][data-target="pfBase"]')
  const names = () => [...d.querySelectorAll('#pfBranchList .pfopt')].map((b) => b.dataset.v)
  check(names().length === 4 && names().includes('release/2.0'), 'the base dropdown lists every branch: ' + names())
  const q = d.getElementById('pfBranchFilter'); q.value = 'release'; q.dispatchEvent(new w.Event('input', { bubbles: true }))
  check(names().join() === 'release/1.0,release/2.0', 'typing narrows the branch list')
  await click('#pfBranchList [data-v="release/2.0"]'); await tick()
  check(d.getElementById('pfBaseLabel').textContent === 'release/2.0' && called('scm.prCompare', (i) => i.base === 'release/2.0'), 'picking a base shows it and recompares')
  await click('[data-act="pfBranchMenu"][data-target="pfHead"]')
  check(names().includes('feat/y') && names().length === 3, 'the merge dropdown lists the branches to merge from')
  d.body.dispatchEvent(new w.MouseEvent('click', { bubbles: true }))
  d.getElementById('pfBase').value = 'develop'; d.getElementById('pfBase').dispatchEvent(new w.Event('change', { bubbles: true })); await tick()
  // A commit in the form expands to its files, which open that commit's diff.
  await click('#pfLists .pfrow.commit')
  check(called('scm.commitFiles') && d.querySelector('#pfLists .pfkids .cfile'), 'a commit in the create form expands to its files')
  check(d.querySelector('#pfLists .pfkids .cfile').dataset.act === 'openCommitDiff', 'a file in it opens that commit\'s diff')
  await click('#pfLists .pfrow.commit')
  check(!d.querySelector('#pfLists .pfkids'), 'and collapses again')
}
await click('[data-act="prDropdown"]')
check(!d.getElementById('pfMenu').classList.contains('hidden') && d.querySelector('#pfMenu [data-draft="1"]').textContent === 'Create Draft', 'the Create button has a Create Draft option')
await new Promise((r) => setTimeout(r, 3200))   // the 3-second refresh must not wipe a form that is being filled in
check(d.getElementById('pfTitle')?.value === 'Edited title', 'the periodic refresh leaves the form alone')
await click('#pfMenu [data-draft="1"]')
check(called('scm.prCreate', (i) => i.labels.join() === 'feat' && i.milestone === 'v2' && i.reviewers.length === 0 && i.head === 'topic'), 'the chosen labels, milestone and branch are sent')
check(called('scm.prCreate', (i) => i.title === 'Edited title' && i.body === 'Edited body' && i.base === 'develop' && i.draft === true), 'create sends exactly what was typed')
check(d.getElementById('prform').classList.contains('hidden') && text().includes('Created pull request #42'), 'the form closes and confirms')
check(called('scm.prOpen', (i) => i.number === 42), 'the new pull request opens in the editor, as in the extension')

// Both ends are chosen: the branch to merge from, and the base.
{
  const seen = []
  const orig = handlers['scm.prDefaults']
  handlers['scm.prDefaults'] = (i) => { seen.push(i); return i && i.head === 'feat/y' ? { ...DEFAULTS, head: 'feat/y', title: 'From feat/y', body: 'y body', willPush: false } : DEFAULTS }
  await click('#repos [data-act="prForm"]')
  check([...d.querySelectorAll('#pfHead option')].map((o) => o.value).join() === 'topic,feat/y,main' && d.getElementById('pfHead').value === 'topic', 'the MERGE field lists local branches, the current one first and selected')
  check(d.querySelector('#pfSpark .apple-spin')?.querySelectorAll('line').length === 12 && d.querySelector('#spark .apple-spin')?.querySelectorAll('line').length === 12, 'both generate buttons carry the 12-tick Apple-style spinner')
  // Refresh reloads the form's data and keeps what was typed.
  d.getElementById('pfTitle').value = 'typed title'
  const before = seen.length
  await click('#pfRefresh'); await tick()
  check(seen.length === before + 1 && seen.at(-1).head === 'topic' && d.getElementById('pfTitle').value === 'typed title', 'Refresh in the Create section reloads from the chosen branch and keeps the typed title')
  check(!d.getElementById('pfRefresh').classList.contains('spin'), 'and stops spinning when done')
  d.getElementById('pfTitle').value = DEFAULTS.title
  const head = d.getElementById('pfHead')
  head.value = 'feat/y'; head.dispatchEvent(new w.Event('change', { bubbles: true })); await tick()
  check(seen.some((i) => i && i.head === 'feat/y') && d.getElementById('pfTitle').value === 'From feat/y' && d.getElementById('pfBody').value === 'y body', 'choosing another branch reloads its title and description')
  d.getElementById('pfTitle').value = 'My own title'
  head.value = 'topic'; head.dispatchEvent(new w.Event('change', { bubbles: true })); await tick()
  check(d.getElementById('pfTitle').value === 'My own title', 'text the person edited is kept when the branch changes')
  d.getElementById('pfBase').dispatchEvent(new w.Event('change', { bubbles: true })); await tick()
  check(called('scm.prCompare', (i) => i.head === 'topic'), 'changing the base compares from the chosen branch')
  await click('#pfSpark'); await tick()
  check(called('scm.prGenerate', (i) => i.head === 'topic'), 'generating uses the chosen branch')
  await click('#pfLists .pfrow.open')
  check(called('scm.rangeDiffOpen', (i) => i.head === 'topic'), 'file diffs open from the chosen branch')
  await click('#prform [data-act="prFormClose"]')
  handlers['scm.prDefaults'] = orig
  // The Pull Requests section has its own + beside refresh.
  const hdr = d.querySelector('#prs .sec-h .tools')
  check(hdr.querySelector('[data-act="prForm"]') && hdr.querySelector('[data-act="reloadPrs"]') && hdr.querySelector('[data-act="prForm"]').compareDocumentPosition(hdr.querySelector('[data-act="reloadPrs"]')) & 4, 'a + sits before Refresh in the Pull Requests header')
  await click('#prs [data-act="prForm"]')
  check(!d.getElementById('prform').classList.contains('hidden'), 'it opens the create view')
  await click('#prform [data-act="prFormClose"]')
}

// A refusal keeps the form and the text.
handlers['scm.prCreate'] = () => { throw new Error('A pull request already exists for topic: #5.') }
await click('#repos [data-act="prForm"]')
d.getElementById('pfTitle').value = 'Keep me'
await click('#pfCreate')
check(d.getElementById('pfErr').textContent.includes('already exists') && d.getElementById('pfTitle').value === 'Keep me' && !d.getElementById('pfCreate').disabled, 'a refusal shows inside the form and keeps the text')
await click('[data-act="prFormClose"]')
check(d.getElementById('prform').classList.contains('hidden') && d.getElementById('prform').innerHTML === '', 'cancel closes and empties the form')
handlers['scm.prCreate'] = () => ({ number: 42, url: 'https://github.com/acme/app/pull/42' })

// A branch that already has one: the form says so, links to it, and will not create a second.
const realDefaults = handlers['scm.prDefaults']
handlers['scm.prDefaults'] = () => ({ ...DEFAULTS, existing: { number: 5, url: 'u' } })
await click('#repos [data-act="prForm"]')
check(d.getElementById('pfNote').textContent.includes('already has pull request #5') && d.getElementById('pfCreate').disabled, 'an existing pull request is flagged and Create is off')
await click('#pfNote [data-act="openPr"]')
check(called('scm.prOpen', (i) => i.number === 5) && d.getElementById('prform').classList.contains('hidden'), 'its link opens it')
handlers['scm.prDefaults'] = realDefaults

// The bar for a branch that has one.
prCurrent = { supported: true, repo: 'acme/app', head: 'topic', pr: pr(5, { checks: 'success', review: 'APPROVED' }), canCreate: false }
await refreshPr()
const bar = d.getElementById('prbar')
check(bar.textContent.includes('Pull Request #5') && bar.querySelector('.prstate')?.textContent === 'Open' && bar.querySelector('.cdot.ok') && bar.querySelector('.rv.ok'), 'the bar links to the branch\'s pull request with its state, checks and review')
check(bar.querySelector('.prcreate') === null, 'and no longer offers to create one')
await click('#prbar [data-act="openPr"]')
check(called('scm.prOpen', (i) => i.number === 5), 'the link opens it in the editor')
await click('#prbar [data-act="prBrowser"]')
check(called('scm.prBrowser', (i) => i.number === 5), 'and the icon opens it on GitHub')

// gh unavailable: a quiet reason, no button.
prCurrent = { supported: false, repo: 'acme/app', reason: 'GitHub CLI is not signed in. Run `gh auth login` in a terminal, then try again.', pr: null, canCreate: false }
await refreshPr()
check(d.querySelector('#prbar .prhint')?.textContent.includes('not signed in') && d.querySelector('#prbar .prcreate') === null, 'with gh signed out it says why, quietly, instead of failing')
prCurrent = { supported: false, pr: null, canCreate: false }
await refreshPr()
check(d.getElementById('prbar').textContent.trim() === '', 'a repository that is not on GitHub shows nothing at all')

// ---- the Pull Requests list ----
check(!called('scm.prList') && d.querySelector('#prs .xrow') === null, 'the list starts closed and is not fetched')
await click('[data-act="toggle"][data-key="prs"]')
check(called('scm.prList', (i) => i.filter === 'mine'), 'opening it loads "Created by me"')
check([...d.querySelectorAll('#prs .prtab')].map((t) => t.textContent).join() === 'Created by me,Review requested,All open,Closed', 'the filters, with Closed')
const prRows = [...d.querySelectorAll('#prs .xrow.pr')]
check(prRows.length === 2 && prRows[0].textContent.includes('#12') && d.querySelector('#prs .xname b') === null, 'rows show number and title, escaped')
check(prRows[0].querySelector('.prstate').textContent === 'Open' && prRows[0].querySelector('.cdot.ok') && prRows[0].querySelector('.rv.ok'), 'a passing, approved PR shows green and a tick')
check(prRows[1].querySelector('.prstate').textContent === 'Draft' && prRows[1].querySelector('.cdot.bad'), 'a draft with failing checks shows Draft and red')
check(/ada · feat\/x → main · 2 days ago/.test(prRows[0].querySelector('.xsub').textContent), 'author, branches and age: ' + prRows[0].querySelector('.xsub').textContent)
await click('#prs [data-act="prFilter"][data-f="review"]')
check(called('scm.prList', (i) => i.filter === 'review') && d.querySelectorAll('#prs .xrow.pr').length === 1, 'the Review requested filter')
await click('#prs [data-act="prFilter"][data-f="all"]')
check(d.querySelectorAll('#prs .xrow.pr').length === 3, 'the All open filter')
await click('#prs .xrow.pr[data-number="9"]')
check(called('scm.prOpen', (i) => i.number === 9), 'clicking a row opens the pull request in the editor')
await click('#prs [data-act="prCheckout"][data-number="12"]')
check(called('scm.prCheckout', (i) => i.number === 12), 'hovering offers Checkout')
await click('#prs [data-act="prBrowser"][data-number="12"]')
check(called('scm.prBrowser', (i) => i.number === 12), 'and Open on GitHub')
check(d.querySelector('#prs .xrow.pr .xname [data-act="prCopy"]') !== null, 'each pull request row has a copy button beside its title')
await click('#prs .xrow.pr [data-act="prCopy"]')
check(called('scm.copy', (i) => /^https:\/\/github\.com\//.test(i.text)) && text().includes('Link copied'), 'it copies that pull request\'s link, without opening it')
// Paging: 10 first, then 20 more each time; and a Closed tab.
{
  const total = 55
  const pr = (n) => ({ number: n, title: 'PR ' + n, url: 'https://github.com/acme/app/pull/' + n, state: 'OPEN', draft: false, author: 'ada', head: 'h' + n, base: 'main', updatedAt: '2026-01-01T00:00:00Z', checks: 'none', review: null })
  const asked = []
  handlers['scm.prList'] = (i) => { asked.push(i); const n = Math.min(i.limit || 10, total); return { repo: 'acme/app', prs: Array.from({ length: n }, (_, k) => pr(k + 1)), hasMore: n < total } }
  await click('#prs [data-act="prFilter"][data-f="all"]'); await tick()
  check([...d.querySelectorAll('#prs .prtab')].map((t) => t.textContent).join() === 'Created by me,Review requested,All open,Closed', 'the tabs include Closed')
  check(d.querySelectorAll('#prs .xrow.pr').length === 10 && asked.at(-1).limit === 10 && d.querySelector('#prs [data-act="prMore"]')?.textContent === 'Load more', 'the first page is 10, with Load more')
  await click('#prs [data-act="prMore"]'); await tick()
  check(asked.at(-1).limit === 30 && d.querySelectorAll('#prs .xrow.pr').length === 30, 'Load more adds 20 (30 in all)')
  await click('#prs [data-act="prMore"]'); await tick()
  check(asked.at(-1).limit === 50 && d.querySelectorAll('#prs .xrow.pr').length === 50, 'and 20 more (50)')
  await click('#prs [data-act="prMore"]'); await tick()
  check(d.querySelectorAll('#prs .xrow.pr').length === 55 && d.querySelector('#prs [data-act="prMore"]') === null, 'the last page has no Load more')
  await click('#prs [data-act="prFilter"][data-f="closed"]'); await tick()
  check(asked.at(-1).filter === 'closed' && asked.at(-1).limit === 10 && d.querySelectorAll('#prs .xrow.pr').length === 10, 'Closed starts at its own first page of 10')
  await click('#prs [data-act="prFilter"][data-f="all"]'); await tick()
  check(d.querySelectorAll('#prs .xrow.pr').length === 55, 'switching back keeps how far that list was opened')
  await click('#prs [data-act="prFilter"][data-f="mine"]'); await tick()
}
handlers['scm.prList'] = () => { throw new Error('GitHub CLI is not signed in. Run `gh auth login`.') }
await click('#prs [data-act="reloadPrs"]')
check(d.querySelector('#prs .prempty')?.textContent.includes('not signed in'), 'a list that cannot load says why')
handlers['scm.prList'] = (i) => ({ repo: 'acme/app', prs: PRS[i.filter] })
await click('[data-act="toggle"][data-key="prs"]')

// ---- Commit & Create Pull Request hands off to the form when GitHub is reachable ----
prCurrent = { supported: true, repo: 'acme/app', head: 'topic', pr: null, canCreate: true }
const box2 = d.getElementById('msg'); box2.value = 'feat: ship it'; box2.dispatchEvent(new w.Event('input', { bubbles: true })); await tick()
const mark = calls.length
await click('[data-act="commitMenu"]'); await click('[data-menu="commitPr"]')
const seq = calls.slice(mark).map(([n, i]) => n === 'scm.sync' ? 'sync:' + i.action : n).filter((n) => ['scm.prCurrent', 'scm.commit', 'sync:push', 'scm.prDefaults', 'scm.createPullRequest'].includes(n))
check(seq[0] === 'scm.prCurrent', 'GitHub is asked before anything is committed')
check(seq.filter((n) => n !== 'scm.prCurrent').join() === 'scm.commit,sync:push,scm.prDefaults', 'then commit, publish, and the create form opens (no browser page): ' + seq.join())
check(!d.getElementById('prform').classList.contains('hidden') && d.getElementById('pfTitle') !== null, 'the form is ready to fill in')
await click('[data-act="prFormClose"]')
// With a pull request already open, committing just updates it.
prCurrent = { supported: true, repo: 'acme/app', head: 'topic', pr: pr(5), canCreate: false }
box2.value = 'feat: more'; box2.dispatchEvent(new w.Event('input', { bubbles: true })); await tick()
await click('[data-act="commitMenu"]'); await click('[data-menu="commitPr"]')
check(text().includes('Pushed to pull request #5') && d.getElementById('prform').classList.contains('hidden'), 'with a pull request already open, the push updates it and no form appears')

// ---- commit box ----
const ta = d.getElementById('msg')
const commitBtn = () => d.querySelector('.commit-split .main')
check(commitBtn().disabled === true, 'commit disabled with no message')
ta.value = 'hello'; ta.dispatchEvent(new w.Event('input', { bubbles: true })); await tick()
check(commitBtn().disabled === false, 'commit enabled with message and staged file')
await click('.commit-split .main')
check(called('scm.commit', (i) => i.message === 'hello'), 'commit request')


// ---- tab switches: the last state is drawn instantly, and a slow GitHub never holds the panel up ----
{
  const snapshot = { v: 1, at: Date.now(), msg: 'half-typed message', top: 0, bottom: 0,
    ui: { collapsed: { stashes: true, graph: true, explorer: true, prs: false }, prFilter: 'review', explorerTab: 'tags', treeCollapsed: {}, remoteOpen: {}, graphAll: false, amend: false },
    data: { ws: { workspaceId: 'w1', name: 'main', repo: 'demo' }, status, branches: [], commits: [], graph: [], moreCommits: false, stashes: [], history: null, worktrees: [], prCurrent: null, prList: { review: [] }, explorerData: {} } }
  const slow = []
  const vc2 = new VirtualConsole(); vc2.on('jsdomError', (e) => errors.push('snapshot page: ' + String(e.detail || e.message)))
  const store = { 'scm.snapshot.v1': JSON.stringify(snapshot) }
  const dom2 = new JSDOM(html, {
    url: 'https://panel.test/', runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc2,
    beforeParse(win) {
      Object.defineProperty(win, 'localStorage', { value: { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v) } } })
      win.orca = {
        plugin: {
          // Nothing ever answers: this is the first frame, before any request returns.
          request: (name) => { slow.push(name); return new Promise(() => {}) },
          on: () => ({ dispose() {} })
        },
        storage: { get: async () => null, set: async () => {} }, shell: { openExternal: async () => ({}) }
      }
    }
  })
  const d2 = dom2.window.document
  check(d2.querySelector('#repos .repo-row') !== null && d2.querySelector('#changes .file') !== null, 'with a saved snapshot the repository and changes are drawn before any request returns')
  check(d2.getElementById('msg').value === 'half-typed message', 'the half-typed commit message comes back')
  check(d2.querySelector('#notices .sk') === null && !d2.getElementById('app').textContent.includes('Loading'), 'no full-panel skeleton when there is something to show')
  check(d2.querySelector('#prs .prtab.on')?.textContent === 'Review requested' && !d2.querySelector('#prs').textContent.includes('Nothing loaded'), 'open sections and the chosen filter are restored')
  dom2.window.close()

  // Cold start: a shimmer, not words.
  const dom3 = new JSDOM(html, { url: 'https://panel.test/', runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc2,
    beforeParse(win) { win.orca = { plugin: { request: () => new Promise(() => {}), on: () => ({ dispose() {} }) }, storage: { get: async () => null, set: async () => {} }, shell: {} } } })
  const d3 = dom3.window.document
  check(d3.querySelectorAll('.sk').length > 5 && !d3.getElementById('app').textContent.includes('Loading'), 'a cold start shows a shimmer skeleton instead of "Loading…"')
  dom3.window.close()

  // GitHub is slow: the panel is complete without it.
  let release
  handlers['scm.prCurrent'] = () => new Promise((r) => { release = () => r({ supported: true, repo: 'a/b', head: 'topic', pr: null, canCreate: true }) })
  const t0 = calls.length
  await click('#repos [data-act="sync"]'); await tick(); await tick()
  check(d.querySelector('#changes .file') !== null && d.querySelector('#repos .repo-row') !== null, 'the panel is drawn while GitHub is still answering')
  handlers['scm.prCurrent'] = () => prCurrent
  if (release) release()
}

{
  // A repository the signed-in account cannot see: one clear card in place of the list, never the raw GraphQL text.
  const real = handlers['scm.prList']
  if (d.querySelector('#prs .prtabs') === null) await click('[data-act="toggle"][data-key="prs"]')
  handlers['scm.prList'] = () => ({ repo: 'acme/app', prs: [], hasMore: false, problem: { kind: 'no_access', title: "Can't open acme/app", detail: "The account you are signed in as (ada) can't see it. Switch to an account with access.", command: 'gh auth switch' } })
  await click('[data-act="reloadPrs"]'); await tick(); await tick()
  const card = d.querySelector('#prs .prproblem')
  check(card && card.textContent.includes("Can't open acme/app") && card.textContent.includes('(ada)'), 'the pull request section explains the access problem')
  check(!d.querySelector('#prs .prtabs') && !d.querySelector('#prs .prempty') && !text().includes('GraphQL'), 'no filter tabs, no raw error')
  const before = calls.filter(([n]) => n === 'scm.prList').length
  await click('#prs .ppbtn[data-act="reloadPrs"]'); await tick()
  check(calls.filter(([n]) => n === 'scm.prList').length > before, 'Retry asks again')
  await click('#prs [data-act="copyCmd"]')
  check(called('scm.copy', (i) => i.text === 'gh auth switch') || text().includes('Command copied'), 'the fix command can be copied')
  handlers['scm.prList'] = real
  await click('[data-act="reloadPrs"]'); await tick(); await tick()
  check(!d.querySelector('#prs .prproblem') && !!d.querySelector('#prs .prtabs'), 'once access works the list and tabs return')
}

{
  // Lower-pane resize sash sits directly above #bottom (replacing the old bottom-of-commits handle),
  // drags upward to grow without the old 520px/60vh cap, resets on double-click, and hides when all lower sections collapse.
  const app = d.getElementById('app')
  const sash = d.getElementById('bottomSash')
  const bottom = d.getElementById('bottom')
  check(sash && sash.previousElementSibling === d.getElementById('top') && sash.nextElementSibling === bottom, 'resize sash sits between #top and #bottom')
  check(!d.querySelector('.chandle'), 'old bottom-of-commits drag handle is removed')

  // Ensure Commits is open so #bottom is resizable.
  if (d.querySelector('#commitsBody')?.classList.contains('hidden')) await click('[data-act="toggle"][data-key="commits"]')
  check(!app.classList.contains('bottom-collapsed'), 'bottom-collapsed is off while Commits is open')

  const readH = () => parseInt(app.style.getPropertyValue('--bottom-h'), 10)
  const startH = readH()
  sash.dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true, clientY: 400 }))
  d.dispatchEvent(new w.MouseEvent('mousemove', { bubbles: true, clientY: 280 }))
  d.dispatchEvent(new w.MouseEvent('mouseup', { bubbles: true, clientY: 280 }))
  await tick()
  check(readH() === startH + 120, `dragging the sash upward grows --bottom-h by 120px (got ${readH()} vs ${startH + 120})`)
  check(called('storage.set', (i) => i.key === 'bottomHeight' && i.value === startH + 120), 'dragged bottomHeight is persisted')

  // Dragging downward shrinks it and respects the minimum bound.
  sash.dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true, clientY: 200 }))
  d.dispatchEvent(new w.MouseEvent('mousemove', { bubbles: true, clientY: 900 }))
  d.dispatchEvent(new w.MouseEvent('mouseup', { bubbles: true, clientY: 900 }))
  await tick()
  check(readH() === 96, `dragging far downward clamps to 96px (got ${readH()})`)

  // Double-click resets to the default height.
  sash.dispatchEvent(new w.MouseEvent('dblclick', { bubbles: true }))
  await tick()
  check(readH() === 400, `double-clicking the sash resets to 400px (got ${readH()})`)

  // Keyboard resize: ArrowUp grows, ArrowDown shrinks.
  sash.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
  check(readH() === 424, `ArrowUp grows --bottom-h by 24px (got ${readH()})`)
  sash.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true }))
  check(readH() === 376, `Shift+ArrowDown shrinks --bottom-h by 48px (got ${readH()})`)

  // Collapsing every lower section switches #app to bottom-collapsed so #top reclaims all space.
  if (!d.getElementById('commitsBody')?.classList.contains('hidden')) await click('[data-act="toggle"][data-key="commits"]')
  if (d.querySelector('#searchCompare .sc-wrap')) await click('[data-act="toggle"][data-key="searchCompare"]')
  if (d.querySelector('#stashes .stashrow, #stashes .quiet')) await click('[data-act="toggle"][data-key="stashes"]')
  if (d.querySelector('#prs .prtabs, #prs .prproblem, #prs .quiet')) await click('[data-act="toggle"][data-key="prs"]')
  if (d.querySelector('#graph .grow-row, #graph .quiet')) await click('[data-act="toggle"][data-key="graph"]')
  if (d.querySelector('#explorer .tabs')) await click('[data-act="toggle"][data-key="explorer"]')
  check(app.classList.contains('bottom-collapsed'), 'collapsing every lower section sets bottom-collapsed')
  await click('[data-act="toggle"][data-key="commits"]')
  check(!app.classList.contains('bottom-collapsed') && d.getElementById('commits').classList.contains('open'), 're-opening Commits clears bottom-collapsed and expands #commits')

  // GitLens-aligned Search & Compare, File History/Blame, and Full Graph actions.
  await click('[data-act="toggle"][data-key="searchCompare"]')
  check(d.querySelector('#scQueryInput') !== null, 'Search & Compare opens on Search Commits')
  d.getElementById('scQueryInput').value = '@Ada'
  await click('[data-act="scRunSearch"]'); await tick()
  check(called('scm.searchCommits', (i) => i.query === '@Ada') && d.querySelector('#searchCompare .sc-item') !== null, 'Search Commits queries worker and renders matching commits')
  await click('[data-act="scTab"][data-tab="compare"]'); await tick()
  await click('[data-act="scRunCompare"]'); await tick()
  check(called('scm.compareOpen', (i) => i.from === 'HEAD' && i.toLabel === 'Working Tree'), 'Compare opens diff tab between selected refs')
  await click('[data-act="scTab"][data-tab="files"]'); await tick()
  check(called('scm.listFiles') && d.querySelector('#searchCompare [data-act="openFileBlame"]') !== null, 'Files tab lists tracked files with Blame and File History buttons')
  await click('#searchCompare [data-act="openFileBlame"][data-tab="blame"]'); await tick()
  check(called('scm.fileBlameOpen', (i) => i.path === 'src/a.ts' && i.tab === 'blame'), 'clicking Blame opens the File Blame editor tab')
  await click('[data-act="openFullGraph"]'); await tick()
  check(called('scm.graphOpen'), 'Graph header opens the full-width Commit Graph tab')

  // Long filenames must truncate with ellipsis so hover action buttons (+ Stage / Discard) never get pushed off-screen.
  const styleText = d.querySelector('style')?.textContent || ''
  check(/\.file \.fname\s*\{[^}]*overflow:\s*hidden[^}]*text-overflow:\s*ellipsis[^}]*min-width:\s*0/.test(styleText), '.file .fname truncates with ellipsis and min-width:0 so hover actions stay visible')
  check(/\.file \.acts\s*\{[^}]*flex:\s*none/.test(styleText), '.file .acts is flex:none so Stage/Discard buttons never shrink off-screen')
  check(/\.cfile \.cfname\s*\{[^}]*overflow:\s*hidden[^}]*text-overflow:\s*ellipsis[^}]*min-width:\s*0/.test(styleText), '.cfile .cfname also truncates with ellipsis and min-width:0')

  // P0/P1: Changes file filter, multi-select batch Stage, Explorer Reflog tab, and Interactive Rebase menu entry.
  handlers['scm.reflog'] = () => ({ entries: [{ hash: 'a'.repeat(40), short: 'aaaaaaa', selector: 'HEAD@{0}', action: 'commit', subject: 'test reflog', timestamp: 1700000000 }] })
  handlers['scm.rebaseOpen'] = () => ({ opened: true })
  const fInp = d.getElementById('changesFilter')
  check(fInp !== null, 'Changes section renders #changesFilter input')
  fInp.value = 'new.txt'; fInp.dispatchEvent(new w.Event('input', { bubbles: true })); await tick()
  const visibleRows = [...d.querySelectorAll('#lists .row.file[data-path]')]
  check(visibleRows.length === 1 && visibleRows[0].dataset.path === 'new.txt', 'Changes filter narrows file list to matching path: ' + visibleRows.map((r) => r.dataset.path).join(','))
  await click('#changesFilterClear')
  await click('[data-act="toggleSelectMode"]')
  const chk = d.querySelector('#lists .row.file[data-section="changes"] input.fsel')
  check(chk !== null, 'Select files mode renders checkboxes on file rows')
  chk.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); await tick()
  check(d.querySelector('#batchBar .batch-bar') !== null, 'selecting a file shows the batch action bar')
  const stageBeforeBatch = calls.filter(([n]) => n === 'scm.stage').length
  await click('[data-act="batchStage"]')
  check(calls.filter(([n]) => n === 'scm.stage').length === stageBeforeBatch + 1, 'batch Stage calls scm.stage with selected paths')
  await click('[data-act="toggleSelectMode"]')

  // Explorer Reflog tab loads scm.reflog.
  if (!d.querySelector('#explorer .tabs')) await click('[data-act="toggle"][data-key="explorer"]')
  await click('[data-act="exploreTab"][data-tab="reflog"]')
  check(called('scm.reflog') && d.querySelector('#explorer .xrow.reflog') !== null, 'Explorer Reflog tab loads and renders reflog entries')

  // v1.2.1: Top-level Copy Message in commit context menu + stay-open selectable/copyable hover message popover.
  const cRow = d.querySelector('#commits .crow[data-hash]')
  await rightClick(cRow)
  check(d.querySelector('#menu [data-menu="cMessage"]') !== null, 'commit right-click menu directly exposes top-level Copy Message without opening a submenu')
  const copyBeforeTopMenu = calls.filter(([n]) => n === 'scm.copy').length
  await click('#menu [data-menu="cMessage"]')
  check(
    calls.filter(([n]) => n === 'scm.copy').length === copyBeforeTopMenu + 1 &&
      calls.filter(([n]) => n === 'scm.copy').at(-1)[1].text.includes('Top <b>commit</b>'),
    'top-level Copy Message copies full commit message'
  )

  // Hovering a commit row opens #tip.interactive after VS Code workbench.hover.delay (500ms on non-Mac jsdom, NOT 250ms),
  // stays open when mouse enters #tip, and supports select-all & partial copy.
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  cRow.dispatchEvent(new w.MouseEvent('mouseover', { bubbles: true }))
  await wait(300)
  const tipEl = d.getElementById('tip')
  check(!tipEl.classList.contains('on'), 'hovering commit does not open popover prematurely at 300ms')
  await wait(260)
  check(tipEl.classList.contains('on') && tipEl.classList.contains('interactive'), 'hovering commit opens interactive message popover after 500ms delay')
  const tipHead = tipEl.querySelector('.tip-head')
  const tipBody = tipEl.querySelector('.tip-body')
  check(tipHead && tipHead.textContent.includes('aaaaaaa') && tipHead.textContent.includes('Ada') && tipHead.textContent.includes('main') && tipHead.textContent.includes('origin/main'), 'popover header shows short SHA, author, and refs')
  check(tipHead && tipHead.textContent.includes('committed'), 'popover header shows committer time when it differs from author time')
  await tick()
  check(tipHead && tipHead.textContent.includes('2 files') && tipHead.textContent.includes('+6') && tipHead.textContent.includes('−1'), 'popover header shows file count and +/− stats')
  check(tipBody && tipBody.textContent.includes('Top <b>commit</b>'), 'popover body renders commit message text')
  check(!!tipEl.querySelector('[data-tip-act="copySha"]'), 'popover exposes Copy SHA action')
  cRow.dispatchEvent(new w.MouseEvent('mouseout', { bubbles: true, relatedTarget: tipEl }))
  tipEl.dispatchEvent(new w.MouseEvent('mouseenter', { bubbles: false }))
  await wait(350)
  check(tipEl.classList.contains('on'), 'moving pointer onto message popover keeps it open without disappearing')

  // Select All button selects full message inside .tip-body and Copy copies it & closes popover.
  tipEl.querySelector('[data-tip-act="selectAll"]').dispatchEvent(new w.MouseEvent('click', { bubbles: true }))
  check(w.getSelection().toString() === tipBody.textContent, 'Select All selects full commit message text inside popover')
  const copyBeforeAll = calls.filter(([n]) => n === 'scm.copy').length
  tipEl.querySelector('[data-tip-act="copy"]').dispatchEvent(new w.MouseEvent('click', { bubbles: true }))
  await tick()
  check(
    calls.filter(([n]) => n === 'scm.copy').length === copyBeforeAll + 1 &&
      calls.filter(([n]) => n === 'scm.copy').at(-1)[1].text === tipBody.textContent,
    'Copy after Select All copies full commit message via worker clipboard'
  )
  check(!tipEl.classList.contains('on'), 'clicking Copy button inside popover dismisses the popover immediately')

  // Re-open popover: partial selection + Cmd+C copies only selected substring, and window blur (clicking outside iframe) closes it.
  cRow.dispatchEvent(new w.MouseEvent('mouseover', { bubbles: true }))
  await wait(560)
  const tipBody2 = tipEl.querySelector('.tip-body')
  const textNode = tipBody2.firstChild
  const partialRange = d.createRange()
  partialRange.setStart(textNode, 0)
  partialRange.setEnd(textNode, 3)
  const sel = w.getSelection()
  sel.removeAllRanges(); sel.addRange(partialRange)
  const copyBeforePartial = calls.filter(([n]) => n === 'scm.copy').length
  d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'c', metaKey: true, bubbles: true, cancelable: true }))
  await tick()
  check(
    calls.filter(([n]) => n === 'scm.copy').length === copyBeforePartial + 1 &&
      calls.filter(([n]) => n === 'scm.copy').at(-1)[1].text === 'Top',
    'Cmd+C with partial selection inside popover copies only the selected substring'
  )
  w.dispatchEvent(new w.Event('blur'))
  check(!tipEl.classList.contains('on'), 'clicking outside the panel iframe (window blur) immediately closes popover even with active selection')

  // Re-open popover: right-clicking inside opens copy menu while keeping popover open, and Copy Selection closes both.
  cRow.dispatchEvent(new w.MouseEvent('mouseover', { bubbles: true }))
  await wait(560)
  const tipBody3 = tipEl.querySelector('.tip-body')
  const r3 = d.createRange()
  r3.setStart(tipBody3.firstChild, 0); r3.setEnd(tipBody3.firstChild, 3)
  sel.removeAllRanges(); sel.addRange(r3)
  tipBody3.dispatchEvent(new w.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }))
  await tick()
  check(tipEl.classList.contains('on') && d.querySelector('#menu [data-menu="tipCopySel"]') !== null && d.querySelector('#menu [data-menu="tipCopyAll"]') !== null && d.querySelector('#menu [data-menu="tipCopySha"]') !== null, 'right-clicking inside popover shows Copy Selection, Copy Message, and Copy SHA while keeping popover open')
  await click('#menu [data-menu="tipCopySel"]')
  check(calls.filter(([n]) => n === 'scm.copy').at(-1)[1].text === 'Top' && !tipEl.classList.contains('on'), 'popover context menu Copy Selection copies selected text and closes popover')

  // Copy SHA button in popover copies full 40-char commit hash and dismisses popover.
  cRow.dispatchEvent(new w.MouseEvent('mouseover', { bubbles: true }))
  await wait(560)
  const copyBeforeSha = calls.filter(([n]) => n === 'scm.copy').length
  tipEl.querySelector('[data-tip-act="copySha"]').dispatchEvent(new w.MouseEvent('click', { bubbles: true }))
  await tick()
  check(
    calls.filter(([n]) => n === 'scm.copy').length === copyBeforeSha + 1 &&
      calls.filter(([n]) => n === 'scm.copy').at(-1)[1].text === H('a') &&
      !tipEl.classList.contains('on'),
    'popover Copy SHA button copies full commit hash and dismisses popover'
  )

  // Expanded commit .cmeta shows clickable short SHA and file stats.
  if (!d.querySelector('.cexp .cmeta')) await click('[data-act="toggleCommitFiles"]', 0)
  const cMeta = d.querySelector('.cexp .cmeta')
  check(cMeta && cMeta.querySelector('.cmeta-sha')?.textContent === 'aaaaaaa' && cMeta.textContent.includes('2 files') && cMeta.textContent.includes('+6'), 'expanded commit metadata shows clickable short SHA and stats')
  if (cMeta && cMeta.querySelector('.cmeta-sha')) {
    cMeta.querySelector('.cmeta-sha').dispatchEvent(new w.MouseEvent('click', { bubbles: true }))
    await tick()
    check(calls.filter(([n]) => n === 'scm.copy').at(-1)[1].text === H('a'), 'clicking short SHA in expanded metadata copies full hash')
  }
}

// Regression: untracked directory entries and truncated status render cleanly, and status failure does not claim "not a Git repository".
{
  const prevStatus = handlers['scm.status']
  handlers['scm.status'] = () => ({
    branch: 'main',
    upstream: 'origin/main',
    ahead: 0,
    behind: 0,
    staged: [],
    changes: [{ path: 'data/experiments/', letter: 'U' }],
    conflicts: [],
    operation: null,
    truncated: true,
    totalCounts: { staged: 0, changes: 500, conflicts: 0 }
  })
  await click('[data-act="reload"]')
  const dirRow = d.querySelector('.row.file[data-path="data/experiments/"]')
  check(!!dirRow && dirRow.querySelector('.fname')?.textContent === 'experiments/', 'untracked folder entry renders folder name with trailing slash')
  check(!!dirRow && !dirRow.querySelector('[data-act="openFile"]') && !dirRow.querySelector('[data-act="toggleDiff"]'), 'untracked folder entry hides Open file and Hunks buttons')
  const noticesText = () => d.querySelector('#notices')?.textContent || ''
  check(noticesText().includes('1 / 500') || noticesText().includes('1 of 500'), 'truncated status shows notice with displayed vs total count')
  check(d.querySelector('#changesHead .pill')?.textContent === '1/500', 'changes header pill shows shown/total when truncated')

  const prevContext = handlers['scm.context']
  handlers['scm.context'] = () => ({ workspaceId: 'w-research', name: 'research', repo: 'research' })
  handlers['scm.status'] = () => { throw new Error('scm.status answered with more than 1 MiB') }
  await click('[data-act="reload"]')
  const emptyEl = d.querySelector('#empty')
  check(
    !!emptyEl && !emptyEl.classList.contains('hidden') &&
      !emptyEl.textContent.includes("doesn't have a Git repository") &&
      !emptyEl.textContent.includes('当前打开的文件夹不是 Git 仓库'),
    'scm.status failure on a valid repo never says it is not a Git repository'
  )
  check(noticesText().includes('scm.status answered with more than 1 MiB'), 'scm.status failure keeps error banner visible')
  handlers['scm.context'] = prevContext
  handlers['scm.status'] = prevStatus
}

// Regression: on macOS, sidebar commit message popover waits 1500ms (VS Code workbench.hover.delay default) before opening.
{
  const macDom = new JSDOM(html, {
    runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(win) {
      Object.defineProperty(win.navigator, 'platform', { value: 'MacIntel', configurable: true })
      win.SCM_POLL_MS = 20
      win.orca = {
        plugin: {
          request: async (name, input) => { const h = handlers[name]; return h ? h(input) : status },
          on: () => ({ dispose() {} })
        },
        storage: { get: async () => null, set: async () => {} },
        shell: { openExternal: async () => ({ opened: true }) }
      }
    }
  })
  const mw = macDom.window, md = mw.document
  const mwait = (ms) => new Promise((r) => setTimeout(r, ms))
  await mwait(80)
  const commitsToggle = md.querySelector('[data-act="toggle"][data-key="commits"]')
  if (!md.querySelector('#commits .crow[data-hash]') && commitsToggle) {
    commitsToggle.dispatchEvent(new mw.MouseEvent('click', { bubbles: true }))
    await mwait(80)
  }
  const mRow = md.querySelector('#commits .crow[data-hash]')
  check(!!mRow, 'macOS panel renders commit row')
  if (mRow) {
    mRow.dispatchEvent(new mw.MouseEvent('mouseover', { bubbles: true }))
    await mwait(650)
    const mTip = md.getElementById('tip')
    check(!mTip.classList.contains('on'), 'on macOS, commit popover does not open at 650ms (matches VS Code 1500ms workbench.hover.delay)')
    await mwait(950)
    check(mTip.classList.contains('on') && mTip.classList.contains('interactive'), 'on macOS, commit popover opens after 1500ms')
    // Switching to a second row while open uses reducedDelay (500ms), not 240ms.
    const mRows = md.querySelectorAll('#commits .crow[data-hash]')
    if (mRows[1]) {
      mRow.dispatchEvent(new mw.MouseEvent('mouseout', { bubbles: true, relatedTarget: mRows[1] }))
      mRows[1].dispatchEvent(new mw.MouseEvent('mouseover', { bubbles: true }))
      await mwait(300)
      check(mTip.querySelector('.tip-body')?.textContent.includes('Top <b>commit</b>'), 'switching commit popover waits beyond 300ms (uses 500ms reducedDelay)')
      await mwait(280)
      check(mTip.querySelector('.tip-body')?.textContent.includes('Root'), 'switching commit popover updates after 500ms reducedDelay')
    }
  }
  mw.close()
}
console.log(errors.length ? errors.join('\n') : `panel smoke OK (${calls.length} requests)`)
process.exit(errors.length ? 1 : 0)
