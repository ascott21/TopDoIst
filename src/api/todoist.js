// Thin client for Todoist's unified API v1 (api.todoist.com/api/v1). The
// browser talks to Todoist directly; `auth` (see session.js) supplies the
// access token, either from signing in with Todoist or a pasted API token.
//
// Note: Todoist's older REST API v2 (rest/v2) was sunset in early 2026 in
// favor of this unified v1 API, which paginates every list endpoint as
// { results: [...], next_cursor: "..." } instead of returning a flat array.

import { readText, writeText } from '../lib/storage.js'

const BASE_URL = 'https://api.todoist.com/api/v1'
const TOKEN_KEY = 'topdoist:token'
// Todoist itself gives up on a request after 15 seconds.
const TIMEOUT_MS = 20_000
// How many items to ask for at a time: the most Todoist allows (it gives 50
// unless asked).
const PAGE_SIZE = 200

export const getStoredToken = () => readText(TOKEN_KEY) ?? ''
export const storeToken = (token) => writeText(TOKEN_KEY, token)
export const clearStoredToken = () => writeText(TOKEN_KEY, null)

// Todoist is getting too many requests from this account. `retryAfterMs` is
// how long it asked us to wait, or null if it didn't say.
export class RateLimitedError extends Error {
  constructor(retryAfterMs) {
    super('Todoist is getting too many requests from your account. Try again in a few minutes.')
    this.name = 'RateLimitedError'
    this.retryAfterMs = retryAfterMs
  }
}

async function rateLimited(res) {
  const body = await res.json().catch(() => null)
  const seconds = Number(body?.error_extra?.retry_after ?? res.headers.get('retry-after'))
  return new RateLimitedError(seconds > 0 ? seconds * 1000 : null)
}

// A signed-in token can stop working early (signing in on another device can
// replace it), so one refusal means get a new one and try once more.
// `auth.fetch` lets the server (and tests) supply their own fetch.
async function request(auth, path, { headers, ...init } = {}) {
  const attempt = (token) =>
    (auth.fetch ?? fetch)(`${BASE_URL}${path}`, {
      ...init,
      headers: { ...headers, Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout?.(TIMEOUT_MS),
    }).catch((err) => {
      throw err?.name === 'TimeoutError' ? new Error('Todoist took too long to answer. Try again.') : err
    })

  const token = await auth.getToken()
  let res = await attempt(token)
  if (res.status === 401 && auth.kind === 'session') res = await attempt(await auth.getToken(token))
  if (res.ok) return res
  if (res.status === 429) throw await rateLimited(res)
  if (auth.kind === 'token' && (res.status === 401 || res.status === 403)) {
    const err = new Error('Todoist rejected that API token. Double-check it under Settings > Integrations > Developer.')
    throw Object.assign(err, { status: res.status })
  }
  // Todoist says what was wrong with the request, which is worth passing on.
  const reason = (await res.json().catch(() => null))?.error
  const detail = typeof reason === 'string' && reason ? `: ${reason}` : ''
  throw Object.assign(new Error(`Todoist API error (${res.status}${detail})`), { status: res.status })
}

async function requestPage(auth, path, cursor, params) {
  const query = new URLSearchParams({ limit: PAGE_SIZE, ...params })
  if (cursor) query.set('cursor', cursor)
  const res = await request(auth, `${path}?${query}`)
  return res.json()
}

// Every list endpoint in the unified API is cursor-paginated. Walk all pages
// and return the combined results. `params` are extra query params sent on
// every page alongside the cursor (e.g. filtering comments to one project).
async function fetchAllPages(auth, path, params) {
  let cursor = null
  const results = []
  do {
    const page = await requestPage(auth, path, cursor, params)
    results.push(...(page.results ?? []))
    cursor = page.next_cursor ?? null
  } while (cursor)
  return results
}

export function fetchActiveTasks(auth) {
  return fetchAllPages(auth, '/tasks')
}

export function fetchProjects(auth) {
  return fetchAllPages(auth, '/projects')
}

export function fetchArchivedProjects(auth) {
  return fetchAllPages(auth, '/projects/archived')
}

// The activity log covers at most a year at a time. It's asked for the way
// Todoist's own library does it: a list goes in as JSON, and 100 at a time.
const MAX_LOG_DAYS = 360
const LOG_PAGE_SIZE = 100
const DAY_MS = 86_400_000

// "2026-09-01T04:00:00Z"
const logTime = (ms) => `${new Date(ms).toISOString().slice(0, 19)}Z`

// The times you checked off a task in one project, from the activity log
// (the list of completed tasks leaves out each repeat of a recurring task).
// `from` and `to` are Dates; `to` isn't included. Works for archived projects.
export async function fetchCompletionEvents(auth, { projectId, userId, from, to }) {
  const events = []
  for (let start = from.getTime(); start < to.getTime(); start += MAX_LOG_DAYS * DAY_MS) {
    const end = Math.min(to.getTime(), start + MAX_LOG_DAYS * DAY_MS)
    const page = await fetchAllPages(auth, '/activities', {
      object_event_types: JSON.stringify(['item:completed']),
      limit: LOG_PAGE_SIZE,
      parent_project_id: projectId,
      ...(userId ? { initiator_id: userId } : {}),
      date_from: logTime(start),
      date_to: logTime(end),
    })
    events.push(...page)
  }
  return events
}

export function fetchSections(auth) {
  return fetchAllPages(auth, '/sections')
}

export function fetchLabels(auth) {
  return fetchAllPages(auth, '/labels')
}

// A task's own object never includes whether it has comments (no count,
// no flag) — the only way to find out is to ask for a project's comments
// and see which tasks they belong to. Comments can also be posted on the
// project itself rather than a task, hence filtering by `task_id` at the
// call site.
export function fetchCommentsForProject(auth, projectId) {
  return fetchAllPages(auth, '/comments', { project_id: projectId })
}

// Marks a task complete (Todoist's term is "close"). A recurring task just
// advances to its next occurrence rather than disappearing — either way,
// the closed instance stops showing up here.
export async function closeTask(auth, taskId) {
  await request(auth, `/tasks/${taskId}/close`, { method: 'POST' })
}

// Changes a task's labels and returns the result. The update endpoint takes
// the whole list, not an add/remove delta, so the current one is read first:
// ours can be out of date, and sending it would undo labels added elsewhere
// since (by an automation, say). `change` takes the labels and returns the
// new ones.
export async function changeTaskLabels(auth, taskId, change) {
  const current = (await (await request(auth, `/tasks/${taskId}`)).json()).labels ?? []
  const labels = change(current)
  if (labels.length === current.length && labels.every((l, i) => l === current[i])) return labels
  await request(auth, `/tasks/${taskId}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ labels }),
  })
  return labels
}

// There's no plain REST-style "/user" endpoint in the unified API — current
// user info comes back from the sync endpoint when you ask for the "user"
// resource. We only need the id, to tell "assigned to me" apart from
// "assigned to a collaborator" in shared projects.
export async function fetchCurrentUser(auth) {
  const res = await request(auth, '/sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ sync_token: '*', resource_types: '["user"]' }),
  })
  return (await res.json()).user ?? null
}

const usersByAuth = new WeakMap()

// The same, asked only once per sign-in, for the app's regular refreshes:
// who you are doesn't change, and Todoist allows far fewer of this kind of
// request (a full sync) than of the others.
export async function fetchCurrentUserOnce(auth) {
  if (!usersByAuth.has(auth)) {
    const user = await fetchCurrentUser(auth)
    if (!user) return null
    usersByAuth.set(auth, user)
  }
  return usersByAuth.get(auth)
}
