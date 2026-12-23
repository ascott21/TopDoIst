import test from 'node:test'
import assert from 'node:assert/strict'
import { changeTaskLabels, fetchActiveTasks, fetchCommentsForProject, fetchCurrentUserOnce, fetchProjects, RateLimitedError } from './todoist.js'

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
