// A small iCalendar (RFC 5545) reader: enough to turn a Google, Outlook or
// iCloud "secret address" feed into concrete event occurrences for a date
// range. Handles line folding, time zones (TZID, UTC, floating, all-day),
// RRULE expansion (DAILY/WEEKLY/MONTHLY/YEARLY with INTERVAL, COUNT, UNTIL,
// BYDAY, BYMONTHDAY, BYMONTH, BYSETPOS), RDATE, EXDATE, and moved or
// cancelled single occurrences (RECURRENCE-ID).
//
// It also reads the two things that decide whether an event takes away
// work time: TRANSP (Busy/Free) and, when your address can be matched to
// an ATTENDEE, your response (declined / tentative / accepted).

import { normalizeZone, wallToInstant } from './timezone.js'

// ---- Civil (wall-calendar) dates: { y, m (1-12), d } ----------------------

function civilFromUtc(t) {
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() }
}
function addCivilDays(c, n) {
  return civilFromUtc(new Date(Date.UTC(c.y, c.m - 1, c.d + n)))
}
function weekdayOf(c) {
  return new Date(Date.UTC(c.y, c.m - 1, c.d)).getUTCDay() // 0 = Sunday
}
// Its midnight as if in UTC: a day's position in time, give or take a zone.
function civilTime(c) {
  return Date.UTC(c.y, c.m - 1, c.d)
}
function civilNum(c) {
  return c.y * 10000 + c.m * 100 + c.d
}
function civilKey(c) {
  return `${c.y}-${String(c.m).padStart(2, '0')}-${String(c.d).padStart(2, '0')}`
}
function dim(y, m) {
  return new Date(Date.UTC(y, m, 0)).getUTCDate()
}

const WEEKDAYS = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 }

// ---- Parsing ---------------------------------------------------------------

function unescapeText(value) {
  return value.replace(/\\([\\;,nN])/g, (_, ch) => (ch === 'n' || ch === 'N' ? '\n' : ch))
}

// "DTSTART;TZID=America/New_York:20261214T090000" -> { name, params, value }
function parseLine(line) {
  let i = 0
  let inQuotes = false
  let nameEnd = -1
  for (; i < line.length; i++) {
    const ch = line[i]
    if (ch === '"') inQuotes = !inQuotes
    else if (!inQuotes && (ch === ';' || ch === ':') && nameEnd === -1) nameEnd = i
    if (!inQuotes && ch === ':') break
  }
  if (i >= line.length) return null
  const head = line.slice(0, i)
  const value = line.slice(i + 1)
  const segments = []
  let current = ''
  inQuotes = false
  for (const ch of head) {
    if (ch === '"') inQuotes = !inQuotes
    if (ch === ';' && !inQuotes) {
      segments.push(current)
      current = ''
    } else current += ch
  }
  segments.push(current)
  const name = segments[0].toUpperCase()
  const params = {}
  for (const seg of segments.slice(1)) {
    const eq = seg.indexOf('=')
    if (eq > 0) params[seg.slice(0, eq).toUpperCase()] = seg.slice(eq + 1).replace(/^"|"$/g, '')
  }
  return { name, params, value }
}

// A DATE or DATE-TIME value -> { allDay, y, m, d, h, mi, s, zone }.
function parseDateValue(value, params, defaultZone) {
  const v = value.trim()
  if (params.VALUE === 'DATE' || /^\d{8}$/.test(v)) {
    const match = /^(\d{4})(\d{2})(\d{2})/.exec(v)
    if (!match) return null
    return { allDay: true, y: +match[1], m: +match[2], d: +match[3] }
  }
  const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/.exec(v)
  if (!match) return null
  const zone = match[7] ? 'UTC' : normalizeZone(params.TZID) ?? defaultZone
  return {
    allDay: false,
    y: +match[1],
    m: +match[2],
    d: +match[3],
    h: +match[4],
    mi: +match[5],
    s: +(match[6] ?? 0),
    zone,
  }
}

function dateValueToInstant(dv) {
  if (dv.allDay) return wallToInstant(dv.y, dv.m, dv.d) // local midnight
  return wallToInstant(dv.y, dv.m, dv.d, dv.h, dv.mi, dv.s, dv.zone)
}

// "PT1H30M", "P1D", "-PT15M", "P1W" -> ms
function parseDuration(value) {
  const match = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value.trim())
  if (!match) return null
  const [, sign, w, d, h, mi, s] = match
  const ms = ((+w || 0) * 7 * 86400 + (+d || 0) * 86400 + (+h || 0) * 3600 + (+mi || 0) * 60 + (+s || 0)) * 1000
  return sign === '-' ? -ms : ms
}

function parseRRule(value) {
  const rule = {}
  for (const part of value.split(';')) {
    const [k, v] = part.split('=')
    if (k && v !== undefined) rule[k.toUpperCase()] = v
  }
  const ints = (s) => (s ? s.split(',').map(Number).filter(Number.isFinite) : [])
  return {
    freq: rule.FREQ,
    interval: Math.max(1, Number(rule.INTERVAL) || 1),
    count: rule.COUNT ? Number(rule.COUNT) : null,
    until: rule.UNTIL ?? null,
    byDay: (rule.BYDAY ? rule.BYDAY.split(',') : [])
      .map((s) => /^([+-]?\d+)?(SU|MO|TU|WE|TH|FR|SA)$/.exec(s.trim().toUpperCase()))
      .filter(Boolean)
      .map((m) => ({ n: m[1] ? Number(m[1]) : 0, wd: WEEKDAYS[m[2]] })),
    byMonthDay: ints(rule.BYMONTHDAY),
    byMonth: ints(rule.BYMONTH),
    bySetPos: ints(rule.BYSETPOS),
    wkst: WEEKDAYS[(rule.WKST ?? 'MO').toUpperCase()] ?? 1,
  }
}

export function parseICS(text) {
  const lines = String(text).replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n')
  const calendar = { name: null, defaultZone: null, events: [] }
  const stack = []
  let event = null

  for (const raw of lines) {
    if (!raw.trim()) continue
    const line = parseLine(raw)
    if (!line) continue
    const { name, params, value } = line

    if (name === 'BEGIN') {
      stack.push(value.toUpperCase())
      if (value.toUpperCase() === 'VEVENT') {
        event = { attendees: [], exdates: [], rdates: [], rawStart: null, rawEnd: null }
      }
      continue
    }
    if (name === 'END') {
      const ended = stack.pop()
      if (ended === 'VEVENT' && event) {
        calendar.events.push(event)
        event = null
      }
      continue
    }

    const top = stack[stack.length - 1]
    if (top === 'VCALENDAR') {
      if (name === 'X-WR-CALNAME') calendar.name = unescapeText(value)
      if (name === 'X-WR-TIMEZONE') calendar.defaultZone = normalizeZone(value)
      continue
    }
    if (top !== 'VEVENT' || !event) continue // ignore VALARM, VTIMEZONE, etc.

    switch (name) {
      case 'UID':
        event.uid = value
        break
      case 'SUMMARY':
        event.summary = unescapeText(value)
        break
      case 'DTSTART':
        event.rawStart = { value, params }
        break
      case 'DTEND':
        event.rawEnd = { value, params }
        break
      case 'DURATION':
        event.duration = parseDuration(value)
        break
      case 'RRULE':
        event.rrule = parseRRule(value)
        break
      case 'EXDATE':
        for (const v of value.split(',')) event.exdates.push({ value: v, params })
        break
      case 'RDATE':
        for (const v of value.split(',')) event.rdates.push({ value: v, params })
        break
      case 'RECURRENCE-ID':
        event.rawRecurrenceId = { value, params }
        break
      case 'STATUS':
        event.status = value.toUpperCase()
        break
      case 'TRANSP':
        event.transp = value.toUpperCase()
        break
      case 'ATTENDEE':
        event.attendees.push({
          email: value.replace(/^mailto:/i, '').trim().toLowerCase(),
          partstat: (params.PARTSTAT ?? 'NEEDS-ACTION').toUpperCase(),
        })
        break
      case 'ORGANIZER':
        event.organizer = value.replace(/^mailto:/i, '').trim().toLowerCase()
        break
      default:
        break
    }
  }

  // Resolve date values now that the calendar's default zone is known.
  const zone = calendar.defaultZone
  for (const ev of calendar.events) {
    ev.start = ev.rawStart ? parseDateValue(ev.rawStart.value, ev.rawStart.params, zone) : null
    ev.end = ev.rawEnd ? parseDateValue(ev.rawEnd.value, ev.rawEnd.params, zone) : null
    ev.recurrenceId = ev.rawRecurrenceId
      ? parseDateValue(ev.rawRecurrenceId.value, ev.rawRecurrenceId.params, zone)
      : null
    ev.exdates = ev.exdates.map((x) => parseDateValue(x.value, x.params, zone)).filter(Boolean)
    ev.rdates = ev.rdates.map((x) => parseDateValue(x.value, x.params, zone)).filter(Boolean)
    if (ev.rrule?.until) {
      ev.rrule.untilValue = parseDateValue(ev.rrule.until, {}, zone)
    }
  }
  calendar.events = calendar.events.filter((ev) => ev.start)
  return calendar
}

// ---- Recurrence expansion --------------------------------------------------

function nthWeekdayOfMonth(y, m, wd, n) {
  const days = dim(y, m)
  if (n > 0) {
    const firstWd = weekdayOf({ y, m, d: 1 })
    const d = 1 + ((wd - firstWd + 7) % 7) + (n - 1) * 7
    return d <= days ? { y, m, d } : null
  }
  const lastWd = weekdayOf({ y, m, d: days })
  const d = days - ((lastWd - wd + 7) % 7) + (n + 1) * 7
  return d >= 1 ? { y, m, d } : null
}

function monthDayCandidates(y, m, rule, start) {
  const days = dim(y, m)
  if (rule.byMonthDay.length) {
    return rule.byMonthDay
      .map((v) => (v < 0 ? days + 1 + v : v))
      .filter((d) => d >= 1 && d <= days)
      .map((d) => ({ y, m, d }))
      .filter((c) => !rule.byDay.length || rule.byDay.some((b) => b.wd === weekdayOf(c)))
  }
  if (rule.byDay.length) {
    const out = []
    for (const { n, wd } of rule.byDay) {
      if (n) {
        const c = nthWeekdayOfMonth(y, m, wd, n)
        if (c) out.push(c)
      } else {
        for (let d = 1; d <= days; d++) if (weekdayOf({ y, m, d }) === wd) out.push({ y, m, d })
      }
    }
    return out
  }
  return start.d <= days ? [{ y, m, d: start.d }] : []
}

// Calls emit(civilDate) for each occurrence date in order, from `start`
// onward, until emit returns false or the period passes `lastCivil`.
function expandRule(rule, start, lastCivil, emit) {
  const lastNum = civilNum(lastCivil)
  const startNum = civilNum(start)
  const MAX_PERIODS = 50000

  for (let p = 0; p < MAX_PERIODS; p++) {
    let candidates = []
    let periodStart

    if (rule.freq === 'DAILY') {
      const c = addCivilDays(start, p * rule.interval)
      periodStart = c
      const okMonth = !rule.byMonth.length || rule.byMonth.includes(c.m)
      const okDay = !rule.byDay.length || rule.byDay.some((b) => b.wd === weekdayOf(c))
      const okMonthDay =
        !rule.byMonthDay.length ||
        rule.byMonthDay.some((v) => (v < 0 ? dim(c.y, c.m) + 1 + v : v) === c.d)
      if (okMonth && okDay && okMonthDay) candidates = [c]
    } else if (rule.freq === 'WEEKLY') {
      const weekStart = addCivilDays(start, -((weekdayOf(start) - rule.wkst + 7) % 7) + p * rule.interval * 7)
      periodStart = weekStart
      const wds = rule.byDay.length ? rule.byDay.map((b) => b.wd) : [weekdayOf(start)]
      candidates = wds
        .map((wd) => addCivilDays(weekStart, (wd - rule.wkst + 7) % 7))
        .filter((c) => !rule.byMonth.length || rule.byMonth.includes(c.m))
    } else if (rule.freq === 'MONTHLY') {
      const idx = start.m - 1 + p * rule.interval
      const y = start.y + Math.floor(idx / 12)
      const m = (idx % 12) + 1
      periodStart = { y, m, d: 1 }
      if (!rule.byMonth.length || rule.byMonth.includes(m)) candidates = monthDayCandidates(y, m, rule, start)
    } else if (rule.freq === 'YEARLY') {
      const y = start.y + p * rule.interval
      periodStart = { y, m: 1, d: 1 }
      const months = rule.byMonth.length ? rule.byMonth : [start.m]
      for (const m of months) {
        if (!rule.byMonthDay.length && !rule.byDay.length) {
          if (start.d <= dim(y, m)) candidates.push({ y, m, d: start.d })
        } else candidates.push(...monthDayCandidates(y, m, rule, start))
      }
    } else {
      return // unsupported (SECONDLY/MINUTELY/HOURLY): just the first instance
    }

    if (civilNum(periodStart) > lastNum) return

    const seen = new Set()
    candidates = candidates
      .filter((c) => {
        const k = civilNum(c)
        if (seen.has(k)) return false
        seen.add(k)
        return true
      })
      .sort((a, b) => civilNum(a) - civilNum(b))

    if (rule.bySetPos.length) {
      candidates = rule.bySetPos
        .map((pos) => candidates[pos > 0 ? pos - 1 : candidates.length + pos])
        .filter(Boolean)
        .sort((a, b) => civilNum(a) - civilNum(b))
    }

    for (const c of candidates) {
      if (civilNum(c) < startNum) continue
      if (emit(c) === false) return
    }
  }
}

// Which response is yours: matched by address (from settings, or the feed's
// own name when it's an email address, as Google's primary calendars are).
function selfPartstat(ev, selfEmails) {
  if (!selfEmails.size) return null
  if (ev.organizer && selfEmails.has(ev.organizer)) return 'ACCEPTED'
  const mine = ev.attendees.find((a) => selfEmails.has(a.email))
  return mine ? mine.partstat : null
}

function occurrenceKey(dv) {
  return dv.allDay ? civilKey(dv) : String(dateValueToInstant(dv))
}

// Expands every event into the occurrences overlapping [rangeStart, rangeEnd)
// (epoch ms). Each occurrence:
//   { id, uid, summary, allDay, start, end, transp, status, partstat }
// All-day events span local midnights (end exclusive).
export function expandCalendar(calendar, { rangeStart, rangeEnd, selfEmails = [] }) {
  const selves = new Set(selfEmails.map((e) => e.trim().toLowerCase()).filter(Boolean))
  if (calendar.name && calendar.name.includes('@')) selves.add(calendar.name.trim().toLowerCase())

  // Occurrences replaced by a RECURRENCE-ID override (moved, edited, or
  // cancelled), keyed by UID -> set of original-occurrence keys.
  const overridden = new Map()
  for (const ev of calendar.events) {
    if (!ev.recurrenceId || !ev.uid) continue
    if (!overridden.has(ev.uid)) overridden.set(ev.uid, new Set())
    // occurrenceKey is the exact start for a timed RECURRENCE-ID, or the
    // calendar day for a date-only one (which some exporters write even for
    // a timed series; matched by day below).
    overridden.get(ev.uid).add(occurrenceKey(ev.recurrenceId))
  }

  const lastCivil = civilFromUtc(new Date(rangeEnd + 86400000))
  // Feeds go back years, and working out exact times (time zones) is the slow
  // part, so anything clearly over before the range is skipped by its date.
  // Two days' margin covers any time zone.
  const isLongPast = (endDay) => endDay < rangeStart - 2 * 86400000
  const out = []

  for (const ev of calendar.events) {
    if (ev.status === 'CANCELLED') continue
    const repeats = Boolean(ev.rrule) && !ev.recurrenceId
    const startDay = civilTime(ev.start)
    if (!repeats && isLongPast(ev.end ? Math.max(startDay, civilTime(ev.end)) : startDay + Math.max(0, ev.duration ?? 86400000))) continue
    const startInstant = dateValueToInstant(ev.start)
    let durationMs
    if (ev.end) durationMs = dateValueToInstant(ev.end) - startInstant
    else if (ev.duration != null) durationMs = ev.duration
    else durationMs = ev.start.allDay ? 86400000 : 0
    if (!(durationMs >= 0)) durationMs = 0

    const base = {
      uid: ev.uid ?? null,
      summary: ev.summary ?? '(no title)',
      allDay: ev.start.allDay,
      transp: ev.transp ?? (ev.start.allDay ? 'TRANSPARENT' : 'OPAQUE'),
      status: ev.status ?? 'CONFIRMED',
      partstat: selfPartstat(ev, selves),
    }

    const push = (dv) => {
      const start = dateValueToInstant(dv)
      // All-day spans are whole local days, so add days rather than ms
      // (a DST change would otherwise shift the end by an hour).
      const end = dv.allDay
        ? wallToInstant(dv.y, dv.m, dv.d + Math.max(1, Math.round(durationMs / 86400000)))
        : start + durationMs
      if (end <= rangeStart || start >= rangeEnd) return
      out.push({ ...base, id: `${ev.uid ?? summaryHash(base.summary)}@${start}`, start, end })
    }

    if (!repeats) {
      push(ev.start)
      continue
    }

    const exKeys = new Set()
    for (const ex of ev.exdates) exKeys.add(occurrenceKey(ex))
    const overrides = overridden.get(ev.uid) ?? new Set()
    const until = ev.rrule.untilValue
    const untilNum = until ? (until.allDay ? civilNum(until) : dateValueToInstant(until)) : null
    let count = 0

    expandRule(ev.rrule, { y: ev.start.y, m: ev.start.m, d: ev.start.d }, lastCivil, (c) => {
      count++
      if (ev.rrule.count && count > ev.rrule.count) return false
      if (isLongPast(civilTime(c) + durationMs)) return true
      const dv = { ...ev.start, y: c.y, m: c.m, d: c.d }
      const instant = dateValueToInstant(dv)
      if (untilNum !== null) {
        if (until.allDay ? civilNum(c) > untilNum : instant > untilNum) return false
      }
      if (instant >= rangeEnd) return false
      // Matched by exact start, or by calendar day when the EXDATE /
      // RECURRENCE-ID was written as a bare date.
      const key = occurrenceKey(dv)
      const day = civilKey(dv)
      if (exKeys.has(key) || exKeys.has(day) || overrides.has(key) || overrides.has(day)) return true
      push(dv)
      return true
    })

    for (const rd of ev.rdates) {
      const dv = rd.allDay === ev.start.allDay ? rd : { ...ev.start, y: rd.y, m: rd.m, d: rd.d }
      if (!overrides.has(occurrenceKey(dv))) push(dv)
    }
  }

  out.sort((a, b) => a.start - b.start)
  return out
}

function summaryHash(s) {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0
  return `evt${h}`
}

// Whether a title has one of the phrases that mark time blocked for tasks.
export function isFocusTitle(title, focusPhrases = []) {
  const text = title.toLowerCase()
  return focusPhrases.some((phrase) => phrase && text.includes(phrase.toLowerCase()))
}

// Whether an occurrence takes away work time, and why (for display).
//   { busy: boolean, reason: string }
export function classifyEvent(occ, { focusPhrases }) {
  if (isFocusTitle(occ.summary, focusPhrases)) return { busy: false, reason: 'task time' }
  if (occ.status === 'CANCELLED') return { busy: false, reason: 'cancelled' }
  if (occ.partstat === 'DECLINED') return { busy: false, reason: 'declined' }
  if (occ.transp === 'TRANSPARENT') return { busy: false, reason: 'free' }
  if (occ.partstat === 'TENTATIVE' || occ.status === 'TENTATIVE') return { busy: true, reason: 'tentative' }
  if (occ.partstat === 'NEEDS-ACTION') return { busy: true, reason: 'not answered' }
  return { busy: true, reason: 'busy' }
}
