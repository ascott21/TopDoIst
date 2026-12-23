// Forecast settings: defaults, validation, and storage. Kept separate from
// the ranking settings (weights, project filter, …) since the forecast
// looks at a different slice of tasks — by default just your Work project
// and its sub-projects. Lead times, hold labels and the shared-project rule
// are shared with the Tasks view.

import { normalizeSelection, selectedIds } from '../projectSelection.js'
import { readJson, writeJson } from '../storage.js'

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
  // Events whose title contains any of these are time you've blocked for
  // tasks (focus blocks), so they don't take away task time (the tasks
  // already count it). Used by the Forecast and Look back.
  focusPhrases: ['[task]'],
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
  // Look back: whether results are by 'week' or 'month'; whether gaps shorter
  // than minGapMinutes are shown 'separate'ly, or count as 'open' or 'busy'
  // time; and which archived projects count (Todoist takes a project out from
  // under its parent when it's archived, so they can't be found by "Work and
  // its sub-projects").
  lookBack: { by: 'week', gaps: 'separate', archivedProjects: [] },
}

export const LOOK_BACK_GROUPINGS = ['week', 'month']
export const LOOK_BACK_GAPS = ['separate', 'open', 'busy']
export const MAX_BUFFER_PERCENT = 400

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

// Trimmed, without blanks or repeats (matching ignores case).
export function normalizeFocusPhrases(raw) {
  const out = []
  for (const item of raw) {
    const phrase = String(item ?? '').trim().slice(0, 100)
    if (phrase && !out.some((p) => p.toLowerCase() === phrase.toLowerCase())) out.push(phrase)
  }
  return out
}

function normalizeLookBack(raw) {
  const d = DEFAULT_FORECAST_SETTINGS.lookBack
  return {
    by: LOOK_BACK_GROUPINGS.includes(raw?.by) ? raw.by : d.by,
    gaps: LOOK_BACK_GAPS.includes(raw?.gaps) ? raw.gaps : d.gaps,
    archivedProjects: Array.isArray(raw?.archivedProjects) ? [...new Set(raw.archivedProjects.map(String))] : [],
  }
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
    // `taskEventKeyword` is the older format: a single phrase.
    focusPhrases: Array.isArray(raw.focusPhrases)
      ? normalizeFocusPhrases(raw.focusPhrases)
      : typeof raw.taskEventKeyword === 'string'
        ? normalizeFocusPhrases([raw.taskEventKeyword])
        : [...d.focusPhrases],
    // `projectIds` is the older format: a plain list of ids.
    projects: normalizeSelection(raw.projects ?? raw.projectIds),
    defaultDurationMinutes: clampNumber(raw.defaultDurationMinutes, 0, 24 * 60, d.defaultDurationMinutes),
    // `estimateFactor` is the older format: a multiplier (1.25 = 25%).
    bufferPercent: clampNumber(raw.bufferPercent ?? bufferFromFactor(raw.estimateFactor), 0, MAX_BUFFER_PERCENT, d.bufferPercent),
    minBlockMinutes: clampNumber(raw.minBlockMinutes, 0, 240, d.minBlockMinutes),
    balanceBy: raw.balanceBy === 'free' || raw.balanceBy === 'percent' ? raw.balanceBy : d.balanceBy,
    yellowFreeHours,
    redFreeHours: Math.min(yellowFreeHours, clampNumber(raw.redFreeHours, -24, 24, d.redFreeHours)),
    includeHeld: typeof raw.includeHeld === 'boolean' ? raw.includeHeld : d.includeHeld,
    heldWorkDays: Math.round(clampNumber(raw.heldWorkDays, 1, 30, d.heldWorkDays)),
    lookBack: normalizeLookBack(raw.lookBack),
  }
}

export function loadForecastSettings() {
  return normalizeForecastSettings(readJson(STORAGE_KEY))
}

export function saveForecastSettings(settings) {
  writeJson(STORAGE_KEY, settings)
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
