// The browser's side of "Sign in with Todoist" (the server's is in
// api/_server/auth.js). The server keeps the long-lived access; this gets
// the current one-hour token from it and asks for the next before it runs
// out. Who's signed in is decided by a cookie this code can't see.

const CACHE_KEY = 'topdoist:session'
// Renew with this long left. Shorter than the server's own margin.
const MIN_LEFT_MS = 3 * 60 * 1000

export const SIGN_IN_URL = '/api/auth/login'

export class SignedOutError extends Error {
  constructor() {
    super("You've been signed out. Sign in again to carry on.")
    this.name = 'SignedOutError'
  }
}

// Cached so a reload starts right away, and keeps working for a while even
// if the server can't be reached.
function readCache() {
  try {
    const cached = JSON.parse(localStorage.getItem(CACHE_KEY))
    return cached?.accessToken && cached.user?.id && cached.expiresAt - Date.now() > MIN_LEFT_MS ? cached : null
  } catch {
    return null
  }
}

function writeCache(value) {
  try {
    if (value) localStorage.setItem(CACHE_KEY, JSON.stringify(value))
    else localStorage.removeItem(CACHE_KEY)
  } catch {
    // ignore storage failures
  }
}

export async function postToServer(path, body, options) {
  let res
  try {
    res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      ...options,
    })
  } catch {
    throw new Error("Couldn't reach TopDoist's server.")
  }
  if (res.status === 401) {
    writeCache(null)
    throw new SignedOutError()
  }
  if (!res.ok) throw new Error(`TopDoist's server had a problem (${res.status}).`)
  const data = await res.json().catch(() => null)
  if (!data) throw new Error("TopDoist's server sent an answer that didn't make sense.")
  return data
}

let renewing = null

// { accessToken, expiresAt, user }. Pass the token Todoist just refused as
// `rejected` to get a different one.
async function currentSession(rejected) {
  const cached = readCache()
  if (cached && cached.accessToken !== rejected) return cached
  renewing ??= postToServer('/api/auth/token', rejected ? { rejected } : {})
    .then(({ accessToken, expiresInSeconds, user }) => {
      const session = { accessToken, expiresAt: Date.now() + expiresInSeconds * 1000, user }
      writeCache(session)
      return session
    })
    .finally(() => {
      renewing = null
    })
  return renewing
}

// What the Todoist client needs in order to make requests, for either way of
// getting in.
function sessionAuth(user) {
  return { kind: 'session', user, getToken: async (rejected) => (await currentSession(rejected)).accessToken }
}

export function tokenAuth(token) {
  return { kind: 'token', user: null, getToken: async () => token }
}

export function cachedSessionAuth() {
  const cached = readCache()
  return cached ? sessionAuth(cached.user) : null
}

export async function startSession() {
  return sessionAuth((await currentSession()).user)
}

export async function endSession() {
  await postToServer('/api/auth/logout', {})
  writeCache(null)
}

const SIGN_IN_PROBLEMS = {
  declined: 'Sign-in was cancelled.',
  expired: 'That sign-in took too long or started in another window. Try again.',
  'not-allowed': "That Todoist account isn't on this TopDoist's list of allowed emails.",
  unavailable: "TopDoist's server couldn't finish signing you in. Try again in a minute.",
}

// How the trip to Todoist went, from the address we were sent back to, which
// is then tidied up. { ok, message }, or null if we weren't just signing in.
export function takeSignInResult() {
  const url = new URL(window.location.href)
  const result = url.searchParams.get('signin')
  if (!result) return null
  const missing = url.searchParams.get('missing')
  url.searchParams.delete('signin')
  url.searchParams.delete('missing')
  window.history.replaceState(null, '', url)
  if (result === 'ok') {
    // What's cached could be a different account's.
    writeCache(null)
    return { ok: true, message: '' }
  }
  if (result === 'not-configured') {
    const names = /^[A-Z_,]+$/.test(missing ?? '') ? ` Missing or too short in Vercel: ${missing.split(',').join(', ')}.` : ''
    return { ok: false, message: `Sign-in isn't set up yet.${names}` }
  }
  return { ok: false, message: SIGN_IN_PROBLEMS[result] ?? 'Todoist sign-in failed. Try again.' }
}
