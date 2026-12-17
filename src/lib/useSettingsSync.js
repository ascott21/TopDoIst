import { useEffect, useRef, useState } from 'react'
import { postToServer, SignedOutError } from '../api/session'
import { createSettingsSync } from './settingsSync'
import { encodeAll } from './syncedSettings'

const MEMORY_KEY = 'topdoist:sync'
// Long enough to gather up a slider being dragged.
const SEND_DELAY_MS = 800
const BUSY_RETRY_MS = 1500
const CHECK_INTERVAL_MS = 60 * 1000

function loadMemory() {
  try {
    return JSON.parse(localStorage.getItem(MEMORY_KEY))
  } catch {
    return null
  }
}

function saveMemory(memory) {
  try {
    localStorage.setItem(MEMORY_KEY, JSON.stringify(memory))
  } catch {
    // ignore storage failures
  }
}

// After signing out, settings here can change without being tracked, so the
// next sign-in starts with a fresh comparison.
export function forgetSync() {
  try {
    localStorage.removeItem(MEMORY_KEY)
  } catch {
    // ignore storage failures
  }
}

// Syncs `values` while there's a `userId` (signed in). `values` must keep its
// identity until a setting changes. Returns { status, lastSyncedAt, choose }.
export function useSettingsSync({ userId, values, onApply, isBusy, onSignedOut }) {
  const [state, setState] = useState({ status: 'off', lastSyncedAt: null })
  const engineRef = useRef(null)
  const latest = useRef()
  latest.current = { values, onApply, isBusy, onSignedOut }

  useEffect(() => {
    if (!userId) {
      setState({ status: 'off', lastSyncedAt: null })
      return
    }
    let retryTimer = null
    const engine = createSettingsSync({
      userId,
      local: encodeAll(latest.current.values),
      load: loadMemory,
      save: saveMemory,
      send: (body, options) => postToServer('/api/settings', body, options),
      apply: (changes) => latest.current.onApply(changes),
      isBusy: () => latest.current.isBusy(),
      retrySoon: () => {
        clearTimeout(retryTimer)
        retryTimer = setTimeout(() => engine.sync(), BUSY_RETRY_MS)
      },
      onStatus: (status, err) => {
        setState((prev) => ({ status, lastSyncedAt: status === 'synced' ? new Date() : prev.lastSyncedAt }))
        if (err instanceof SignedOutError) latest.current.onSignedOut()
      },
    })
    engineRef.current = engine
    engine.sync()

    const check = () => document.visibilityState !== 'hidden' && engine.sync()
    // Leaving: send right away, in a request that outlives the page.
    const handleVisibility = () => {
      if (document.visibilityState !== 'hidden') engine.sync()
      else if (engine.hasChanges()) engine.sync({ keepalive: true })
    }
    const timer = setInterval(check, CHECK_INTERVAL_MS)
    document.addEventListener('visibilitychange', handleVisibility)
    window.addEventListener('online', check)
    return () => {
      engine.stop()
      engineRef.current = null
      clearInterval(timer)
      clearTimeout(retryTimer)
      document.removeEventListener('visibilitychange', handleVisibility)
      window.removeEventListener('online', check)
    }
  }, [userId])

  useEffect(() => {
    const engine = engineRef.current
    if (!engine) return
    engine.setLocal(encodeAll(values))
    if (!engine.hasChanges()) return
    const timer = setTimeout(() => engine.sync(), SEND_DELAY_MS)
    return () => clearTimeout(timer)
  }, [values])

  return { ...state, choose: (useThisDevice) => engineRef.current?.choose(useThisDevice) }
}
