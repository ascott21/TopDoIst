import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizePlan, placeAsap, placeBlocks, splitIntoBlocks, worthMoving } from './blocks.js'
import { buildForecast } from './engine.js'
import { DEFAULT_FORECAST_SETTINGS, normalizeForecastSettings } from './settings.js'

const MIN = 1 / 60
const minutes = (pieces) => pieces.map((h) => Math.round(h * 60))

// Monday Dec 14 2026, before work. Days have 8h15m of task time (9h less
// 45 min of lunch) unless an event takes some away.
const NOW = new Date(2026, 11, 14, 8, 0)

function task(id, mins, due, extra = {}) {
  return {
    id,
    content: id,
    project_id: 'work',
    priority: 1,
    labels: [],
    description: '',
    duration: { amount: mins, unit: 'minute' },
    due: { date: due, string: '', is_recurring: false },
    ...extra,
  }
}

function event(day, from, to) {
  return {
    id: `${day}-${from}`,
    summary: 'Meeting',
    allDay: false,
    status: 'CONFIRMED',
    start: new Date(2026, 11, day, from).getTime(),
    end: new Date(2026, 11, day, to).getTime(),
  }
}

function forecast(tasks, { settings = {}, events = [], now = NOW, previousPlan } = {}) {
  return buildForecast({
    tasks,
    projects: [{ id: 'work', name: 'Work' }],
    occurrences: events,
    settings: { ...DEFAULT_FORECAST_SETTINGS, ...settings },
    leadTimes: {},
    holdLabels: ['waiting'],
    assignmentMode: 'all',
    currentUserId: 'me',
    now,
    previousPlan,
  })
}

// { 'YYYY-MM-DD': minutes } for one task.
function daysOf(result, id) {
  const out = {}
  for (const day of result.days) {
    for (const a of day.allocations) if (a.item.task.id === id) out[day.key] = Math.round(a.hours * 60)
  }
  return out
}

test('tasks under two blocks stay whole, longer ones split with no small leftovers', () => {
  assert.deepEqual(minutes(splitIntoBlocks(5 * MIN, 20 * MIN)), [5])
  assert.deepEqual(minutes(splitIntoBlocks(30 * MIN, 20 * MIN)), [30])
  assert.deepEqual(minutes(splitIntoBlocks(40 * MIN, 20 * MIN)), [20, 20])
  assert.deepEqual(minutes(splitIntoBlocks(90 * MIN, 20 * MIN)), [30, 20, 20, 20])
})

test('a task too long for any one day is split further', () => {
  assert.deepEqual(splitIntoBlocks(6, 4, 3), [3, 3])
})

test('a 5-minute task lands on one day and counts as 5 minutes', () => {
  const result = forecast([task('quick', 5, '2026-12-18')])
  assert.deepEqual(daysOf(result, 'quick'), { '2026-12-14': 5 })
  assert.equal(Math.round(result.totals.taskHours * 60), 5)
})

test('a 30-minute task stays whole, at 30 minutes, with a buffer', () => {
  const result = forecast([task('a', 30, '2026-12-18')], { settings: { bufferPercent: 25 } })
  assert.deepEqual(daysOf(result, 'a'), { '2026-12-14': 30 })
})

test('the buffer is kept apart from the tasks, day by day', () => {
  const tasks = [task('a', 120, '2026-12-14'), task('b', 240, '2026-12-18'), task('late', 600, '2027-01-25')]
  const result = forecast(tasks, { settings: { bufferPercent: 25 } })
  const monday = result.days[0]
  assert.ok(monday.taskHours >= 2)
  for (const d of result.days) {
    assert.ok(Math.abs(d.bufferHours - d.taskHours * 0.25) < 1e-6)
    assert.ok(Math.abs(d.capacityHours - d.taskHours - d.bufferHours - d.freeHours) < 1e-6)
    assert.ok(Math.abs(d.allocations.reduce((s, a) => s + a.hours, 0) - d.taskHours) < 0.01)
  }
  const { totals } = result
  assert.ok(Math.abs(totals.dueHours - 6) < 1e-6) // the tasks' own hours, no buffer
  assert.ok(Math.abs(totals.bufferHours - (totals.dueHours + totals.aheadHours) * 0.25) < 1e-6)
})

test('the buffer still counts against free time, colors and crunches', () => {
  // 7h due today in an 8h15m day: fine on its own, short with a 25% buffer.
  const tasks = [task('big', 420, '2026-12-14')]
  assert.equal(forecast(tasks).days[0].status, 'yellow')
  assert.equal(forecast(tasks).crunches.length, 0)
  const { days, crunches } = forecast(tasks, { settings: { bufferPercent: 25 } })
  assert.equal(days[0].status, 'red')
  assert.equal(Math.round(crunches[0].taskHours * 60), 420)
  assert.equal(Math.round(crunches[0].bufferHours * 60), 105)
  assert.equal(Math.round(crunches[0].short * 60), 30)
})

test('changing the buffer keeps tasks on the days they were shown on', () => {
  const shown = { minBlock: 20, tasks: { 'a@2026-12-18': [['2026-12-16', 0.5]] } }
  const result = forecast([task('a', 30, '2026-12-18')], { previousPlan: shown, settings: { bufferPercent: 50 } })
  assert.deepEqual(daysOf(result, 'a'), { '2026-12-16': 30 })
})

test('an estimate factor saved earlier becomes the same buffer', () => {
  assert.equal(normalizeForecastSettings({ estimateFactor: 1.25 }).bufferPercent, 25)
  assert.equal(normalizeForecastSettings({ estimateFactor: 1.1 }).bufferPercent, 10)
  assert.equal(normalizeForecastSettings({ estimateFactor: 0.8 }).bufferPercent, 0)
  assert.equal(normalizeForecastSettings({ estimateFactor: 1.25, bufferPercent: 0 }).bufferPercent, 0)
  assert.equal(normalizeForecastSettings({}).bufferPercent, 0)
})

test('a longer task splits, never into pieces under the minimum', () => {
  const result = forecast([task('long', 240, '2026-12-18')])
  const pieces = Object.values(daysOf(result, 'long'))
  assert.ok(pieces.length > 1)
  assert.ok(pieces.every((m) => m >= 20))
  assert.equal(pieces.reduce((a, b) => a + b), 240)
})

test('earliest day wins when days are about even, but not over a busy one', () => {
  assert.deepEqual(placeBlocks([0, 1, 2], [8, 8, 8], [1.2, 1, 1], 0.25, null, 1 / 3), [[0, 0.25]])
  assert.deepEqual(placeBlocks([0, 1, 2], [8, 8, 8], [5, 1, 1], 0.25, null, 1 / 3), [[1, 0.25]])
})

test('the earliest day does not win if it would be overbooked', () => {
  assert.deepEqual(placeBlocks([0, 1], [8, 8], [7.8, 7.5], 0.5, null, 1 / 3), [[1, 0.5]])
})

test('partial days keep their limits', () => {
  // 1h allowed on day 1 (due mid-day); day 0 is busy but has to take the rest.
  const placed = new Map(placeBlocks([0, 1], [8, 8], [6, 0], 2, new Map([[1, 1]]), 0.5))
  assert.equal(placed.get(1), 1)
  assert.equal(placed.get(0), 1)
})

test('overdue work is split the same way', () => {
  // 10 min left today: not worth starting a 30-min task...
  assert.deepEqual(placeAsap([8, 8], [8 - 10 * MIN, 0], 0.5, 20 * MIN), { placed: [[1, 0.5]], left: 0 })
  // ...but a 10-min one fits.
  const short = placeAsap([8, 8], [7.5, 0], 10 * MIN, 20 * MIN)
  assert.deepEqual(short.placed.map(([d]) => d), [0])
  // 50 min with 45 free today: leaves a full block for tomorrow, not 5 min.
  const split = placeAsap([8, 8], [7.25, 0], 50 * MIN, 20 * MIN)
  assert.deepEqual(split.placed.map(([d, h]) => [d, Math.round(h * 60)]), [[0, 30], [1, 20]])
})

test('a task stays on its day unless moving clearly helps', () => {
  const caps = [8, 8]
  assert.equal(worthMoving([[1, 0.5]], [[0, 0.5]], caps, [2, 2.4], true), false)
  assert.equal(worthMoving([[1, 0.5]], [[0, 0.5]], caps, [2, 2.4], false), true)
  assert.equal(worthMoving([[1, 0.5]], [[0, 0.5]], caps, [2, 5], true), true)
  // Never stays on an overbooked day just to hold still.
  assert.equal(worthMoving([[1, 0.5]], [[0, 0.5]], caps, [7.2, 7.8], true), true)
})

test('the last plan is kept as time passes, and dropped when it stops fitting', () => {
  const tasks = [task('a', 30, '2026-12-18'), task('b', 30, '2026-12-18')]
  const shown = { minBlock: 20, tasks: { 'a@2026-12-18': [['2026-12-16', 0.5]] } }
  assert.deepEqual(daysOf(forecast(tasks, { previousPlan: shown }), 'a'), { '2026-12-16': 30 })
  // That day fills up with meetings: it moves.
  const busy = forecast(tasks, { previousPlan: shown, events: [event(16, 8, 18)] })
  assert.deepEqual(Object.keys(daysOf(busy, 'a')), ['2026-12-14'])
  // The task got longer, or the minimum changed: planned afresh.
  assert.equal(daysOf(forecast([task('a', 35, '2026-12-18')], { previousPlan: shown }), 'a')['2026-12-14'], 35)
  assert.deepEqual(daysOf(forecast(tasks, { previousPlan: { ...shown, minBlock: 30 } }), 'a'), { '2026-12-14': 30 })
})

test('a plan from a day that has passed is ignored', () => {
  const shown = { minBlock: 20, tasks: { 'a@2026-12-18': [['2026-12-14', 0.5]] } }
  const result = forecast([task('a', 30, '2026-12-18')], { previousPlan: shown, now: new Date(2026, 11, 15, 8, 0) })
  assert.deepEqual(daysOf(result, 'a'), { '2026-12-15': 30 })
})

test('a blocked task never comes before its blocker', () => {
  const blocked = task('second', 90, '2026-12-17', {
    description: 'Blocked by: [first](https://app.todoist.com/app/task/first-first)',
  })
  const result = forecast([task('first', 90, '2026-12-17'), blocked])
  const last = Object.keys(daysOf(result, 'first')).at(-1)
  assert.ok(Object.keys(daysOf(result, 'second'))[0] >= last)
})

test('0 spreads tasks evenly, as before', () => {
  const result = forecast([task('quick', 5, '2026-12-18')], { settings: { minBlockMinutes: 0 } })
  assert.equal(Object.keys(daysOf(result, 'quick')).length, 5)
})

test('settings saved before this one get the 20-minute default', () => {
  assert.equal(normalizeForecastSettings({ horizonWeeks: 6 }).minBlockMinutes, 20)
  assert.equal(normalizeForecastSettings({ minBlockMinutes: 0 }).minBlockMinutes, 0)
})

test('a damaged saved plan is ignored', () => {
  assert.equal(normalizePlan('x'), null)
  assert.deepEqual(normalizePlan({ minBlock: 20, tasks: { a: [['2026-12-16', 0.5]], b: 'x', c: [['soon', 1]] } }), {
    minBlock: 20,
    balanceBy: 'percent',
    tasks: { a: [['2026-12-16', 0.5]] },
  })
})

test('the minimum block never changes how much work is due, only what is planned early', () => {
  const tasks = [
    task('overdue', 45, '2026-12-11'),
    task('soon', 200, '2026-12-22'),
    task('later', 600, '2027-01-20'),
    task('weekly', 50, '2026-12-18', { due: { date: '2026-12-18', string: 'every friday', is_recurring: true } }),
  ]
  for (const minBlockMinutes of [0, 20, 60, 120]) {
    const { totals } = forecast(tasks, { settings: { minBlockMinutes } })
    // 4 Fridays in the 4 weeks: Dec 18, 25, Jan 1, 8.
    assert.equal(Math.round(totals.dueHours * 60), 45 + 200 + 4 * 50)
    assert.ok(totals.aheadHours > 0)
    assert.ok(Math.abs(totals.dueHours + totals.aheadHours - totals.taskHours) < 1e-6)
  }
})

test("today's list drops events once they're over", () => {
  const allDay = {
    id: 'all-day',
    summary: 'Conference',
    allDay: true,
    status: 'CONFIRMED',
    start: new Date(2026, 11, 14).getTime(),
    end: new Date(2026, 11, 15).getTime(),
  }
  const events = [event(14, 9, 10), event(14, 10, 12), event(14, 14, 15), event(15, 9, 10), allDay]
  const listed = (hour, minute = 0) => {
    const { days } = forecast([], { events, now: new Date(2026, 11, 14, hour, minute) })
    return [days[0], days[1]].map((d) => d.events.map((e) => e.id))
  }
  assert.deepEqual(listed(8)[0], ['14-9', '14-10', '14-14', 'all-day'])
  // 10:30: the first is over, the second is still going.
  assert.deepEqual(listed(10, 30)[0], ['14-10', '14-14', 'all-day'])
  assert.deepEqual(listed(15)[0], ['all-day'])
  assert.deepEqual(listed(15)[1], ['15-9'])
})

// ---- After the work day ends (5:30pm) --------------------------------------

const at = (day, h, m = 0) => new Date(2026, 11, day, h, m)

test('tasks due today stay on today until the work day ends', () => {
  const result = forecast([task('a', 30, '2026-12-14')], { now: at(14, 16) })
  assert.deepEqual(daysOf(result, 'a'), { '2026-12-14': 30 })
})

test('once the work day is over, tasks due today move to the next day', () => {
  for (const minBlockMinutes of [20, 0]) {
    const tasks = [task('a', 30, '2026-12-14'), task('evening', 60, '2026-12-14T21:00:00')]
    const result = forecast(tasks, { now: at(14, 17, 30), settings: { minBlockMinutes } })
    assert.deepEqual(daysOf(result, 'a'), { '2026-12-15': 30 })
    assert.deepEqual(daysOf(result, 'evening'), { '2026-12-15': 60 })
    assert.equal(result.days[0].taskHours, 0)
    assert.equal(result.days[0].status, 'off')
    assert.deepEqual(result.crunches, [])
  }
})

test("tasks moved from today aren't counted as overdue, and go after what is", () => {
  const tasks = [task('today', 300, '2026-12-14'), task('late', 300, '2026-12-11')]
  const result = forecast(tasks, { now: at(14, 20) })
  assert.deepEqual(daysOf(result, 'late'), { '2026-12-15': 300 })
  assert.deepEqual(daysOf(result, 'today'), { '2026-12-15': 195, '2026-12-16': 105 })
  assert.equal(result.totals.overdueHours, 5)
  assert.equal(result.totals.dueHours, 10)
})

test("Friday evening moves today's tasks to Monday", () => {
  const result = forecast([task('a', 30, '2026-12-18')], { now: at(18, 18) })
  assert.deepEqual(daysOf(result, 'a'), { '2026-12-21': 30 })
})

test('a task due first thing tomorrow moves to tomorrow too', () => {
  const result = forecast([task('agenda', 30, '2026-12-15T08:00:00')], { now: at(14, 18) })
  assert.deepEqual(daysOf(result, 'agenda'), { '2026-12-15': 30 })
})

test("a repeat that's due today moves even when an earlier one is overdue", () => {
  const due = { date: '2026-12-11', string: 'every weekday', is_recurring: true }
  const result = forecast([task('daily', 30, '2026-12-11', { due })], { now: at(14, 18) })
  assert.equal(result.days[0].taskHours, 0)
  // Friday's (overdue), Monday's (moved) and Tuesday's own.
  assert.equal(Math.round(result.days[1].taskHours * 60), 90)
})

test('a task blocked by one moved from today waits for it', () => {
  const tasks = [
    task('blocker', 480, '2026-12-14'),
    task('next', 30, '2026-12-18', { description: 'Blocked by: [b](https://app.todoist.com/app/task/b-blocker)' }),
  ]
  const result = forecast(tasks, { now: at(14, 18) })
  assert.deepEqual(daysOf(result, 'blocker'), { '2026-12-15': 480 })
  assert.ok(Object.keys(daysOf(result, 'next')).every((d) => d >= '2026-12-15'))
})

// ---- Balance by: % of each day vs. most free time ---------------------------

// The case that prompted the setting: Monday is the bigger day (7.7h of
// task time, 2.3h booked), Tuesday the smaller one (6.3h, 1.42h booked).
// Tuesday is less full as a share of its day; Monday has more free time.
test('balance by %: the less full day wins, even with less free time', () => {
  const caps = [7.7, 6.3]
  const loads = [2.3, 1.42]
  assert.deepEqual(placeBlocks([0, 1], caps, loads, 0.65, null, 0.43), [[1, 0.65]])
  assert.deepEqual(placeBlocks([0, 1], caps, loads, 0.65, null, 0.43, 'percent'), [[1, 0.65]])
})

test('balance by free time: the day with the most free time wins', () => {
  assert.deepEqual(placeBlocks([0, 1], [7.7, 6.3], [2.3, 1.42], 0.65, null, 0.43, 'free'), [[0, 0.65]])
})

test('balance by free time: within 15 minutes of free time, the earlier day wins', () => {
  // Free: 4h on day 0, 4h10m on day 1.
  const caps = [6, 6]
  assert.deepEqual(placeBlocks([0, 1], caps, [2, 2 - 10 / 60], 0.5, null, 0.33, 'free'), [[0, 0.5]])
  // 20 minutes more free time is enough to move it.
  assert.deepEqual(placeBlocks([0, 1], caps, [2, 2 - 20 / 60], 0.5, null, 0.33, 'free'), [[1, 0.5]])
})

test('balance by free time: a task stays put unless another day has clearly more free time', () => {
  const caps = [6, 6]
  // 20 more minutes free on day 1: not enough to move a task that was shown on day 0…
  assert.equal(worthMoving([[0, 0.5]], [[1, 0.5]], caps, [2, 2 - 20 / 60], true, 'free'), false)
  // …but 40 minutes is, and without stickiness any real gain moves it.
  assert.equal(worthMoving([[0, 0.5]], [[1, 0.5]], caps, [2, 2 - 40 / 60], true, 'free'), true)
  assert.equal(worthMoving([[0, 0.5]], [[1, 0.5]], caps, [2, 2 - 20 / 60], false, 'free'), true)
})

test('balance by free time: an open day takes the work a packed day would share by %', () => {
  // Monday has a 5-hour meeting (3h15m of task time left); Tuesday is open
  // (8h15m). Four 1-hour tasks due Tuesday.
  const tasks = ['a', 'b', 'c', 'd'].map((id) => task(id, 60, '2026-12-15'))
  const events = [event(14, 9, 14)]
  const byPercent = forecast(tasks, { events })
  const byFree = forecast(tasks, { events, settings: { balanceBy: 'free' } })
  assert.ok(byPercent.days[0].taskHours > 0.5) // Monday still gets its share
  assert.equal(byFree.days[0].taskHours, 0) // all four fit on Tuesday with more free time left
  assert.equal(byFree.days[1].taskHours, 4)
  // Free time ends up closer together, so Monday isn't the yellow one.
  const gap = (r) => Math.abs(r.days[0].freeHours - r.days[1].freeHours)
  assert.ok(gap(byFree) < gap(byPercent))
  assert.equal(byPercent.days[0].status, 'yellow')
  assert.equal(byFree.days[0].status, 'ok')
})

test('balance by free time with no minimum block: free time is leveled like liquid', () => {
  // 6h due Wednesday; Monday has 2h of meetings, Tuesday and Wednesday none.
  const tasks = [task('big', 360, '2026-12-16')]
  const events = [event(14, 9, 11)]
  const { days } = forecast(tasks, { events, settings: { balanceBy: 'free', minBlockMinutes: 0 } })
  const [mon, tue, wed] = days.slice(0, 3)
  assert.ok(Math.abs(mon.freeHours - tue.freeHours) < 0.01)
  assert.ok(Math.abs(tue.freeHours - wed.freeHours) < 0.01)
  assert.ok(Math.abs(mon.taskHours + tue.taskHours + wed.taskHours - 6) < 1e-6)
  assert.ok(mon.taskHours < tue.taskHours)
})

test('balance by free time with no minimum block respects a partial due day', () => {
  // Due Tuesday at 10:30: only the start of Tuesday is usable before it.
  const tasks = [task('t', 240, '2026-12-15T10:30:00')]
  const { days, items } = forecast(tasks, { settings: { balanceBy: 'free', minBlockMinutes: 0 } })
  const tuesdayRoom = items[0].dayBounds.get(1)
  assert.ok(tuesdayRoom < 2)
  assert.ok(days[1].taskHours <= tuesdayRoom + 1e-6)
  assert.ok(Math.abs(days[0].taskHours + days[1].taskHours - 4) < 1e-6)
})

test('switching the balance starts the plan over instead of keeping the last one', () => {
  // Shown on Monday under % balance; Tuesday has more free time.
  const tasks = [task('a', 30, '2026-12-15')]
  const events = [event(14, 9, 12)]
  const shown = { minBlock: 20, tasks: { 'a@2026-12-15': [['2026-12-14', 0.5]] } }
  assert.deepEqual(daysOf(forecast(tasks, { events, previousPlan: shown }), 'a'), { '2026-12-14': 30 })
  const result = forecast(tasks, { events, previousPlan: shown, settings: { balanceBy: 'free' } })
  assert.deepEqual(daysOf(result, 'a'), { '2026-12-15': 30 })
  assert.equal(result.plan.balanceBy, 'free')
})

test('balance setting: defaults to % and keeps only known values', () => {
  assert.equal(normalizeForecastSettings({ horizonWeeks: 6 }).balanceBy, 'percent')
  assert.equal(normalizeForecastSettings({ balanceBy: 'free' }).balanceBy, 'free')
  assert.equal(normalizeForecastSettings({ balanceBy: 'hours' }).balanceBy, 'percent')
  assert.equal(normalizePlan({ minBlock: 20, balanceBy: 'free', tasks: {} }).balanceBy, 'free')
})
