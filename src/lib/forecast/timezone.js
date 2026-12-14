// Converts a wall-clock time in a named time zone ("9:00 in
// America/Chicago") to an instant, using only the browser's Intl data.
// iCal feeds name the zone of each event's start time; recurring events
// repeat at the same *wall* time across DST changes, so expansion works in
// wall time and converts each occurrence separately.

// Outlook/Exchange feeds use Windows zone names rather than IANA ones.
const WINDOWS_ZONES = {
  'eastern standard time': 'America/New_York',
  'us eastern standard time': 'America/Indiana/Indianapolis',
  'central standard time': 'America/Chicago',
  'mountain standard time': 'America/Denver',
  'us mountain standard time': 'America/Phoenix',
  'pacific standard time': 'America/Los_Angeles',
  'alaskan standard time': 'America/Anchorage',
  'hawaiian standard time': 'Pacific/Honolulu',
  'atlantic standard time': 'America/Halifax',
  'gmt standard time': 'Europe/London',
  'greenwich standard time': 'Atlantic/Reykjavik',
  'w. europe standard time': 'Europe/Berlin',
  'romance standard time': 'Europe/Paris',
  'central europe standard time': 'Europe/Budapest',
  'utc': 'UTC',
  'coordinated universal time': 'UTC',
}

const formatterCache = new Map()

function formatterFor(zone) {
  if (!formatterCache.has(zone)) {
    let fmt = null
    try {
      fmt = new Intl.DateTimeFormat('en-US', {
        timeZone: zone,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    } catch {
      fmt = null // unknown zone
    }
    formatterCache.set(zone, fmt)
  }
  return formatterCache.get(zone)
}

// Turns whatever a feed put in TZID into a zone Intl understands, or null
// (meaning: treat the time as local).
export function normalizeZone(tzid) {
  if (!tzid) return null
  let zone = String(tzid).replace(/^"|"$/g, '').replace(/^\/+/, '').trim()
  // Some exporters prefix a vendor path, e.g. "/mozilla.org/20050126_1/America/New_York".
  const iana = /([A-Za-z_]+\/[A-Za-z_+\-0-9]+(?:\/[A-Za-z_+\-0-9]+)?)$/.exec(zone)
  if (formatterFor(zone)) return zone
  const mapped = WINDOWS_ZONES[zone.toLowerCase()]
  if (mapped && formatterFor(mapped)) return mapped
  if (iana && formatterFor(iana[1])) return iana[1]
  return null
}

function offsetMs(instantMs, zone) {
  const fmt = formatterFor(zone)
  const parts = {}
  for (const p of fmt.formatToParts(new Date(instantMs))) parts[p.type] = p.value
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour) % 24,
    Number(parts.minute),
    Number(parts.second),
  )
  return asUtc - Math.floor(instantMs / 1000) * 1000
}

// Wall time (month 1-12) in `zone` -> epoch ms. A null zone means local time.
export function wallToInstant(y, mo, d, h = 0, mi = 0, s = 0, zone = null) {
  if (!zone) return new Date(y, mo - 1, d, h, mi, s).getTime()
  if (zone === 'UTC') return Date.UTC(y, mo - 1, d, h, mi, s)
  const guess = Date.UTC(y, mo - 1, d, h, mi, s)
  const first = offsetMs(guess, zone)
  let instant = guess - first
  const second = offsetMs(instant, zone)
  if (second !== first) instant = guess - second
  return instant
}
