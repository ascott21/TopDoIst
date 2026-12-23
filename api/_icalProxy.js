// Fetches a calendar's private iCal (.ics) feed on the browser's behalf.
//
// Calendar providers don't send CORS headers on their iCal feeds, so the
// browser can't read one directly. It's deliberately narrow: it only fetches
// from known calendar hosts (so it can't be used as an open proxy), only over
// HTTPS, never caches, and never logs the URL (a private iCal address is a secret:
// anyone holding it can read the calendar). The URL arrives in a POST body
// rather than a query string for the same reason — query strings end up in
// request logs.
//
// Who may use it is decided in _server/calendar.js.

const ALLOWED_HOSTS = [
  /^calendar\.google\.com$/,
  /^([a-z0-9-]+\.)*googleusercontent\.com$/,
  /^outlook\.office365\.com$/,
  /^outlook\.office\.com$/,
  /^outlook\.live\.com$/,
  /^([a-z0-9-]+\.)*icloud\.com$/,
]

const MAX_BYTES = 10 * 1024 * 1024
const MAX_REDIRECTS = 3
const TIMEOUT_MS = 15000

function checkUrl(raw) {
  let url
  try {
    // webcal:// is just https:// with a different scheme name.
    url = new URL(String(raw).trim().replace(/^webcals?:\/\//i, 'https://'))
  } catch {
    return { error: "That doesn't look like a URL." }
  }
  if (url.protocol !== 'https:') return { error: 'The calendar address must start with https:// (or webcal://).' }
  if (!ALLOWED_HOSTS.some((re) => re.test(url.hostname))) {
    return { error: `Calendars from ${url.hostname} aren't supported. Use a Google, Outlook or iCloud iCal address.` }
  }
  return { url }
}

// Returns { status, body, contentType }.
export async function proxyIcal(rawUrl, fetch = globalThis.fetch) {
  if (!rawUrl) return { status: 400, body: 'Missing calendar URL.' }
  let { url, error } = checkUrl(rawUrl)
  if (error) return { status: 400, body: error }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    let res
    for (let hop = 0; ; hop++) {
      res = await fetch(url, {
        redirect: 'manual',
        signal: controller.signal,
        headers: { Accept: 'text/calendar, */*;q=0.5', 'User-Agent': 'TopDoist calendar sync' },
      })
      if (res.status < 300 || res.status >= 400) break
      if (hop >= MAX_REDIRECTS) return { status: 502, body: 'The calendar address redirected too many times.' }
      const next = checkUrl(new URL(res.headers.get('location') ?? '', url).toString())
      if (next.error) return { status: 502, body: 'The calendar address redirected somewhere unexpected.' }
      url = next.url
    }

    if (res.status === 401 || res.status === 403 || res.status === 404) {
      return {
        status: 502,
        body: `The calendar refused the request (${res.status}). The secret address may have been reset, or your organization may not allow it.`,
      }
    }
    if (!res.ok) return { status: 502, body: `The calendar returned an error (${res.status}).` }

    const text = await readUpTo(res, MAX_BYTES)
    if (text === null) return { status: 502, body: 'That calendar feed is too large.' }
    if (!text.includes('BEGIN:VCALENDAR')) {
      return { status: 502, body: "That address didn't return an iCal feed. Make sure it's the secret address in iCal format." }
    }
    return { status: 200, body: text, contentType: 'text/calendar; charset=utf-8' }
  } catch (err) {
    if (err?.name === 'AbortError') return { status: 504, body: 'The calendar took too long to respond.' }
    return { status: 502, body: "Couldn't reach the calendar." }
  } finally {
    clearTimeout(timer)
  }
}

// The body as text, or null as soon as it passes `maxBytes`, without
// downloading the rest.
async function readUpTo(res, maxBytes) {
  if (Number(res.headers.get('content-length')) > maxBytes) {
    await res.body?.cancel()
    return null
  }
  const decoder = new TextDecoder()
  let size = 0
  let text = ''
  for await (const chunk of res.body ?? []) {
    size += chunk.byteLength
    if (size > maxBytes) return null // leaving the loop stops the download
    text += decoder.decode(chunk, { stream: true })
  }
  return text + decoder.decode()
}
