// TRMNL support. A TRMNL private plugin (see trmnl/ in this repo) fetches
// GET /api/trmnl?show=… every 15 minutes, with the key from Settings → TRMNL.
// The answer is plain data; the plugin's templates lay it out.
//
// What it shows: the Up Next tasks in the chosen group or project, in your
// Up Next order. If there are none, the top three ranked tasks instead.
import { fetchActiveTasks, fetchCurrentUser, fetchProjects } from '../../src/api/todoist.js'
import { dueCalendarDate, dueTime } from '../../src/lib/dueDate.js'
import { selectedIds } from '../../src/lib/projectSelection.js'
import { orderProjectsLikeTodoist } from '../../src/lib/projectTree.js'
import { normalizeField } from '../../src/lib/syncedSettings.js'
import { SYNC_FIELDS } from '../../src/lib/syncFields.js'
import { buildTaskLists } from '../../src/lib/taskLists.js'
import { findSession, serverTodoistAuth, signedOut } from './auth.js'
import { isOwnPost, json } from './http.js'
import { readSyncedValues } from './settings.js'
import { createTrmnlKey, deleteTrmnlKey, findTrmnlKeyOwner, readTrmnlKey, setTrmnlShow } from './trmnlKeys.js'

// The most any layout shows: the full and half screens take 5, the quarter 3.
const MAX_UP_NEXT = 5
const TOP_COUNT = 3

// POST /api/trmnl/key, from Settings:
//   { action: "status" | "create" | "delete" } or { action: "show", show: "group:…" }
export async function trmnlKey(request, deps) {
  if (!isOwnPost(request)) return json(403, { error: 'forbidden' })
  if (deps.config.problems.length) return json(503, { error: 'not-configured', missing: deps.config.problems })
  const session = await findSession(request, deps)
  if (!session) return signedOut()
  const { store, now } = deps
  const body = await request.json().catch(() => null)
  const action = body?.action

  if (action === 'create') {
    const { secret, record } = await createTrmnlKey(store, session.userId, now())
    return json(200, { ...describeKey(record), key: secret })
  }
  if (action === 'delete') {
    await deleteTrmnlKey(store, session.userId)
    return json(200, { exists: false })
  }
  if (action === 'show') {
    const show = body?.show
    if (typeof show !== 'string' || !/^(|all|group:[\w-]{1,80}|project:[\w-]{1,80})$/.test(show)) {
      return json(400, { error: 'bad-request' })
    }
    const record = await setTrmnlShow(store, session.userId, show)
    return json(200, record ? describeKey(record) : { exists: false })
  }
  if (action !== 'status') return json(400, { error: 'bad-request' })
  const record = await readTrmnlKey(store, session.userId)
  return json(200, record ? describeKey(record) : { exists: false })
}

function describeKey(record) {
  return { exists: true, createdAt: record.createdAt, lastUsedAt: record.lastUsedAt, show: record.show ?? '' }
}

// GET /api/trmnl?show=all|group:<id>|project:<id>
// Problems come back as an `error` message for the screen to show, since a
// failed request would just leave TRMNL showing old tasks with no clue why.
export async function trmnlData(request, deps) {
  if (deps.config.problems.length) return screenError("TopDoist's sign-in isn't set up.")
  const owner = await findTrmnlKeyOwner(deps.store, bearer(request), deps.now())
  if (!owner) return screenError('This TopDoist key is no longer valid. Make a new one in TopDoist under Settings → TRMNL.')
  const { userId } = owner
  const auth = await serverTodoistAuth(deps, userId)
  if (!auth) return screenError('Sign in to TopDoist again to reconnect this screen.')

  let todoist
  try {
    const [user, tasks, projects] = await Promise.all([fetchCurrentUser(auth), fetchActiveTasks(auth), fetchProjects(auth)])
    todoist = { user, tasks, projects }
  } catch (err) {
    if (err.message === 'signed-out') return screenError('Sign in to TopDoist again to reconnect this screen.')
    console.error('TRMNL: Todoist request failed:', err?.message)
    return screenError("Couldn't reach Todoist. Trying again at the next refresh.")
  }

  const settings = settingsFrom(await readSyncedValues(deps.store, userId))
  // TRMNL's "Show" setting, if it's set; otherwise the choice made in
  // TopDoist under Settings → TRMNL.
  const show = new URL(request.url).searchParams.get('show') || owner.record.show || ''
  const { label, visibleProjectIds } = resolveShow(show, settings.projectGroups, todoist.projects)
  const timeZone = validTimeZone(todoist.user?.tz_info?.timezone)

  // Dates are worked out in your time zone, as on your own devices.
  return inTimeZone(timeZone, () => {
    const now = new Date(deps.now())
    const lists = buildTaskLists({
      tasks: todoist.tasks,
      projects: todoist.projects,
      visibleProjectIds,
      settings,
      currentUserId: todoist.user?.id ?? null,
      now,
    })
    const projectsById = Object.fromEntries(todoist.projects.map((p) => [p.id, p]))
    const describe = (task) => describeTask(task, projectsById, now)
    const updated = now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
    const base = { source: label, updated, error: '' }
    if (lists.upNext.length > 0) {
      return json(200, {
        ...base,
        mode: 'up_next',
        heading: 'Up Next',
        count: lists.upNext.length,
        tasks: lists.upNext.slice(0, MAX_UP_NEXT).map(describe),
      })
    }
    const top = lists.ranked.slice(0, TOP_COUNT).map((r) => describe(r.task))
    return json(200, {
      ...base,
      mode: top.length ? 'top' : 'empty',
      heading: top.length ? 'Top tasks' : 'All clear',
      count: top.length,
      tasks: top,
    })
  })
}

// The "Show" dropdown in the plugin's settings on trmnl.com. TRMNL asks for
// it from the browser, sending the other settings (the key among them), so
// it has to allow being called from another site.
export async function trmnlOptions(request, deps) {
  const cors = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-CSRF-Token',
    'Access-Control-Max-Age': '600',
  }
  const answer = (options) => {
    const res = json(200, options.map(([label, value]) => ({ [label]: value })))
    for (const [name, value] of Object.entries(cors)) res.headers.set(name, value)
    return res
  }
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })

  const all = ['All projects', 'all']
  // The key can arrive in the address ({{ topdoist_key }} in the plugin's
  // settings), a header, or the body.
  const body = await readBody(request)
  const fromUrl = new URL(request.url).searchParams.get('key')?.trim() ?? null
  const secret = bearer(request) ?? findKeyIn(fromUrl) ?? findKeyIn(body)
  const owner = deps.config.problems.length ? null : await findTrmnlKeyOwner(deps.store, secret, deps.now())
  const userId = owner?.userId
  const auth = userId ? await serverTodoistAuth(deps, userId) : null
  if (!auth) {
    // Says what TRMNL sent (names only, never values), to make problems
    // easy to diagnose from the dropdown itself.
    const hint = secret ? 'That key is no longer valid' : 'Enter your TopDoist key, save, then reopen to pick a group'
    const sent = [
      ...(fromUrl === null ? [] : [`Address key: ${describeValue(fromUrl)}`]),
      ...fieldNames(body).map((name) => `Field: ${name}`),
    ]
    return answer([[hint, 'all'], all, ...sent.map((line) => [`(${line})`, 'all'])])
  }

  const [projects, values] = await Promise.all([fetchProjects(auth), readSyncedValues(deps.store, userId)])
  const groups = normalizeField('projectGroups', values.projectGroups)
  return answer([
    ...groups.map((g) => [`${g.name.trim() || 'Untitled'} (group)`, `group:${g.id}`]),
    all,
    ...orderProjectsLikeTodoist(projects).map(({ project, depth }) => [
      `${'– '.repeat(depth)}${project.name}`,
      `project:${project.id}`,
    ]),
  ])
}

function settingsFrom(values) {
  return Object.fromEntries(SYNC_FIELDS.map((field) => [field, normalizeField(field, values[field])]))
}

// What `show` points at. A deleted group or project falls back to everything,
// and says so.
function resolveShow(show, groups, projects) {
  if (show.startsWith('group:')) {
    const group = groups.find((g) => g.id === show.slice(6))
    if (group) {
      const ids = group.projects === null ? null : selectedIds(group.projects, projects)
      return { label: group.name.trim() || 'Untitled', visibleProjectIds: ids }
    }
    return { label: 'All projects (group not found)', visibleProjectIds: null }
  }
  if (show.startsWith('project:')) {
    const project = projects.find((p) => p.id === show.slice(8))
    if (project) {
      return { label: project.name, visibleProjectIds: selectedIds([{ id: project.id, subprojects: true }], projects) }
    }
    return { label: 'All projects (project not found)', visibleProjectIds: null }
  }
  return { label: 'All projects', visibleProjectIds: null }
}

function describeTask(task, projectsById, now) {
  const level = 5 - (Number(task.priority) || 1)
  return {
    title: plainText(task.content),
    project: projectsById[task.project_id]?.name ?? '',
    due: dueLabel(task.due, now),
    overdue: isOverdue(task.due, now),
    priority: `P${level}`,
    // Todoist's own default; the screen leaves it out to save space.
    has_priority: level < 4,
  }
}

const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate())
const DAY_MS = 24 * 60 * 60 * 1000

function isOverdue(due, now) {
  const day = dueCalendarDate(due)
  if (!day) return false
  const time = dueTime(due)
  return time ? time < now : day < startOfDay(now)
}

// "Today 3 PM", "Tomorrow", "Fri", "Dec 28", "Overdue · Dec 12".
function dueLabel(due, now) {
  const day = dueCalendarDate(due)
  if (!day) return ''
  const days = Math.round((day - startOfDay(now)) / DAY_MS)
  const time = dueTime(due)
  const clock = time
    ? ` ${time.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).replace(':00', '')}`
    : ''
  const date = day.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  if (days < 0) return `Overdue · ${days === -1 ? 'Yesterday' : date}`
  if (days === 0) return `${isOverdue(due, now) ? 'Overdue · ' : ''}Today${clock}`
  if (days === 1) return `Tomorrow${clock}`
  if (days < 7) return `${day.toLocaleDateString('en-US', { weekday: 'short' })}${clock}`
  return `${date}${clock}`
}

// Todoist titles can hold Markdown: keep link text, drop the formatting.
function plainText(text) {
  return String(text ?? '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|\*|_|~~|`)(.+?)\1/g, '$2')
    .trim()
}

function bearer(request) {
  const match = /^bearer\s+(\S+)$/i.exec(request.headers.get('authorization') ?? '')
  return match ? match[1] : null
}

async function readBody(request) {
  if (request.method !== 'POST') return null
  if ((request.headers.get('content-type') ?? '').includes('multipart/form-data')) {
    const form = await request.formData().catch(() => null)
    return form ? Object.fromEntries([...form].map(([k, v]) => [k, typeof v === 'string' ? v : ''])) : null
  }
  const text = await request.text().catch(() => '')
  try {
    return JSON.parse(text)
  } catch {
    return Object.fromEntries(new URLSearchParams(text))
  }
}

// TRMNL's exact payload isn't documented, so look for the key wherever it
// could be.
function findKeyIn(value, depth = 0) {
  if (typeof value === 'string') return value.trim().startsWith('tdk_') ? value.trim() : null
  if (!value || typeof value !== 'object' || depth > 4) return null
  for (const item of Object.values(value)) {
    const found = findKeyIn(item, depth + 1)
    if (found) return found
  }
  return null
}

// What a value looks like, without giving it away: its length and the first
// few characters if it isn't a key.
function describeValue(value) {
  if (value.startsWith('{{')) return 'not filled in'
  if (value === '') return 'empty'
  if (value.startsWith('tdk_')) return `a key, ${value.length} characters`
  if (/^[*•]+$/.test(value)) return `hidden as ${value.length} dots`
  return `${value.length} characters, starting "${value.slice(0, 4)}"`
}

// The names of the fields in a request body, nested ones as a.b.
function fieldNames(value, prefix = '', depth = 0) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || depth > 2) return []
  return Object.entries(value).flatMap(([name, item]) => {
    const path = `${prefix}${name}`
    const nested = fieldNames(item, `${path}.`, depth + 1)
    return nested.length ? nested : [path]
  })
}

function validTimeZone(zone) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone })
    return zone
  } catch {
    return 'UTC'
  }
}

// The ranking code works in the computer's local time, so for the server
// that's set to yours for the duration.
function inTimeZone(zone, work) {
  const previous = process.env.TZ
  process.env.TZ = zone
  try {
    return work()
  } finally {
    if (previous === undefined) delete process.env.TZ
    else process.env.TZ = previous
  }
}

function screenError(message) {
  return json(200, { mode: 'error', heading: 'TopDoist', source: '', count: 0, tasks: [], updated: '', error: message })
}
