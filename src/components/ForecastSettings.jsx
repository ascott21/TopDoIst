import { useEffect, useState } from 'react'
import SectionToggle from './SectionToggle'
import ProjectFilter from './ProjectFilter'
import { DEFAULT_FORECAST_SETTINGS, WEEKDAY_LABELS, forecastSelection } from '../lib/forecast/settings'
import { formatMinutes } from '../lib/duration'
import { asList } from '../lib/projectSelection'

const COLLAPSED_KEY = 'topdoist:forecastSettingsCollapsed'
// Monday first, the way a work week reads.
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0]

const BALANCE_OPTIONS = [
  { value: 'percent', label: '% of each day' },
  { value: 'free', label: 'Most free time' },
]

function loadCollapsed() {
  try {
    const raw = JSON.parse(localStorage.getItem(COLLAPSED_KEY))
    return Array.isArray(raw) ? raw : []
  } catch {
    return []
  }
}

function Section({ id, title, action, collapsed, onToggle, children }) {
  const expanded = !collapsed.includes(id)
  return (
    <section className="settings-section">
      <SectionToggle title={title} expanded={expanded} onToggle={() => onToggle(id)} extra={action} />
      {expanded && <div className="settings-section-body">{children}</div>}
    </section>
  )
}

// A number box that saves as you type (whenever the text is a valid number
// in range), so the forecast updates live and nothing depends on the box
// losing focus — Safari doesn't move focus when you click a button like
// Close, so a save-on-blur box could close without saving. A half-typed
// value ("", "-", "1.") just waits; on blur it's clamped into range, or put
// back if it isn't a number.
function NumberField({ value, onCommit, min, max, step = 1, suffix, label, width = '4.5rem' }) {
  const [draft, setDraft] = useState(String(value))
  // Follow outside changes (e.g. Reset), but not while the draft already
  // means the same number — that would eat a trailing "." mid-typing.
  useEffect(() => {
    setDraft((d) => (d.trim() !== '' && Number(d) === value ? d : String(value)))
  }, [value])
  const parse = (text) => {
    const n = Number(text)
    return text.trim() === '' || !Number.isFinite(n) ? null : n
  }
  const handleChange = (text) => {
    setDraft(text)
    const n = parse(text)
    if (n !== null && n >= min && n <= max && n !== value) onCommit(n)
  }
  const commit = () => {
    const n = parse(draft)
    if (n === null) setDraft(String(value))
    else {
      const clamped = Math.min(max, Math.max(min, n))
      if (clamped !== value) onCommit(clamped)
      setDraft(String(clamped))
    }
  }
  return (
    <label className="fc-field">
      <span>{label}</span>
      <span className="fc-field-input">
        <input
          type="number"
          inputMode="decimal"
          min={min}
          max={max}
          step={step}
          value={draft}
          style={{ width }}
          onChange={(e) => handleChange(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        />
        {suffix && <span className="fc-muted">{suffix}</span>}
      </span>
    </label>
  )
}

function CalendarUrlField({ value, onSave }) {
  const [draft, setDraft] = useState(value)
  const [shown, setShown] = useState(false)
  useEffect(() => setDraft(value), [value])
  const dirty = draft.trim() !== value
  return (
    <div className="fc-url">
      <div className="fc-url-row">
        <input
          type={shown ? 'text' : 'password'}
          placeholder="https://calendar.google.com/calendar/ical/…/basic.ics"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && dirty && onSave(draft.trim())}
          aria-label="Secret iCal address"
          autoComplete="off"
          spellCheck={false}
        />
        <button type="button" className="icon-button" onClick={() => setShown((s) => !s)} aria-label={shown ? 'Hide address' : 'Show address'}>
          {shown ? '🙈' : '👁'}
        </button>
      </div>
      <div className="fc-url-actions">
        <button type="button" disabled={!dirty} onClick={() => onSave(draft.trim())}>
          Save
        </button>
        {value && (
          <button type="button" className="link-button" onClick={() => onSave('')}>
            Disconnect
          </button>
        )}
      </div>
    </div>
  )
}

export default function ForecastSettings({ open, onClose, settings, onChange, projects, syncStatus }) {
  const [collapsed, setCollapsed] = useState(loadCollapsed)
  useEffect(() => {
    try {
      localStorage.setItem(COLLAPSED_KEY, JSON.stringify(collapsed))
    } catch {
      // ignore storage failures
    }
  }, [collapsed])
  useEffect(() => {
    if (!open) return
    const onKey = (e) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null

  const set = (patch) => onChange({ ...settings, ...patch })
  const toggleSection = (id) => setCollapsed((prev) => (prev.includes(id) ? prev.filter((s) => s !== id) : [...prev, id]))
  const sectionProps = { collapsed, onToggle: toggleSection }

  const setDay = (wd, patch) => set({ workHours: settings.workHours.map((h, i) => (i === wd ? { ...h, ...patch } : h)) })
  const setReserve = (id, patch) => set({ reserves: settings.reserves.map((r) => (r.id === id ? { ...r, ...patch } : r)) })

  const automatic = settings.projects === null

  return (
    <div className="settings-overlay" onClick={onClose}>
      <aside className="settings-panel" onClick={(e) => e.stopPropagation()}>
        <div className="settings-panel-header">
          <h2>Forecast settings</h2>
          <button type="button" className="icon-button" onClick={onClose} aria-label="Close settings">
            ✕
          </button>
        </div>

        {syncStatus}

        <Section id="calendar" title="Calendar" {...sectionProps}>
          <CalendarUrlField value={settings.icalUrl} onSave={(icalUrl) => set({ icalUrl })} />
          <span className="weight-hint">
            Google Calendar: Settings → your work calendar → Integrate calendar → <em>Secret address in iCal
            format</em>. Anyone with this address can read the calendar, so it's only used by this app,
            and it's encrypted when it syncs to your other devices.
          </span>
          <label className="fc-field fc-field-wide">
            <span>Your email on this calendar</span>
            <input
              type="text"
              value={settings.selfEmails}
              placeholder="you@company.com"
              onChange={(e) => set({ selfEmails: e.target.value })}
              autoComplete="off"
            />
          </label>
          <span className="weight-hint">
            How your responses are found. Declined and "free" events don't count; tentative and unanswered
            ones do. Often not needed for Google (it names the calendar after your address).
          </span>
          <label className="fc-field fc-field-wide">
            <span>Task-time keyword</span>
            <input
              type="text"
              value={settings.taskEventKeyword}
              onChange={(e) => set({ taskEventKeyword: e.target.value })}
            />
          </label>
          <span className="weight-hint">
            Events with this in the title are time you've blocked for tasks, so they don't take time away.
          </span>
        </Section>

        <Section
          id="workHours"
          title="Work hours"
          action={
            <button
              type="button"
              className="link-button"
              onClick={() => set({ workHours: structuredClone(DEFAULT_FORECAST_SETTINGS.workHours), minGapMinutes: DEFAULT_FORECAST_SETTINGS.minGapMinutes })}
            >
              Reset to defaults
            </button>
          }
          {...sectionProps}
        >
          <div className="fc-hours">
            {WEEK_ORDER.map((wd) => {
              const h = settings.workHours[wd]
              return (
                <div key={wd} className={`fc-hours-row${h.enabled ? '' : ' is-off'}`}>
                  <label className="checkbox-option">
                    <input type="checkbox" checked={h.enabled} onChange={(e) => setDay(wd, { enabled: e.target.checked })} />
                    {WEEKDAY_LABELS[wd]}
                  </label>
                  <input type="time" value={h.start} disabled={!h.enabled} onChange={(e) => e.target.value && setDay(wd, { start: e.target.value })} aria-label={`${WEEKDAY_LABELS[wd]} start`} />
                  <span className="fc-muted">to</span>
                  <input type="time" value={h.end} disabled={!h.enabled} onChange={(e) => e.target.value && setDay(wd, { end: e.target.value })} aria-label={`${WEEKDAY_LABELS[wd]} end`} />
                </div>
              )
            })}
          </div>
          <NumberField
            label="Ignore free gaps shorter than"
            value={settings.minGapMinutes}
            min={0}
            max={240}
            step={5}
            suffix="min"
            onCommit={(minGapMinutes) => set({ minGapMinutes })}
          />
        </Section>

        <Section id="reserves" title="Reserved time" {...sectionProps}>
          <span className="weight-hint">
            Taken out of every work day's free time, wherever it fits (so a lunch meeting doesn't count
            twice).
          </span>
          <ul className="fc-reserves">
            {settings.reserves.map((r) => (
              <li key={r.id}>
                <input type="text" value={r.name} onChange={(e) => setReserve(r.id, { name: e.target.value })} aria-label="Name" />
                <NumberField
                  label=""
                  value={r.minutes}
                  min={0}
                  max={600}
                  step={5}
                  suffix="min"
                  onCommit={(minutes) => setReserve(r.id, { minutes })}
                />
                <button
                  type="button"
                  className="hold-remove"
                  aria-label={`Remove ${r.name}`}
                  onClick={() => set({ reserves: settings.reserves.filter((x) => x.id !== r.id) })}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
          <button
            type="button"
            onClick={() => set({ reserves: [...settings.reserves, { id: `r${Date.now()}`, name: 'Email & admin', minutes: 30 }] })}
          >
            Add reserved time
          </button>
        </Section>

        <Section id="tasks" title="Tasks" {...sectionProps}>
          <NumberField
            label="Default duration"
            value={settings.defaultDurationMinutes}
            min={0}
            max={1440}
            step={5}
            suffix="min"
            onCommit={(defaultDurationMinutes) => set({ defaultDurationMinutes })}
          />
          <span className="weight-hint">For tasks with no duration in Todoist. Separate from the ranking default.</span>
          <NumberField
            label="Buffer for unplanned work"
            value={settings.bufferPercent}
            min={0}
            max={400}
            step={5}
            suffix="%"
            onCommit={(bufferPercent) => set({ bufferPercent })}
          />
          <span className="weight-hint">
            {settings.bufferPercent > 0
              ? `Every 2h of planned tasks keeps another ${formatMinutes(Math.round(1.2 * settings.bufferPercent))} free for work that turns up. Shown on its own; tasks keep their own length.`
              : 'Off. At 25%, every 2h of planned tasks would keep another 30m free for work that turns up.'}
          </span>
          <NumberField
            label="Minimum time block"
            value={settings.minBlockMinutes}
            min={0}
            max={240}
            step={5}
            suffix="min"
            onCommit={(minBlockMinutes) => set({ minBlockMinutes })}
          />
          <span className="weight-hint">
            {settings.minBlockMinutes > 0
              ? `Tasks aren't split into pieces shorter than this, so any task under ${formatMinutes(2 * settings.minBlockMinutes)} stays on one day. Shorter tasks still count at their own length.`
              : 'Off: tasks are spread as evenly as possible, however small the pieces.'}
          </span>
          <span className="fc-field">
            <span>Balance days by</span>
          </span>
          {BALANCE_OPTIONS.map((opt) => (
            <label key={opt.value} className="radio-option">
              <input
                type="radio"
                name="forecast-balance-by"
                value={opt.value}
                checked={settings.balanceBy === opt.value}
                onChange={() => set({ balanceBy: opt.value })}
              />
              {opt.label}
            </label>
          ))}
          <span className="weight-hint">
            {settings.balanceBy === 'free'
              ? 'Each task goes to the day with the most free time left, so days end up with about the same free time. Meeting-heavy days take little; open days take more.'
              : "Each task goes to the day that's least full for its size, so every day ends up about equally full. A meeting-heavy day still takes its share."}
          </span>
          <label className="checkbox-option">
            <input type="checkbox" checked={settings.includeHeld} onChange={(e) => set({ includeHeld: e.target.checked })} />
            Count on-hold tasks
          </label>
          {settings.includeHeld && (
            <NumberField
              label="Assume they free up for their last"
              value={settings.heldWorkDays}
              min={1}
              max={30}
              suffix="work days"
              onCommit={(heldWorkDays) => set({ heldWorkDays: Math.round(heldWorkDays) })}
            />
          )}
          <span className="weight-hint">
            On-hold tasks (hold labels, e.g. “waiting”) are left out by default. Counted, each one is
            back-loaded: it can only use its last few work days before it's due.
          </span>
          <NumberField
            label="Look ahead"
            value={settings.horizonWeeks}
            min={1}
            max={12}
            suffix="weeks"
            onCommit={(horizonWeeks) => set({ horizonWeeks: Math.round(horizonWeeks) })}
          />
          <span className="weight-hint">
            Lead-time labels, hold labels and the shared-project rule come from the Tasks view's settings.
          </span>
        </Section>

        <Section id="colors" title="Day colors" {...sectionProps}>
          <NumberField
            label="Yellow when free time is under"
            value={settings.yellowFreeHours}
            min={-24}
            max={24}
            step={0.5}
            suffix="h"
            onCommit={(yellowFreeHours) => set({ yellowFreeHours, redFreeHours: Math.min(settings.redFreeHours, yellowFreeHours) })}
          />
          <NumberField
            label="Red when free time is under"
            value={settings.redFreeHours}
            min={-24}
            max={settings.yellowFreeHours}
            step={0.5}
            suffix="h"
            onCommit={(redFreeHours) => set({ redFreeHours })}
          />
          <span className="weight-hint">
            “Free” is task time left after the day's planned task work. Red at 0 means the day is
            overbooked.
          </span>
        </Section>

        <Section
          id="projects"
          title="Projects"
          action={
            !automatic && (
              <button type="button" className="link-button" onClick={() => set({ projects: null })}>
                Automatic
              </button>
            )
          }
          {...sectionProps}
        >
          <span className="weight-hint">
            {automatic
              ? 'Automatic: your “Work” project and everything under it. Change any box to choose by hand.'
              : 'Chosen by hand. “Automatic” goes back to Work and its sub-projects.'}
          </span>
          <ProjectFilter
            projects={projects}
            selection={forecastSelection(settings, projects)}
            // null already means "automatic" here, so "all" is spelled out.
            onChange={(selection) => set({ projects: asList(selection, projects) })}
          />
        </Section>
      </aside>
    </div>
  )
}
