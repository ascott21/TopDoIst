// Look back: how much of your past open work time went to tasks you checked
// off, and how much is unaccounted for. Same rules as the Forecast for what's
// work time, what's busy and what a task counts for, so the buffer it
// suggests means the same thing there.
//
//   open time      work time − meetings − lunch etc. (short gaps: see below)
//   − tasks        checked off in that week or month
//   = unaccounted

import { taskDurationMinutes } from '../duration.js'
import { computeDayCapacities } from './capacity.js'
import { addDays, atMinutes, dayKey, daysBetween, keyToDate, parseClock } from './days.js'
import { classifyEvent, isFocusTitle } from './ical.js'
import { MAX_BUFFER_PERCENT } from './settings.js'

const MS_PER_MIN = 60_000
// Busy events at least this long are listed, in case one was focus time.
const LONG_EVENT_MINUTES = 120
// The suggested buffer needs at least this much to go on.
const MIN_WORK_DAYS = 10
const MIN_WEEKS_FOR_SPREAD = 4
// What-if for tasks with no duration, shown next to the results.
const DEFAULT_STEP_MINUTES = 15
// A subtask checked off along with its parent can be logged just after it.
const SAME_TIME_MS = 10 * MS_PER_MIN
// All-day "Work from home" events say where you are, not that you're out.
const PLACE_TITLE = /^work(ing)? from\b/i

// ---- The range -------------------------------------------------------------

// Whole months, ending with the last full one.
export function presetRange(months, today) {
  const y = today.getFullYear()
  const m = today.getMonth()
  return { from: dayKey(new Date(y, m - months, 1)), to: dayKey(new Date(y, m, 0)) }
}

// The part of a range there's something to say about: up to yesterday, and
// from when the calendar starts. Null when nothing's left.
export function usableRange({ from, to }, { today, calendarStart }) {
  const yesterday = dayKey(addDays(today, -1))
  const out = { from: calendarStart && calendarStart > from ? calendarStart : from, to: to < yesterday ? to : yesterday }
  return out.from <= out.to ? out : null
}

// The day of the earliest event in the calendar, or null.
export function calendarStartKey(calendar) {
  let first = null
  for (const { start } of calendar.events) {
    const key = dayKey(new Date(start.y, start.m - 1, start.d))
    if (first === null || key < first) first = key
  }
  return first
}

export const mondayOf = (key) => {
  const date = keyToDate(key)
  return dayKey(addDays(date, -((date.getDay() + 6) % 7)))
}

// ---- Tasks checked off -----------------------------------------------------

// Turns the activity log into what was done: { id, taskId, parentId,
// projectId, time, day, minutes }. `minutes` is null when the task had no
// duration. `activeTasksById` fills in for recurring tasks logged before
// Todoist kept durations there, or before the task had one.
export function readCompletions(events, activeTasksById = {}) {
  const kept = new Map()
  for (const e of [...events].sort((a, b) => Date.parse(a.event_date) - Date.parse(b.event_date))) {
    const extra = e.extra_data ?? {}
    const time = Date.parse(e.event_date)
    const taskId = String(e.object_id)
    if (!Number.isFinite(time)) continue
    const day = dayKey(new Date(time))
    // Checked off, undone and checked off again is one completion: the last.
    // A recurring task counts once a day, so catching up on several repeats
    // at once isn't several times the work.
    const key = extra.is_recurring ? `${taskId}|${day}` : taskId
    kept.delete(key)
    kept.set(key, {
      id: key,
      taskId,
      parentId: e.parent_item_id ?? extra.parent_id ?? null,
      projectId: e.parent_project_id ?? null,
      time,
      day,
      minutes: loggedMinutes(extra) ?? taskDurationMinutes(activeTasksById[taskId]),
    })
  }
  return [...kept.values()]
}

function loggedMinutes({ duration, duration_unit: unit }) {
  if (duration == null) return null
  return taskDurationMinutes({ duration: typeof duration === 'object' ? duration : { amount: duration, unit } })
}

// What each completion counts for, in minutes. As on the Forecast, a parent
// only adds what it has beyond its subtasks.
function countedMinutes(completions, defaultMinutes) {
  const byTask = groupBy(completions, (c) => c.taskId)
  const children = new Map()
  for (const c of completions) {
    const parents = byTask.get(c.parentId)
    if (!parents) continue
    // Subtasks of a recurring parent belong to the repeat they came before.
    const parent = parents.length === 1 ? parents[0] : parents.find((p) => p.time >= c.time - SAME_TIME_MS)
    if (!parent || parent === c) continue
    if (!children.has(parent)) children.set(parent, [])
    children.get(parent).push(c)
  }

  const own = new Map()
  const totalOf = (c, above = []) => {
    if (above.includes(c)) return 0
    const inside = (children.get(c) ?? []).reduce((s, child) => s + totalOf(child, [...above, c]), 0)
    const minutes = c.minutes ?? defaultMinutes
    own.set(c, Math.max(0, minutes - inside))
    return Math.max(minutes, inside)
  }
  for (const c of completions) if (!own.has(c)) totalOf(c)
  return own
}

function groupBy(list, keyOf) {
  const out = new Map()
  for (const item of list) {
    const key = keyOf(item)
    if (!out.has(key)) out.set(key, [])
    out.get(key).push(item)
  }
  return out
}

// ---- The report ------------------------------------------------------------

// `range` has already been through usableRange. `occurrences` are the
// calendar's events over it. `overrides` are corrections made by hand:
// { [occurrence id]: true (was open time) | false (wasn't) }.
export function buildLookBack({ range, occurrences, completions, settings, defaultMinutes, overrides = {} }) {
  const { by, gaps } = settings.lookBack
  const firstDay = keyToDate(range.from)
  const dayCount = daysBetween(range.from, range.to) + 1

  const classify = (occ) => {
    if (overrides[occ.id] === true) return { busy: false, reason: 'task time' }
    const result = classifyEvent(occ, overrides[occ.id] === false ? { focusPhrases: [] } : settings)
    return result.busy && isPlace(occ) ? { busy: false, reason: 'place' } : result
  }
  const capacities = computeDayCapacities({ firstDay, dayCount, now: firstDay, occurrences, settings, classify })
  const days = capacities.map((day) => {
    const window = workWindow(day, settings)
    const isOff = !window || day.events.some((e) => e.busy && covers(e, window))
    const counts = window && !isOff
    return {
      key: day.key,
      week: mondayOf(day.key),
      isWorkDay: Boolean(counts),
      isDayOff: Boolean(window) && isOff,
      gapMinutes: counts ? day.gapMinutes : 0,
      // Without short gaps: exactly the Forecast's task time.
      taskTime: counts ? day.capacityHours * 60 : 0,
    }
  })

  // Tasks checked off in a week you had off have no open time to fill, so
  // they'd only make the other weeks look busier.
  const workedWeeks = new Set(days.filter((d) => d.isWorkDay).map((d) => d.week))
  const inRange = completions.filter((c) => c.day >= range.from && c.day <= range.to)
  const counted = inRange.filter((c) => workedWeeks.has(mondayOf(c.day)))
  const minutesOf = countedMinutes(counted, defaultMinutes)

  const summarize = (keyOf) => {
    const groups = new Map()
    const group = (key) => {
      if (!groups.has(key)) groups.set(key, { key, workDays: 0, daysOff: 0, gaps: 0, taskTime: 0, timed: 0, assumed: 0 })
      return groups.get(key)
    }
    for (const d of days) {
      const g = group(keyOf(d.key))
      if (d.isWorkDay) g.workDays++
      if (d.isDayOff) g.daysOff++
      g.gaps += d.gapMinutes
      g.taskTime += d.taskTime
    }
    for (const c of counted) group(keyOf(c.day))[c.minutes === null ? 'assumed' : 'timed'] += minutesOf.get(c)
    return [...groups.values()].map((g) => {
      const open = g.taskTime + (gaps === 'open' ? g.gaps : 0)
      const tasks = g.timed + g.assumed
      return { ...g, open, tasks, unaccounted: open - tasks }
    })
  }

  const rows = summarize(by === 'month' ? (key) => key.slice(0, 7) : mondayOf)
    // Weekends at the edge of a range aren't worth a row.
    .filter((r) => r.workDays > 0 || r.daysOff > 0)
  const [totals] = summarize(() => 'all')

  const whatIfMinutes = defaultMinutes + DEFAULT_STEP_MINUTES
  const whatIfTasks = sum([...countedMinutes(counted, whatIfMinutes).values()])
  return {
    range,
    rows,
    totals,
    untimed: counted.filter((c) => c.minutes === null).length,
    completedOnWeeksOff: inRange.length - counted.length,
    whatIf: { minutes: whatIfMinutes, filled: share(whatIfTasks, totals.open) },
    filled: share(totals.tasks, totals.open),
    buffer: suggestBuffer(totals, summarize(mondayOf), whatIfTasks),
    events: listEvents({ days: capacities, occurrences, settings, overrides }),
  }
}

// Room for unplanned work, as a % of planned tasks: what the Forecast's
// buffer is. Short gaps are always left out, since the Forecast never plans
// tasks into them.
function suggestBuffer(totals, weeks, whatIfTasks) {
  if (totals.workDays < MIN_WORK_DAYS || totals.tasks <= 0) return null
  const rate = (taskTime, tasks) => clampPercent(((taskTime - tasks) / tasks) * 100)
  const rates = weeks
    .filter((w) => w.workDays >= 3 && w.tasks > 0)
    .map((w) => rate(w.taskTime, w.tasks))
    .sort((a, b) => a - b)
  const at = (fraction) => rates[Math.round((rates.length - 1) * fraction)]
  return {
    percent: rate(totals.taskTime, totals.tasks),
    whatIfPercent: rate(totals.taskTime, whatIfTasks),
    unaccounted: totals.taskTime - totals.tasks,
    spread: rates.length >= MIN_WEEKS_FOR_SPREAD ? { low: at(0.25), high: at(0.75) } : null,
  }
}

// To the nearest 5%: it isn't more exact than that.
const clampPercent = (percent) => Math.min(MAX_BUFFER_PERCENT, Math.max(0, Math.round(percent / 5) * 5))
const share = (part, whole) => (whole > 0 ? Math.round((part / whole) * 100) : null)
const sum = (list) => list.reduce((s, n) => s + n, 0)
const isPlace = (occ) => occ.allDay && PLACE_TITLE.test(occ.summary)
const covers = (e, [start, end]) => e.start <= start && e.end >= end

function workWindow(day, settings) {
  if (!day.isWorkday) return null
  const { start, end } = settings.workHours[day.date.getDay()]
  return [atMinutes(day.date, parseClock(start)).getTime(), atMinutes(day.date, parseClock(end)).getTime()]
}

// The events worth checking by hand:
//   focus    matched a focus phrase (`on`: counted as open time)
//   long     other long busy events (`on`: counted as open time after all)
//   daysOff  took up whole work days (`on`: those days are left out)
// `minutes` only counts work hours.
function listEvents({ days, occurrences, settings, overrides }) {
  const windows = days.map((d) => workWindow(d, settings)).filter(Boolean)
  const lists = { focus: [], long: [], daysOff: [] }
  for (const occ of occurrences) {
    if (isPlace(occ) || !classifyEvent(occ, { focusPhrases: [] }).busy) continue
    let minutes = 0
    let wholeDays = 0
    for (const window of windows) {
      const overlap = Math.min(occ.end, window[1]) - Math.max(occ.start, window[0])
      if (overlap > 0) minutes += overlap / MS_PER_MIN
      if (covers(occ, window)) wholeDays++
    }
    if (minutes === 0) continue
    const event = { id: occ.id, title: occ.summary, start: occ.start, minutes, wholeDays }
    if (isFocusTitle(occ.summary, settings.focusPhrases)) lists.focus.push({ ...event, on: overrides[occ.id] !== false })
    else if (wholeDays > 0) lists.daysOff.push({ ...event, on: overrides[occ.id] !== true })
    else if (minutes >= LONG_EVENT_MINUTES) lists.long.push({ ...event, on: overrides[occ.id] === true })
  }
  for (const list of Object.values(lists)) list.sort((a, b) => b.start - a.start)
  // Longest first: a long one is likelier to be focus time than a weekly meeting.
  lists.long.sort((a, b) => b.minutes - a.minutes)
  return lists
}
