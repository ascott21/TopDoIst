import test from 'node:test'
import assert from 'node:assert/strict'
import { createSettingsSync } from './settingsSync.js'
import { encodeAll, encodeField, normalizeField } from './syncedSettings.js'
import { SYNC_FIELDS } from './syncFields.js'

// Behaves like api/_server/settings.js.
function fakeServer() {
  const fields = {}
  const server = { version: 0, down: false, requests: 0, fields, beforeAnswer: null }
  const values = () => Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.value]))
  server.send = async ({ since, changes }) => {
    server.requests++
    if (server.down) throw new Error('down')
    const wins = Object.entries(changes).filter(([f, c]) => (fields[f]?.changedAt ?? 0) <= c.changedAt)
    for (const [f, c] of wins) fields[f] = c
    if (wins.length) server.version++
    const answer =
      Object.keys(changes).length === 0 && server.version === since
        ? { version: since, unchanged: true }
        : structuredClone({ version: server.version, values: values() })
    await server.beforeAnswer?.()
    return answer
  }
  return server
}

let clock = 1000
function device(server, settings = {}, userId = 'u1') {
  const d = { settings: { ...settings }, saved: null, status: null, busy: false, retries: 0 }
  const normalized = () => Object.fromEntries(SYNC_FIELDS.map((f) => [f, normalizeField(f, d.settings[f])]))
  d.open = () => {
    d.engine = createSettingsSync({
      userId,
      local: encodeAll(normalized()),
      load: () => structuredClone(d.saved),
      save: (m) => (d.saved = structuredClone(m)),
      send: server.send,
      apply: (changes) => {
        Object.assign(d.settings, changes)
        d.engine.setLocal(encodeAll(normalized()))
      },
      isBusy: () => d.busy,
      retrySoon: () => d.retries++,
      onStatus: (s) => (d.status = s),
      now: () => ++clock,
    })
    return d.engine.sync()
  }
  d.change = (changes) => {
    Object.assign(d.settings, changes)
    d.engine.setLocal(encodeAll(normalized()))
  }
  return d
}

test('the first device sets the synced settings, and a new one picks them up', async () => {
  const server = fakeServer()
  const a = device(server, { holdLabels: ['waiting', 'blocked'], calendarUrl: 'https://cal' })
  await a.open()
  assert.equal(a.status, 'synced')
  const b = device(server)
  await b.open()
  assert.deepEqual([b.status, b.settings.holdLabels, b.settings.calendarUrl], ['synced', ['waiting', 'blocked'], 'https://cal'])
})

test('changes travel both ways, and different settings do not collide', async () => {
  const server = fakeServer()
  const [a, b] = [device(server), device(server)]
  await a.open()
  await b.open()
  a.change({ hideSubtasks: true })
  b.change({ upNextOrder: ['2', '1'] })
  await a.engine.sync()
  await b.engine.sync()
  await a.engine.sync()
  for (const d of [a, b]) assert.deepEqual([d.settings.hideSubtasks, d.settings.upNextOrder], [true, ['2', '1']])
})

test('a device with its own settings is asked, and either answer is respected', async () => {
  for (const useThisDevice of [true, false]) {
    const server = fakeServer()
    const a = device(server, { holdLabels: ['a'] })
    await a.open()
    const b = device(server, { holdLabels: ['b'] })
    await b.open()
    assert.equal(b.status, 'choose')
    await b.engine.sync()
    assert.equal(b.status, 'choose')
    assert.deepEqual(server.fields.holdLabels.value, ['a'])
    await b.engine.choose(useThisDevice)
    await a.engine.sync()
    const expected = useThisDevice ? ['b'] : ['a']
    assert.deepEqual([a.settings.holdLabels, b.settings.holdLabels, b.status], [expected, expected, 'synced'])
  }
})

test('a change made offline is kept through a restart and sent later', async () => {
  const server = fakeServer()
  const a = device(server)
  await a.open()
  server.down = true
  a.change({ defaultDurationMinutes: 45 })
  await a.engine.sync()
  assert.equal(a.status, 'offline')
  a.engine.stop()
  server.down = false
  await a.open()
  assert.equal(server.fields.defaultDurationMinutes.value, 45)
})

test('an old offline change does not undo a newer one from another device', async () => {
  const server = fakeServer()
  const [a, b] = [device(server), device(server)]
  await a.open()
  await b.open()
  server.down = true
  a.change({ defaultDurationMinutes: 10 })
  await a.engine.sync()
  server.down = false
  b.change({ defaultDurationMinutes: 99 })
  await b.engine.sync()
  a.engine.stop()
  await a.open()
  assert.deepEqual([a.settings.defaultDurationMinutes, b.settings.defaultDurationMinutes], [99, 99])
})

test('a setting changed again while the last change was being sent is not undone', async () => {
  const server = fakeServer()
  const a = device(server)
  await a.open()
  a.change({ defaultDurationMinutes: 10 })
  server.beforeAnswer = () => {
    server.beforeAnswer = null
    a.change({ defaultDurationMinutes: 20 })
  }
  await a.engine.sync()
  assert.equal(a.settings.defaultDurationMinutes, 20)
  assert.equal(server.fields.defaultDurationMinutes.value, 20)
})

test('nothing is applied in the middle of a drag; it happens afterwards', async () => {
  const server = fakeServer()
  const [a, b] = [device(server), device(server)]
  await a.open()
  await b.open()
  b.change({ upNextOrder: ['9'] })
  await b.engine.sync()
  server.beforeAnswer = () => (a.busy = true)
  await a.engine.sync()
  assert.deepEqual([a.settings.upNextOrder ?? [], a.retries], [[], 1])
  server.beforeAnswer = null
  a.busy = false
  await a.engine.sync()
  assert.deepEqual(a.settings.upNextOrder, ['9'])
})

test('it settles: once in step, checking sends nothing', async () => {
  const server = fakeServer()
  const [a, b] = [device(server, { holdLabels: ['x'] }), device(server)]
  await a.open()
  await b.open()
  const version = server.version
  for (const d of [a, b, a, b]) await d.engine.sync()
  assert.equal(server.version, version)
})

test('settings saved by an older version of the app are not mistaken for changes', async () => {
  const server = fakeServer()
  const { minBlockMinutes, ...olderForecast } = normalizeField('forecast', { horizonWeeks: 6 })
  server.fields.forecast = { value: olderForecast, changedAt: 1 }
  server.version = 1
  const a = device(server)
  await a.open()
  const version = server.version
  await a.engine.sync()
  assert.equal(server.version, version)
  assert.equal(a.settings.forecast.horizonWeeks, 6)
  assert.ok(minBlockMinutes !== undefined && a.settings.forecast.minBlockMinutes !== undefined)
})

test("someone else signing in on this browser doesn't inherit the last person's memory", async () => {
  const server = fakeServer()
  const a = device(server, { holdLabels: ['a'] })
  await a.open()
  const other = device(fakeServer(), a.settings, 'u2')
  other.saved = a.saved
  await other.open()
  assert.equal(other.saved.userId, 'u2')
  assert.equal(other.status, 'synced')
})

test('validating a setting twice changes nothing', () => {
  for (const field of SYNC_FIELDS) {
    const once = encodeField(field, undefined)
    assert.equal(encodeField(field, JSON.parse(once)), once, field)
  }
})
