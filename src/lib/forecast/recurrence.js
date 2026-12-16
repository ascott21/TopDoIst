// Projects a recurring Todoist task's future occurrences.
//
// Todoist's API only exposes the *next* occurrence (due.date) plus the
// plain-English rule the user typed (due.string, e.g. "every other monday
// at 12pm"). To forecast weeks ahead, this reads that rule back into a
// matcher and walks forward day by day from the current due date.
//
// Supported (English): every day / N days / weekday / workday / weekend;
// every week / N weeks / other week, optionally "on" weekdays; every
// <weekday list> ("every mon, wed and fri", "every other tuesday"); every
// month / N months; every 15th / 1st and 15th / last day / last workday;
// every 1st|2nd|3rd|4th|last <weekday>; every year / N years; every
// <month> <day> ("every dec 31", "every 31 dec"). "every!" (repeat from
// completion) is projected as if each one is finished on time. Times ("at
// 4pm"), "starting …" clauses and a parseable "until/ending <date>" are
// handled. Anything else returns null and is listed in the Forecast as
// "couldn't expand" rather than silently dropped.

import { addDays, daysBetween, daysInMonth, dayKey, keyToDate } from './days.js'

const WEEKDAY_NAMES = {
  sun: 0, sunday: 0, sundays: 0,
  mon: 1, monday: 1, mondays: 1,
  tue: 2, tues: 2, tuesday: 2, tuesdays: 2,
  wed: 3, weds: 3, wednesday: 3, wednesdays: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4, thursdays: 4,
  fri: 5, friday: 5, fridays: 5,
  sat: 6, saturday: 6, saturdays: 6,
}

const MONTH_NAMES = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8,
  sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11,
  dec: 12, december: 12,
}

const ORDINAL_WORDS = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, last: -1 }

function count(word) {
  if (word === 'other') return 2
  const n = Number(word)
  return Number.isInteger(n) && n > 0 ? n : null
}

function ordinal(word) {
  if (word in ORDINAL_WORDS) return ORDINAL_WORDS[word]
  const m = /^(\d+)(st|nd|rd|th)?$/.exec(word)
  return m ? Number(m[1]) : null
}

// "mon, wed and fri" -> [1, 3, 5], or null if any part isn't a weekday.
function weekdayList(text) {
  const parts = text.split(/\s*(?:,|\band\b|&|\/)\s*/).filter(Boolean)
  if (!parts.length) return null
  const out = []
  for (const p of parts) {
    if (!(p in WEEKDAY_NAMES)) return null
    out.push(WEEKDAY_NAMES[p])
  }
  return [...new Set(out)]
}

// "dec 31", "31 dec", "december 31st", "12/31" -> { month, day }
function monthDay(text) {
  let m = /^([a-z]+)\.? (\d{1,2})(st|nd|rd|th)?$/.exec(text)
  if (m && m[1] in MONTH_NAMES) return { month: MONTH_NAMES[m[1]], day: Number(m[2]) }
  m = /^(\d{1,2})(st|nd|rd|th)? (of )?([a-z]+)\.?$/.exec(text)
  if (m && m[4] in MONTH_NAMES) return { month: MONTH_NAMES[m[4]], day: Number(m[1]) }
  m = /^(\d{1,2})\/(\d{1,2})$/.exec(text)
  if (m) return { month: Number(m[1]), day: Number(m[2]) }
  return null
}

// "jan 15", "jan 15 2027", "2027-01-15", "1/15/2027" -> "YYYY-MM-DD" (or
// null). A date with no year is the next one on or after `reference`.
function parseEndDate(text, reference) {
  const withYear = (month, day, year) => {
    if (year) return dayKey(new Date(year, month - 1, day))
    const thisYear = dayKey(new Date(reference.getFullYear(), month - 1, day))
    return thisYear >= dayKey(reference) ? thisYear : dayKey(new Date(reference.getFullYear() + 1, month - 1, day))
  }
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text)
  if (m) return `${m[1]}-${m[2]}-${m[3]}`
  m = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/.exec(text)
  if (m) {
    const y = m[3] ? (m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3])) : null
    return withYear(Number(m[1]), Number(m[2]), y)
  }
  m = /^(.*?)(?:,)? (\d{4})$/.exec(text)
  const md = monthDay(m ? m[1] : text)
  if (md) return withYear(md.month, md.day, m ? Number(m[2]) : null)
  return null
}

// Strips times, "starting …" and "until …" clauses. Returns { body, until }
// with until: undefined (none), a "YYYY-MM-DD" key, or null (unreadable).
function stripClauses(text, reference) {
  let s = ` ${text} `
  let until
  const end = /\s(?:until|ending|end|through)\s+(.+?)\s*$/.exec(s)
  if (end) {
    until = parseEndDate(end[1].replace(/\s+at\s+.*$/, '').trim(), reference)
    s = s.slice(0, end.index)
  }
  s = s.replace(/\s(?:starting|from|beginning)\s+.*$/, ' ')
  s = s.replace(/\s(?:at\s+)?(?:\d{1,2}(?::\d{2})?\s*(?:am|pm)|\d{1,2}:\d{2}|noon|midnight)\b/g, ' ')
  s = s.replace(/\sat\s*$/, ' ')
  return { body: s.replace(/\s+/g, ' ').trim(), until }
}

// Parses a due.string into a rule object, or null when unsupported.
// `reference` (normally today) resolves end dates written without a year.
export function parseRecurrence(dueString, reference = new Date()) {
  if (!dueString) return null
  let s = dueString.toLowerCase().trim().replace(/[.;]+$/, '')
  s = s.replace(/^every!\s*/, 'every ').replace(/^(?:after|every)\s+/, '')
  if (/\b(hour|hours|minute|minutes|min|mins)\b/.test(s)) return null
  if (/\bfor \d+\b/.test(s)) return null

  const { body, until } = stripClauses(s, reference)
  if (until === null) return null
  const rule = parseBody(body)
  if (!rule) return null
  return { ...rule, until: until ?? null }
}

function parseBody(b) {
  let m

  if (/^(day|daily)$/.test(b)) return { kind: 'days', n: 1 }
  if ((m = /^(\d+|other) days?$/.exec(b))) return count(m[1]) && { kind: 'days', n: count(m[1]) }
  if (/^(weekday|workday|work day|week day|business day)s?$/.test(b)) return { kind: 'weekdays', n: 1, days: [1, 2, 3, 4, 5] }
  if (/^weekend( day)?s?$/.test(b)) return { kind: 'weekdays', n: 1, days: [0, 6] }

  if (/^(week|weekly)$/.test(b)) return { kind: 'weeks', n: 1 }
  if ((m = /^(\d+|other) weeks?$/.exec(b))) return count(m[1]) && { kind: 'weeks', n: count(m[1]) }
  if ((m = /^(?:(\d+|other) )?weeks? (?:on )?(.+)$/.exec(b))) {
    const days = weekdayList(m[2])
    const n = m[1] ? count(m[1]) : 1
    if (days && n) return { kind: 'weekdays', n, days }
  }
  if ((m = /^(other )?(.+)$/.exec(b))) {
    const days = weekdayList(m[2])
    if (days) return { kind: 'weekdays', n: m[1] ? 2 : 1, days }
  }

  if (/^(month|monthly)$/.test(b)) return { kind: 'months', n: 1 }
  if ((m = /^(\d+|other) months?$/.exec(b))) return count(m[1]) && { kind: 'months', n: count(m[1]) }

  // "last day", "last day of the month", "last workday"
  if ((m = /^(?:(\d+|other) months? on )?(?:the )?last (day|workday|work day|weekday|business day)(?: of (?:the |each |every )?month)?$/.exec(b))) {
    const n = m[1] ? count(m[1]) : 1
    return m[2] === 'day' ? { kind: 'monthDays', n, days: [-1] } : { kind: 'lastWorkday', n }
  }
  if ((m = /^(?:(\d+|other) months? on )?(?:the )?first (workday|work day|weekday|business day)(?: of (?:the |each |every )?month)?$/.exec(b))) {
    return { kind: 'firstWorkday', n: m[1] ? count(m[1]) : 1 }
  }

  // "15th", "1st and 15th", "month on the 15th", "2 months on the 1st"
  if ((m = /^(?:(\d+|other) months? on |month on )?(?:the )?((?:\d{1,2}(?:st|nd|rd|th)?)(?:\s*(?:,|and|&)\s*\d{1,2}(?:st|nd|rd|th)?)*)(?: (?:day )?of (?:the |each |every )?month)?$/.exec(b))) {
    const days = m[2].split(/\s*(?:,|and|&)\s*/).map((x) => parseInt(x, 10))
    // A bare number with no suffix is ambiguous with "every 3" — require a
    // suffix or the "of the month"/"month on" wording.
    const hasSuffix = /\d(st|nd|rd|th)/.test(m[2]) || /month/.test(b)
    if (hasSuffix && days.every((d) => d >= 1 && d <= 31)) return { kind: 'monthDays', n: m[1] ? count(m[1]) : 1, days }
  }

  // "1st tuesday", "last fri", "third wednesday of the month"
  if ((m = /^(?:(\d+|other) months? on )?(?:the )?(\S+) ([a-z]+)(?: of (?:the |each |every )?month)?$/.exec(b))) {
    const nth = ordinal(m[2])
    const wd = WEEKDAY_NAMES[m[3]]
    if (nth !== null && wd !== undefined && nth !== 0 && nth <= 5) {
      return { kind: 'nthWeekday', n: m[1] ? count(m[1]) : 1, nth, weekday: wd }
    }
  }

  if (/^(year|yearly|annually|annual)$/.test(b)) return { kind: 'years', n: 1 }
  if ((m = /^(\d+|other) years?$/.exec(b))) return count(m[1]) && { kind: 'years', n: count(m[1]) }
  const md = monthDay(b.replace(/^year on /, ''))
  if (md && md.month >= 1 && md.month <= 12 && md.day >= 1 && md.day <= 31) {
    return { kind: 'yearDate', n: 1, month: md.month, day: md.day }
  }

  return null
}

// Monday-based week index, so "every other monday" alternates weeks.
function weekIndex(date) {
  const monday = addDays(date, -((date.getDay() + 6) % 7))
  return Math.round(daysBetween(new Date(2000, 0, 3), monday) / 7) // 2000-01-03 was a Monday
}

function monthIndex(date) {
  return date.getFullYear() * 12 + date.getMonth()
}

function isWorkday(date) {
  const wd = date.getDay()
  return wd >= 1 && wd <= 5
}

function matches(rule, date, anchor) {
  const d = date.getDate()
  const wd = date.getDay()
  const dim = daysInMonth(date.getFullYear(), date.getMonth() + 1)
  const monthsApart = monthIndex(date) - monthIndex(anchor)
  switch (rule.kind) {
    case 'days':
      return daysBetween(anchor, date) % rule.n === 0
    case 'weekdays':
      return rule.days.includes(wd) && (weekIndex(date) - weekIndex(anchor)) % rule.n === 0
    case 'weeks':
      return wd === anchor.getDay() && (weekIndex(date) - weekIndex(anchor)) % rule.n === 0
    case 'months':
      return monthsApart % rule.n === 0 && d === Math.min(anchor.getDate(), dim)
    case 'monthDays':
      return monthsApart % rule.n === 0 && rule.days.some((x) => (x < 0 ? dim + 1 + x : Math.min(x, dim)) === d)
    case 'lastWorkday': {
      if (monthsApart % rule.n !== 0 || !isWorkday(date)) return false
      for (let x = d + 1; x <= dim; x++) if (isWorkday(new Date(date.getFullYear(), date.getMonth(), x))) return false
      return true
    }
    case 'firstWorkday': {
      if (monthsApart % rule.n !== 0 || !isWorkday(date)) return false
      for (let x = 1; x < d; x++) if (isWorkday(new Date(date.getFullYear(), date.getMonth(), x))) return false
      return true
    }
    case 'nthWeekday':
      if (monthsApart % rule.n !== 0 || wd !== rule.weekday) return false
      return rule.nth > 0 ? Math.ceil(d / 7) === rule.nth : d + 7 > dim
    case 'years':
      return (date.getFullYear() - anchor.getFullYear()) % rule.n === 0 &&
        date.getMonth() === anchor.getMonth() &&
        d === Math.min(anchor.getDate(), dim)
    case 'yearDate':
      return date.getMonth() + 1 === rule.month && d === Math.min(rule.day, dim)
    default:
      return false
  }
}

// Occurrence day keys strictly after `fromKey` (the current due date) and
// up to `throughKey`, in order.
export function nextOccurrences(rule, fromKey, throughKey) {
  const anchor = keyToDate(fromKey)
  const end = keyToDate(rule.until && rule.until < throughKey ? rule.until : throughKey)
  const out = []
  for (let date = addDays(anchor, 1); date <= end; date = addDays(date, 1)) {
    if (matches(rule, date, anchor)) out.push(dayKey(date))
  }
  return out
}
