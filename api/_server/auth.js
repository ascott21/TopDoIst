// Sign in with Todoist (OAuth), and the sessions that follow from it.
//
// Signing in gives us an access token that lasts an hour and a refresh token
// to get the next one. The refresh token stays here, encrypted; the browser
// only ever gets the current access token, which it uses to talk to Todoist
// directly. What identifies the browser is a random session cookie, stored
// here only as a hash.
import { createHmac, timingSafeEqual } from 'node:crypto'
import { cookie, isOwnPost, json, readCookie, redirect } from './http.js'
import { randomToken, sha256 } from './store.js'
import { hasTrmnlKey } from './trmnlKeys.js'

const AUTHORIZE_URL = 'https://app.todoist.com/oauth/authorize'
const TOKEN_URL = 'https://api.todoist.com/oauth/access_token'
const USER_URL = 'https://api.todoist.com/api/v1/sync'
// Read everything, complete tasks and change labels. Not delete.
const SCOPE = 'data:read_write'

const STATE_COOKIE = 'topdoist_state'
const SESSION_COOKIE = 'topdoist_session'
const STATE_SECONDS = 10 * 60
// Counted from the last time the device was used.
const SESSION_SECONDS = 180 * 24 * 60 * 60
// Hand out a token only if it has at least this long left. Longer than the
// margin the browser uses (src/api/session.js), so it never asks in circles.
const MIN_LEFT_MS = 5 * 60 * 1000
const LOCK_SECONDS = 25
const TIMEOUT_MS = 10000

const authKey = (store, userId) => store.key(`user:${userId}:auth`)
const sessionsKey = (store, userId) => store.key(`user:${userId}:sessions`)
const sessionKey = (store, id) => store.key(`session:${id}`)

function publicOrigin(request, config) {
  return config.publicHost ? `https://${config.publicHost}` : new URL(request.url).origin
}

const callbackUrl = (origin) => `${origin}/api/auth/callback`

// Where Todoist sends you back after asking: here, except on a preview, where
// it's the live site (see returnHost in config.js).
const returnOrigin = (request, config) =>
  config.returnHost ? `https://${config.returnHost}` : publicOrigin(request, config)

// A preview's sign-in carries its own address in the state, signed with the
// Todoist client secret, so the live site passes the answer only to our own
// previews and can't be used to send people anywhere else. "~" can't appear
// in a random token, an address or a signature.
const relaySignature = (config, nonce, host) =>
  createHmac('sha256', config.clientSecret).update(`topdoist-relay:${nonce}:${host}`).digest('base64url')

function relayState(config, host) {
  const nonce = randomToken()
  return `${nonce}~${host}~${relaySignature(config, nonce, host)}`
}

// The preview address a state asks to be passed on to, or null.
function relayHost(state, config) {
  const parts = String(state ?? '').split('~')
  if (parts.length !== 3 || !config.clientSecret) return null
  const [nonce, host, signature] = parts
  if (!/^[a-z0-9.-]+$/.test(host)) return null
  return sameText(signature, relaySignature(config, nonce, host)) ? host : null
}

// GET /api/auth/login
export async function login(request, { config }) {
  if (config.problems.length) {
    return redirect(`/?signin=not-configured&missing=${encodeURIComponent(config.problems.join(','))}`)
  }
  const origin = publicOrigin(request, config)
  // The cookies below have to be set on the address Todoist sends you back to.
  if (origin !== new URL(request.url).origin) return redirect(`${origin}/api/auth/login`)

  const state = config.returnHost ? relayState(config, new URL(origin).host) : randomToken()
  const url = new URL(AUTHORIZE_URL)
  url.search = new URLSearchParams({
    client_id: config.clientId,
    scope: SCOPE,
    state,
    redirect_uri: callbackUrl(returnOrigin(request, config)),
    response_type: 'code',
  })
  return redirect(url.toString(), [cookie(STATE_COOKIE, state, STATE_SECONDS)])
}

// GET /api/auth/callback
export async function callback(request, deps) {
  const { config, store } = deps
  const done = (result, cookies = []) => redirect(`/?signin=${result}`, [cookie(STATE_COOKIE, '', 0), ...cookies])
  if (config.problems.length) return done('not-configured')

  const here = new URL(request.url)
  const params = here.searchParams
  // On the live site: an answer meant for a preview goes straight on to it,
  // which checks it against its own cookie as usual.
  const passOnTo = relayHost(params.get('state'), config)
  if (passOnTo && passOnTo !== here.host) return redirect(`https://${passOnTo}/api/auth/callback?${params}`)

  if (!sameText(params.get('state'), readCookie(request, STATE_COOKIE))) return done('expired')
  if (params.get('error')) return done(params.get('error') === 'access_denied' ? 'declined' : 'failed')
  if (!params.get('code')) return done('failed')

  try {
    const grant = await requestToken(deps, {
      grant_type: 'authorization_code',
      code: params.get('code'),
      redirect_uri: callbackUrl(returnOrigin(request, config)),
    })
    if (!grant.ok) return done('failed')
    const user = await fetchUser(deps, grant.accessToken)
    if (!isAllowed(config, user.email)) return done('not-allowed')

    await withLock(store, user.id, () => saveAuth(store, user.id, { email: user.email, ...grant.tokens }))

    const session = randomToken()
    const id = sha256(session)
    const expires = deps.now() + SESSION_SECONDS * 1000
    await store.runTogether([
      ['SET', sessionKey(store, id), user.id, 'EX', SESSION_SECONDS],
      ['ZADD', sessionsKey(store, user.id), expires, id],
    ])
    await endReplacedSession(store, request, deps.now()).catch((err) =>
      console.error("Couldn't end the previous session:", err?.message),
    )
    return done('ok', [cookie(SESSION_COOKIE, session, SESSION_SECONDS)])
  } catch (err) {
    console.error('Sign-in failed:', err?.message)
    return done('unavailable')
  }
}

// POST /api/auth/token  { rejected?: "<token Todoist just refused>" }
// The current access token, renewed first if it's about to run out.
export async function token(request, deps) {
  if (!isOwnPost(request)) return json(403, { error: 'forbidden' })
  if (deps.config.problems.length) return json(503, { error: 'not-configured', missing: deps.config.problems })
  const session = await findSession(request, deps)
  if (!session) return signedOut()

  const body = await request.json().catch(() => null)
  const rejected = typeof body?.rejected === 'string' ? body.rejected : null
  const auth = await currentAuth(deps, session, rejected)
  if (!auth) return signedOut()

  const expires = deps.now() + SESSION_SECONDS * 1000
  await deps.store.runTogether([
    ['EXPIRE', sessionKey(deps.store, session.id), SESSION_SECONDS],
    ['ZADD', sessionsKey(deps.store, session.userId), expires, session.id],
  ])
  return json(
    200,
    {
      accessToken: auth.accessToken,
      expiresInSeconds: Math.floor((auth.expiresAt - deps.now()) / 1000),
      user: { id: session.userId, email: auth.email },
    },
    [cookie(SESSION_COOKIE, readCookie(request, SESSION_COOKIE), SESSION_SECONDS)],
  )
}

// POST /api/auth/logout
// Signing out the last device also deletes the stored Todoist access.
export async function logout(request, deps) {
  if (!isOwnPost(request)) return json(403, { error: 'forbidden' })
  const clear = [cookie(SESSION_COOKIE, '', 0)]
  if (deps.config.problems.length) return json(200, { ok: true }, clear)
  const session = await findSession(request, deps)
  if (session) await endSession(deps.store, session, deps.now())
  return json(200, { ok: true }, clear)
}

// Ending the last session also deletes the stored Todoist access, unless a
// TRMNL key is using it, so the screen keeps working.
async function endSession(store, { id, userId }, now) {
  const [, , , remaining] = await store.runTogether([
    ['DEL', sessionKey(store, id)],
    ['ZREM', sessionsKey(store, userId), id],
    ['ZREMRANGEBYSCORE', sessionsKey(store, userId), '-inf', now],
    ['ZCARD', sessionsKey(store, userId)],
  ])
  if (remaining === 0 && !(await hasTrmnlKey(store, userId))) await store.run('DEL', authKey(store, userId))
}

// Signing in again replaces this browser's cookie. The session it named would
// otherwise count as another device for months, and keep the stored access
// alive after signing out everywhere.
async function endReplacedSession(store, request, now) {
  const value = readCookie(request, SESSION_COOKIE)
  if (!value) return
  const id = sha256(value)
  const userId = await store.run('GET', sessionKey(store, id))
  if (userId) await endSession(store, { id, userId: String(userId) }, now)
}

// Who's asking, or null. Also null once their email comes off ALLOWED_EMAILS.
export async function findSession(request, { config, store }) {
  const value = readCookie(request, SESSION_COOKIE)
  if (!value) return null
  const id = sha256(value)
  const userId = await store.run('GET', sessionKey(store, id))
  if (!userId) return null
  const auth = await loadAuth(store, userId)
  return auth && isAllowed(config, auth.email) ? { id, userId: String(userId), auth } : null
}

// For calling Todoist from the server (see src/api/todoist.js), as someone
// who isn't here: renews the access token the same way signed-in devices do.
// Null if the access is gone or their email is no longer allowed.
export async function serverTodoistAuth(deps, userId) {
  const auth = await loadAuth(deps.store, userId)
  if (!auth || !isAllowed(deps.config, auth.email)) return null
  return {
    kind: 'session',
    fetch: deps.fetch,
    getToken: async (rejected) => {
      const current = await currentAuth(deps, { userId, auth: (await loadAuth(deps.store, userId)) ?? auth }, rejected)
      if (!current) throw new Error('signed-out')
      return current.accessToken
    },
  }
}

export const signedOut = () => json(401, { error: 'signed-out' }, [cookie(SESSION_COOKIE, '', 0)])

// Each refresh token works once, so only one request at a time may use it;
// the others wait and pick up its result.
async function currentAuth(deps, { userId, auth }, rejected) {
  const usable = (a) => a.accessToken !== rejected && a.expiresAt - deps.now() > MIN_LEFT_MS
  if (usable(auth)) return auth

  return withLock(deps.store, userId, async () => {
    const latest = await loadAuth(deps.store, userId)
    if (!latest || usable(latest)) return latest
    if (!latest.refreshToken) return null

    const grant = await requestToken(deps, { grant_type: 'refresh_token', refresh_token: latest.refreshToken })
    if (!grant.ok) {
      if (grant.error !== 'invalid_grant') throw new Error(`Token renewal failed (${grant.error})`)
      // Access was withdrawn in Todoist, so they'll have to sign in again.
      await deps.store.run('DEL', authKey(deps.store, userId))
      return null
    }
    // No new refresh token comes back when this one was used moments ago.
    const next = { ...latest, ...grant.tokens, refreshToken: grant.tokens.refreshToken ?? latest.refreshToken }
    await saveAuth(deps.store, userId, next)
    return next
  })
}

async function withLock(store, userId, work) {
  const key = store.key(`user:${userId}:lock`)
  const mine = randomToken()
  const giveUpAt = Date.now() + 15000
  while ((await store.run('SET', key, mine, 'NX', 'EX', LOCK_SECONDS)) !== 'OK') {
    if (Date.now() > giveUpAt) throw new Error('Timed out waiting for another sign-in')
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  try {
    return await work()
  } finally {
    await store.deleteIfSame(key, mine).catch(() => {})
  }
}

async function loadAuth(store, userId) {
  const key = authKey(store, userId)
  const text = await store.run('GET', key)
  return text ? (store.decrypt(text, key) ?? null) : null
}

// Losing a just-renewed refresh token would sign everyone out, so try twice.
async function saveAuth(store, userId, auth) {
  const key = authKey(store, userId)
  const text = store.encrypt(auth, key)
  await store.run('SET', key, text).catch(() => store.run('SET', key, text))
}

async function requestToken({ config, fetch, now }, params) {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: config.clientId, client_secret: config.clientSecret, ...params }).toString(),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  const data = await res.json().catch(() => null)
  if (!res.ok || typeof data?.access_token !== 'string') {
    const error = typeof data?.error === 'string' ? data.error : `status ${res.status}`
    console.error('Todoist refused a token request:', error)
    return { ok: false, error }
  }
  const expiresAt = now() + (Number(data.expires_in) || 3600) * 1000
  const tokens = { accessToken: data.access_token, expiresAt }
  if (data.refresh_token) tokens.refreshToken = data.refresh_token
  return { ok: true, accessToken: data.access_token, tokens }
}

async function fetchUser({ fetch }, accessToken) {
  const res = await fetch(USER_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ sync_token: '*', resource_types: '["user"]' }).toString(),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  const user = res.ok ? (await res.json()).user : null
  if (!user?.id || !user.email) throw new Error(`Couldn't read the Todoist user (${res.status})`)
  return { id: String(user.id), email: String(user.email).toLowerCase() }
}

const isAllowed = (config, email) => config.allowedEmails.includes(String(email).toLowerCase())

function sameText(a, b) {
  if (!a || !b) return false
  const [x, y] = [Buffer.from(a), Buffer.from(b)]
  return x.length === y.length && timingSafeEqual(x, y)
}
