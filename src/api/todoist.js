// Thin client for Todoist's unified API v1 (api.todoist.com/api/v1). The
// browser talks to Todoist directly; `auth` (see session.js) supplies the
// access token, either from signing in with Todoist or a pasted API token.
//
// Note: Todoist's older REST API v2 (rest/v2) was sunset in early 2026 in
// favor of this unified v1 API, which paginates every list endpoint as
// { results: [...], next_cursor: "..." } instead of returning a flat array.

const BASE_URL = 'https://api.todoist.com/api/v1'
const TOKEN_KEY = 'topdoist:token'

export function getStoredToken() {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? ''
  } catch {
    return ''
  }
}

export function storeToken(token) {
  try {
    localStorage.setItem(TOKEN_KEY, token)
  } catch {
    // ignore storage failures (private browsing, etc.)
  }
}

export function clearStoredToken() {
  try {
    localStorage.removeItem(TOKEN_KEY)
  } catch {
    // ignore
  }
}

// A signed-in token can stop working early (signing in on another device can
// replace it), so one refusal means get a new one and try once more.
// `auth.fetch` lets the server (and tests) supply their own fetch.
async function request(auth, path, { headers, ...init } = {}) {
  const attempt = (token) =>
    (auth.fetch ?? fetch)(`${BASE_URL}${path}`, { ...init, headers: { ...headers, Authorization: `Bearer ${token}` } })

  const token = await auth.getToken()
  let res = await attempt(token)
  if (res.status === 401 && auth.kind === 'session') res = await attempt(await auth.getToken(token))
  if (res.ok) return res
  if (auth.kind === 'token' && (res.status === 401 || res.status === 403)) {
    throw new Error('Todoist rejected that API token. Double-check it under Settings > Integrations > Developer.')
  }
  throw new Error(`Todoist API error (${res.status})`)
}

async function requestPage(auth, path, cursor, params) {
  const query = new URLSearchParams(params)
  if (cursor) query.set('cursor', cursor)
  const res = await request(auth, query.size ? `${path}?${query}` : path)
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

// Replaces a task's full label list — the update endpoint takes the whole
// array, not an add/remove delta, so callers must include every label the
// task should keep, not just the one changing.
export async function updateTaskLabels(auth, taskId, labels) {
  await request(auth, `/tasks/${taskId}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ labels }),
  })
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
