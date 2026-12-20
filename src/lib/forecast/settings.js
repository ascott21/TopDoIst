// Forecast settings: defaults, validation, and storage. Kept separate from
// the ranking settings (weights, project filter, …) since the forecast
// looks at a different slice of tasks — by default just your Work project
// and its sub-projects. Lead times, hold labels and the shared-project rule
// are shared with the Tasks view.

import { normalizeSelection, selectedIds } from '../projectSelection.js'

const STORAGE_KEY = 'topdoist:forecastSettings'

// 0 = Sunday … 6 = Saturday
export const WEEKDAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

export const DEFAULT_FORECAST_SETTINGS = {
  // Private iCal address (secret). Synced encrypted when signed in.
  icalUrl: '',
  // Your address(es) on that calendar, comma-separated — used to recognize
  // which attendee response is yours (declined / tentative). Google
  // primary calendars name themselves after your address, so this is often
  // unnecessary there.
  selfEmails: '',
  horizonWeeks: 4,
  workHours: [
    { enabled: false, start: '08:30', end: '17:30' },
    { enabled: true, start: '08:30', end: '17:30' },
    { enabled: true, start: '08:30', end: '17:30' },
    { enabled: true, start: '08:30', end: '17:30' },
    { enabled: true, start: '08:30', end: '17:30' },
    { enabled: true, start: '08:30', end: '17:30' },
    { enabled: false, start: '08:30', end: '17:30' },
  ],
  // Time set aside every workday, whenever it fits (not at a fixed clock
  // time, so a lunch-hour meeting doesn't double-count).
  reserves: [{ id: 'lunch', name: 'Lunch', minutes: 45 }],
  // Free gaps shorter than this between meetings don't count as task time.
  minGapMinutes: 30,
  // Events whose title contains this are time you've blocked for tasks, so
  // they don't take away task time (the tasks already count it).
  taskEventKeyword: '[task]',
  // null = automatic (a project named "Work" and everything under it; all
  // projects if there's no "Work"). Otherwise a list of { id, subprojects }
  // (see projectSelection.js).
  projects: null,
  // Minutes assumed for a task with no duration in Todoist.
  defaultDurationMinutes: 30,
  // Room kept for unplanned work, as a % of each day's planned tasks (25 =
  // "2h of tasks usually comes with another 30 min"). Takes up task time but
  // never changes a task's own length.
  bufferPercent: 0,
  // The smallest piece a task may be split into across days. Shorter tasks
  // keep their own length; they just aren't split. 0 = split freely.
  minBlockMinutes: 20,
  // How tasks are spread across days: 'percent' keeps every day about
  // equally full as a share of its own task time; 'free' sends work to the
  // days with the most free hours, so days end up about equally free.
  balanceBy: 'percent',
  // Day colors: yellow when free time drops below the first, red below the
  // second (0 = overbooked).
  yellowFreeHours: 2,
  redFreeHours: 0,
  // Count on-hold tasks (hold labels, e.g. "waiting")? When on, each is
  // assumed to free up for its last `heldWorkDays` work days before it's due.
  includeHeld: false,
  heldWorkDays: 2,
}

function clampNumber(value, min, max, fallback) {
  const n = Number(value)
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback
}

function bufferFromFactor(factor) {
  const n = Number(factor)
  return Number.isFinite(n) && n > 1 ? Math.round((n - 1) * 1000) / 10 : undefined
}

function validClock(value, fallback) {
  return /^\d{1,2}:\d{2}$/.test(String(value ?? '')) ? value : fallback
}

export function normalizeForecastSettings(raw) {
  const d = DEFAULT_FORECAST_SETTINGS
  if (!raw || typeof raw !== 'object') return structuredClone(d)
  const workHours = d.workHours.map((def, i) => {
    const r = Array.isArray(raw.workHours) ? raw.workHours[i] : null
    return {
      enabled: typeof r?.enabled === 'boolean' ? r.enabled : def.enabled,
      start: validClock(r?.start, def.start),
      end: validClock(r?.end, def.end),
    }
  })
  const reserves = Array.isArray(raw.reserves)
    ? raw.reserves
        .map((r, i) => ({
          id: String(r?.id ?? `r${i}`),
          name: String(r?.name ?? '').slice(0, 60),
          minutes: clampNumber(r?.minutes, 0, 600, 0),
        }))
        .filter((r) => r.name || r.minutes)
    : structuredClone(d.reserves)
  const yellowFreeHours = clampNumber(raw.yellowFreeHours, -24, 24, d.yellowFreeHours)
  return {
    icalUrl: typeof raw.icalUrl === 'string' ? raw.icalUrl.trim() : '',
    selfEmails: typeof raw.selfEmails === 'string' ? raw.selfEmails : '',
    horizonWeeks: Math.round(clampNumber(raw.horizonWeeks, 1, 12, d.horizonWeeks)),
    workHours,
    reserves,
    minGapMinutes: clampNumber(raw.minGapMinutes, 0, 240, d.minGapMinutes),
    taskEventKeyword: typeof raw.taskEventKeyword === 'string' ? raw.taskEventKeyword : d.taskEventKeyword,
    // `projectIds` is the older format: a plain list of ids.
    projects: normalizeSelection(raw.projects ?? raw.projectIds),
    defaultDurationMinutes: clampNumber(raw.defaultDurationMinutes, 0, 24 * 60, d.defaultDurationMinutes),
    // `estimateFactor` is the older format: a multiplier (1.25 = 25%).
    bufferPercent: clampNumber(raw.bufferPercent ?? bufferFromFactor(raw.estimateFactor), 0, 400, d.bufferPercent),
    minBlockMinutes: clampNumber(raw.minBlockMinutes, 0, 240, d.minBlockMinutes),
    balanceBy: raw.balanceBy === 'free' || raw.balanceBy === 'percent' ? raw.balanceBy : d.balanceBy,
    yellowFreeHours,
    redFreeHours: Math.min(yellowFreeHours, clampNumber(raw.redFreeHours, -24, 24, d.redFreeHours)),
    includeHeld: typeof raw.includeHeld === 'boolean' ? raw.includeHeld : d.includeHeld,
    heldWorkDays: Math.round(clampNumber(raw.heldWorkDays, 1, 30, d.heldWorkDays)),
  }
}

export function loadForecastSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    return normalizeForecastSettings(raw == null ? null : JSON.parse(raw))
  } catch {
    return normalizeForecastSettings(null)
  }
}

export function saveForecastSettings(settings) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings))
  } catch {
    // ignore storage failures
  }
}

export function parseSelfEmails(value) {
  return String(value ?? '')
    .split(/[,;\s]+/)
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.includes('@'))
}

// The forecast's choice of projects. "Automatic" picks a top-level project
// named "Work" plus everything nested under it.
export function forecastSelection(settings, projects) {
  if (settings.projects !== null) return settings.projects
  const work = projects.find((p) => !p.parent_id && p.name.trim().toLowerCase() === 'work')
  return work ? [{ id: work.id, subprojects: true }] : null
}

// The projects the forecast covers, as a Set of ids.
export function resolveForecastProjectIds(settings, projects) {
  return selectedIds(forecastSelection(settings, projects), projects)
}
