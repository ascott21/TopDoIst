import test from 'node:test'
import assert from 'node:assert/strict'
import { buildForecast } from './engine.js'
import { hitDays, lookupFamily, lookupTask } from './lookup.js'
import { DEFAULT_FORECAST_SETTINGS } from './settings.js'

// Monday Dec 14 2026, before work.
const NOW = new Date(2026, 11, 14, 8, 0)
const UNDER = { parent_id: 'parent' }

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
const weekly = (date, string = 'every fri') => ({ due: { date, string, is_recurring: true } })

function forecast(tasks, settings = {}) {
  return buildForecast({
    tasks,
    projects: [{ id: 'work', name: 'Work' }],
    occurrences: [],
    settings: { ...DEFAULT_FORECAST_SETTINGS, ...settings },
    leadTimes: { lead3: { amount: 3, unit: 'days' }, sameday: { amount: 0, unit: 'days' } },
    holdLabels: ['waiting'],
    assignmentMode: 'all',
    currentUserId: 'me',
    now: NOW,
  })
}
// Minutes of each occurrence of a task.
const minutes = (f, id) => f.items.filter((it) => it.task.id === id).map((it) => Math.round(it.taskHours * 60))
const item = (f, id) => f.items.find((it) => it.task.id === id)

test('a parent with no duration starts from the default', () => {
  const parent = task('parent', null, '2026-12-18')
  assert.deepEqual(minutes(forecast([parent, task('kid', 10, '2026-12-17', UNDER)]), 'parent'), [20])
  const covered = forecast([parent, task('kid', 30, '2026-12-17', UNDER)])
  assert.deepEqual(minutes(covered, 'parent'), [])
  assert.equal(lookupTask(parent, covered).status, 'viaSubtasks')
  assert.deepEqual(minutes(forecast([parent, task('kid', 10, '2026-12-17', UNDER)], { defaultDurationMinutes: 60 }), 'parent'), [50])
})

test("a subtask with no date uses its parent's, at any depth", () => {
  const f = forecast([
    task('parent', 120, '2026-12-18T10:00:00'),
    task('kid', 60, null, UNDER),
    task('grandkid', 45, null, { parent_id: 'kid' }),
  ])
  for (const id of ['kid', 'grandkid']) {
    assert.equal(item(f, id).due.date, '2026-12-18T10:00:00')
    assert.equal(f.inheritedDue.get(id).from.id, 'parent')
  }
  assert.deepEqual([minutes(f, 'parent'), minutes(f, 'kid'), minutes(f, 'grandkid')], [[60], [15], [45]])
  assert.equal(f.notes.undated.length, 0)
})

test('a subtask with its own date keeps to its own settings', () => {
  const f = forecast([
    task('parent', 60, '2026-12-18', { labels: ['Lead3'] }),
    task('kid', 30, '2026-12-16', UNDER),
  ])
  assert.equal(item(f, 'kid').dueKey, '2026-12-16')
  assert.equal(item(f, 'kid').release, 0)
  assert.equal(f.inheritedDue.size, 0)
})

test('no parent date: the subtask stays undated', () => {
  const f = forecast([task('parent', 60, null), task('kid', 30, null, UNDER)])
  assert.equal(f.items.length, 0)
  assert.equal(f.notes.undated.length, 2)
})

test("an undated subtask takes its parent's lead time, unless it has its own", () => {
  const f = forecast([
    task('parent', 90, '2026-12-18', { labels: ['Lead3'] }),
    task('kid', 30, null, UNDER),
    task('own', 30, null, { ...UNDER, labels: ['SameDay'] }),
  ])
  assert.equal(item(f, 'kid').release, 1) // Tuesday the 15th
  assert.equal(item(f, 'own').release, 4) // Friday the 18th
})

test("an undated subtask waits when its parent's on hold or blocked", () => {
  const kid = task('kid', 30, null, UNDER)
  const held = forecast([task('parent', 60, '2026-12-18', { labels: ['waiting'] }), kid])
  assert.equal(lookupTask(kid, held).status, 'held')

  const link = (id) => `Blocked by: [x](https://app.todoist.com/app/task/${id})`
  const blocked = forecast([
    task('blocker', 60, '2026-12-16', { labels: ['SameDay'] }),
    task('parent', 60, '2026-12-18', { description: `${link('blocker')}\n${link('kid2')}` }),
    kid,
    task('kid2', 30, null, UNDER),
  ])
  // Waiting on kid2 is the parent's business, not its other subtasks'.
  assert.deepEqual(item(blocked, 'kid').preds.map((p) => p.task.id), ['blocker'])
  assert.deepEqual(item(blocked, 'kid2').preds.map((p) => p.task.id), ['blocker'])
  assert.ok(item(blocked, 'kid').sessions[0].key >= '2026-12-16')
})

test('undated subtasks of a repeating parent repeat with it', () => {
  const f = forecast([task('parent', 60, null, weekly('2026-12-18')), task('kid', 45, null, UNDER)])
  assert.deepEqual(minutes(f, 'kid').slice(0, 4), [45, 45, 45, 45])
  assert.deepEqual(minutes(f, 'parent').slice(0, 4), [15, 15, 15, 15])
})

test('a one-off subtask only comes off the current repeat', () => {
  const parent = task('parent', 60, null, weekly('2026-12-18'))
  const covered = forecast([parent, task('kid', 60, '2026-12-17', UNDER)])
  assert.deepEqual(item(covered, 'parent').dueKey, '2026-12-25')
  assert.deepEqual(minutes(covered, 'parent').slice(0, 3), [60, 60, 60])
  assert.equal(minutes(covered, 'kid').length, 1)
  const partly = forecast([parent, task('kid', 20, '2026-12-17', UNDER)])
  assert.deepEqual(minutes(partly, 'parent').slice(0, 3), [40, 60, 60])
})

test("a repeat pattern that can't be read is reported once, by the parent", () => {
  const f = forecast([
    task('parent', 60, null, weekly('2026-12-18', 'every blue moon')),
    task('kid', 30, null, UNDER),
    task('kid2', 30, null, UNDER),
  ])
  assert.deepEqual(f.notes.unexpanded.map((t) => t.id), ['parent'])
})

test('an on-hold subtask still comes off its parent', () => {
  const f = forecast([task('parent', 60, '2026-12-18'), task('kid', 45, '2026-12-17', { ...UNDER, labels: ['waiting'] })])
  assert.deepEqual([minutes(f, 'parent'), minutes(f, 'kid')], [[15], []])
})

test('looking up a parent brings its open subtasks, in order', () => {
  const tasks = [
    task('parent', 60, '2026-12-18'),
    task('second', 30, null, { ...UNDER, child_order: 2 }),
    task('first', 30, '2026-12-16', { ...UNDER, child_order: 1 }),
    task('nested', 15, null, { parent_id: 'first' }),
    task('held', 15, null, { ...UNDER, child_order: 3, labels: ['waiting'] }),
  ]
  const family = lookupFamily(tasks[0], forecast(tasks), tasks)
  assert.equal(family.own.status, 'viaSubtasks')
  assert.deepEqual(
    family.subtasks.map((s) => [s.task.id, s.depth, s.result.status]),
    [['first', 0, 'planned'], ['nested', 1, 'planned'], ['second', 0, 'planned'], ['held', 0, 'held']],
  )
  const total = [...hitDays(family).values()].reduce((a, b) => a + b, 0)
  assert.ok(Math.abs(total - 1) < 0.02)
})
