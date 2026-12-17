// Keeps this device's settings and the synced ones in step. No React in here
// (see useSettingsSync.js), so it can be tested on its own.
//
// It remembers what the synced settings were when last seen (`base`). A
// setting that differs from that has been changed here, so it's sent;
// otherwise whatever the server has is applied here. That memory is saved,
// so a change made while offline is still sent next time.
import { encodeField, isInitial, normalizeField } from './syncedSettings.js'
import { SYNC_FIELDS } from './syncFields.js'

// Replacing this one doesn't lose a choice worth asking about.
const NOT_WORTH_ASKING = ['upNextOrder']

// - local: this device's settings, as encodeAll() gives them
// - load/save: the saved memory, for this user and device
// - send: posts { since, changes } to the server (api/_server/settings.js)
// - apply: takes { [field]: value } that should now be used here
// - isBusy: true while applying something would get in the way
// - retrySoon: asks for another sync() shortly, when it was too busy for one
// - onStatus: 'syncing' | 'synced' | 'offline' | 'choose'
export function createSettingsSync({ userId, local: initialLocal, load, save, send, apply, isBusy, retrySoon, onStatus, now = Date.now }) {
  let local = initialLocal
  let memory = readMemory(load(), userId)
  let awaitingChoice = null
  let running = false
  let runAgain = false
  let stopped = false

  function remember(next) {
    memory = next
    save(next && { userId, ...next })
  }

  const isChanged = (field) => local[field] !== memory.base[field]

  // Stamps settings that differ from the synced ones with when that happened.
  function noteChanges(previous = local) {
    const changedAt = {}
    for (const field of SYNC_FIELDS) {
      if (!isChanged(field)) continue
      const isNew = local[field] !== previous[field] || memory.changedAt[field] === undefined
      changedAt[field] = isNew ? now() : memory.changedAt[field]
    }
    remember({ ...memory, changedAt })
  }

  function hasChanges() {
    return memory !== null && SYNC_FIELDS.some(isChanged)
  }

  // Takes in what the server has. `sent` is what we sent with that request:
  // a setting changed again since then stays as it is here and goes next.
  function merge({ version, values }, sent = {}) {
    const base = {}
    const changedAt = {}
    const toApply = {}
    const before = memory?.base ?? local
    for (const field of SYNC_FIELDS) {
      if (values[field] === undefined) {
        // Not on the server yet, so it's ours to send.
        changedAt[field] = memory?.changedAt[field] ?? now()
        continue
      }
      base[field] = encodeField(field, values[field])
      if (local[field] === base[field]) continue
      if (local[field] !== (sent[field] ?? before[field])) changedAt[field] = memory?.changedAt[field] ?? now()
      else toApply[field] = normalizeField(field, values[field])
    }
    for (const field of Object.keys(toApply)) local = { ...local, [field]: base[field] }
    remember({ version, base, changedAt })
    if (Object.keys(toApply).length) apply(toApply)
  }

  // Nothing of ours is on the server yet, or we were told to use this
  // device's settings: everything here counts as changed just now.
  function startFromThisDevice(version) {
    const at = now()
    remember({ version, base: {}, changedAt: Object.fromEntries(SYNC_FIELDS.map((f) => [f, at])) })
  }

  async function firstSync(options) {
    const found = await send({ since: 0, changes: {} }, options)
    if (stopped) return
    if (found.unchanged || Object.keys(found.values).length === 0) {
      startFromThisDevice(found.version)
      runAgain = true
      return
    }
    const wouldLose = SYNC_FIELDS.some(
      (field) =>
        !NOT_WORTH_ASKING.includes(field) &&
        found.values[field] !== undefined &&
        !isInitial(field, local[field]) &&
        local[field] !== encodeField(field, found.values[field]),
    )
    if (wouldLose) awaitingChoice = found
    else if (isBusy()) retrySoon()
    else {
      merge(found)
      runAgain = hasChanges()
    }
  }

  async function exchange(options) {
    const sent = {}
    const changes = {}
    for (const field of SYNC_FIELDS.filter(isChanged)) {
      sent[field] = local[field]
      changes[field] = { value: JSON.parse(local[field]), changedAt: memory.changedAt[field] ?? now() }
    }
    const result = await send({ since: memory.version, changes }, options)
    // If applying has to wait, forget this answer; the next round repeats it.
    if (stopped || result.unchanged) return
    if (isBusy()) {
      retrySoon()
      return
    }
    merge(result, sent)
    runAgain ||= hasChanges()
  }

  async function sync(options) {
    if (stopped || awaitingChoice) return
    if (isBusy()) {
      retrySoon()
      return
    }
    if (running) {
      runAgain = true
      return
    }
    running = true
    onStatus('syncing')
    try {
      do {
        runAgain = false
        await (memory ? exchange(options) : firstSync(options))
      } while (runAgain && !stopped && !awaitingChoice)
      if (!stopped) onStatus(awaitingChoice ? 'choose' : 'synced')
    } catch (err) {
      if (!stopped) onStatus('offline', err)
    } finally {
      running = false
    }
  }

  if (memory) noteChanges()

  return {
    sync,
    hasChanges,
    // Call whenever this device's settings may have changed.
    setLocal(next) {
      const previous = local
      local = next
      if (memory) noteChanges(previous)
    },
    choose(useThisDevice) {
      const found = awaitingChoice
      if (!found) return undefined
      awaitingChoice = null
      if (useThisDevice) startFromThisDevice(found.version)
      else merge(found)
      return sync()
    },
    stop() {
      stopped = true
    },
  }
}

function readMemory(raw, userId) {
  if (!raw || raw.userId !== userId || !Number.isFinite(raw.version) || !raw.base || typeof raw.base !== 'object') return null
  const base = {}
  for (const field of SYNC_FIELDS) {
    if (typeof raw.base[field] !== 'string') continue
    try {
      base[field] = encodeField(field, JSON.parse(raw.base[field]))
    } catch {
      // Unreadable: treated as not synced yet.
    }
  }
  return { version: raw.version, base, changedAt: { ...raw.changedAt } }
}
