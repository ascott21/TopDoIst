// Finding a task in the forecast — "when does it think I'll work on X?" —
// and describing a day's piece of a task that's split over several days.

import { openSubtasks } from './subtasks.js'

const EPS = 0.004

// Tasks whose title or project name holds every word of the query (in any
// order), titles that start with the query first.
export function searchTasks(tasks, query, projectsById = {}, limit = 6) {
  const words = String(query ?? '')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
  if (!words.length) return []
  const q = words.join(' ')
  const hits = []
  for (const task of tasks) {
    const title = task.content.toLowerCase()
    const text = `${title} ${(projectsById[task.project_id]?.name ?? '').toLowerCase()}`
    if (!words.every((w) => text.includes(w))) continue
    hits.push({ task, rank: title.startsWith(q) ? 0 : title.includes(q) ? 1 : 2 })
  }
  hits.sort((a, b) => a.rank - b.rank)
  return hits.slice(0, limit).map((h) => h.task)
}

// Where the forecast has a task, or why it doesn't:
//   planned      — sessions: [{ key, hours, items }] inside the horizon, by
//                  day; laterHours: what's planned after the horizon (one-off
//                  tasks only — later repeats aren't left-over work)
//   held         — on hold, and on-hold tasks aren't counted
//   undated      — no due date
//   viaSubtasks  — its subtasks cover all of its time
//   notAssigned  — in a forecast project, but left out by the assignment filter
//   notInProjects
//   none         — in scope with a due date, but nothing to plan in the window
export function lookupTask(task, forecast) {
  const id = task.id
  const items = forecast.items.filter((it) => it.task.id === id)
  if (items.length) {
    const byKey = new Map()
    let laterHours = 0
    for (const it of items) {
      for (const s of it.sessions ?? []) {
        if (s.key <= forecast.horizonEndKey) {
          const entry = byKey.get(s.key) ?? { key: s.key, hours: 0, items: [] }
          entry.hours += s.hours
          entry.items.push(it)
          byKey.set(s.key, entry)
        } else if (it.occurrence === 0 || !items[0].due.is_recurring) {
          laterHours += s.hours
        }
      }
    }
    const sessions = [...byKey.values()].filter((s) => s.hours > EPS).sort((a, b) => (a.key < b.key ? -1 : 1))
    // Past the horizon, a repeat's later occurrences don't count as left
    // over — unless there's nothing inside it at all.
    if (items[0].due.is_recurring && sessions.length) laterHours = 0
    return { status: 'planned', items, first: items[0], sessions, laterHours: laterHours > EPS ? laterHours : 0 }
  }
  const has = (list) => list.some((t) => t.id === id)
  if (has(forecast.notes.held)) return { status: 'held' }
  if (has(forecast.notes.undated)) return { status: 'undated' }
  if (has(forecast.notes.viaSubtasks ?? [])) return { status: 'viaSubtasks' }
  if (!forecast.scopeTaskIds.has(id)) {
    return { status: forecast.projectIds.has(task.project_id) ? 'notAssigned' : 'notInProjects' }
  }
  return { status: 'none' }
}

// A task together with its open subtasks, at every level:
//   own      — the task's own lookup (planned only when it has time beyond
//              its subtasks)
//   subtasks — [{ task, depth, result }]; empty when the task's project
//              isn't in the forecast, as theirs isn't either
export function lookupFamily(task, forecast, tasks) {
  const own = lookupTask(task, forecast)
  if (own.status === 'notInProjects') return { own, subtasks: [] }
  return {
    own,
    subtasks: openSubtasks(task.id, tasks).map((s) => ({ ...s, result: lookupTask(s.task, forecast) })),
  }
}

// dayKey -> hours planned that day for the task and its subtasks, inside
// the horizon, in day order.
export function hitDays(family) {
  const out = new Map()
  if (!family) return out
  for (const r of [family.own, ...family.subtasks.map((s) => s.result)]) {
    if (r.status !== 'planned') continue
    for (const s of r.sessions) out.set(s.key, (out.get(s.key) ?? 0) + s.hours)
  }
  return new Map([...out].sort(([a], [b]) => (a < b ? -1 : 1)))
}

// Which of its item's sessions a day's piece is: { index, count, next }.
// A task done in one sitting has count 1.
export function sessionPart(item, index) {
  const sessions = item.sessions ?? []
  const count = Math.max(1, sessions.length)
  const i = index >= 0 ? index : 0
  return { index: i, count, next: i + 1 < sessions.length ? sessions[i + 1] : null }
}

// The marker's segments: one per session, as wide as its share of the
// task's hours, in a bar of fixed width. kind: 'prev' (an earlier session),
// 'cur' (this one) or 'next' (still to come).
export function sessionBar(sessions, index, width = 44, gap = 2) {
  if (!sessions?.length) return [{ width, kind: 'cur' }]
  const total = sessions.reduce((s, x) => s + x.hours, 0)
  const room = Math.max(sessions.length * 2, width - gap * (sessions.length - 1))
  return sessions.map((x, j) => ({
    width: Math.max(2, Math.round(((total > 0 ? x.hours / total : 1 / sessions.length) * room) * 10) / 10),
    kind: j < index ? 'prev' : j === index ? 'cur' : 'next',
  }))
}

// From the plan last shown on the Forecast (saved between visits): the
// first and last day still ahead that a task is planned on, or null. Lets
// the Tasks view say when without working out the forecast itself.
export function plannedSpan(plan, taskId, todayKey) {
  if (!plan?.tasks) return null
  let first = null
  let last = null
  const prefix = `${taskId}@`
  for (const [itemId, entries] of Object.entries(plan.tasks)) {
    if (!itemId.startsWith(prefix)) continue
    for (const [key, hours] of entries) {
      if (key < todayKey || !(hours > EPS)) continue
      if (first === null || key < first) first = key
      if (last === null || key > last) last = key
    }
  }
  return first ? { first, last } : null
}
