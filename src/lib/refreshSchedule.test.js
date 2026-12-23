import test from 'node:test'
import assert from 'node:assert/strict'
import { createRefreshSchedule } from './refreshSchedule.js'

function setUp() {
  const clock = { time: 1_000_000 }
  const schedule = createRefreshSchedule(() => clock.time)
  const waitsFor = (ms) => {
    clock.time += ms - 1
    assert.equal(schedule.canRefresh(), false)
    clock.time += 1
    assert.equal(schedule.canRefresh(), true)
  }
  return { schedule, waitsFor }
}

test('failures wait longer each time, and mention it only once they pile up', () => {
  const { schedule, waitsFor } = setUp()
  assert.equal(schedule.canRefresh(), true)
  for (const [seconds, struggling] of [[15, false], [30, false], [60, true], [120, true], [240, true], [300, true], [300, true]]) {
    schedule.failed(new Error('offline'))
    assert.equal(schedule.isStruggling(), struggling)
    waitsFor(seconds * 1000)
  }
  schedule.succeeded()
  assert.deepEqual([schedule.canRefresh(), schedule.isStruggling()], [true, false])
})

test('coming back to the tab retries at once, unless Todoist asked us to wait', () => {
  const { schedule, waitsFor } = setUp()
  schedule.failed(new Error('offline'))
  schedule.wake()
  assert.equal(schedule.canRefresh(), true)
  schedule.failed({ name: 'RateLimitedError', retryAfterMs: 90_000 })
  assert.equal(schedule.isStruggling(), true)
  schedule.wake()
  waitsFor(90_000)
  schedule.failed({ name: 'RateLimitedError', retryAfterMs: null })
  waitsFor(120_000)
})
