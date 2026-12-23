// The key a TRMNL device uses to fetch your tasks (see trmnl.js). One per
// person; making a new one replaces the old. Only a hash of it is stored.
import { randomToken, sha256 } from './store.js'

const MAX_TRIES = 5

const recordKey = (store, userId) => store.key(`user:${userId}:trmnl`)
const lookupKey = (store, hash) => store.key(`trmnl:${hash}`)

export async function hasTrmnlKey(store, userId) {
  return (await store.run('GET', recordKey(store, userId))) !== null
}

export async function readTrmnlKey(store, userId) {
  const key = recordKey(store, userId)
  const text = await store.run('GET', key)
  return text ? (store.decrypt(text, key) ?? null) : null
}

export async function createTrmnlKey(store, userId, now) {
  const old = await readTrmnlKey(store, userId)
  const secret = `tdk_${randomToken()}`
  const hash = sha256(secret)
  // A new key keeps the old one's choice of what to show.
  const record = { hash, createdAt: now, lastUsedAt: null, show: old?.show ?? '' }
  const key = recordKey(store, userId)
  await store.runTogether([
    ...(old ? [['DEL', lookupKey(store, old.hash)]] : []),
    ['SET', lookupKey(store, hash), userId],
    ['SET', key, store.encrypt(record, key)],
  ])
  return { secret, record }
}

export async function deleteTrmnlKey(store, userId) {
  const old = await readTrmnlKey(store, userId)
  await store.runTogether([
    ...(old ? [['DEL', lookupKey(store, old.hash)]] : []),
    ['DEL', recordKey(store, userId)],
  ])
}

// What the screen shows when TRMNL's own "Show" setting is empty.
export async function setTrmnlShow(store, userId, show) {
  const key = recordKey(store, userId)
  // The screen may be noting when it last used the key; if so, look again.
  for (let tries = 0; tries < MAX_TRIES; tries++) {
    const text = await store.run('GET', key)
    const record = text ? store.decrypt(text, key) : null
    if (!record) return null
    const next = { ...record, show }
    if (await store.setIfSame(key, text, store.encrypt(next, key))) return next
  }
  throw new Error('The TRMNL key kept changing while being saved')
}

// { userId, record } for this key, or null.
export async function findTrmnlKeyOwner(store, secret, now) {
  if (typeof secret !== 'string' || !secret.startsWith('tdk_')) return null
  const hash = sha256(secret)
  const userId = await store.run('GET', lookupKey(store, hash))
  if (!userId) return null
  const key = recordKey(store, userId)
  const text = await store.run('GET', key)
  const record = text ? store.decrypt(text, key) : null
  if (record?.hash !== hash) return null
  // "Last used" is shown in Settings; worth one write every 15 minutes.
  // Skipped if the key was replaced, deleted or changed in the meantime.
  await store.setIfSame(key, text, store.encrypt({ ...record, lastUsedAt: now }, key)).catch(() => {})
  return { userId: String(userId), record }
}
