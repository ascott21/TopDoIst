import test from 'node:test'
import assert from 'node:assert/strict'
import { FAKE_ENV, fakeFetch, fakeRedis, fakeTodoist } from './fakes.js'
import { handle } from './index.js'

const ORIGIN = 'https://topdoist.test'
const HOUR = 3600_000
// Thu Dec 17 2026, 10:30 PM in New York (Dec 18 in UTC).
const NOW = Date.parse('2026-12-18T03:30:00Z')

const projects = [
  { id: 'inbox', name: 'Inbox', child_order: 0, inbox_project: true },
  { id: 'work', name: 'Work', child_order: 1 },
  { id: 'client', name: 'Client', parent_id: 'work', child_order: 2 },
  { id: 'home', name: 'Personal', child_order: 3 },
]
let n = 0
const task = (fields) => ({
  id: `t${++n}`,
  content: `Task ${n}`,
  project_id: 'work',
  labels: [],
  priority: 1,
  due: null,
  added_at: '2026-12-01T00:00:00Z',
  ...fields,
})

function setUp({ tasks = [], settings, user } = {}) {
  const clock = { time: NOW }
  const now = () => clock.time
  const redis = fakeRedis()
  const todoist = fakeTodoist({ now, tasks, projects, ...(user && { user }) })
  const deps = { env: { ...FAKE_ENV }, fetch: fakeFetch(redis, todoist), now }
  const jar = new Map()
  async function request(path, { method = 'GET', body, headers = {} } = {}) {
    const req = new Request(`${ORIGIN}${path}`, {
      method,
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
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
  const post = async (path, body = {}) => (await request(path, { method: 'POST', body, headers: { origin: ORIGIN } })).json()
  async function signIn() {
    const start = await request('/api/auth/login')
    const state = new URL(start.headers.get('location')).searchParams.get('state')
    await request(`/api/auth/callback?code=good&state=${state}`)
    if (settings) {
      const changes = Object.fromEntries(Object.entries(settings).map(([k, value]) => [k, { value, changedAt: NOW - 1 }]))
      await post('/api/settings', { since: 0, changes })
    }
  }
  const screen = async (key, show = '') =>
    (await request(`/api/trmnl?show=${encodeURIComponent(show)}`, { headers: { authorization: `bearer ${key}` } })).json()
  return { clock, redis, todoist, deps, jar, request, post, signIn, screen }
}

async function withKey(options) {
  const env = setUp(options)
  await env.signIn()
  const { key } = await env.post('/api/trmnl/key', { action: 'create' })
  return { ...env, key }
}

test('keys: made, checked, replaced and deleted from Settings', async () => {
  const { post, screen, signIn, redis } = setUp()
  await signIn()
  assert.deepEqual(await post('/api/trmnl/key', { action: 'status' }), { exists: false })
  const made = await post('/api/trmnl/key', { action: 'create' })
  assert.match(made.key, /^tdk_[\w-]{40,}$/)
  assert.ok(!JSON.stringify([...redis.data]).includes(made.key), 'stored in the clear')
  assert.equal((await screen(made.key)).mode, 'empty')
  const status = await post('/api/trmnl/key', { action: 'status' })
  assert.deepEqual([status.exists, status.lastUsedAt, 'key' in status], [true, NOW, false])

  const replaced = await post('/api/trmnl/key', { action: 'create' })
  assert.equal((await screen(made.key)).mode, 'error')
  assert.equal((await screen(replaced.key)).mode, 'empty')
  await post('/api/trmnl/key', { action: 'delete' })
  assert.match((await screen(replaced.key)).error, /no longer valid/)
  assert.equal((await screen('tdk_made-up')).mode, 'error')
  assert.equal((await screen(undefined)).mode, 'error')
})

test('keys can only be managed by a signed-in device on this site', async () => {
  const { request, signIn } = setUp()
  assert.equal((await request('/api/trmnl/key', { method: 'POST', body: { action: 'create' }, headers: { origin: ORIGIN } })).status, 401)
  await signIn()
  const other = await request('/api/trmnl/key', { method: 'POST', body: { action: 'create' }, headers: { origin: 'https://evil.test' } })
  assert.equal(other.status, 403)
})

test('Up Next tasks in the group are shown in your order, five at most', async () => {
  const up = (id, project = 'work') => task({ id, project_id: project, labels: ['Up Next'] })
  const tasks = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => up(id)).concat(up('h', 'home'), task({ priority: 4 }))
  const groups = [{ id: 'g1', name: 'Office', projects: [{ id: 'work', subprojects: true }] }]
  const { key, screen } = await withKey({ tasks, settings: { upNextOrder: ['f', 'h', 'b'], projectGroups: groups } })
  const shown = await screen(key, 'group:g1')
  assert.deepEqual([shown.mode, shown.heading, shown.source, shown.count], ['up_next', 'Up Next', 'Office', 6])
  assert.equal(shown.tasks.length, 5)
  assert.deepEqual(shown.tasks.slice(0, 2).map((t) => t.title), [tasks[5].content, tasks[1].content])
  assert.equal((await screen(key, 'project:home')).count, 1)
})

test('with nothing in Up Next: the top three, skipping held, not-yet and filtered-out tasks', async () => {
  const tasks = [
    task({ content: 'Low', priority: 1 }),
    task({ content: 'Urgent', priority: 4, due: { date: '2026-12-17' } }),
    task({ content: 'Held', priority: 4, labels: ['waiting'] }),
    task({ content: 'Later', priority: 4, labels: ['lead3'], due: { date: '2026-12-31' } }),
    task({ content: 'P2', priority: 3 }),
    task({ content: 'P3', priority: 2 }),
    task({ content: 'Home', priority: 4, project_id: 'home' }),
    task({ content: 'Elsewhere', project_id: 'home', labels: ['Up Next'] }),
  ]
  const { key, screen } = await withKey({ tasks })
  const shown = await screen(key, 'project:work')
  assert.deepEqual([shown.mode, shown.heading, shown.count], ['top', 'Top tasks', 3])
  assert.deepEqual(shown.tasks.map((t) => t.title), ['Urgent', 'P2', 'P3'])
  assert.deepEqual(shown.tasks.map((t) => [t.priority, t.has_priority]), [['P1', true], ['P2', true], ['P3', true]])
  assert.deepEqual((await screen(key, 'project:client')).mode, 'empty')
})

test('dates are worked out in your time zone, and the server goes back to its own', async () => {
  const tasks = [
    task({ content: 'A', due: { date: '2026-12-17' } }),
    task({ content: 'B', due: { date: '2026-12-18' } }),
    task({ content: 'C', due: { date: '2026-12-16' } }),
    task({ content: 'D', due: { date: '2026-12-17T15:00:00Z' } }),
    task({ content: 'E', due: { date: '2027-01-05' } }),
  ].map((t) => ({ ...t, labels: ['Up Next'] }))
  const before = process.env.TZ
  const { key, screen } = await withKey({ tasks, settings: { upNextOrder: tasks.map((t) => t.id) } })
  const shown = await screen(key)
  assert.deepEqual(
    shown.tasks.map((t) => [t.due, t.overdue]),
    [['Today', false], ['Tomorrow', false], ['Overdue · Yesterday', true], ['Overdue · Today 10 AM', true], ['Jan 5', false]],
  )
  assert.equal(shown.updated, '10:30 PM')
  assert.equal(process.env.TZ, before)

  const tokyo = await withKey({ tasks, settings: { upNextOrder: tasks.map((t) => t.id) }, user: { id: 'u1', email: 'me@example.com', tz_info: { timezone: 'Asia/Tokyo' } } })
  assert.equal((await tokyo.screen(tokyo.key)).tasks[1].due, 'Today')
})

test('titles lose their Markdown; a missing group falls back to everything', async () => {
  const tasks = [task({ content: 'Read **the** [memo](https://x.test) `now`', labels: ['Up Next'] })]
  const { key, screen } = await withKey({ tasks })
  const shown = await screen(key, 'group:gone')
  assert.equal(shown.tasks[0].title, 'Read the memo now')
  assert.equal(shown.source, 'All projects (group not found)')
})

test('the screen keeps working after you sign out everywhere, and renews access by itself', async () => {
  const { key, screen, post, clock, todoist } = await withKey({ tasks: [task({ labels: ['Up Next'] })] })
  await post('/api/auth/logout')
  clock.time += 5 * HOUR
  assert.equal((await screen(key)).mode, 'up_next')
  assert.equal(todoist.renewals, 1)
})

test('the screen explains when access is gone or the email is no longer allowed', async () => {
  const a = await withKey()
  a.deps.env.ALLOWED_EMAILS = 'other@example.com'
  assert.match((await a.screen(a.key)).error, /Sign in to TopDoist again/)
  const b = await withKey()
  b.clock.time += 2 * HOUR
  b.todoist.revokeAll()
  assert.match((await b.screen(b.key)).error, /Sign in to TopDoist again/)
  const c = await withKey()
  c.todoist.down = true
  assert.match((await c.screen(c.key)).error, /Couldn't reach Todoist/)
})

test('the Show dropdown: groups, then all projects, then each project, for whoever has the key', async () => {
  const groups = [{ id: 'g1', name: 'Office', projects: [] }]
  const { key, request } = await withKey({ settings: { projectGroups: groups } })
  const preflight = await request('/api/trmnl/options', { method: 'OPTIONS' })
  assert.equal(preflight.headers.get('access-control-allow-origin'), '*')

  // However TRMNL sends the other settings, the key is found.
  for (const body of [
    { settings_custom_fields_values_topdoist_key: key },
    { plugin_setting: { custom_fields_values: { topdoist_key: key } } },
    `settings_custom_fields_values_topdoist_key=${key}`,
  ]) {
    const res = await request('/api/trmnl/options', { method: 'POST', body })
    assert.equal(res.headers.get('access-control-allow-origin'), '*')
    assert.deepEqual(await res.json(), [
      { 'Office (group)': 'group:g1' },
      { 'All projects': 'all' },
      { Inbox: 'project:inbox' },
      { Work: 'project:work' },
      { '– Client': 'project:client' },
      { Personal: 'project:home' },
    ])
  }
  const without = await (await request('/api/trmnl/options', { method: 'POST', body: {} })).json()
  assert.match(Object.keys(without[0])[0], /Enter your TopDoist key/)
})

test('the choice made in TopDoist applies when TRMNL sends none; TRMNL\'s own choice wins', async () => {
  const tasks = [task({ project_id: 'home', labels: ['Up Next'] }), task({ project_id: 'work' })]
  const groups = [{ id: 'g1', name: 'Home', projects: [{ id: 'home', subprojects: true }] }]
  const { key, screen, post } = await withKey({ tasks, settings: { projectGroups: groups } })
  assert.equal((await post('/api/trmnl/key', { action: 'show', show: 'group:g1' })).show, 'group:g1')
  assert.deepEqual([(await screen(key)).source, (await screen(key)).mode], ['Home', 'up_next'])
  assert.deepEqual([(await screen(key, 'project:work')).source, (await screen(key, 'project:work')).mode], ['Work', 'top'])
  // Replacing the key keeps the choice; bad values are refused.
  const { key: next, show } = await post('/api/trmnl/key', { action: 'create' })
  assert.deepEqual([show, (await screen(next)).source], ['group:g1', 'Home'])
  assert.equal((await post('/api/trmnl/key', { action: 'show', show: 'nope' })).error, 'bad-request')
})

test('the Show dropdown finds the key in the address, and says what it got when it finds none', async () => {
  const { key, request } = await withKey()
  const viaUrl = await (await request(`/api/trmnl/options?key=${key}`, { method: 'POST', body: { function: 'show' } })).json()
  assert.deepEqual(viaUrl[0], { 'All projects': 'all' })
  const multipart = new FormData()
  multipart.set('plugin_setting[settings_custom_fields_values_topdoist_key]', key)
  const viaForm = await (await handleForm(request, multipart)).json()
  assert.deepEqual(viaForm[0], { 'All projects': 'all' })

  const blank = await (await request('/api/trmnl/options?key={{topdoist_key}}', { method: 'POST', body: { function: 'show', plugin_setting: { settings_custom_fields_values_show: '' } } })).json()
  const labels = blank.map((o) => Object.keys(o)[0])
  assert.deepEqual(labels.slice(2), [
    '(Address key: not filled in)',
    '(Field: function)',
    '(Field: plugin_setting.settings_custom_fields_values_show)',
  ])
  const masked = await (await request('/api/trmnl/options?key=******', { method: 'POST', body: {} })).json()
  assert.equal(Object.keys(masked[2])[0], '(Address key: hidden as 6 dots)')
  const spaced = await (await request(`/api/trmnl/options?key=%20${key}%20`, { method: 'POST', body: {} })).json()
  assert.deepEqual(spaced[0], { 'All projects': 'all' })
})

// Sends a multipart body the way a browser form would.
async function handleForm(request, form) {
  const encoded = new Response(form)
  return request('/api/trmnl/options', {
    method: 'POST',
    body: await encoded.text(),
    headers: { 'content-type': encoded.headers.get('content-type') },
  })
}
