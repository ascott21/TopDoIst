import test from 'node:test'
import assert from 'node:assert/strict'
import { parseICS, expandCalendar } from './ical.js'
import { buildLookBack, calendarStartKey, presetRange, readCompletions, usableRange } from './lookBack.js'
import { normalizeForecastSettings } from './settings.js'

// Work days are 8:30–5:30 less 45m of lunch, so an empty one has 8h 15m
// (495 minutes) of open time. September 7–11, 2026 is Monday to Friday.
const at = (day, clock) => new Date(`${day}T${clock}:00`).getTime()
const event = (summary, day, from, to, more) => ({ id: `${summary}@${day}`, summary, allDay: false, start: at(day, from), end: at(day, to), ...more })
const allDay = (summary, day, lastDay = day) => ({ ...event(summary, day, '00:00', '00:00'), allDay: true, end: at(lastDay, '00:00') + 86_400_000 })
const done = (taskId, day, extra = {}, more) => ({
  object_id: taskId,
  event_date: new Date(at(day, '15:00')).toISOString(),
  parent_project_id: 'p1',
  extra_data: extra,
  ...more,
})
const minutes = (amount) => ({ duration: amount, duration_unit: 'minute' })

function lookBack({ range = { from: '2026-09-07', to: '2026-09-11' }, events = [], log = [], settings, overrides, defaultMinutes = 30 } = {}) {
  return buildLookBack({
    range,
    occurrences: events,
    completions: readCompletions(log),
    settings: normalizeForecastSettings(settings ?? {}),
    defaultMinutes,
    overrides,
  })
}

test('open time, tasks and what is left over', () => {
  const { totals, filled, untimed, whatIf } = lookBack({
    events: [event('Meeting', '2026-09-08', '09:00', '11:00'), event('Declined', '2026-09-08', '13:00', '15:00', { transp: 'TRANSPARENT' })],
    log: [done('a', '2026-09-08', minutes(90)), done('b', '2026-09-09')],
  })
  assert.equal(totals.workDays, 5)
  assert.equal(totals.open, 5 * 495 - 120)
  assert.deepEqual([totals.timed, totals.assumed, untimed], [90, 30, 1])
  assert.equal(totals.unaccounted, totals.open - 120)
  assert.equal(filled, Math.round((120 / totals.open) * 100))
  assert.deepEqual(whatIf, { minutes: 45, filled: Math.round((135 / totals.open) * 100) })
})

test('short gaps are kept apart, or count as open or busy time', () => {
  const events = [event('One', '2026-09-08', '08:30', '10:00'), event('Two', '2026-09-08', '10:20', '12:00')]
  const totalsWith = (gaps) => lookBack({ events, settings: { lookBack: { gaps } } }).totals
  assert.equal(totalsWith('separate').gaps, 20)
  assert.equal(totalsWith('separate').open, totalsWith('busy').open)
  assert.equal(totalsWith('open').open, totalsWith('separate').open + 20)
})

test('focus blocks are open time, by title or by hand', () => {
  const events = [
    event('No more calls please', '2026-09-08', '08:30', '12:30'),
    event('Proposal writing', '2026-09-09', '13:00', '16:00'),
    event('Quick sync', '2026-09-10', '13:00', '14:00'),
  ]
  const settings = { focusPhrases: ['[task]', 'No More Calls'] }
  const base = lookBack({ events, settings })
  assert.deepEqual(base.events.focus.map((e) => [e.title, e.minutes, e.on]), [['No more calls please', 240, true]])
  assert.deepEqual(base.events.long.map((e) => [e.title, e.on]), [['Proposal writing', false]])

  const fixed = lookBack({ events, settings, overrides: { [events[0].id]: false, [events[1].id]: true } })
  assert.equal(fixed.totals.open, base.totals.open - 240 + 180)
  assert.deepEqual([fixed.events.focus[0].on, fixed.events.long[0].on], [false, true])
})

test('days off are left out, but not days you only worked from somewhere', () => {
  const pto = event('PTO', '2026-09-08', '16:00', '16:00', { end: at('2026-09-10', '13:00') })
  const base = lookBack({ events: [pto, allDay('Work from home', '2026-09-11')] })
  assert.deepEqual([base.totals.workDays, base.totals.daysOff], [4, 1]) // Wednesday; Tuesday and Thursday are part days
  assert.deepEqual(base.events.daysOff.map((e) => [e.title, e.wholeDays, e.on]), [['PTO', 1, true]])
  assert.equal(lookBack({ events: [pto], overrides: { [pto.id]: true } }).totals.workDays, 5)
})

test('tasks checked off in a week off are not held against the others', () => {
  const result = lookBack({
    range: { from: '2026-09-07', to: '2026-09-18' },
    events: [allDay('Vacation', '2026-09-14', '2026-09-18')],
    log: [done('a', '2026-09-09', minutes(60)), done('b', '2026-09-15', minutes(60))],
  })
  assert.equal(result.totals.tasks, 60)
  assert.equal(result.completedOnWeeksOff, 1)
  assert.deepEqual(result.rows.map((r) => [r.key, r.workDays]), [['2026-09-07', 5], ['2026-09-14', 0]])
})

test('by month splits a week at the end of the month', () => {
  const range = { from: '2026-09-28', to: '2026-10-02' }
  const log = [done('a', '2026-09-30', minutes(60)), done('b', '2026-10-01', minutes(45))]
  const rows = lookBack({ range, log, settings: { lookBack: { by: 'month' } } }).rows
  assert.deepEqual(rows.map((r) => [r.key, r.workDays, r.tasks]), [['2026-09', 3, 60], ['2026-10', 2, 45]])
  assert.equal(lookBack({ range, log }).rows.length, 1)
})

test('repeats count once a day, and a task undone and redone counts once', () => {
  const recurring = { is_recurring: true, ...minutes(15) }
  const { totals } = lookBack({
    log: [
      done('r', '2026-09-08', recurring), done('r', '2026-09-08', recurring), done('r', '2026-09-09', recurring),
      done('a', '2026-09-08', minutes(60)), done('a', '2026-09-10', minutes(60)),
    ],
  })
  assert.equal(totals.tasks, 15 + 15 + 60)
})

test('a parent only adds what it has beyond its subtasks', () => {
  const sub = (id, day, amount, parent) => done(id, day, minutes(amount), { parent_item_id: parent })
  const tasksIn = (log) => lookBack({ log }).totals.tasks
  assert.equal(tasksIn([done('p', '2026-09-10', minutes(90)), sub('s1', '2026-09-08', 30, 'p'), sub('s2', '2026-09-09', 20, 'p')]), 90)
  assert.equal(tasksIn([done('p', '2026-09-10'), sub('s1', '2026-09-08', 60, 'p')]), 60)
  // Each repeat of a parent goes with the subtasks done before it.
  const repeat = (day) => done('p', day, { is_recurring: true, ...minutes(60) })
  assert.equal(tasksIn([repeat('2026-09-08'), repeat('2026-09-10'), sub('s1', '2026-09-09', 20, 'p')]), 120)
})

test('a recurring task logged without a duration uses the one it has now', () => {
  const log = [done('r', '2026-09-08', { is_recurring: true }), done('gone', '2026-09-08')]
  const active = { r: { duration: { amount: 20, unit: 'minute' } } }
  assert.deepEqual(readCompletions(log, active).map((c) => c.minutes), [20, null])
})

test('the buffer is unaccounted time as a share of tasks, short gaps aside', () => {
  const range = { from: '2026-09-07', to: '2026-10-02' } // 20 work days, 9900 minutes
  const log = ['07', '14', '21', '28'].map((d, i) => done(`t${i}`, `2026-09-${d}`, minutes([1800, 1500, 1350, 1200][i])))
  const buffer = lookBack({ range, log }).buffer
  assert.equal(buffer.percent, 70) // 4050 / 5850
  assert.deepEqual(buffer.spread, { low: 65, high: 85 }) // weeks: 40, 65, 85, 105

  const gappy = { range, log, events: [event('One', '2026-09-08', '08:30', '10:00'), event('Two', '2026-09-08', '10:20', '12:00')] }
  const suggested = (gaps) => lookBack({ ...gappy, settings: { lookBack: { gaps } } }).buffer
  assert.deepEqual(suggested('open'), suggested('separate'))

  assert.equal(lookBack({ range, log: [done('a', '2026-09-08', minutes(20_000))] }).buffer.percent, 0)
  assert.equal(lookBack({ log }).buffer, null) // a week isn't enough to go on
  assert.equal(lookBack({ range }).buffer, null)
})

test('ranges are whole months, stop at yesterday and start with the calendar', () => {
  const today = new Date(2026, 11, 22)
  assert.deepEqual(presetRange(1, today), { from: '2026-11-01', to: '2026-11-30' })
  assert.deepEqual(presetRange(12, today), { from: '2025-12-01', to: '2026-11-30' })
  const calendar = parseICS('BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:1\nDTSTART:20260310T130000Z\nDTEND:20260310T140000Z\nEND:VEVENT\nEND:VCALENDAR')
  const usable = (from, to) => usableRange({ from, to }, { today, calendarStart: calendarStartKey(calendar) })
  assert.deepEqual(usable('2026-01-01', '2026-12-31'), { from: '2026-03-10', to: '2026-12-21' })
  assert.equal(usable('2026-01-01', '2026-02-01'), null)
})

test('works from a real feed, repeats and daylight saving included', () => {
  const calendar = parseICS(
    ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:w', 'SUMMARY:Weekly', 'DTSTART:20260105T100000', 'DTEND:20260105T110000', 'RRULE:FREQ=WEEKLY', 'END:VEVENT', 'END:VCALENDAR'].join('\n'),
  )
  const range = { from: '2026-02-01', to: '2026-03-31' }
  const occurrences = expandCalendar(calendar, { rangeStart: at(range.from, '00:00'), rangeEnd: at('2026-04-01', '00:00') })
  const { totals } = lookBack({ range, events: occurrences })
  assert.deepEqual([occurrences.length, totals.workDays], [9, 42])
  assert.equal(totals.open, 42 * 495 - 9 * 60)
})

test('the old single keyword becomes the phrase list', () => {
  const phrases = (raw) => normalizeForecastSettings(raw).focusPhrases
  assert.deepEqual(phrases({ taskEventKeyword: ' [work] ' }), ['[work]'])
  assert.deepEqual(phrases({ taskEventKeyword: '' }), [])
  assert.deepEqual(phrases({}), ['[task]'])
  assert.deepEqual(phrases({ focusPhrases: ['No more calls', ' no more CALLS ', '', 'work project'], taskEventKeyword: 'x' }), ['No more calls', 'work project'])
})
