// Calendar-day helpers for the forecast. Everything is bucketed by local
// calendar day, keyed "YYYY-MM-DD", and day arithmetic goes through
// Date's local-time setters so DST changes never shift a day.

export function dayKey(date) {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export function keyToDate(key) {
  const [y, m, d] = key.split('-').map(Number)
  return new Date(y, m - 1, d)
}

export function startOfDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate())
}

export function addDays(date, n) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + n)
}

export function addDaysKey(key, n) {
  return dayKey(addDays(keyToDate(key), n))
}

// Whole calendar days from a to b (both local midnights or keys).
export function daysBetween(a, b) {
  const da = typeof a === 'string' ? keyToDate(a) : startOfDay(a)
  const db = typeof b === 'string' ? keyToDate(b) : startOfDay(b)
  return Math.round((Date.UTC(db.getFullYear(), db.getMonth(), db.getDate()) -
    Date.UTC(da.getFullYear(), da.getMonth(), da.getDate())) / 86400000)
}

export function daysInMonth(y, m /* 1-12 */) {
  return new Date(y, m, 0).getDate()
}

// "08:30" -> minutes after midnight (510). Bad input -> null.
export function parseClock(value) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value ?? '').trim())
  if (!match) return null
  const h = Number(match[1])
  const m = Number(match[2])
  if (h > 24 || m > 59) return null
  return h * 60 + m
}

export function atMinutes(day, minutes) {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, minutes)
}
