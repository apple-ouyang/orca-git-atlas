// The VS Code commit-message flow: its prompt, its answer extraction, its retry behaviour, and the
// git data the worker gathers for it. The expectations come from the Copilot Chat extension's source.
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { buildMessages, parseResponse, SYSTEM_PROMPT, temperatureFor } from './vscodePrompt'
import * as main from './worker'

const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

test('system message carries VS Code\'s rules and safety text', () => {
  assert.ok(SYSTEM_PROMPT.startsWith('You are an AI programming assistant, helping a software developer'))
  assert.ok(SYSTEM_PROMPT.includes('7. Now only show your message, wrapped with a single markdown ```text codeblock!'))
  assert.ok(SYSTEM_PROMPT.includes('Follow Microsoft content policies.') && SYSTEM_PROMPT.endsWith('Keep your answers short and impersonal.'))
})

test('builds the tagged user message in VS Code\'s order, and leaves out sections with nothing in them', () => {
  const { user } = buildMessages({
    repositoryName: 'demo', branchName: 'feat/x',
    changes: [{ path: 'src/a.ts', diff: 'diff --git a/src/a.ts b/src/a.ts\n-old\n+new', original: 'old\nline two' }],
    recent: { user: ['fix: mine'], repository: ['feat: theirs', 'chore: tidy'] },
    instructions: 'Use Conventional Commits.'
  })
  const order = ['<repository-context>', '<user-commits>', '<recent-commits>', '<changes>', '<original-code>', '<code-changes>', '<reminder>', '<custom-instructions>']
  const at = order.map((t) => user.indexOf(t))
  assert.ok(at.every((i) => i >= 0) && [...at].sort((a, b) => a - b).join() === at.join(), 'sections appear in order: ' + at.join())
  assert.ok(user.includes('Repository name: demo\nBranch name: feat/x'))
  assert.ok(user.includes('# RECENT USER COMMITS (For reference only, do not copy!):\n- fix: mine\n'))
  assert.ok(user.includes('// filepath: src/a.ts\n1: old\n2: line two'), 'the original code is line-numbered')
  assert.ok(user.includes('```diff\ndiff --git a/src/a.ts b/src/a.ts\n-old\n+new\n```'))
  assert.ok(user.includes('ONLY return a single markdown code block, NO OTHER PROSE!\n```text\ncommit message goes here\n```'))
  assert.ok(user.includes('When generating the commit message, please use the following custom instructions provided by the user.\nUse Conventional Commits.'))

  const bare = buildMessages({ repositoryName: 'demo', branchName: '', changes: [{ path: 'n.ts', diff: '+x', original: null }], recent: { user: [], repository: [] } }).user
  assert.ok(!bare.includes('<user-commits>') && !bare.includes('<recent-commits>') && !bare.includes('<custom-instructions>') && !bare.includes('<original-code>'), 'empty sections are omitted')
})

test('a diff that contains backticks cannot close its own code fence', () => {
  const { user } = buildMessages({ repositoryName: 'r', branchName: 'b', changes: [{ path: 'a.md', diff: '+```js\n+x\n+```', original: null }], recent: { user: [], repository: [] } })
  assert.ok(user.includes('````diff\n+```js\n+x\n+```\n````'), 'the fence is longer than any run inside the diff')
})

test('extracts the text block as VS Code does, and returns anything else untouched', () => {
  assert.deepEqual(parseResponse('```text\nfeat: add thing\n\nbody\n```'), { message: 'feat: add thing\n\nbody', format: 'oneTextCodeBlock' })
  assert.deepEqual(parseResponse('Sure!\n```text\nfix: bug\n```\nHope that helps'), { message: 'fix: bug', format: 'oneTextCodeBlock' })
  assert.deepEqual(parseResponse('just a message'), { message: 'just a message', format: 'noTextCodeBlock' })
})

test('asking again for the same changes raises the temperature, capped at 2', () => {
  assert.equal(temperatureFor(0), 0.1)
  assert.ok(Math.abs(temperatureFor(1) - 0.2) < 1e-9 && Math.abs(temperatureFor(2) - 0.3) < 1e-9)
  assert.equal(temperatureFor(500), 2)
})

test('gathers the same context VS Code does: staged files only, recent subjects, repo name, branch, instructions', async () => {
  const root = mkdtempSync(join(tmpdir(), 'scm-vsc-'))
  const saved = process.env.ORCA_SCM_CLAUDE_PATH
  // Tests must never reach a real CLI: the provider is pinned to the faked claude.
  const savedProvider = process.env.ORCA_SCM_PROVIDER
  process.env.ORCA_SCM_PROVIDER = 'claude'
  try {
    const dir = join(root, 'my-project')
    sh(root, 'init', '-q', '-b', 'main', dir)
    for (const [k, v] of [['user.email', 'me@x.io'], ['user.name', 'Me']]) sh(dir, 'config', k, v)
    const commit = (file: string, text: string, msg: string, author?: string) => {
      writeFileSync(join(dir, file), text)
      sh(dir, 'add', file)
      sh(dir, ...(author ? ['-c', `user.name=${author}`, '-c', 'user.email=o@x.io'] : []), 'commit', '-q', '-m', msg)
    }
    commit('a.txt', 'one\ntwo\n', 'feat: first by me')
    commit('b.txt', 'b\n', 'fix: by someone else', 'Other')
    commit('c.txt', 'c\n', 'chore: second by me')

    // Working tree: a modified tracked file, a staged one, an untracked one, and a binary.
    writeFileSync(join(dir, 'a.txt'), 'one\ntwo\nthree\n')
    writeFileSync(join(dir, 'c.txt'), 'changed c\n')
    sh(dir, 'add', 'c.txt')
    writeFileSync(join(dir, 'new.txt'), 'fresh\n')
    mkdirSync(join(dir, '.vscode'))
    writeFileSync(join(dir, '.vscode', 'commitInstructions.md'), 'Always write in the past tense.')

    const recorder = join(root, 'claude')
    writeFileSync(recorder, `#!/bin/sh\nprintf '%s\\n' "$@" > "${recorder}.args"\ncat > "${recorder}.stdin"\nprintf '%s\\n' '\`\`\`text' 'feat: from the model' '\`\`\`'\n`)
    chmodSync(recorder, 0o755)
    process.env.ORCA_SCM_CLAUDE_PATH = recorder

    const worker = await mountWorker(main, {
      host: mockHost({ results: { 'workspace.list': { workspaces: [{ id: 'w1', kind: 'worktree', name: 'x', path: dir, branch: 'main', hostId: null }], truncated: false }  } })
    })
    const w = { workspaceId: 'w1' }
    assert.deepEqual(await worker.request('scm.generateMessage', w), { message: 'feat: from the model' })
    const sent = readFileSync(`${recorder}.stdin`, 'utf8')

    assert.ok(sent.includes('Repository name: my-project') && sent.includes('Branch name: main'))
    // Something is staged, so ONLY the staged file is described: not a.txt, not the untracked file.
    assert.ok(sent.includes('+changed c') && !sent.includes('+three') && !sent.includes('fresh'), 'staged changes only')
    assert.ok(sent.includes('// filepath: c.txt\n1: c'), 'the staged file\'s original comes from HEAD')
    // Style references: the repo's last commits, and separately the user\'s own.
    const mine = sent.slice(sent.indexOf('<user-commits>'), sent.indexOf('</user-commits>'))
    assert.ok(mine.includes('- chore: second by me') && mine.includes('- feat: first by me') && !mine.includes('by someone else'), 'user commits are filtered by author')
    const repo = sent.slice(sent.indexOf('<recent-commits>'), sent.indexOf('</recent-commits>'))
    assert.ok(repo.includes('- fix: by someone else'), 'repository commits are everyone\'s')
    assert.ok(sent.includes('Always write in the past tense.'), 'the repo\'s commit instructions are used')

    // Nothing staged: the working tree and untracked files are described instead.
    sh(dir, 'reset', '-q', 'c.txt')
    await worker.request('scm.generateMessage', w)
    const wide = readFileSync(`${recorder}.stdin`, 'utf8')
    assert.ok(wide.includes('+three') && wide.includes('+fresh') && wide.includes('+changed c'), 'with nothing staged, every change counts')
    assert.ok(wide.includes('// filepath: a.txt\n1: one'), 'an unstaged file\'s original comes from the index')
    assert.ok(!wide.includes('// filepath: new.txt'), 'a new file has no original')

    // A symlinked instructions file is never followed.
    rmSync(join(dir, '.vscode', 'commitInstructions.md'))
    writeFileSync(join(root, 'secret.md'), 'SECRET FILE CONTENT')
    symlinkSync(join(root, 'secret.md'), join(dir, '.vscode', 'commitInstructions.md'))
    await worker.request('scm.generateMessage', w)
    assert.ok(!readFileSync(`${recorder}.stdin`, 'utf8').includes('SECRET FILE CONTENT'))
    await worker.deactivate()
  } finally {
    if (saved === undefined) delete process.env.ORCA_SCM_CLAUDE_PATH
    else process.env.ORCA_SCM_CLAUDE_PATH = saved
    if (savedProvider === undefined) delete process.env.ORCA_SCM_PROVIDER
    else process.env.ORCA_SCM_PROVIDER = savedProvider
    rmSync(root, { recursive: true, force: true })
  }
})
