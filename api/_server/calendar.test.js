import test from 'node:test'
import assert from 'node:assert/strict'
import { FAKE_ENV, fakeFetch, fakeRedis, fakeTodoist } from './fakes.js'
import { handle } from './index.js'

const ORIGIN = 'https://topdoist.test'
const FEED = 'https://calendar.google.com/calendar/ical/secret/basic.ics'
const MB = 1024 * 1024

async function setUp({ signedIn = true, answer = () => new Response('BEGIN:VCALENDAR\nEND:VCALENDAR') } = {}) {
  const rest = fakeFetch(fakeRedis(), fakeTodoist())
  const fetched = []
  const fetch = (url, init) => {
    if (!/^(redis\.test|(api|app)\.todoist\.com)$/.test(new URL(url).hostname)) {
      fetched.push(String(url))
      return Promise.resolve(answer(url))
    }
    return rest(url, init)
  }
  const jar = new Map()
  async function request(path, { method = 'GET', body, origin = ORIGIN } = {}) {
    const headers = { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), ...(method === 'POST' && { origin }) }
    const req = new Request(`${ORIGIN}${path}`, { method, headers, body: body && JSON.stringify(body) })
    const res = await handle(path.split('?')[0], req, { env: FAKE_ENV, fetch })
    for (const c of res.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(c)
      jar.set(name, value)
    }
    return res
  }
  if (signedIn) {
    const state = new URL((await request('/api/auth/login')).headers.get('location')).searchParams.get('state')
    await request(`/api/auth/callback?code=good&state=${state}`)
  }
  const load = (url = FEED, options) => request('/api/ical', { method: 'POST', body: { url }, ...options })
  return { load, fetched }
}

test('a calendar loads for someone signed in, on this site only', async () => {
  const { load, fetched } = await setUp()
  const res = await load()
  assert.deepEqual([res.status, res.headers.get('content-type')], [200, 'text/calendar; charset=utf-8'])
  assert.match(await res.text(), /BEGIN:VCALENDAR/)
  assert.equal((await load(FEED, { origin: 'https://evil.test' })).status, 403)
  assert.equal(fetched.length, 1)
})

test('signed out, nothing is fetched and the reason is readable', async () => {
  const { load, fetched } = await setUp({ signedIn: false })
  const res = await load()
  assert.equal(res.status, 401)
  assert.match(res.headers.get('content-type'), /^text\/plain/)
  assert.match(await res.text(), /Sign in with Todoist/)
  assert.deepEqual(fetched, [])
})

test('only known calendar hosts are fetched, redirects included', async () => {
  const { load, fetched } = await setUp({ answer: () => new Response(null, { status: 302, headers: { location: 'https://evil.test/x' } }) })
  assert.equal((await load('https://evil.test/x')).status, 400)
  assert.equal((await load('http://calendar.google.com/x')).status, 400)
  assert.equal((await load()).status, 502)
  assert.deepEqual(fetched, [FEED])
})

test('a feed that is too large stops downloading at the limit', async () => {
  let sent = 0
  const endless = () =>
    new Response(new ReadableStream({ pull: (c) => (sent++ < 100 ? c.enqueue(new Uint8Array(MB).fill(65)) : c.close()) }))
  const { load } = await setUp({ answer: endless })
  const res = await load()
  assert.deepEqual([res.status, await res.text()], [502, 'That calendar feed is too large.'])
  assert.ok(sent < 15, `${sent} MB downloaded`)
})

test('text split in the middle of a character comes through whole', async () => {
  const bytes = new TextEncoder().encode('BEGIN:VCALENDAR\nSUMMARY:Café ☕\nEND:VCALENDAR')
  const oneByOne = () => new Response(new ReadableStream({ start: (c) => (bytes.forEach((b) => c.enqueue(new Uint8Array([b]))), c.close()) }))
  const { load } = await setUp({ answer: oneByOne })
  assert.match(await (await load()).text(), /Café ☕/)
})
