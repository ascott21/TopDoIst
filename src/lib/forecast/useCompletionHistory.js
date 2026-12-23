import { useEffect, useMemo, useRef, useState } from 'react'
import { fetchArchivedProjects, fetchCompletionEvents } from '../../api/todoist'
import { addDays, keyToDate } from './days'

// Requests to run at once: enough to be quick, without a burst that Todoist
// would answer with "too many requests".
const AT_ONCE = 4
// Picking a date changes it in steps (month, then day), so wait for a pause.
const PAUSE_MS = 300

// Runs `task` over the list, a few at a time.
async function forEachLimited(list, task) {
  const queue = [...list]
  const worker = async () => {
    while (queue.length) await task(queue.shift())
  }
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, list.length) }, worker))
}

// Everything you checked off from `from` to `to` (day keys, both included) in
// the given projects and in every archived one.
//
//   { events, archived: [{ id, name, count }], loading, progress, error }
//
// `events` maps a project's id to its activity log entries, or is null until
// they've all been read.
export function useCompletionHistory({ auth, userId, projectIds, range, refreshKey }) {
  const [state, setState] = useState({ key: null, events: null, archived: [], progress: null, error: null })
  const cacheRef = useRef(null)
  if (cacheRef.current?.auth !== auth || cacheRef.current?.refreshKey !== refreshKey) {
    cacheRef.current = { auth, refreshKey, archived: null, events: new Map() }
  }

  // Projects are fetched again every few seconds; only a real change counts.
  const idList = [...projectIds].sort().join(',')
  const key = range && userId && idList ? [range.from, range.to, idList, userId, refreshKey].join('|') : null

  useEffect(() => {
    if (!key) return
    let current = true
    const cache = cacheRef.current
    async function load() {
      setState((s) => ({ ...s, progress: null, error: null }))
      try {
        cache.archived ??= await fetchArchivedProjects(auth)
        const archived = cache.archived
        const ids = [...new Set([...idList.split(','), ...archived.map((p) => p.id)])]
        const from = keyToDate(range.from)
        const to = addDays(keyToDate(range.to), 1)
        const events = new Map()
        await forEachLimited(ids, async (projectId) => {
          if (!current) return
          const cacheKey = `${projectId}|${range.from}|${range.to}`
          if (!cache.events.has(cacheKey)) {
            cache.events.set(cacheKey, await fetchCompletionEvents(auth, { projectId, userId, from, to }))
          }
          events.set(projectId, cache.events.get(cacheKey))
          if (current) setState((s) => ({ ...s, progress: { done: events.size, of: ids.length } }))
        })
        if (current) setState({ key, events, archived, progress: null, error: null })
      } catch (error) {
        if (current) setState((s) => ({ ...s, progress: null, error }))
      }
    }
    const timer = setTimeout(load, PAUSE_MS)
    return () => {
      current = false
      clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auth, key])

  const ready = key !== null && state.key === key
  const archived = useMemo(
    () =>
      state.archived
        .map((p) => ({ id: p.id, name: p.name, count: state.events?.get(p.id)?.length ?? 0 }))
        .filter((p) => p.count > 0)
        .sort((a, b) => b.count - a.count),
    [state.archived, state.events],
  )
  return {
    events: ready ? state.events : null,
    archived: ready ? archived : [],
    loading: !ready && !state.error,
    progress: state.progress,
    error: state.error,
  }
}
