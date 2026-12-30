// The workload forecast: turns tasks + calendar into a per-day picture of
// how booked each day is.
//
// 1. Capacity — each day's task hours: work hours − meetings − short gaps −
//    reserved time (capacity.js).
// 2. Work items — every task in scope becomes one item (recurring tasks
//    one per projected occurrence) with its own length (duration or the
//    default) and a window: from its start (lead-time label, else today for
//    one-off tasks, else the day after the previous occurrence) to its due
//    date. Subtasks without a date use their parent's, and a parent only
//    adds the time its subtasks don't cover (subtasks.js). A window with no
//    task time at all (a holiday where the lead time opens) starts early
//    instead, on the last work day before it
//    (`startsEarly`). All planning below uses `hours`, which is that length plus its
//    share of the buffer for unplanned work, so every day a task is planned
//    on keeps room for the buffer too. What's reported splits the two:
//    tasks at their own length (`taskHours`), buffer per day.
// 3. Overdue items are placed first, as soon as possible: today's free time,
//    then tomorrow's, until they're done. Once today's work day is over,
//    whatever still had to be done today joins them (after the overdue
//    ones), so it moves to the next work day instead of overbooking a day
//    with no time left.
// 4. Dependencies ("Blocked by:" links) — a blocked task can't start before
//    its blocker's planned finish. A chain is balanced as a whole: the
//    chain's combined window is split between its tasks in proportion to
//    their hours, so earlier links aren't squeezed against later ones.
// 5. Everything else is leveled: each item goes on the least booked days of
//    its window, in blocks of at least the minimum block setting
//    (blocks.js), the earliest day winning when several are about even.
//    "Least booked" follows the Balance by setting: as a % of the day's
//    task time ('percent', every day about equally full), or by the most
//    free hours left ('free', every day about equally free). Then one item
//    at a time is re-placed against everyone else's load until nothing
//    improves. Every move lowers Σ load²/capacity ('percent') or
//    Σ (capacity − load)² ('free'), so peaks are pushed down wherever a task
//    has room to move. Items stay on the days they were last shown on
//    (`previousPlan`) unless moving clearly helps. With the minimum at 0,
//    hours are spread like liquid instead ("water-filling"): perfectly
//    even, but in slivers.
// 6. Crunches — date ranges where the work that must start *and* finish
//    inside the range exceeds the capacity in it. No plan can fix those;
//    they're reported with how many hours short they are.

import { dueInstant } from '../dueDate.js'
import { leadInfo } from '../leadTime.js'
import { taskDurationMinutes } from '../duration.js'
import { passesAssignmentFilter } from '../assignment.js'
import { addDays, daysBetween, dayKey, keyToDate, startOfDay } from './days.js'
import { computeDayCapacities, taskHoursBetween } from './capacity.js'
import { placeAsap, placeBlocks, worthMoving } from './blocks.js'
import { nextOccurrences, parseRecurrence } from './recurrence.js'
import { resolveForecastProjectIds } from './settings.js'
import { minutesBeyondSubtasks, subtaskInheritance } from './subtasks.js'

const MAX_COMPUTE_DAYS = 183
const EPS = 1e-6

// ---- Dependencies ----------------------------------------------------------

// Task ids from "Blocked by: [title](https://app.todoist.com/app/task/<slug>-<id>)"
// lines (also plain URLs, showTask?id=…, and todoist://task?id=…).
export function blockerIdsFromDescription(description) {
  const ids = []
  for (const line of String(description ?? '').split('\n')) {
    const m = /^\s*blocked by\s*:\s*(.+)$/i.exec(line)
    if (!m) continue
    const path = /\/task\/([A-Za-z0-9-]+)/.exec(m[1])
    const query = /[?&]id=([A-Za-z0-9]+)/.exec(m[1])
    if (path) ids.push(path[1].split('-').pop())
    else if (query) ids.push(query[1])
  }
  return ids
}

// ---- Leveling helpers ------------------------------------------------------

// Pours `hours` into `days` so that (load + new) / capacity is as level as
// possible ('percent'), or capacity − (load + new), the free time left
// ('free'). Days with no capacity are skipped. `bounds` (dayIdx -> max
// hours) limits what this task may take on a partial day — its due day
// when it's due mid-day, say. Returns [[dayIdx, hours]].
function waterFill(dayIdxs, caps, loads, hours, bounds, balanceBy = 'percent') {
  const ds = dayIdxs.filter((i) => caps[i] > EPS)
  if (!ds.length || hours <= EPS) return []
  // The water level: a share of capacity ('percent'), or hours booked past
  // capacity, i.e. minus the free time left ('free').
  const free = balanceBy === 'free'
  const fillTo = free ? (level, i) => level + caps[i] : (level, i) => level * caps[i]
  const bounded = bounds && ds.some((i) => bounds.has(i))
  if (!bounded) return levelFill(ds, caps, loads, hours, balanceBy)

  const room = (i) => (bounds.has(i) ? bounds.get(i) : Infinity)
  const take = (level, i) => Math.min(Math.max(0, fillTo(level, i) - loads[i]), room(i))
  const total = ds.reduce((s, i) => s + room(i), 0)
  if (total < hours - EPS) {
    // Doesn't fit within the partial days' limits: fill those, and level
    // the rest over the unlimited days (or, if there are none, pile it on
    // the last day, where it shows as overload).
    const out = ds.filter((i) => bounds.has(i) && room(i) > EPS).map((i) => [i, room(i)])
    const rest = hours - out.reduce((s, [, h]) => s + h, 0)
    const open = ds.filter((i) => !bounds.has(i))
    if (open.length) return [...out, ...levelFill(open, caps, loads, rest, balanceBy)]
    return [...out, [ds[ds.length - 1], rest]]
  }
  // Find the fill level by bisection (total taken rises with the level).
  // At `lo` nothing is taken yet: 0% full, or as little free time as the
  // least free day has.
  let lo = free ? Math.min(...ds.map((i) => loads[i] - caps[i])) : 0
  let hi = lo + 1
  while (ds.reduce((s, i) => s + take(hi, i), 0) < hours && hi - lo < 1e9) hi = lo + 2 * (hi - lo)
  for (let n = 0; n < 60; n++) {
    const mid = (lo + hi) / 2
    if (ds.reduce((s, i) => s + take(mid, i), 0) < hours) lo = mid
    else hi = mid
  }
  const out = ds.map((i) => [i, take(hi, i)]).filter(([, h]) => h > EPS)
  const sum = out.reduce((s, [, h]) => s + h, 0)
  return sum > EPS ? out.map(([i, h]) => [i, (h * hours) / sum]) : out
}

function levelFill(ds, caps, loads, hours, balanceBy = 'percent') {
  // Each day's current level and how much one unit of level holds there:
  // load / capacity and capacity ('percent'), or load − capacity and 1 hour
  // ('free').
  const free = balanceBy === 'free'
  const sorted = ds
    .map((i) => (free ? { i, r: loads[i] - caps[i], c: 1 } : { i, r: loads[i] / caps[i], c: caps[i] }))
    .sort((a, b) => a.r - b.r)
  let sumC = 0
  let sumRC = 0
  let level = 0
  let k = 0
  for (; k < sorted.length; k++) {
    sumC += sorted[k].c
    sumRC += sorted[k].r * sorted[k].c
    level = (hours + sumRC) / sumC
    if (k === sorted.length - 1 || level <= sorted[k + 1].r) break
  }
  const out = []
  for (let j = 0; j <= k; j++) {
    const x = (level - sorted[j].r) * sorted[j].c
    if (x > EPS) out.push([sorted[j].i, x])
  }
  return out
}

function range(a, b) {
  const out = []
  for (let i = a; i <= b; i++) out.push(i)
  return out
}

// Topological order that, among the tasks free to go next, picks by `compare`.
function priorityTopo(items, compare) {
  const indeg = new Map(items.map((it) => [it, it.preds.length]))
  const ready = items.filter((it) => it.preds.length === 0)
  const out = []
  while (ready.length) {
    let best = 0
    for (let i = 1; i < ready.length; i++) if (compare(ready[i], ready[best]) < 0) best = i
    const it = ready.splice(best, 1)[0]
    out.push(it)
    for (const s of it.succs) {
      indeg.set(s, indeg.get(s) - 1)
      if (indeg.get(s) === 0) ready.push(s)
    }
  }
  return out
}

function topoOrder(items) {
  const indeg = new Map(items.map((it) => [it, it.preds.length]))
  const ready = items.filter((it) => it.preds.length === 0)
  const order = []
  while (ready.length) {
    const it = ready.shift()
    order.push(it)
    for (const s of it.succs) {
      indeg.set(s, indeg.get(s) - 1)
      if (indeg.get(s) === 0) ready.push(s)
    }
  }
  if (order.length < items.length) {
    // A dependency loop (A blocks B blocks A): drop the links among the
    // tasks caught up in it rather than refusing to forecast.
    const inOrder = new Set(order)
    const stuck = new Set(items.filter((it) => !inOrder.has(it)))
    for (const it of stuck) {
      for (const p of it.preds) {
        if (!stuck.has(p)) continue
        p.succs = p.succs.filter((x) => x !== it)
        it.dependencyLoop = true
      }
      it.preds = it.preds.filter((p) => !stuck.has(p))
    }
    return topoOrder(items)
  }
  return order
}

// ---- Main ------------------------------------------------------------------

export function buildForecast({
  tasks,
  projects,
  occurrences,
  settings,
  leadTimes,
  holdLabels,
  assignmentMode,
  currentUserId,
  now,
  previousPlan = null,
}) {
  const today = startOfDay(now)
  const horizonDays = settings.horizonWeeks * 7
  const balanceBy = settings.balanceBy === 'free' ? 'free' : 'percent'
  const projectIds = resolveForecastProjectIds(settings, projects)
  const projectsById = Object.fromEntries(projects.map((p) => [p.id, p]))
  const tasksById = Object.fromEntries(tasks.map((t) => [t.id, t]))
  // Planned hours per hour of task work: 1.25 with a 25% buffer.
  const withBuffer = 1 + settings.bufferPercent / 100
  // The minimum block is about the task itself, so it's scaled to match.
  const minBlock = (settings.minBlockMinutes / 60) * withBuffer
  const idxOf = (key) => daysBetween(today, key)

  // viaSubtasks: parents whose own estimate is all covered by their subtasks.
  const notes = { undated: [], held: [], heldCounted: 0, unexpanded: [], defaultCount: 0, clipped: 0, outOfScopeBlockers: 0, viaSubtasks: [] }

  const inScope = tasks.filter(
    (t) =>
      projectIds.has(t.project_id) &&
      passesAssignmentFilter(t, { mode: assignmentMode, project: projectsById[t.project_id], currentUserId }),
  )
  const childrenByParent = new Map()
  for (const t of inScope) {
    if (!t.parent_id) continue
    if (!childrenByParent.has(t.parent_id)) childrenByParent.set(t.parent_id, [])
    childrenByParent.get(t.parent_id).push(t)
  }

  const minutesFor = (t) => {
    const own = taskDurationMinutes(t)
    return own !== null ? { minutes: own, usedDefault: false } : { minutes: settings.defaultDurationMinutes, usedDefault: true }
  }

  // Each task's due date, labels and blockers, a subtask without a date
  // taking its parent's.
  const effective = subtaskInheritance({
    tasksById,
    isLead: (l) => Object.hasOwn(leadTimes, l.toLowerCase()),
    isHold: (l) => holdLabels.includes(l.toLowerCase()),
    blockerIds: (t) => blockerIdsFromDescription(t.description),
  })
  const family = {
    childrenOf: (t) => childrenByParent.get(t.id) ?? [],
    minutesOf: (t) => minutesFor(t).minutes,
    isRecurring: (t) => Boolean(effective(t).due?.is_recurring),
  }

  // Prepare: which tasks count, and how long each takes.
  const prepared = []
  for (const task of inScope) {
    const eff = effective(task)
    const lead = leadInfo({ ...task, due: eff.due, labels: eff.labels }, leadTimes, now, holdLabels)
    const held = Boolean(lead.heldBy)
    // On-hold tasks are left out unless the setting counts them (then they're
    // back-loaded into their last few work days, below).
    if ((held && !settings.includeHeld) || (held && !eff.due?.date)) {
      notes.held.push(task)
      continue
    }
    if (!eff.due?.date) {
      notes.undated.push(task)
      continue
    }
    // A parent with open subtasks only adds whatever its length has beyond
    // theirs (they're counted on their own). Later repeats can differ from
    // the current one: a one-off subtask isn't part of them.
    const hasChildren = family.childrenOf(task).length > 0
    const minutes = minutesBeyondSubtasks(task, family)
    const laterMinutes = eff.due.is_recurring ? minutesBeyondSubtasks(task, { ...family, later: true }) : 0
    if (!(minutes > 0) && hasChildren) notes.viaSubtasks.push(task)
    if (!(minutes > 0) && !(laterMinutes > 0)) continue
    prepared.push({
      task,
      eff,
      hours: (minutes * withBuffer) / 60,
      laterHours: (laterMinutes * withBuffer) / 60,
      usedDefault: !hasChildren && minutesFor(task).usedDefault,
      held,
    })
  }

  // How far to compute: the horizon, stretched to cover the deadlines of
  // one-off tasks whose windows start inside it (their time is spread over
  // their whole window, so the days after the horizon matter), capped.
  let computeDays = horizonDays
  for (const { eff } of prepared) {
    if (eff.due.is_recurring) continue
    computeDays = Math.max(computeDays, idxOf(eff.due.date.slice(0, 10)) + 1)
  }
  computeDays = Math.min(MAX_COMPUTE_DAYS, Math.max(horizonDays, computeDays))
  const lastIdx = computeDays - 1
  const computeEndKey = dayKey(addDays(today, lastIdx))
  const maxLeadDays = Math.max(
    0,
    ...Object.values(leadTimes).map((l) => (l.unit === 'hours' ? Math.ceil(l.amount / 24) : l.amount)),
  )
  const expandEndKey = dayKey(addDays(today, lastIdx + maxLeadDays))

  // Capacity.
  const capacityDays = computeDayCapacities({ firstDay: today, dayCount: computeDays, now, occurrences, settings })
  const caps = capacityDays.map((d) => d.capacityHours)
  const workDayOver = capacityDays[0].isPast

  // Build work items.
  const items = []
  const firstItemByTaskId = new Map()
  for (const { task, eff, hours, laterHours, usedDefault, held } of prepared) {
    const firstKey = eff.due.date.slice(0, 10)
    const timePart = eff.due.date.length > 10 ? eff.due.date.slice(10) : ''
    let keys = [firstKey]
    if (eff.due.is_recurring) {
      const rule = parseRecurrence(eff.due.string, today)
      if (rule) keys = keys.concat(nextOccurrences(rule, firstKey, expandEndKey))
      else {
        const source = eff.dueFrom ?? task // whose repeat pattern it is
        if (!notes.unexpanded.includes(source)) notes.unexpanded.push(source)
      }
    }

    let prevKey = null
    keys.forEach((key, n) => {
      const due = { ...eff.due, date: key + timePart }
      const lead = leadInfo({ ...task, labels: eff.labels, due }, leadTimes, now, [])
      let release = n === 0 ? today : addDays(keyToDate(prevKey), 1)
      if (lead.opensAt) {
        const opens = startOfDay(lead.opensAt)
        release = n === 0 ? opens : new Date(Math.max(opens.getTime(), release.getTime()))
      }
      prevKey = key
      const ownHours = n === 0 ? hours : laterHours
      if (!(ownHours > 0)) return // this one's all in its subtasks
      let isAsap = n === 0 && dueInstant(eff.due) < now
      let releaseIdx = Math.max(0, daysBetween(today, release))
      let deadlineIdx = idxOf(key)
      if (releaseIdx > lastIdx) return
      let itemHours = ownHours
      // Per-day limits for partial days: the due day when it's due mid-day,
      // and the start day when a lead time in hours opens mid-day.
      const dayBounds = new Map()
      if (!isAsap && deadlineIdx > lastIdx) {
        // Only the part of the window we compute counts (pro rata by days).
        itemHours = (ownHours * (lastIdx - releaseIdx + 1)) / (deadlineIdx - releaseIdx + 1)
        deadlineIdx = lastIdx
        notes.clipped++
      } else if (!isAsap) {
        const dueAt = timePart ? dueInstant(due).getTime() : Infinity
        const opens = lead.opensAt
        const opensAt = opens && opens.getTime() !== startOfDay(opens).getTime() ? opens.getTime() : -Infinity
        if (opensAt > -Infinity && releaseIdx === daysBetween(today, opens) && releaseIdx < deadlineIdx) {
          const after = taskHoursBetween(capacityDays[releaseIdx], opensAt)
          if (after <= EPS) releaseIdx++
          else if (after < caps[releaseIdx] - EPS) dayBounds.set(releaseIdx, after)
        }
        if (dueAt < Infinity) {
          const from = releaseIdx === deadlineIdx ? opensAt : -Infinity
          const before = taskHoursBetween(capacityDays[deadlineIdx], from, dueAt)
          // No usable time before it's due that day (an 8am agenda, or a
          // morning of meetings): it has to be done by the day before.
          if (before <= EPS && deadlineIdx > releaseIdx) deadlineIdx--
          else if (before < caps[deadlineIdx] - EPS) dayBounds.set(deadlineIdx, Math.max(0, before))
        }
      }
      if (!isAsap && deadlineIdx < releaseIdx) deadlineIdx = releaseIdx
      // Needed today, but today's work day is over: next work day, first thing.
      const rolledOver = !isAsap && workDayOver && deadlineIdx === 0
      if (rolledOver) isAsap = true
      // On hold: assume it frees up for its last few work days before due.
      if (held && !isAsap && n === 0) {
        let counted = 0
        let start = deadlineIdx
        for (let d = deadlineIdx; d >= 0 && counted < settings.heldWorkDays; d--) {
          if (caps[d] > EPS) {
            counted++
            start = d
          }
        }
        releaseIdx = Math.max(releaseIdx, start)
        notes.heldCounted++
      }
      if (usedDefault && n === 0) notes.defaultCount++
      const item = {
        id: `${task.id}@${key}`,
        task,
        dueKey: key,
        due,
        startKey: dayKey(release), // first day it can be worked: its lead time, or after the previous repeat
        dueFrom: eff.dueFrom, // the parent its date came from, if any
        blockerIds: eff.blockerIds,
        occurrence: n,
        hours: itemHours,
        taskHours: itemHours / withBuffer,
        usedDefault,
        isAsap,
        rolledOver, // placed like overdue work, but not actually overdue
        release: releaseIdx,
        deadline: isAsap ? 0 : deadlineIdx,
        preds: [],
        succs: [],
        alloc: new Map(),
        externalBlockers: [],
        dayBounds,
        held: held && n === 0,
      }
      items.push(item)
      if (n === 0) firstItemByTaskId.set(task.id, item)
    })
  }

  // Dependencies (first occurrence of a blocked task only).
  for (const item of items) {
    if (item.occurrence !== 0 || item.isAsap) continue
    for (const blockerId of item.blockerIds) {
      const blocker = tasksById[blockerId]
      if (!blocker || blocker.id === item.task.id) continue
      // Same rule as the dependency automation: a recurring blocker only
      // blocks when its date is on or before the blocked task's.
      const blockerDue = effective(blocker).due
      if (blockerDue?.is_recurring && blockerDue.date.slice(0, 10) > item.dueKey) continue
      const blockerItem = firstItemByTaskId.get(blocker.id)
      if (blockerItem) {
        if (!blockerItem.preds.includes(item) && !item.preds.includes(blockerItem)) {
          item.preds.push(blockerItem)
          blockerItem.succs.push(item)
        }
      } else if (blockerDue?.date) {
        // Outside the forecast (another project, on hold): wait for its due date.
        item.release = Math.min(item.deadline, Math.max(item.release, idxOf(blockerDue.date.slice(0, 10))))
        item.externalBlockers.push(blocker)
        notes.outOfScopeBlockers++
      }
    }
  }

  const loads = new Array(computeDays).fill(0)
  const asapLoads = new Array(computeDays).fill(0)
  const addAlloc = (item, d, h) => {
    item.alloc.set(d, (item.alloc.get(d) ?? 0) + h)
    loads[d] += h
  }

  // Overdue (and rolled over from today): as soon as possible, oldest due first.
  const asapItems = items
    .filter((it) => it.isAsap)
    .sort((a, b) => dueInstant(a.due) - dueInstant(b.due) || (b.task.priority ?? 1) - (a.task.priority ?? 1))
  for (const item of asapItems) {
    let need = item.hours
    if (minBlock > 0) {
      const { placed, left } = placeAsap(caps, loads, need, minBlock)
      for (const [d, h] of placed) {
        addAlloc(item, d, h)
        asapLoads[d] += h
      }
      need = left
    }
    // Spread freely: no minimum, or no day has a long enough opening.
    for (let d = 0; d < computeDays && need > EPS; d++) {
      const room = caps[d] - loads[d]
      if (room <= EPS) continue
      const h = Math.min(room, need)
      addAlloc(item, d, h)
      asapLoads[d] += h
      need -= h
    }
    if (need > EPS) {
      addAlloc(item, 0, need) // no room anywhere: shows as overload today
      asapLoads[0] += need
    }
    item.plannedFinish = Math.max(...item.alloc.keys())
  }
  // Blocked by an overdue task: start once that one's planned to be done.
  for (const item of items) {
    for (const p of [...item.preds]) {
      if (!p.isAsap) continue
      item.release = Math.min(item.deadline, Math.max(item.release, p.plannedFinish))
      item.preds = item.preds.filter((x) => x !== p)
      p.succs = p.succs.filter((x) => x !== item)
      item.afterAsapBlocker = true
    }
  }

  // Task time a single item could use on days a..b (its partial-day limits
  // included).
  const roomIn = (it, a, b) => {
    let s = 0
    for (let d = Math.max(0, a); d <= Math.min(b, lastIdx); d++) s += Math.min(caps[d], it.dayBounds.get(d) ?? Infinity)
    return s
  }
  // No work time at all between when it opens and when it's due (a Lead3
  // task due first thing Monday, with Friday a holiday): it has to start
  // early, on the last work day before it opens. Not for tasks that wait on
  // a blocker — those can't move earlier.
  for (const it of items) {
    if (it.isAsap || it.preds.length || it.externalBlockers.length || it.afterAsapBlocker) continue
    if (it.release > lastIdx || roomIn(it, it.release, it.deadline) > EPS) continue
    let d = it.release - 1
    while (d >= 0 && caps[d] <= EPS) d--
    if (d < 0) continue // nothing earlier either: it shows as a crunch
    it.startsEarly = {
      opensKey: dayKey(addDays(today, it.release)),
      byKey: dayKey(addDays(today, Math.min(it.deadline, lastIdx))),
    }
    it.release = d
  }
  // The last day with any task time at or before it's due: the day it's
  // effectively due when the due day itself has none (due Monday 8am → the
  // Friday before).
  for (const it of items) {
    if (it.isAsap) continue
    for (let d = Math.min(it.deadline, lastIdx); d >= 0; d--) {
      if (roomIn(it, d, d) > EPS) {
        it.lastWorkKey = dayKey(addDays(today, d))
        break
      }
    }
  }

  // Hard windows with dependencies propagated.
  const flex = items.filter((it) => !it.isAsap)
  const order = topoOrder(flex)
  for (const it of order) {
    it.es = Math.max(it.release, ...it.preds.map((p) => p.es))
    it.pre = Math.max(0, ...it.preds.map((p) => p.pre + p.hours))
    it.chainStart = Math.min(it.es, ...it.preds.map((p) => p.chainStart))
  }
  for (const it of [...order].reverse()) {
    it.ld = Math.min(it.deadline, ...it.succs.map((s) => s.ld))
    if (it.ld < it.es) {
      it.ld = it.es
      it.squeezed = true // its chain can't fit in order before the due date
    }
    it.post = Math.max(0, ...it.succs.map((s) => s.hours + s.post))
    it.chainEnd = Math.max(it.ld, ...it.succs.map((s) => s.chainEnd))
  }

  // Soft windows: a chain's combined window, split in proportion to hours.
  const cum = [0]
  for (let d = 0; d < computeDays; d++) cum.push(cum[d] + caps[d])
  const capBetween = (a, b) => cum[b + 1] - cum[a]
  const dayAtCapFraction = (a, b, target) => {
    // first day d in [a, b] where capacity from a through d reaches target
    for (let d = a; d <= b; d++) if (capBetween(a, d) >= target - EPS) return d
    return b
  }
  for (const it of order) {
    it.softStart = it.es
    it.softEnd = it.ld
    if (!it.preds.length && !it.succs.length) continue
    const total = it.pre + it.hours + it.post
    const chainCap = capBetween(it.chainStart, it.chainEnd)
    if (total <= EPS || chainCap <= EPS) continue
    const s = dayAtCapFraction(it.chainStart, it.chainEnd, (chainCap * it.pre) / total + EPS)
    const e = dayAtCapFraction(it.chainStart, it.chainEnd, (chainCap * (it.pre + it.hours)) / total)
    const softStart = Math.max(it.es, s)
    const softEnd = Math.min(it.ld, e)
    if (softStart <= softEnd) {
      it.softStart = softStart
      it.softEnd = softEnd
    }
  }

  // Leveling.
  const windowFor = (it) => {
    const predFinish = Math.max(-1, ...it.preds.map((p) => p.plannedFinish ?? p.softEnd))
    let start = Math.max(it.softStart, predFinish)
    let end = it.softEnd
    if (start > end) end = Math.max(start, it.ld)
    start = Math.min(start, lastIdx)
    end = Math.min(Math.max(end, start), lastIdx)
    let days = range(start, end)
    if (!days.some((d) => caps[d] > EPS)) {
      // No work time in the preferred window: widen to the hard one.
      days = range(Math.min(it.es, start), Math.max(it.ld, end))
    }
    return days
  }
  // The days an item was on when last shown, if it could still go there.
  const lastShown = (it) => {
    // A different block size or balance makes for a different plan: start over.
    if (!previousPlan || previousPlan.minBlock !== settings.minBlockMinutes) return null
    if ((previousPlan.balanceBy ?? 'percent') !== balanceBy) return null
    const entry = previousPlan.tasks[it.id]
    if (!entry) return null
    const total = entry.reduce((s, [, h]) => s + h, 0)
    return Math.abs(total - it.taskHours) < 0.01 ? entry.map(([key, h]) => [idxOf(key), h * withBuffer]) : null
  }
  const stillFits = (placement, days, it) =>
    placement.every(([d, h]) => days.includes(d) && caps[d] > EPS && h <= (it.dayBounds.get(d) ?? Infinity) + EPS)
  const chooseBlocks = (it, days, current) => {
    const best = placeBlocks(days, caps, loads, it.hours, it.dayBounds, minBlock, balanceBy)
    if (current?.length && stillFits(current, days, it) && !worthMoving(current, best, caps, loads, it.sticky, balanceBy)) {
      return current
    }
    it.sticky = false
    return best
  }
  const place = (it, current) => {
    const days = windowFor(it)
    const fill =
      minBlock > 0
        ? chooseBlocks(it, days, current)
        : waterFill(days, caps, loads, it.hours, it.dayBounds, balanceBy)
    if (fill.length) for (const [d, h] of fill) addAlloc(it, d, h)
    else addAlloc(it, days[days.length - 1], it.hours) // no work time at all in its window
    it.plannedFinish = Math.max(...it.alloc.keys())
  }
  const unplace = (it) => {
    for (const [d, h] of it.alloc) loads[d] -= h
    it.alloc = new Map()
  }

  // Blockers always come before what they block; otherwise earliest
  // (preferred) deadline first, narrowest window first.
  const levelOrder = priorityTopo(
    order,
    (a, b) => a.softEnd - b.softEnd || b.softStart - a.softStart || b.hours - a.hours,
  )
  if (minBlock > 0) {
    // Start from what was last shown, so only what has to move does.
    const rest = []
    for (const it of levelOrder) {
      const shown = lastShown(it)
      if (shown && stillFits(shown, windowFor(it), it)) {
        for (const [d, h] of shown) addAlloc(it, d, h)
        it.plannedFinish = Math.max(...it.alloc.keys())
        it.sticky = true
      } else rest.push(it)
    }
    for (const it of rest) place(it)
  } else {
    for (const it of levelOrder) place(it)
  }
  for (let sweep = 0; sweep < 80; sweep++) {
    let maxDelta = 0
    for (const it of levelOrder) {
      const before = it.alloc
      unplace(it)
      place(it, [...before])
      for (const d of new Set([...before.keys(), ...it.alloc.keys()])) {
        maxDelta = Math.max(maxDelta, Math.abs((before.get(d) ?? 0) - (it.alloc.get(d) ?? 0)))
      }
    }
    if (maxDelta < 0.005) break
  }

  // Crunches: ranges where must-do work exceeds capacity.
  const crunches = findCrunches(flex, asapLoads, caps, horizonDays, computeDays).map((c) => ({
    ...c,
    taskHours: c.demand / withBuffer,
    bufferHours: c.demand - c.demand / withBuffer,
  }))

  // Each item's sessions — the days it's planned on, in order, across
  // everything computed (past the horizon too), so a day's list can say
  // "part 2 of 3" and the search can say when a task is planned.
  for (const it of items) {
    it.sessions = [...it.alloc]
      .map(([d, h]) => ({ day: d, key: dayKey(addDays(today, d)), hours: h / withBuffer }))
      .filter((x) => x.hours > 0.004)
      .sort((a, b) => a.day - b.day)
  }

  // Per-day report for the horizon.
  const days = capacityDays.slice(0, horizonDays).map((cd, d) => {
    const allocations = []
    for (const it of items) {
      const h = it.alloc.get(d)
      if (h > 0.004) allocations.push({ item: it, hours: h / withBuffer, session: it.sessions.findIndex((x) => x.day === d) })
    }
    // Order within the day: what most needs doing first. Overdue (ASAP, or
    // planned past its due date), then due this day, then this day is its
    // last work day before due, then everything else. Within each group,
    // highest priority first (Todoist API: 4 = p1), then the biggest share
    // of the day.
    const tier = ({ item }) => {
      if (item.isAsap || cd.key > item.dueKey) return 0
      if (cd.key === item.dueKey) return 1
      if (cd.key === item.lastWorkKey) return 2
      return 3
    }
    const priority = ({ item }) => item.task.priority ?? 1
    allocations.sort((a, b) => tier(a) - tier(b) || priority(b) - priority(a) || b.hours - a.hours)
    const taskHours = loads[d] / withBuffer
    const bufferHours = loads[d] - taskHours
    const cap = cd.capacityHours
    // The day's numbers: busy (meetings, reserved time and gaps too short
    // to use — everything that isn't task time), tasks, buffer, and free
    // (task time left over; negative when overbooked). They add up to the
    // work day. Colors go by how little free time is left.
    const busyHours = (cd.meetingMinutes + cd.reservedMinutes + cd.gapMinutes) / 60
    const freeHours = cap - taskHours - bufferHours
    let status = 'ok'
    if (cap <= EPS && taskHours <= 0.05) status = 'off'
    else if (freeHours < settings.redFreeHours - 0.05) status = 'red'
    else if (freeHours < settings.yellowFreeHours - 0.05) status = 'yellow'
    return { ...cd, taskHours, bufferHours, busyHours, freeHours, status, allocations }
  })

  // What's shown now, for the next forecast to stay close to.
  const plan = { minBlock: settings.minBlockMinutes, balanceBy, tasks: {} }
  if (minBlock > 0) {
    for (const it of flex) plan.tasks[it.id] = [...it.alloc].map(([d, h]) => [dayKey(addDays(today, d)), h / withBuffer])
  }

  const horizonTaskHours = days.reduce((s, d) => s + d.taskHours, 0)
  const horizonCapacity = days.reduce((s, d) => s + d.capacityHours, 0)
  // The headline: work due inside the horizon (overdue included), which
  // doesn't depend on how it's planned — and, separately, how much of the
  // work due later is planned early, which does (block length, say, moves
  // pieces of it across the end of the horizon).
  let dueHours = 0
  let aheadHours = 0
  for (const it of items) {
    if (it.isAsap || idxOf(it.dueKey) < horizonDays) dueHours += it.taskHours
    else for (const [d, h] of it.alloc) if (d < horizonDays) aheadHours += h / withBuffer
  }

  return {
    days,
    items,
    crunches,
    notes,
    plan,
    totals: {
      taskHours: horizonTaskHours,
      dueHours,
      aheadHours,
      bufferHours: days.reduce((s, d) => s + d.bufferHours, 0),
      capacityHours: horizonCapacity,
      redDays: days.filter((d) => d.status === 'red').length,
      yellowDays: days.filter((d) => d.status === 'yellow').length,
      overdueHours: asapItems.reduce((s, it) => s + (it.rolledOver ? 0 : it.taskHours), 0),
    },
    // Which tasks the forecast looks at (its projects, after the assignment
    // filter), for explaining why a task isn't in it.
    scopeTaskIds: new Set(inScope.map((t) => t.id)),
    // Subtasks going by a parent's date: id -> { due, from }.
    inheritedDue: new Map(
      inScope.filter((t) => effective(t).dueFrom).map((t) => [t.id, { due: effective(t).due, from: effective(t).dueFrom }]),
    ),
    projectIds,
    todayKey: dayKey(today),
    horizonEndKey: dayKey(addDays(today, horizonDays - 1)),
    computeEndKey,
  }
}

// Windows [a, b] (a inside the horizon) where the hours of tasks that must
// both start and finish inside them, plus overdue work placed there,
// exceed the capacity. Returns the worst non-overlapping ones.
function findCrunches(items, asapLoads, caps, horizonDays, computeDays) {
  const candidates = []
  const byLd = [...items].sort((x, y) => x.ld - y.ld)
  for (let a = 0; a < horizonDays; a++) {
    const inside = byLd.filter((it) => it.es >= a)
    let k = 0
    let demand = 0
    let capacity = 0
    let best = null
    for (let b = a; b < computeDays; b++) {
      demand += asapLoads[b]
      capacity += caps[b]
      while (k < inside.length && inside[k].ld <= b) demand += inside[k++].hours
      const short = demand - capacity
      if (short > 0.25 && (!best || short > best.short + 0.01)) {
        best = { start: a, end: b, demand, capacity, short, items: inside.slice(0, k) }
      }
    }
    if (best) candidates.push(best)
  }
  candidates.sort((x, y) => y.short - x.short || x.end - x.start - (y.end - y.start))
  const chosen = []
  for (const c of candidates) {
    if (chosen.some((o) => c.start <= o.end && o.start <= c.end)) continue
    chosen.push(c)
    if (chosen.length >= 5) break
  }
  // A single task that can't fit its own window — usually because its due
  // day is only partly available — even with nothing else competing.
  for (const it of items) {
    let own = 0
    for (let d = it.es; d <= it.ld; d++) own += Math.min(caps[d], it.dayBounds.get(d) ?? Infinity)
    const short = it.hours - own
    if (short <= 0.25 || it.es >= horizonDays) continue
    if (chosen.some((o) => it.es <= o.end && o.start <= it.ld)) continue
    chosen.push({ start: it.es, end: it.ld, demand: it.hours, capacity: own, short, items: [it] })
  }
  // Trim days with no work time and nothing placed off the ends (a range
  // that "starts" on today's Sunday should read as starting Monday). A
  // range with no work time at all keeps its full span, so it reads as
  // "nothing available from Fri to Sun" rather than a lone Sunday.
  const idle = (d) => caps[d] <= EPS && asapLoads[d] <= EPS
  for (const c of chosen) {
    if (c.capacity <= EPS) continue
    while (c.start < c.end && idle(c.start)) c.start++
    while (c.end > c.start && idle(c.end)) c.end--
  }
  return chosen.sort((x, y) => x.start - y.start)
}
