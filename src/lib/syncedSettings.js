// How each synced setting is validated, whether it came from this browser,
// another device, or an older version of the app. Everything goes through
// here before being compared, so a version that adds an option doesn't look
// like you changed something.
import { ASSIGNMENT_MODE_OPTIONS, DEFAULT_ASSIGNMENT_MODE } from './assignment.js'
import { normalizeForecastSettings } from './forecast/settings.js'
import { DEFAULT_HOLD_LABELS, DEFAULT_LEAD_TIMES, normalizeHoldLabels, normalizeLeadTimes } from './leadTime.js'
import { normalizeProjectGroups } from './projectGroups.js'
import { DEFAULT_DEFAULT_DURATION_MINUTES, DEFAULT_WEIGHTS } from './scoring.js'
import { SYNC_FIELDS } from './syncFields.js'

const FIELDS = {
  weights: {
    initial: DEFAULT_WEIGHTS,
    normalize: (raw) =>
      Object.fromEntries(
        Object.entries(DEFAULT_WEIGHTS).map(([name, fallback]) => [name, Number.isFinite(raw?.[name]) ? raw[name] : fallback]),
      ),
  },
  defaultDurationMinutes: {
    initial: DEFAULT_DEFAULT_DURATION_MINUTES,
    normalize: (raw) => (Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_DEFAULT_DURATION_MINUTES),
  },
  leadTimes: { initial: DEFAULT_LEAD_TIMES, normalize: normalizeLeadTimes },
  holdLabels: { initial: DEFAULT_HOLD_LABELS, normalize: normalizeHoldLabels },
  assignmentMode: {
    initial: DEFAULT_ASSIGNMENT_MODE,
    normalize: (raw) => (ASSIGNMENT_MODE_OPTIONS.some((o) => o.value === raw) ? raw : DEFAULT_ASSIGNMENT_MODE),
  },
  hideSubtasks: { initial: false, normalize: (raw) => raw === true },
  projectGroups: { initial: [], normalize: normalizeProjectGroups },
  upNextOrder: { initial: [], normalize: (raw) => (Array.isArray(raw) ? raw.map(String) : []) },
  // The calendar address is kept apart, so it's only sent when it changes.
  forecast: {
    initial: null,
    normalize: (raw) => {
      const { icalUrl, ...rest } = normalizeForecastSettings(raw)
      return rest
    },
  },
  calendarUrl: { initial: '', normalize: (raw) => (typeof raw === 'string' ? raw.trim() : '') },
}

export const normalizeField = (field, value) => FIELDS[field].normalize(value)

// A comparable form of a setting.
export const encodeField = (field, value) => JSON.stringify(normalizeField(field, value))

export function encodeAll(values) {
  return Object.fromEntries(SYNC_FIELDS.map((field) => [field, encodeField(field, values[field])]))
}

export const isInitial = (field, encoded) => encoded === encodeField(field, FIELDS[field].initial)
