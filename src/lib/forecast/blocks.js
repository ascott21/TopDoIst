// Placing tasks in whole blocks rather than spreading them like liquid.
//
// The minimum block only limits how finely a task may be *split*. It never
// pads anything: a 5-minute task still counts as 5 minutes. A task shorter
// than two blocks can't be split without leaving a piece under the minimum,
// so it stays whole; a longer one splits into blocks, with the leftover
// added to one of them (90 min at a 20-min minimum = 30 + 20 + 20 + 20).

const EPS = 1e-6

// How days are compared when deciding where a task goes (the "Balance by"
// setting):
// - 'percent': how full the day is, as a share of its own task time. Every
//   day ends up about equally full, so a meeting-heavy day still takes a
//   proportional share. Minimizes Σ load²/capacity.
// - 'free': how many hours of task time are left. Work goes to whichever day
//   has the most free time, so days end up with about the same free time
//   and packed days take little. Minimizes Σ (capacity − load)².
export const BALANCE_MODES = ['percent', 'free']

// Days within this much of the least booked one count as equally open; the
// earliest wins. As a share of the day's task time ('percent'), or in hours
// of free time ('free': 15 minutes).
export const EVEN_MARGIN = 0.05
export const EVEN_MARGIN_HOURS = 0.25

// A task stays on the day it was last shown on unless moving it would land
// it on a day at least this much less booked: a share of task time
// ('percent'), or hours of free time ('free': 30 minutes).
export const KEEP_MARGIN = 0.1
export const KEEP_MARGIN_HOURS = 0.5

// Splits `hours` into pieces of at least `minBlock` hours, largest first.
// `longestDay` is the most any one day can take: a task that fits no single
// day has to be split further, whatever the minimum says.
export function splitIntoBlocks(hours, minBlock, longestDay = Infinity) {
  const n = Math.max(1, Math.floor(hours / minBlock + EPS))
  const first = hours - (n - 1) * minBlock
  if (longestDay > EPS && first > longestDay + EPS) {
    const pieces = Math.max(n, Math.ceil(hours / longestDay - EPS))
    return new Array(pieces).fill(hours / pieces)
  }
  return [first, ...new Array(n - 1).fill(minBlock)]
}

// Puts a task's blocks, one at a time, on the least booked of `days` (the
// earliest of them when several are about even). `bounds` (day -> max
// hours) limits what the task may take on a partial day. `balanceBy` is
// 'percent' or 'free' (see BALANCE_MODES). Returns [[day, hours]], or [] if
// none of the days has any task time.
export function placeBlocks(days, caps, loads, hours, bounds, minBlock, balanceBy = 'percent') {
  const open = days.filter((d) => caps[d] > EPS)
  if (!open.length || hours <= EPS) return []
  const limit = (d) => bounds?.get(d) ?? Infinity
  const longestDay = Math.max(...open.map((d) => Math.min(caps[d], limit(d))))
  const placed = new Map()
  const here = (d) => placed.get(d) ?? 0
  for (const h of splitIntoBlocks(hours, minBlock, longestDay)) {
    let options = open.filter((d) => here(d) + h <= limit(d) + EPS)
    // Doesn't fit the partial days: use the full ones, or (if there are
    // none) whichever partial day has the most left.
    if (!options.length) options = open.filter((d) => limit(d) === Infinity)
    if (!options.length) options = [open.reduce((a, b) => (limit(b) - here(b) > limit(a) - here(a) ? b : a))]
    // How booked the day is, counting half of this block (which is what
    // makes the choice the one that lowers the cost below the most): as a
    // share of its task time, or as hours already taken minus task time
    // (that is, minus the free time left).
    const free = balanceBy === 'free'
    const booked = free
      ? (d) => loads[d] + here(d) + h / 2 - caps[d]
      : (d) => (loads[d] + here(d) + h / 2) / caps[d]
    const margin = free ? EVEN_MARGIN_HOURS : EVEN_MARGIN
    const fits = (d) => loads[d] + here(d) + h <= caps[d] + EPS
    const best = options.reduce((a, b) => (booked(b) < booked(a) - EPS ? b : a))
    const pick = options.find((d) => booked(d) <= booked(best) + margin && (fits(d) || !fits(best)))
    placed.set(pick, here(pick) + h)
  }
  return [...placed].sort((a, b) => a[0] - b[0])
}

// What a placement adds to the cost being minimized, given everyone else's
// load: Σ load²/capacity ('percent'), or Σ (capacity − load)² ('free').
function cost(placement, caps, loads, balanceBy = 'percent') {
  let sum = 0
  for (const [d, h] of placement) {
    if (!(caps[d] > EPS)) return Infinity
    sum += balanceBy === 'free' ? 2 * (loads[d] - caps[d]) * h + h * h : (2 * loads[d] * h + h * h) / caps[d]
  }
  return sum
}

// Is `next` enough of an improvement on `current` to move the task? Always
// requires a real improvement, so repeated passes settle instead of going in
// circles. With `sticky` it has to be a clear one (KEEP_MARGIN, or
// KEEP_MARGIN_HOURS when balancing by free time), except that a task never
// stays put on an overbooked day for stability's sake.
export function worthMoving(current, next, caps, loads, sticky, balanceBy = 'percent') {
  const gain = cost(current, caps, loads, balanceBy) - cost(next, caps, loads, balanceBy)
  if (!(gain > EPS)) return false
  if (!sticky || current.some(([d, h]) => loads[d] + h > caps[d] + EPS)) return true
  const after = new Map(next)
  const moved = current.reduce((s, [d, h]) => s + Math.max(0, h - (after.get(d) ?? 0)), 0)
  return gain > 2 * (balanceBy === 'free' ? KEEP_MARGIN_HOURS : KEEP_MARGIN) * moved
}

// Overdue work, as soon as possible: fills each day's room in order,
// without leaving a piece under the minimum on either side of a split.
// Adds to nothing itself; returns { placed: [[day, hours]], left }.
export function placeAsap(caps, loads, hours, minBlock) {
  const placed = []
  let need = hours
  for (let d = 0; d < caps.length && need > EPS; d++) {
    const room = caps[d] - loads[d]
    let h = Math.min(room, need)
    if (h < need - EPS) h = Math.min(h, need - minBlock) // leave a full block for later
    if (h <= EPS || (h < need - EPS && h < minBlock - EPS)) continue
    placed.push([d, h])
    need -= h
  }
  return { placed, left: need > EPS ? need : 0 }
}

// ---- The plan as last shown ------------------------------------------------
// { minBlock: minutes, balanceBy, tasks: { [item id]: [[dayKey, hours]] } }, saved in this
// browser so tasks don't hop between days on every reload. Just a hint: an
// entry that no longer fits the task is ignored.

const STORAGE_KEY = 'topdoist:forecastPlan'

export function normalizePlan(raw) {
  const tasks = {}
  if (!raw || typeof raw !== 'object' || !raw.tasks || typeof raw.tasks !== 'object') return null
  for (const [id, entry] of Object.entries(raw.tasks)) {
    const ok =
      Array.isArray(entry) &&
      entry.length > 0 &&
      entry.every((e) => Array.isArray(e) && /^\d{4}-\d{2}-\d{2}$/.test(e[0]) && Number.isFinite(e[1]) && e[1] > 0)
    if (ok) tasks[id] = entry
  }
  return { minBlock: Number(raw.minBlock) || 0, balanceBy: raw.balanceBy === 'free' ? 'free' : 'percent', tasks }
}

export function loadPlan() {
  try {
    return normalizePlan(JSON.parse(localStorage.getItem(STORAGE_KEY)))
  } catch {
    return null
  }
}

export function savePlan(plan) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(plan))
  } catch {
    // ignore storage failures
  }
}
