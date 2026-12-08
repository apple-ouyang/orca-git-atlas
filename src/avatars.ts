// Contributor avatars, the way GitLens shows them: a GitHub or Gravatar photo when there is one.
// The panel's sandbox cannot load remote images (its CSP allows only data: URIs), so the worker
// fetches each photo and hands it over as a data URI. Pure helpers plus one fetch; the policy about
// WHEN to fetch (it sends a hash of an email address off the machine) lives in the panel.
import { createHash } from 'node:crypto'

const MAX_BYTES = 120_000
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}$/

/**
 * Where an author's picture lives: GitHub for its `noreply` addresses (the id or the login is in the
 * address), Gravatar for anything else. Gravatar is asked for `d=robohash`, GitLens's default style, so an
 * email with no photo still gets its own generated avatar, the same one every time, instead of nothing.
 */
export function avatarUrl(email: string): string | null {
  const e = email.trim().toLowerCase()
  if (!EMAIL.test(e)) return null
  const github = /^(?:(\d+)\+)?([^@]+)@users\.noreply\.github\.com$/.exec(e)
  if (github) {
    return github[1]
      ? `https://avatars.githubusercontent.com/u/${github[1]}?s=64`
      : `https://github.com/${encodeURIComponent(github[2])}.png?size=64`
  }
  return `https://www.gravatar.com/avatar/${createHash('md5').update(e).digest('hex')}?s=64&d=robohash`
}

type FetchFn = typeof fetch

/** One photo as a data URI, or null for no photo, a slow server, a huge file or a non-image answer. */
export async function fetchAvatar(url: string, doFetch: FetchFn): Promise<string | null> {
  try {
    const res = await doFetch(url, { signal: AbortSignal.timeout(5000), redirect: 'follow' })
    if (!res.ok) return null
    const type = (res.headers.get('content-type') ?? '').split(';')[0].trim()
    if (!/^image\/(png|jpeg|gif|webp)$/.test(type)) return null
    const bytes = Buffer.from(await res.arrayBuffer())
    if (bytes.length === 0 || bytes.length > MAX_BYTES) return null
    return `data:${type};base64,${bytes.toString('base64')}`
  } catch {
    return null
  }
}
