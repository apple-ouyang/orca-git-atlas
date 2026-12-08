// The GitHub Copilot provider, against a recording fake `copilot`: nothing is sent anywhere, and the
// tests pin exactly what the real CLI would be given (its flags, its stdin, its folder, its environment).
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

/** A command that records how it was run (arguments, stdin, working folder, one env var) and then runs `body`. */
function fake(dir: string, name: string, body: string): string {
  const file = join(dir, name)
  writeFileSync(file, `#!/bin/sh\nprintf '%s\\n' "$@" > "${file}.args"\ncat > "${file}.stdin"\npwd > "${file}.cwd"\nprintf '%s' "$COPILOT_AUTO_TIER" > "${file}.tier"\n${body}\n`)
  chmodSync(file, 0o755)
  return file
}
const answer = (message: string) => `printf '%s\\n' '\`\`\`text' '${message}' '\`\`\`'`

const KEYS = ['ORCA_SCM_COPILOT_PATH', 'ORCA_SCM_CLAUDE_PATH', 'ORCA_SCM_PROVIDER', 'ORCA_SCM_COPILOT_MODEL'] as const

async function withRepo(run: (ctx: { root: string; dir: string; ask: () => Promise<{ message: string }>; edit: (text: string) => void }) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'scm-copilot-'))
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]))
  try {
    const dir = join(root, 'proj')
    sh(root, 'init', '-q', '-b', 'main', dir)
    for (const [k, v] of [['user.email', 't@x.io'], ['user.name', 'T']]) sh(dir, 'config', k, v)
    writeFileSync(join(dir, 'a.txt'), 'one\n')
    sh(dir, 'add', '.')
    sh(dir, 'commit', '-q', '-m', 'base')
    writeFileSync(join(dir, 'a.txt'), 'one\ntwo\n')
    const worker = await mountWorker(main, {
      host: mockHost({ results: { 'workspace.list': { workspaces: [{ id: 'w1', kind: 'worktree', name: 'x', path: dir, branch: 'main', hostId: null }], truncated: false }  } })
    })
    await run({
      root, dir,
      ask: () => worker.request('scm.generateMessage', { workspaceId: 'w1' }),
      edit: (text) => writeFileSync(join(dir, 'a.txt'), text)
    })
    await worker.deactivate()
  } finally {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
    rmSync(root, { recursive: true, force: true })
  }
}

test('Copilot is the default provider, run tool-free in a neutral folder with VS Code\'s prompt on stdin', async () => {
  await withRepo(async ({ root, dir, ask }) => {
    delete process.env.ORCA_SCM_PROVIDER
    delete process.env.ORCA_SCM_COPILOT_MODEL
    const claude = fake(root, 'claude', answer('feat: from CLAUDE'))
    const copilot = fake(root, 'copilot', answer('feat: from copilot'))
    process.env.ORCA_SCM_CLAUDE_PATH = claude
    process.env.ORCA_SCM_COPILOT_PATH = copilot

    assert.deepEqual(await ask(), { message: 'feat: from copilot' })
    assert.ok(!existsSync(`${claude}.args`), 'the default provider is Copilot, not Claude')

    const args = readFileSync(`${copilot}.args`, 'utf8').trim().split('\n')
    assert.deepEqual(args, [
      '-s', '--no-color', '--no-auto-update', '--no-ask-user', '--no-custom-instructions', '--disable-builtin-mcps',
      '--available-tools', '--model', 'auto', '--deny-tool', 'shell', '--deny-tool', 'write'
    ])
    // `--available-tools` must be followed by another flag, or `--model` would be read as a tool name.
    assert.equal(args[args.indexOf('--available-tools') + 1], '--model')

    const stdin = readFileSync(`${copilot}.stdin`, 'utf8')
    assert.ok(stdin.startsWith('You are an AI programming assistant'), 'VS Code\'s rules lead the prompt')
    assert.ok(stdin.includes('<repository-context>\n# REPOSITORY DETAILS:\nRepository name: proj') && stdin.includes('+two'))

    // Not the repo: the CLI is an agent, and a neutral folder keeps it away from the checkout.
    assert.equal(realpathSync(readFileSync(`${copilot}.cwd`, 'utf8').trim()), realpathSync(tmpdir()))
    assert.notEqual(realpathSync(readFileSync(`${copilot}.cwd`, 'utf8').trim()), realpathSync(dir))
    assert.equal(readFileSync(`${copilot}.tier`, 'utf8'), 'efficiency', 'the efficient Auto tier, VS Code\'s "fast" model')
  })
})

test('asking again for the same changes asks for a different wording; changed changes start fresh', async () => {
  await withRepo(async ({ root, ask, edit }) => {
    delete process.env.ORCA_SCM_PROVIDER
    const copilot = fake(root, 'copilot', answer('feat: x'))
    process.env.ORCA_SCM_COPILOT_PATH = copilot
    await ask()
    assert.ok(!readFileSync(`${copilot}.stdin`, 'utf8').includes('attempt'), 'the first try is the plain prompt')
    await ask()
    assert.ok(readFileSync(`${copilot}.stdin`, 'utf8').includes('attempt 2 for the same changes'), 'a repeat asks for something different')
    await ask()
    assert.ok(readFileSync(`${copilot}.stdin`, 'utf8').includes('attempt 3'))
    edit('one\ntwo\nthree\n')
    await ask()
    assert.ok(!readFileSync(`${copilot}.stdin`, 'utf8').includes('attempt'), 'different changes reset the count')
  })
})

test('models are validated, and Claude is used only when asked for', async () => {
  await withRepo(async ({ root, ask }) => {
    const copilot = fake(root, 'copilot', answer('feat: copilot'))
    const claude = fake(root, 'claude', answer('feat: claude'))
    process.env.ORCA_SCM_COPILOT_PATH = copilot
    process.env.ORCA_SCM_CLAUDE_PATH = claude
    delete process.env.ORCA_SCM_PROVIDER

    process.env.ORCA_SCM_COPILOT_MODEL = 'gpt-5-mini'
    await ask()
    assert.ok(readFileSync(`${copilot}.args`, 'utf8').includes('--model\ngpt-5-mini\n'))
    process.env.ORCA_SCM_COPILOT_MODEL = 'x; rm -rf ~'
    await ask()
    assert.ok(readFileSync(`${copilot}.args`, 'utf8').includes('--model\nauto\n'), 'an odd model name falls back to auto, never reaches the CLI')

    process.env.ORCA_SCM_PROVIDER = 'claude'
    rmSync(`${copilot}.stdin`)
    assert.deepEqual(await ask(), { message: 'feat: claude' })
    assert.ok(!existsSync(`${copilot}.stdin`), 'with the provider set to claude, Copilot is not contacted')
  })
})

test('says plainly when Copilot is signed out, and passes other failures through', async () => {
  await withRepo(async ({ root, ask }) => {
    delete process.env.ORCA_SCM_PROVIDER
    // The real CLI reports this on stdout and may still exit cleanly.
    process.env.ORCA_SCM_COPILOT_PATH = fake(root, 'copilot-out', `echo "Error: No authentication information found."; echo "Start 'copilot' and run the '/login' command"`)
    await assert.rejects(ask(), /GitHub Copilot is not signed in\. Run `.*copilot-out login`/)

    process.env.ORCA_SCM_COPILOT_PATH = fake(root, 'copilot-err', 'echo "quota exhausted for this month" >&2; exit 1')
    await assert.rejects(ask(), /quota exhausted/)

    // An answer that merely starts with Error: for another reason is still reported, not used as a message.
    process.env.ORCA_SCM_COPILOT_PATH = fake(root, 'copilot-odd', 'echo "Error: model unavailable"')
    await assert.rejects(ask(), /model unavailable/)
  })
})
