import test from 'node:test'
import assert from 'node:assert/strict'
import { buildForecast } from './engine.js'
import { DEFAULT_FORECAST_SETTINGS } from './settings.js'
import { DEFAULT_LEAD_TIMES } from '../leadTime.js'

// Monday Dec 14 2026, before work.
const NOW = new Date(2026, 11, 14, 8, 0)

function task(id, mins, due, labels = [], extra = {}) {
  return {
    id,
    content: id,
    project_id: 'work',
    priority: 1,
    labels,
    description: '',
    duration: { amount: mins, unit: 'minute' },
    due: { date: due, string: '', is_recurring: false },
    ...extra,
  }
}

// A whole work day blocked (a holiday on the calendar).
function holiday(day) {
  return {
    id: `holiday-${day}`,
    summary: 'Holiday',
    allDay: true,
    status: 'CONFIRMED',
    start: new Date(2026, 11, day).getTime(),
    end: new Date(2026, 11, day + 1).getTime(),
  }
}

function forecast(tasks, events = []) {
  return buildForecast({
    tasks,
    projects: [{ id: 'work', name: 'Work' }],
    occurrences: events,
    settings: { ...DEFAULT_FORECAST_SETTINGS },
    leadTimes: DEFAULT_LEAD_TIMES,
    holdLabels: ['waiting'],
    assignmentMode: 'all',
    currentUserId: 'me',
    now: NOW,
  })
}

function daysOf(result, id) {
  const out = {}
  for (const day of result.days) {
    for (const a of day.allocations) if (a.item.task.id === id) out[day.key] = Math.round(a.hours * 60)
  }
  return out
}

const itemOf = (result, id) => result.items.find((it) => it.task.id === id)

test('Lead3 due first thing Monday: planned Friday, its last work day', () => {
  const r = forecast([task('report', 60, '2026-12-21T08:00:00', ['Lead3'])])
  assert.deepEqual(daysOf(r, 'report'), { '2026-12-18': 60 })
  const it = itemOf(r, 'report')
  assert.equal(it.lastWorkKey, '2026-12-18')
  assert.equal(it.startsEarly, undefined)
})

test('a date-only task due Saturday: last work day is Friday', () => {
  const r = forecast([task('weekend', 30, '2026-12-19')])
  assert.equal(itemOf(r, 'weekend').lastWorkKey, '2026-12-18')
})

test('a task due on a work day has that day as its last work day', () => {
  const r = forecast([task('wed', 30, '2026-12-16')])
  assert.equal(itemOf(r, 'wed').lastWorkKey, '2026-12-16')
})

test('Lead3 due Monday 8am with Friday a holiday: starts early on Thursday', () => {
  const r = forecast([task('report', 60, '2026-12-21T08:00:00', ['Lead3'])], [holiday(18)])
  assert.deepEqual(daysOf(r, 'report'), { '2026-12-17': 60 })
  const it = itemOf(r, 'report')
  assert.deepEqual(it.startsEarly, { opensKey: '2026-12-18', byKey: '2026-12-20' })
  assert.equal(it.lastWorkKey, '2026-12-17')
  // Nothing piled on the weekend, and no crunch.
  assert.equal(r.days.find((d) => d.key === '2026-12-20').taskHours, 0)
  assert.equal(r.crunches.length, 0)
})

test('starting early skips back over several blocked days', () => {
  const r = forecast([task('report', 60, '2026-12-21T08:00:00', ['Lead3'])], [holiday(17), holiday(18)])
  assert.deepEqual(daysOf(r, 'report'), { '2026-12-16': 60 })
  assert.equal(itemOf(r, 'report').startsEarly.opensKey, '2026-12-18')
})

test('a window with some work time does not start early', () => {
  const r = forecast([task('report', 60, '2026-12-22T08:00:00', ['Lead3'])], [holiday(18)])
  // Opens Saturday; Monday is free.
  assert.deepEqual(daysOf(r, 'report'), { '2026-12-21': 60 })
  assert.equal(itemOf(r, 'report').startsEarly, undefined)
})

test('a task waiting on a blocker does not start early', () => {
  const blocker = task('blocker', 30, '2026-12-25', [], { project_id: 'other' })
  blocker.due.date = '2026-12-18'
  const blocked = task('report', 60, '2026-12-21T08:00:00', ['Lead3'], {
    description: 'Blocked by: [blocker](https://app.todoist.com/app/task/blocker-blocker)',
  })
  const r = forecast([blocker, blocked], [holiday(18)])
  assert.equal(itemOf(r, 'report').startsEarly, undefined)
})
