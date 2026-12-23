import test from 'node:test'
import assert from 'node:assert/strict'
import { loadConfig } from './config.js'
import { FAKE_ENV, fakeFetch, fakeRedis, fakeTodoist } from './fakes.js'
import { handle } from './index.js'

const ORIGIN = 'https://topdoist.test'
const HOUR = 3600_000

function setUp({ env = {}, user } = {}) {
  const clock = { time: 1_800_000_000_000 }
  const now = () => clock.time
  const redis = fakeRedis()
  const todoist = fakeTodoist({ user, now })
  const deps = { env: { ...FAKE_ENV, ...env }, fetch: fakeFetch(redis, todoist), now }

  function browser(origin = ORIGIN) {
    const jar = new Map()
    async function request(path, { method = 'GET', body, headers = {} } = {}) {
      const req = new Request(`${origin}${path}`, {
        method,
        body: body === undefined ? undefined : JSON.stringify(body),
        headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), ...headers },
      })
      const res = await handle(path.split('?')[0], req, deps)
      for (const c of res.headers.getSetCookie()) {
        const [, name, value] = /^([^=]+)=([^;]*)/.exec(c)
        if (value) jar.set(name, value)
        else jar.delete(name)
      }
      return res
    }
    const post = (path, body = {}, headers) =>
      request(path, { method: 'POST', body, headers: { origin, ...headers } })
    async function signIn(code = 'good') {
      const start = await request('/api/auth/login')
      const state = new URL(start.headers.get('location')).searchParams.get('state')
      return (await request(`/api/auth/callback?code=${code}&state=${state}`)).headers.get('location')
    }
    return { jar, request, post, signIn }
  }
  return { clock, redis, todoist, deps, browser }
}

test('signing in: Todoist gets the right request, and the browser gets only the short-lived token', async () => {
  const { browser, redis } = setUp()
  const b = browser()
  const start = new URL((await b.request('/api/auth/login')).headers.get('location'))
  assert.equal(start.origin + start.pathname, 'https://app.todoist.com/oauth/authorize')
  assert.equal(start.searchParams.get('scope'), 'data:read_write')
  assert.equal(start.searchParams.get('redirect_uri'), `${ORIGIN}/api/auth/callback`)

  assert.equal(await b.signIn(), '/?signin=ok')
  const res = await b.post('/api/auth/token')
  const text = await res.text()
  assert.deepEqual(JSON.parse(text), {
    accessToken: 'access-1',
    expiresInSeconds: 3600,
    user: { id: 'u1', email: 'me@example.com' },
  })
  assert.ok(!text.includes('refresh'))

  const stored = JSON.stringify([...redis.data])
  for (const secret of ['access-1', 'refresh-1', 'me@example.com', [...b.jar.values()][0]]) {
    assert.ok(!stored.includes(secret), `${secret} is stored in the clear`)
  }
})

test('cookies are locked down', async () => {
  const res = await setUp().browser().request('/api/auth/login')
  const [c] = res.headers.getSetCookie()
  for (const part of ['__Host-', 'HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/']) assert.ok(c.includes(part), part)
})

test('sign-in is refused for other people, forged links, a declined prompt and a bad code', async () => {
  const stranger = setUp({ user: { id: 'u2', email: 'someone@else.com' } })
  const b = stranger.browser()
  assert.equal(await b.signIn(), '/?signin=not-allowed')
  assert.equal((await b.post('/api/auth/token')).status, 401)
  assert.equal(stranger.redis.data.size, 0)

  const { browser } = setUp()
  const forged = await browser().request('/api/auth/callback?code=good&state=made-up')
  assert.equal(forged.headers.get('location'), '/?signin=expired')
  const c = browser()
  const state = new URL((await c.request('/api/auth/login')).headers.get('location')).searchParams.get('state')
  const declined = await c.request(`/api/auth/callback?error=access_denied&state=${state}`)
  assert.equal(declined.headers.get('location'), '/?signin=declined')
  assert.equal(await browser().signIn('bad'), '/?signin=failed')
})

test('taking an email off the list cuts off a device already signed in', async () => {
  const { browser, deps } = setUp()
  const b = browser()
  await b.signIn()
  deps.env.ALLOWED_EMAILS = 'other@example.com'
  assert.equal((await b.post('/api/auth/token')).status, 401)
  assert.equal((await b.post('/api/settings', { since: 0 })).status, 401)
})

test('requests from other sites are refused', async () => {
  const b = setUp().browser()
  await b.signIn()
  for (const path of ['/api/auth/token', '/api/auth/logout', '/api/settings']) {
    assert.equal((await b.post(path, {}, { origin: 'https://evil.test' })).status, 403)
    assert.equal((await b.request(path)).status, 405)
  }
})

test('tokens are renewed as they run out, hour after hour', async () => {
  const { browser, clock, todoist } = setUp()
  const b = browser()
  await b.signIn()
  for (let i = 0; i < 5; i++) {
    clock.time += HOUR
    const { accessToken } = await (await b.post('/api/auth/token')).json()
    assert.ok(todoist.isValid(accessToken))
  }
  assert.equal(todoist.renewals, 5)
})

test('several devices asking at once use the refresh token only once', async () => {
  const { browser, clock, todoist } = setUp()
  const [a, b] = [browser(), browser()]
  await a.signIn()
  await b.signIn()
  clock.time += HOUR
  const answers = await Promise.all([a, b, a, b].map(async (x) => (await (await x.post('/api/auth/token')).json()).accessToken))
  assert.equal(new Set(answers).size, 1)
  assert.equal(todoist.renewals, 1)
})

test('a token Todoist refuses is replaced; an already replaced one is not renewed again', async () => {
  const { browser, todoist } = setUp()
  const b = browser()
  await b.signIn()
  const next = await (await b.post('/api/auth/token', { rejected: 'access-1' })).json()
  assert.equal(next.accessToken, 'access-2')
  const again = await (await b.post('/api/auth/token', { rejected: 'access-1' })).json()
  assert.equal(again.accessToken, 'access-2')
  assert.equal(todoist.renewals, 1)
})

test('a Todoist outage during renewal does not sign you out; withdrawn access does', async () => {
  const { browser, clock, todoist } = setUp()
  const b = browser()
  await b.signIn()
  clock.time += HOUR
  todoist.down = true
  await assert.rejects(b.post('/api/auth/token'))
  todoist.down = false
  assert.equal((await b.post('/api/auth/token')).status, 200)
  clock.time += HOUR
  todoist.revokeAll()
  assert.equal((await b.post('/api/auth/token')).status, 401)
})

test('signing out ends that device only, and the last one deletes the Todoist access', async () => {
  const { browser, redis } = setUp()
  const [a, b] = [browser(), browser()]
  await a.signIn()
  await b.signIn()
  const cookies = new Map(a.jar)
  await a.post('/api/auth/logout')
  for (const [k, v] of cookies) a.jar.set(k, v) // a copied cookie is no use either
  assert.equal((await a.post('/api/auth/token')).status, 401)
  assert.equal((await b.post('/api/auth/token')).status, 200)
  await b.post('/api/auth/logout')
  assert.ok(![...redis.data.keys()].some((k) => k.endsWith(':auth')))
})

test('signing in again on the same browser replaces its session, so signing out still deletes the access', async () => {
  const { browser, redis } = setUp()
  const b = browser()
  await b.signIn()
  const first = new Map(b.jar)
  await b.signIn()
  const copy = browser()
  for (const [k, v] of first) copy.jar.set(k, v)
  assert.equal((await copy.post('/api/auth/token')).status, 401)
  assert.equal((await b.post('/api/auth/token')).status, 200)
  await b.post('/api/auth/logout')
  assert.ok(![...redis.data.keys()].some((k) => /:auth$|:session:/.test(k)))
})

test('a state with unusual characters is refused, not an error', async () => {
  const b = setUp().browser()
  b.jar.set('topdoist_state', 'abcd')
  assert.equal((await b.request('/api/auth/callback?code=good&state=abc%C3%A9')).headers.get('location'), '/?signin=expired')
})

test('settings: stored encrypted, per field, and the latest change wins', async () => {
  const { browser, redis, clock } = setUp()
  const [a, b] = [browser(), browser()]
  await a.signIn()
  await b.signIn()
  const send = async (x, since, changes = {}) => (await x.post('/api/settings', { since, changes })).json()
  const t = clock.time
  assert.deepEqual(await send(a, 0), { version: 0, unchanged: true })
  const one = await send(a, 0, { calendarUrl: { value: 'https://secret.ics', changedAt: t - 50 }, hideSubtasks: { value: true, changedAt: t - 50 } })
  assert.deepEqual(one, { version: 1, values: { hideSubtasks: true, calendarUrl: 'https://secret.ics' } })
  assert.ok(!JSON.stringify([...redis.data]).includes('secret.ics'))

  // A different field from the other device doesn't disturb these, and an
  // older change sent late loses.
  const two = await send(b, 0, { holdLabels: { value: ['waiting'], changedAt: t - 10 }, hideSubtasks: { value: false, changedAt: t - 99 } })
  assert.deepEqual(two.values, { hideSubtasks: true, calendarUrl: 'https://secret.ics', holdLabels: ['waiting'] })
  assert.deepEqual(await send(b, two.version), { version: two.version, unchanged: true })
  assert.deepEqual((await send(a, 1)).values, two.values)

  // A clock running ahead doesn't win forever.
  await send(a, 2, { hideSubtasks: { value: false, changedAt: t + 10 * HOUR } })
  clock.time += 1000
  assert.equal((await send(b, 3, { hideSubtasks: { value: true, changedAt: clock.time } })).values.hideSubtasks, true)
})

test('settings: an older change does not land on a newer one saved at the same moment', async () => {
  const { browser, redis, clock } = setUp()
  const [a, b] = [browser(), browser()]
  await a.signIn()
  await b.signIn()
  const send = async (x, value, changedAt) =>
    (await x.post('/api/settings', { since: 0, changes: { hideSubtasks: { value, changedAt } } })).json()
  redis.afterCommand = async ([name]) => {
    if (name !== 'HGETALL') return
    redis.afterCommand = null
    await send(b, true, clock.time - 10)
  }
  assert.equal((await send(a, false, clock.time - 50)).values.hideSubtasks, true)
})

test('settings: bad requests and signed-out browsers are refused', async () => {
  const { browser } = setUp()
  const b = browser()
  assert.equal((await b.post('/api/settings', { since: 0 })).status, 401)
  await b.signIn()
  for (const changes of [{ nope: { value: 1, changedAt: 1 } }, { weights: { value: 1 } }, [], { weights: { value: 'x'.repeat(200_000), changedAt: 1 } }]) {
    assert.equal((await b.post('/api/settings', { since: 0, changes })).status, 400)
  }
})

test('changing APP_SECRET signs you out rather than breaking', async () => {
  const { browser, deps } = setUp()
  const b = browser()
  await b.signIn()
  deps.env.APP_SECRET = 'b'.repeat(40)
  assert.equal((await b.post('/api/auth/token')).status, 401)
})

test('setup: what is missing is named, test deployments are kept apart, and the registered address is used', async () => {
  const { browser } = setUp({ env: { APP_SECRET: 'short', ALLOWED_EMAILS: '' } })
  const res = await browser().request('/api/auth/login')
  assert.equal(res.headers.get('location'), '/?signin=not-configured&missing=APP_SECRET%2CALLOWED_EMAILS')

  const prefixed = loadConfig({ ...FAKE_ENV, KV_REST_API_URL: '', KV_REST_API_TOKEN: '', TOP_KV_REST_API_URL: 'https://x', TOP_KV_REST_API_TOKEN: 't', VERCEL_ENV: 'preview' })
  assert.deepEqual([prefixed.redisUrl, prefixed.redisToken, prefixed.problems], ['https://x', 't', []])
  assert.equal(prefixed.keyPrefix, 'topdoist:preview:')

  const live = setUp({ env: { VERCEL_ENV: 'production', VERCEL_PROJECT_PRODUCTION_URL: 'topdoist.live' } })
  const moved = await live.browser().request('/api/auth/login')
  assert.equal(moved.headers.get('location'), 'https://topdoist.live/api/auth/login')
})

test('a preview signs in by way of the live site, which passes the answer on only to a preview that signed it', async () => {
  const PREVIEW = 'topdoist-git-some-branch-me-projects.vercel.app'
  const LIVE = 'topdoist.live'
  const preview = setUp({ env: { VERCEL_ENV: 'preview', VERCEL_BRANCH_URL: PREVIEW, VERCEL_PROJECT_PRODUCTION_URL: LIVE } })
  const live = setUp({ env: { VERCEL_ENV: 'production', VERCEL_PROJECT_PRODUCTION_URL: LIVE } })
  const exchanges = []
  const previewFetch = preview.deps.fetch
  preview.deps.fetch = (url, init) => {
    if (String(url).endsWith('/oauth/access_token')) exchanges.push(new URLSearchParams(init.body).get('redirect_uri'))
    return previewFetch(url, init)
  }
  const onPreview = preview.browser(`https://${PREVIEW}`)

  // Todoist is asked to send you back to the live site, the one address registered with it.
  const start = new URL((await onPreview.request('/api/auth/login')).headers.get('location'))
  assert.equal(start.searchParams.get('redirect_uri'), `https://${LIVE}/api/auth/callback`)
  const state = start.searchParams.get('state')

  // The live site passes the answer on without signing anyone in itself.
  const onLive = live.browser(`https://${LIVE}`)
  const query = new URLSearchParams({ code: 'good', state })
  const passed = new URL((await onLive.request(`/api/auth/callback?${query}`)).headers.get('location'))
  assert.equal(passed.origin + passed.pathname, `https://${PREVIEW}/api/auth/callback`)
  assert.equal(passed.searchParams.get('code'), 'good')
  assert.equal(onLive.jar.size, 0)
  assert.equal(live.redis.data.size, 0)

  // The preview checks it against its own cookie and signs in, under its own data.
  assert.equal((await onPreview.request(passed.pathname + passed.search)).headers.get('location'), '/?signin=ok')
  assert.deepEqual(exchanges, [`https://${LIVE}/api/auth/callback`])
  assert.equal((await onPreview.post('/api/auth/token')).status, 200)
  assert.ok([...preview.redis.data.keys()].every((k) => k.startsWith('topdoist:preview:')))

  // Another address, or one signed with the wrong secret, isn't passed on.
  const [nonce, , signature] = state.split('~')
  for (const forged of [`${nonce}~evil.example~${signature}`, `${nonce}~${PREVIEW}~${'x'.repeat(signature.length)}`]) {
    const res = await live.browser(`https://${LIVE}`).request(`/api/auth/callback?${new URLSearchParams({ code: 'good', state: forged })}`)
    assert.equal(res.headers.get('location'), '/?signin=expired')
  }

  // Someone else's browser can't finish a preview sign-in it didn't start.
  const stranger = preview.browser(`https://${PREVIEW}`)
  assert.equal((await stranger.request(passed.pathname + passed.search)).headers.get('location'), '/?signin=expired')
})
