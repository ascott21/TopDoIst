import test from 'node:test'
import assert from 'node:assert/strict'
import { changeTaskLabels, fetchActiveTasks, fetchCommentsForProject, fetchCompletionEvents, fetchCurrentUserOnce, fetchProjects, RateLimitedError } from './todoist.js'

function fakeAuth(answer) {
  const requests = []
  const fetch = async (url, init) => {
    const request = { method: init.method ?? 'GET', path: new URL(url).pathname.replace('/api/v1', ''), query: new URL(url).searchParams, body: init.body }
    requests.push(request)
    return answer(request)
  }
  return { auth: { kind: 'token', getToken: async () => 'token', fetch }, requests }
}

test('a label change keeps labels added elsewhere, and writes only when something changes', async () => {
  let labels = ['Up Next', 'Lead3', 'Blocked'] // "Blocked" was added after our last refresh
  const { auth, requests } = fakeAuth(({ method, body }) => {
    if (method === 'POST') labels = JSON.parse(body).labels
    return Response.json({ id: 't1', labels })
  })
  const remove = (list) => list.filter((l) => l !== 'Up Next')
  assert.deepEqual(await changeTaskLabels(auth, 't1', remove), ['Lead3', 'Blocked'])
  assert.deepEqual(labels, ['Lead3', 'Blocked'])
  await changeTaskLabels(auth, 't1', remove)
  assert.deepEqual(requests.map((r) => r.method), ['GET', 'POST', 'GET'])
})

test('lists come in batches of 200, joined in order', async () => {
  const all = Array.from({ length: 450 }, (_, i) => ({ id: `t${i}` }))
  const { auth, requests } = fakeAuth(({ query }) => {
    const [from, limit] = [Number(query.get('cursor') ?? 0), Number(query.get('limit') ?? 50)]
    const next = from + limit
    return Response.json({ results: all.slice(from, next), next_cursor: next < all.length ? String(next) : null })
  })
  assert.deepEqual(await fetchActiveTasks(auth), all)
  assert.deepEqual(requests.map((r) => r.query.get('limit')), ['200', '200', '200'])
  await fetchCommentsForProject(auth, 'p1')
  assert.equal(requests[3].query.get('project_id'), 'p1')
})

test('who you are is asked once per sign-in, and again after a failure', async () => {
  let down = true
  const { auth, requests } = fakeAuth(() => (down ? new Response('', { status: 500 }) : Response.json({ user: { id: 'u1' } })))
  await assert.rejects(fetchCurrentUserOnce(auth))
  down = false
  for (let i = 0; i < 3; i++) assert.equal((await fetchCurrentUserOnce(auth)).id, 'u1')
  assert.equal(requests.length, 2)
})

test('"too many requests" says how long to wait, when Todoist does', async () => {
  const wait = async (body, headers) => {
    const { auth } = fakeAuth(() => Response.json(body, { status: 429, headers }))
    const err = await fetchProjects(auth).catch((e) => e)
    assert.ok(err instanceof RateLimitedError)
    return err.retryAfterMs
  }
  assert.equal(await wait({ error_extra: { retry_after: 40 } }), 40_000)
  assert.equal(await wait({}, { 'Retry-After': '7' }), 7000)
  assert.equal(await wait({}), null)
})

test('checked-off tasks come from the activity log, at most a year per request', async () => {
  const { auth, requests } = fakeAuth(({ query }) => Response.json({ results: [{ id: query.get('date_from') }], next_cursor: null }))
  const range = { from: new Date('2025-11-01T04:00:00Z'), to: new Date('2026-12-01T05:00:00Z') }
  const events = await fetchCompletionEvents(auth, { projectId: 'p1', userId: 'u1', ...range })
  assert.deepEqual(events.map((e) => e.id), requests.map((r) => r.query.get('date_from')))
  assert.equal(requests.length, 2)
  for (const { path, query } of requests) {
    assert.equal(path, '/activities')
    assert.deepEqual(
      ['object_event_types', 'parent_project_id', 'initiator_id', 'limit'].map((name) => query.get(name)),
      ['["item:completed"]', 'p1', 'u1', '100'],
    )
  }
  assert.equal(requests[0].query.get('date_from'), '2025-11-01T04:00:00Z')
  assert.equal(requests[1].query.get('date_from'), requests[0].query.get('date_to'))
  assert.equal(requests[1].query.get('date_to'), '2026-12-01T05:00:00Z')
})

test('a refused request passes on what Todoist said was wrong', async () => {
  const messageFor = async (answer) => (await fetchProjects(fakeAuth(answer).auth).catch((e) => e)).message
  assert.equal(await messageFor(() => Response.json({ error: 'Invalid argument value' }, { status: 400 })), 'Todoist API error (400: Invalid argument value)')
  assert.equal(await messageFor(() => new Response('oops', { status: 502 })), 'Todoist API error (502)')
})
