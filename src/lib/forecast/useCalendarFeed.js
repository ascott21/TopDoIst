import { useCallback, useEffect, useRef, useState } from 'react'
import { parseICS } from './ical'

// Calendars change far less often than tasks, and each fetch pulls the
// whole feed, so this refreshes every 10 minutes (while the tab is visible
// and the Forecast is open) rather than on the 15-second Todoist poll.
const REFRESH_MS = 10 * 60 * 1000

async function fetchCalendar(url) {
  const res = await fetch('/api/ical', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url }),
  })
  const text = await res.text()
  if (!res.ok) {
    // The calendar's own problems come as text to show; the server's don't.
    const isText = res.headers.get('content-type')?.startsWith('text/plain')
    throw new Error((isText && text) || `TopDoist's server had a problem (${res.status}).`)
  }
  return parseICS(text)
}

// { calendar, error, loading, fetchedAt, refresh }
export function useCalendarFeed(url, active) {
  // `url` records which address the loaded calendar came from, so changing
  // the address in settings never shows the old calendar's events.
  const empty = { url: null, calendar: null, error: '', loading: false, fetchedAt: null }
  const [state, setState] = useState(empty)
  const requestRef = useRef(0)

  const refresh = useCallback(async () => {
    const id = ++requestRef.current
    if (!url) {
      setState(empty)
      return
    }
    setState((s) => (s.url === url ? { ...s, loading: true } : { ...empty, url, loading: true }))
    try {
      const calendar = await fetchCalendar(url)
      if (id !== requestRef.current) return
      setState({ url, calendar, error: '', loading: false, fetchedAt: new Date() })
    } catch (err) {
      if (id !== requestRef.current) return
      // Keep the last good copy so a hiccup doesn't blank out the forecast.
      setState((s) => ({ ...s, error: err.message || "Couldn't load the calendar.", loading: false }))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url])

  useEffect(() => {
    if (!active || !url) return
    const stale = state.url !== url || !state.fetchedAt || Date.now() - state.fetchedAt.getTime() > REFRESH_MS
    if (stale) refresh()
    const id = setInterval(() => {
      if (document.visibilityState !== 'hidden') refresh()
    }, REFRESH_MS)
    return () => clearInterval(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, url, refresh])

  if (state.url !== url) return { ...empty, loading: state.loading, refresh }
  return { ...state, refresh }
}
