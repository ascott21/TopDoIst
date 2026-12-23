// POST /api/ical  { url: "<private iCal address>" } -> the feed's text
//
// Only for people signed in with Todoist, so nobody else can use it to fetch
// things at our expense. Problems come back as plain text for the Forecast to
// show. What it will and won't fetch is in ../_icalProxy.js.
import { proxyIcal } from '../_icalProxy.js'
import { plainText, isOwnPost } from './http.js'
import { findSession } from './auth.js'

export async function calendar(request, deps) {
  if (!isOwnPost(request)) return plainText(403, 'Calendars can only be loaded from TopDoist itself.')
  if (deps.config.problems.length) return plainText(503, "Sign-in isn't set up on this site, so it can't load calendars.")
  if (!(await findSession(request, deps))) return plainText(401, 'Sign in with Todoist to load your calendar.')
  return loadCalendar(request, deps)
}

// Without the sign-in check: also used by `npm run dev`, where you may only
// have a pasted API token (see vite.config.js).
export async function loadCalendar(request, { fetch = globalThis.fetch } = {}) {
  const body = await request.json().catch(() => null)
  const { status, body: text, contentType } = await proxyIcal(body?.url, fetch)
  return plainText(status, text, contentType)
}
