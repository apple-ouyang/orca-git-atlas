// Copilot sign-in from the panel, against a fake `copilot login` and a fake browser. The real flow is
// GitHub's device-code login: the CLI prints a code, the person approves it on github.com, the CLI exits 0.
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

const KEYS = ['ORCA_SCM_COPILOT_PATH', 'ORCA_SCM_OPEN_COMMAND', 'ORCA_SCM_PROVIDER'] as const
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function script(dir: string, name: string, body: string): string {
  const file = join(dir, name)
  writeFileSync(file, `#!/bin/sh\nprintf '%s\\n' "$@" > "${file}.args"\n${body}\n`)
  chmodSync(file, 0o755)
  return file
}

async function scenario(loginBody: string, run: (ctx: { worker: Awaited<ReturnType<typeof mountWorker>>; copilot: string; opener: string }) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'scm-signin-'))
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]))
  try {
    const copilot = script(root, 'copilot', loginBody)
    const opener = script(root, 'opener', 'true')
    process.env.ORCA_SCM_COPILOT_PATH = copilot
    process.env.ORCA_SCM_OPEN_COMMAND = opener
    delete process.env.ORCA_SCM_PROVIDER
    const worker = await mountWorker(main, { host: mockHost() })
    await run({ worker, copilot, opener })
    await worker.deactivate()
  } finally {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
    rmSync(root, { recursive: true, force: true })
  }
}

const PRINT = 'echo "To authenticate, visit https://github.com/login/device and enter code AE73-CDE5"; echo "Waiting for authorization..."'

test('says which backend generates messages', async () => {
  await scenario('true', async ({ worker }) => {
    assert.deepEqual(await worker.request('scm.generateInfo', {}), { provider: 'copilot', label: 'GitHub Copilot' })
    process.env.ORCA_SCM_PROVIDER = 'claude'
    assert.deepEqual(await worker.request('scm.generateInfo', {}), { provider: 'claude', label: 'Claude' })
  })
})

test('starts the device-code login, opens GitHub, hands back the code, and reports when it is approved', async () => {
  await scenario(`${PRINT}; sleep 1; exit 0`, async ({ worker, copilot, opener }) => {
    assert.deepEqual(await worker.request('scm.copilotSignInStatus', {}), { state: 'idle' })
    const started = await worker.request('scm.copilotSignIn', {})
    assert.deepEqual(started, { code: 'AE73-CDE5', url: 'https://github.com/login/device' })
    // `--no-auto-update` must come before the subcommand, or the CLI rejects it.
    assert.equal(readFileSync(`${copilot}.args`, 'utf8').trim().split('\n').join(' '), '--no-auto-update login --device-code')
    for (let i = 0; i < 40 && !existsSync(`${opener}.args`); i++) await sleep(25)
    assert.equal(readFileSync(`${opener}.args`, 'utf8').trim(), 'https://github.com/login/device', 'GitHub\'s page is opened for the person')

    assert.deepEqual(await worker.request('scm.copilotSignInStatus', {}), { state: 'waiting' })
    // A second press while one is pending reuses it rather than starting another login.
    assert.deepEqual(await worker.request('scm.copilotSignIn', {}), started)
    for (let i = 0; i < 80 && (await worker.request('scm.copilotSignInStatus', {})).state === 'waiting'; i++) await sleep(50)
    assert.deepEqual(await worker.request('scm.copilotSignInStatus', {}), { state: 'done' })
  })
})

test('reports a login that fails or never produces a code, and never opens a page that is not github.com', async () => {
  await scenario('echo "login refused" >&2; exit 1', async ({ worker }) => {
    await assert.rejects(worker.request('scm.copilotSignIn', {}), /login refused|did not give a sign-in code/)
    assert.equal((await worker.request('scm.copilotSignInStatus', {})).state, 'failed')
  })
  await scenario('echo "To authenticate, visit https://evil.example/login/device and enter code ZZZZ-9999"; sleep 1; exit 0', async ({ worker, opener }) => {
    const result = await worker.request('scm.copilotSignIn', {})
    assert.equal(result.code, 'ZZZZ-9999')
    await sleep(200)
    assert.ok(!existsSync(`${opener}.args`), 'a URL from anywhere but github.com is not opened')
  })
})
