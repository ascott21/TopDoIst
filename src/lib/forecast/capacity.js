// How many hours of each day are actually available for task work:
//
//   work hours (per weekday, from settings; today starts from "now")
//   − meetings (busy calendar events, overlaps merged so they aren't double-counted)
//   − short gaps (free stretches under the minimum usable gap)
//   − reserved time (lunch etc., whenever it fits)
//   = task capacity

import { addDays, atMinutes, dayKey, parseClock } from './days.js'
import { classifyEvent } from './ical.js'

const MS_PER_MIN = 60000

function mergeIntervals(intervals) {
  const sorted = intervals.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0])
  const out = []
  for (const [a, b] of sorted) {
    const last = out[out.length - 1]
    if (last && a <= last[1]) last[1] = Math.max(last[1], b)
    else out.push([a, b])
  }
  return out
}

// Returns one entry per day from `firstDay` for `dayCount` days:
//   { key, date, isWorkday, workMinutes, meetingMinutes, gapMinutes,
//     reservedMinutes, capacityHours, events: [{ ...occurrence, busy, reason }] }
//
// `classify` decides which events are busy; Look back passes its own.
export function computeDayCapacities({
  firstDay,
  dayCount,
  now,
  occurrences,
  settings,
  classify = (occ) => classifyEvent(occ, settings),
}) {
  const reservedPerDay = settings.reserves.reduce((sum, r) => sum + (Number(r.minutes) || 0), 0)
  const classified = occurrences.map((occ) => ({ ...occ, ...classify(occ) }))
  const days = []

  for (let i = 0; i < dayCount; i++) {
    const date = addDays(firstDay, i)
    const key = dayKey(date)
    const dayStart = date.getTime()
    const dayEnd = addDays(date, 1).getTime()
    const hours = settings.workHours[date.getDay()]
    const startMin = parseClock(hours.start)
    const endMin = parseClock(hours.end)
    const isWorkday = hours.enabled && startMin !== null && endMin !== null && endMin > startMin

    // Events touching this calendar day, for display and busy time. Once one
    // is over it's dropped: today only counts (and lists) what's left.
    const from = Math.max(dayStart, now.getTime())
    const events = classified.filter((e) => e.start < dayEnd && e.end > from)

    const entry = {
      key,
      date,
      isWorkday,
      workMinutes: 0,
      meetingMinutes: 0,
      gapMinutes: 0,
      reservedMinutes: 0,
      capacityHours: 0,
      events,
      isPast: false,
      free: [], // usable free stretches [startMs, endMs]
      usableMinutes: 0,
      // Today only: the part of the work day that's already gone by.
      elapsedMinutes: 0,
    }

    if (isWorkday) {
      const fullStart = atMinutes(date, startMin).getTime()
      const winEnd = atMinutes(date, endMin).getTime()
      const winStart = Math.max(fullStart, now.getTime())
      const fullMinutes = (winEnd - fullStart) / MS_PER_MIN
      entry.elapsedMinutes = Math.max(0, (Math.min(winStart, winEnd) - fullStart) / MS_PER_MIN)

      if (winEnd <= winStart) {
        entry.isPast = now.getTime() >= winEnd
        entry.workMinutes = 0
      } else {
        entry.workMinutes = (winEnd - winStart) / MS_PER_MIN
        const busy = mergeIntervals(
          events
            .filter((e) => e.busy)
            .map((e) => [Math.max(e.start, winStart), Math.min(e.end, winEnd)]),
        )
        entry.meetingMinutes = busy.reduce((s, [a, b]) => s + (b - a) / MS_PER_MIN, 0)

        // Free stretches between busy blocks (and the day's edges).
        let usable = 0
        let short = 0
        let cursor = winStart
        const free = []
        for (const [a, b] of [...busy, [winEnd, winEnd]]) {
          const gap = (a - cursor) / MS_PER_MIN
          if (gap > 0) {
            if (gap >= settings.minGapMinutes) {
              usable += gap
              free.push([cursor, a])
            } else short += gap
          }
          cursor = Math.max(cursor, b)
        }
        entry.gapMinutes = short
        entry.free = free
        entry.usableMinutes = usable

        // Today only gets the share of reserved time for what's left of it.
        const share = fullMinutes > 0 ? entry.workMinutes / fullMinutes : 0
        entry.reservedMinutes = Math.min(usable, reservedPerDay * share)
        entry.capacityHours = Math.max(0, usable - entry.reservedMinutes) / 60
      }
    }
    days.push(entry)
  }
  return days
}

// Task hours available on `day` between two instants (either may be
// omitted for "from the start" / "to the end"). Reserved time has no clock
// time of its own, so it comes out of every free stretch proportionally.
export function taskHoursBetween(day, from = -Infinity, to = Infinity) {
  if (!day.usableMinutes) return 0
  let minutes = 0
  for (const [a, b] of day.free) {
    const overlap = Math.min(b, to) - Math.max(a, from)
    if (overlap > 0) minutes += overlap / MS_PER_MIN
  }
  return (minutes / day.usableMinutes) * day.capacityHours
}
