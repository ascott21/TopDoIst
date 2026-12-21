import test from 'node:test'
import assert from 'node:assert/strict'
import { buildForecast } from './engine.js'
import { hitDays, lookupTask, plannedSpan, searchTasks, sessionBar, sessionPart } from './lookup.js'
import { DEFAULT_FORECAST_SETTINGS } from './settings.js'

// Monday Dec 14 2026, before work.
const NOW = new Date(2026, 11, 14, 8, 0)

function task(id, mins, due, extra = {}) {
  return {
    id,
    content: id,
    project_id: 'work',
    priority: 1,
    labels: [],
    description: '',
    duration: mins === null ? null : { amount: mins, unit: 'minute' },
    due: due === null ? null : { date: due, string: '', is_recurring: false },
    ...extra,
  }
}

function forecast(tasks, settings = {}) {
  return buildForecast({
    tasks,
    projects: [
      { id: 'work', name: 'Work' },
      { id: 'home', name: 'Home' },
    ],
    occurrences: [],
    settings: { ...DEFAULT_FORECAST_SETTINGS, ...settings }, // automatic projects: Work
    leadTimes: {},
    holdLabels: ['waiting'],
    assignmentMode: 'all',
    currentUserId: 'me',
    now: NOW,
  })
}

test('a task split over several days lists each session in order', () => {
  // 20h due Friday can't fit in one day, so it lands on several.
  const big = task('memo', 20 * 60, '2026-12-18')
  const result = forecast([big])
  const found = lookupTask(big, result)
  assert.equal(found.status, 'planned')
  assert.ok(found.sessions.length > 1)
  const keys = found.sessions.map((s) => s.key)
  assert.deepEqual(keys, [...keys].sort())
  const total = found.sessions.reduce((s, x) => s + x.hours, 0)
  assert.ok(Math.abs(total - 20) < 0.01)
  assert.equal(found.laterHours, 0)
  assert.equal(hitDays({ own: found, subtasks: [] }).size, found.sessions.length)

  // Each day's piece knows which session it is.
  const item = found.first
  for (const day of result.days) {
    for (const a of day.allocations) {
      if (a.item !== item) continue
      assert.equal(item.sessions[a.session].key, day.key)
    }
  }
})

test('work planned past the horizon is reported as left over', () => {
  // Due long after a one-week horizon: some of it is planned later.
  const late = task('later', 60 * 60, '2027-01-29')
  const found = lookupTask(late, forecast([late], { horizonWeeks: 1 }))
  assert.equal(found.status, 'planned')
  assert.ok(found.laterHours > 0)
  assert.ok(found.sessions.every((s) => s.key <= '2026-12-20'))
})

test('tasks the forecast leaves out say why', () => {
  const undated = task('undated', 30, null)
  const held = task('held', 30, '2026-12-18', { labels: ['waiting'] })
  const home = task('home', 30, '2026-12-18', { project_id: 'home' })
  const parent = task('parent', 60, '2026-12-18')
  const child = task('child', 60, '2026-12-17', { parent_id: 'parent' })
  const result = forecast([undated, held, home, parent, child])
  assert.equal(lookupTask(undated, result).status, 'undated')
  assert.equal(lookupTask(held, result).status, 'held')
  assert.equal(lookupTask(home, result).status, 'notInProjects')
  assert.equal(lookupTask(parent, result).status, 'viaSubtasks')
  assert.equal(lookupTask(child, result).status, 'planned')
})

test('search matches every word across title and project, title starts first', () => {
  const tasks = [
    task('a', 30, null, { content: 'Review the memo' }),
    task('b', 30, null, { content: 'Memo draft' }),
    task('c', 30, null, { content: 'Slides', project_id: 'home' }),
  ]
  const projectsById = { work: { name: 'Work' }, home: { name: 'Home' } }
  assert.deepEqual(searchTasks(tasks, 'memo', projectsById).map((t) => t.id), ['b', 'a'])
  assert.deepEqual(searchTasks(tasks, 'slides home', projectsById).map((t) => t.id), ['c'])
  assert.deepEqual(searchTasks(tasks, '  ', projectsById), [])
})

test('session markers: parts and proportional segments', () => {
  const item = { sessions: [{ hours: 1 }, { hours: 1.5 }, { hours: 0.5 }] }
  assert.deepEqual(sessionPart(item, 0).count, 3)
  assert.equal(sessionPart(item, 2).next, null)
  assert.equal(sessionPart(item, 1).next.hours, 0.5)
  assert.equal(sessionPart({ sessions: [{ hours: 2 }] }, 0).count, 1)

  const bar = sessionBar(item.sessions, 1)
  assert.deepEqual(bar.map((s) => s.kind), ['prev', 'cur', 'next'])
  // 44px less two 2px gaps = 40px, split 1 : 1.5 : 0.5.
  assert.deepEqual(bar.map((s) => s.width), [13.3, 20, 6.7])
  assert.deepEqual(sessionBar([{ hours: 1 }], 0), [{ width: 44, kind: 'cur' }])
})

test('the saved plan gives a task its span of days still ahead', () => {
  const plan = {
    minBlock: 20,
    tasks: {
      'memo@2026-12-30': [
        ['2026-12-18', 1],
        ['2026-12-21', 1],
        ['2026-12-23', 0.5],
      ],
      'memo2@2026-12-30': [['2026-12-22', 1]],
      'sheet@2026-12-28': [['2026-12-28', 0.25]],
      'sheet@2027-01-04': [['2027-01-04', 0.25]],
    },
  }
  assert.deepEqual(plannedSpan(plan, 'memo', '2026-12-19'), { first: '2026-12-21', last: '2026-12-23' })
  assert.deepEqual(plannedSpan(plan, 'sheet', '2026-12-19'), { first: '2026-12-28', last: '2027-01-04' })
  assert.equal(plannedSpan(plan, 'other', '2026-12-19'), null)
  assert.equal(plannedSpan(null, 'memo', '2026-12-19'), null)
})
