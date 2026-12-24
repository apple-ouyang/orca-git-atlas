// Pure helpers for history and stashes: the `git log` / `git stash list` formats and their parsers.
import type { ScmCommit, ScmStash } from 'orca'
import { coded } from './git'

const FIELD = '\x1f'
const RECORD = '\x1e'

/** Pass to `git log --format=`; `parseLog` reads exactly this shape. */
export const LOG_FORMAT = ['%H', '%h', '%an', '%ae', '%at', '%ct', '%ar', '%D', '%P', '%B'].join('%x1f') + '%x1e'
/** Pass to `git stash list --format=`; `parseStashes` reads exactly this shape. */
export const STASH_FORMAT = ['%gd', '%gs', '%cr', '%H'].join('%x1f') + '%x1e'

export function parseLog(raw: string): ScmCommit[] {
  return raw
    .split(RECORD)
    .map((record) => record.replace(/^\n/, ''))
    .filter((record) => record !== '')
    .map((record) => {
      const fields = record.split(FIELD)
      const [hash, short, author, email, at, ct, date, refs, parents] = fields
      const message = fields.slice(9).join(FIELD).trimEnd()
      const subject = message.split(/\r?\n/, 1)[0].trim() || '(no commit message)'
      return {
        hash,
        short,
        author,
        email,
        timestamp: Number(at) || 0,
        committerTimestamp: Number(ct) || 0,
        date,
        subject,
        message,
        refs: refs ? refs.split(', ').filter(Boolean) : [],
        parents: parents ? parents.split(' ') : []
      }
    })
}

export function parseStashes(raw: string): ScmStash[] {
  return raw
    .split(RECORD)
    .map((record) => record.replace(/^\n/, ''))
    .filter((record) => record !== '')
    .map((record) => {
      const [ref, subject, date, hash] = record.split(FIELD)
      // `ref` is `stash@{3}`; `subject` is `On main: my note` or `WIP on main: abc1234 msg`.
      const index = Number(/\{(\d+)\}/.exec(ref)?.[1] ?? 0)
      // Git writes `On <branch>: ` or `WIP on <branch>: <sha> ` in front; a colon inside the message itself is the user's.
      const prefix = /^(?:WIP on|On) [^:]*: /.exec(subject)
      return { index, message: prefix ? subject.slice(prefix[0].length) : subject, date, hash: hash ?? '' }
    })
}

/** A commit id typed by the panel; hex only, so it can never be read as an option. */
export function assertSafeHash(hash: string): void {
  if (typeof hash !== 'string' || !/^[0-9a-f]{7,40}$/i.test(hash)) {
    throw coded('invalid_params', `Invalid commit id: ${String(hash)}`)
  }
}

export function assertStashIndex(index: number): void {
  if (!Number.isInteger(index) || index < 0 || index > 10_000) {
    throw coded('invalid_params', `Invalid stash index: ${String(index)}`)
  }
}
