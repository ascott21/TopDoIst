import test from 'node:test'
import assert from 'node:assert/strict'
import { buildForecast } from './engine.js'
import { DEFAULT_FORECAST_SETTINGS } from './settings.js'
import { DEFAULT_LEAD_TIMES } from '../leadTime.js'

// Monday Dec 14 2026, before work.
const NOW = new Date(2026, 11, 14, 8, 0)
const TODAY = '2026-12-14'

function startKeys(due, labels = []) {
  const task = {
    id: 't',
    content: 't',
    project_id: 'work',
    priority: 1,
    labels,
    description: '',
    duration: { amount: 30, unit: 'minute' },
    due: { string: '', is_recurring: false, ...due },
  }
  const r = buildForecast({
    tasks: [task],
    projects: [{ id: 'work', name: 'Work' }],
    occurrences: [],
    settings: { ...DEFAULT_FORECAST_SETTINGS },
    leadTimes: DEFAULT_LEAD_TIMES,
    holdLabels: ['waiting'],
    assignmentMode: 'all',
    currentUserId: 'me',
    now: NOW,
  })
  return r.items.map((it) => it.startKey)
}

test('a lead time sets the start day', () => {
  assert.deepEqual(startKeys({ date: '2026-12-23' }, ['Lead3']), ['2026-12-20'])
  assert.deepEqual(startKeys({ date: '2026-12-23' }, ['SameDay']), ['2026-12-23'])
})

test('no lead time, or one already open: not after today', () => {
  assert.deepEqual(startKeys({ date: '2026-12-23' }), [TODAY])
  assert.ok(startKeys({ date: '2026-12-16' }, ['Lead7'])[0] <= TODAY)
})

test('repeats start at their lead time, or the day after the one before', () => {
  const weekly = { date: '2026-12-16', string: 'every wednesday', is_recurring: true }
  assert.deepEqual(startKeys(weekly, ['Lead3']).slice(0, 2), ['2026-12-13', '2026-12-20'])
  assert.deepEqual(startKeys(weekly).slice(0, 2), [TODAY, '2026-12-17'])
})
