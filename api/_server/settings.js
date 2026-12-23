// Stores the settings that follow you between devices.
//
// POST /api/settings  { since, changes: { [field]: { value, changedAt } } }
//   -> { version, unchanged: true }            nothing new since `since`
//   -> { version, values: { [field]: value } } everything, as it now stands
//
// Each field is kept on its own with the time it was changed, so two devices
// changing different settings don't undo each other, and for the same setting
// the latest change wins, even if it's sent late (a laptop coming back
// online doesn't overwrite what you've since changed on your phone).
import { SYNC_FIELDS } from '../../src/lib/syncFields.js'
import { findSession, signedOut } from './auth.js'
import { isOwnPost, json } from './http.js'

const VERSION = 'version'
const MAX_FIELD_LENGTH = 100_000
const MAX_TRIES = 5

export async function settings(request, deps) {
  if (!isOwnPost(request)) return json(403, { error: 'forbidden' })
  if (deps.config.problems.length) return json(503, { error: 'not-configured', missing: deps.config.problems })
  const session = await findSession(request, deps)
  if (!session) return signedOut()

  const body = await request.json().catch(() => null)
  const changes = readChanges(body?.changes, deps.now())
  if (!changes) return json(400, { error: 'bad-request' })

  const { store } = deps
  const key = store.key(`user:${session.userId}:settings`)
  if (Object.keys(changes).length === 0) {
    const version = Number((await store.run('HGET', key, VERSION)) ?? 0)
    if (version === body.since) return json(200, { version, unchanged: true })
    return json(200, describe(store, key, await store.run('HGETALL', key)))
  }

  // Written only if nothing else was saved since we looked, or an older change
  // could land on top of a newer one. If something was, look again.
  for (let tries = 0; tries < MAX_TRIES; tries++) {
    const flat = await store.run('HGETALL', key)
    const current = read(store, key, flat)
    const writes = []
    for (const [field, change] of Object.entries(changes)) {
      if ((current[field]?.changedAt ?? 0) <= change.changedAt) writes.push(field, store.encrypt(change, `${key}:${field}`))
    }
    if (writes.length === 0) return json(200, describe(store, key, flat))
    const saved = await store.hsetIfVersion(key, toObject(flat)[VERSION] ?? 0, writes)
    if (saved) return json(200, describe(store, key, saved))
  }
  throw new Error('Settings kept changing while being saved')
}

// The synced settings as stored, for the server's own use (TRMNL). Missing
// ones are left out.
export async function readSyncedValues(store, userId) {
  const key = store.key(`user:${userId}:settings`)
  return describe(store, key, await store.run('HGETALL', key)).values
}

function readChanges(raw, now) {
  if (raw === undefined) return {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const out = {}
  for (const [field, change] of Object.entries(raw)) {
    if (!SYNC_FIELDS.includes(field) || change?.value === undefined || !Number.isFinite(change.changedAt)) return null
    if (JSON.stringify(change.value).length > MAX_FIELD_LENGTH) return null
    // A device whose clock runs ahead mustn't win forever.
    out[field] = { value: change.value, changedAt: Math.min(change.changedAt, now) }
  }
  return out
}

// Redis returns a hash as [name, value, name, value, …].
function toObject(flat) {
  const out = {}
  for (let i = 0; i < (flat?.length ?? 0); i += 2) out[flat[i]] = flat[i + 1]
  return out
}

function read(store, key, flat) {
  const raw = toObject(flat)
  const out = {}
  for (const field of SYNC_FIELDS) {
    const entry = raw[field] === undefined ? undefined : store.decrypt(raw[field], `${key}:${field}`)
    if (entry) out[field] = entry
  }
  return out
}

function describe(store, key, flat) {
  const fields = read(store, key, flat)
  return {
    version: Number(toObject(flat)[VERSION] ?? 0),
    values: Object.fromEntries(Object.entries(fields).map(([field, entry]) => [field, entry.value])),
  }
}
