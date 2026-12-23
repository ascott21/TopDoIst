import { useEffect, useMemo, useRef, useState } from 'react'
import { SignedOutError } from '../api/session'
import { formatMinutes, formatRoundedHours, formatSignedHours } from '../lib/duration'
import { addDays, keyToDate } from '../lib/forecast/days'
import { expandCalendar } from '../lib/forecast/ical'
import { buildLookBack, calendarStartKey, presetRange, readCompletions, usableRange } from '../lib/forecast/lookBack'
import { parseSelfEmails, resolveForecastProjectIds } from '../lib/forecast/settings'
import { useCompletionHistory } from '../lib/forecast/useCompletionHistory'
import { readJson, writeJson } from '../lib/storage'
import { CalendarStatus } from './ForecastView'
import FocusPhrases from './FocusPhrases'
import NumberField from './NumberField'
import SectionToggle from './SectionToggle'

// Events you've marked by hand as focus time (true) or not (false), by event
// id. Kept in this browser.
const OVERRIDES_KEY = 'topdoist:lookBackEvents'
const MAX_OVERRIDES = 500
const PRESETS = [
  { months: 1, label: 'Last month' },
  { months: 3, label: 'Last 3 months' },
  { months: 12, label: 'Last 12 months' },
]
// Todoist's activity log starts in January 2019. This also keeps a
// half-typed year ("0202") from being taken for a date.
const EARLIEST = '2019-01-01'
const GROUPINGS = [
  { value: 'week', label: 'Week' },
  { value: 'month', label: 'Month' },
]
const GAP_OPTIONS = [
  { value: 'separate', label: 'Show on their own line' },
  { value: 'open', label: 'Count as open time' },
  { value: 'busy', label: 'Count as busy' },
]
// How many of a long list of events to show before "Show all".
const SHORT_LIST = 8

const DATE_FORMAT = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
const DATE_YEAR_FORMAT = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
const MONTH_FORMAT = new Intl.DateTimeFormat(undefined, { month: 'long' })
const MONTH_YEAR_FORMAT = new Intl.DateTimeFormat(undefined, { month: 'short', year: 'numeric' })

const rounded = (minutes) => formatSignedHours(minutes / 60, formatRoundedHours)
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const percent = (n) => (n === null ? '–' : `${n}%`)
const formatDay = (key, withYear) => (withYear ? DATE_YEAR_FORMAT : DATE_FORMAT).format(keyToDate(key))

function loadOverrides() {
  const raw = readJson(OVERRIDES_KEY)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  return Object.fromEntries(Object.entries(raw).filter(([, value]) => typeof value === 'boolean'))
}

function errorText(error) {
  if (error.status === 403) {
    return "Todoist didn't share your completed tasks for these dates. On its free plan, only the last week is available."
  }
  return error.message || "Couldn't read your completed tasks."
}

// How much of your past open time went to tasks, and how much is unaccounted
// for. Opened from the foot of the Forecast, whose settings it uses.
export default function LookBackView({
  auth,
  currentUserId,
  projects,
  tasksById,
  calendarState,
  settings,
  onChangeSettings,
  onOpenSettings,
  onBack,
  onSignedOut,
  todayKey,
  refreshKey,
}) {
  const today = useMemo(() => keyToDate(todayKey), [todayKey])
  const [range, setRange] = useState(() => presetRange(3, today))
  const [howOpen, setHowOpen] = useState(false)
  // A what-if for tasks with no duration; null follows the Forecast's.
  const [ownDefault, setOwnDefault] = useState(null)
  const defaultMinutes = ownDefault ?? settings.defaultDurationMinutes
  const [overrides, setOverrides] = useState(loadOverrides)
  useEffect(() => writeJson(OVERRIDES_KEY, overrides), [overrides])
  const howRef = useRef(null)

  const setLookBack = (patch) => onChangeSettings({ lookBack: { ...settings.lookBack, ...patch } })
  const setOverride = (id, value) =>
    setOverrides((prev) => {
      const { [id]: _, ...rest } = prev
      return Object.fromEntries([...Object.entries(rest), [id, value]].slice(-MAX_OVERRIDES))
    })

  const { calendar } = calendarState
  const calendarStart = useMemo(() => (calendar ? calendarStartKey(calendar) : null), [calendar])
  // Tasks are read for the dates asked for, whatever the calendar covers.
  const historyRange = useMemo(() => usableRange(range, { today }), [range, today])
  const shownRange = useMemo(() => usableRange(range, { today, calendarStart }), [range, today, calendarStart])

  const projectIds = useMemo(() => resolveForecastProjectIds(settings, projects), [settings, projects])
  const history = useCompletionHistory({
    auth,
    userId: currentUserId,
    projectIds,
    range: calendar ? historyRange : null,
    refreshKey,
  })
  const signedOut = history.error instanceof SignedOutError ? history.error : null
  useEffect(() => {
    if (signedOut) onSignedOut(signedOut.message)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signedOut])

  const occurrences = useMemo(() => {
    if (!calendar || !shownRange) return []
    return expandCalendar(calendar, {
      rangeStart: keyToDate(shownRange.from).getTime(),
      rangeEnd: addDays(keyToDate(shownRange.to), 1).getTime(),
      selfEmails: parseSelfEmails(settings.selfEmails),
    })
  }, [calendar, shownRange, settings.selfEmails])

  const { archivedProjects } = settings.lookBack
  const completions = useMemo(() => {
    if (!history.events) return null
    const events = [...projectIds, ...archivedProjects].flatMap((id) => history.events.get(id) ?? [])
    return readCompletions(events, tasksById)
  }, [history.events, projectIds, archivedProjects, tasksById])

  const report = useMemo(() => {
    if (!completions || !calendar || !shownRange) return null
    return buildLookBack({ range: shownRange, occurrences, completions, settings, defaultMinutes, overrides })
  }, [completions, calendar, shownRange, occurrences, settings, defaultMinutes, overrides])

  const uncountedArchived = history.archived.filter((p) => !archivedProjects.includes(p.id))
  const openHow = () => {
    setHowOpen(true)
    requestAnimationFrame(() => howRef.current?.scrollIntoView({ block: 'start' }))
  }
  const archivedNote = uncountedArchived.length > 0 && (
    <>
      Not counted: {plural(uncountedArchived.reduce((s, p) => s + p.count, 0), 'task')} in archived projects (
      {uncountedArchived
        .slice(0, 3)
        .map((p) => p.name)
        .join(', ')}
      {uncountedArchived.length > 3 && ', …'}).{' '}
      <button type="button" className="link-button" onClick={openHow}>
        Choose which to include
      </button>
    </>
  )
  // Until one's been picked, it may be missing real work, so it's up top.
  const archivedFirst = archivedNote && archivedProjects.length === 0

  return (
    <div className="forecast look-back">
      <button type="button" className="link-button lb-back" onClick={onBack}>
        ‹ Forecast
      </button>
      <h2>Look back</h2>
      <p className="fc-caption">How much of your open work time went to tasks you checked off.</p>

      <RangePicker range={range} onChange={setRange} today={today} />
      <CalendarStatus calendarState={calendarState} settings={settings} onOpenSettings={onOpenSettings} />

      {!shownRange ? (
        <p className="fc-banner">
          {calendarStart && calendarStart > range.to
            ? `Your calendar only goes back to ${formatDay(calendarStart, true)}. Pick later dates.`
            : 'Nothing to look back on in these dates yet. Pick a range that ends after it starts, before today.'}
        </p>
      ) : history.error && !signedOut ? (
        <p className="fc-banner fc-banner-error">{errorText(history.error)} Use Refresh to try again.</p>
      ) : (
        calendar &&
        !report && (
          <p className="fc-banner" role="status">
            Reading your completed tasks…
            {history.progress && ` ${history.progress.done} of ${plural(history.progress.of, 'project')}`}
          </p>
        )
      )}

      {report && (
        <>
          <Summary report={report} gaps={settings.lookBack.gaps} />
          {shownRange.from > range.from && (
            <p className="fc-caption">
              Your calendar only goes back to {formatDay(shownRange.from, true)}, so earlier days are left out.
            </p>
          )}
          {archivedFirst && <p className="fc-banner">{archivedNote}</p>}
          <BufferCard report={report} settings={settings} defaultMinutes={defaultMinutes} onChangeSettings={onChangeSettings} />
          <Results report={report} by={settings.lookBack.by} onChangeBy={(by) => setLookBack({ by })} />
          <ul className="fc-notes">
            {report.untimed > 0 && (
              <li>
                {plural(report.untimed, 'task')} had no duration and {report.untimed === 1 ? 'counts' : 'count'} as{' '}
                {formatMinutes(defaultMinutes)} each. At {formatMinutes(report.whatIf.minutes)}, tasks would fill{' '}
                {percent(report.whatIf.filled)} of open time.
              </li>
            )}
            <li>A task counts when you checked it off, which may not be when you did it.</li>
            {report.completedOnWeeksOff > 0 && (
              <li>Not counted: {plural(report.completedOnWeeksOff, 'task')} checked off in weeks with no work days.</li>
            )}
            {archivedNote && !archivedFirst && <li>{archivedNote}</li>}
          </ul>

          <section className="fc-card" ref={howRef}>
            <SectionToggle title="How it's counted" expanded={howOpen} onToggle={() => setHowOpen(!howOpen)} />
            {howOpen && (
              <div className="lb-how">
                <div>
                  <h3>Focus blocks</h3>
                  <p className="weight-hint">
                    An event is a focus block, so open time, when its title contains one of these. The Forecast uses the
                    same list.
                  </p>
                  <FocusPhrases
                    phrases={settings.focusPhrases}
                    onChange={(focusPhrases) => onChangeSettings({ focusPhrases })}
                  />
                  <EventList
                    title="Matched"
                    events={report.events.focus}
                    empty="No events matched in these dates."
                    onToggle={(e) => setOverride(e.id, !e.on)}
                  />
                  <EventList
                    title="Other events of 2 hours or more"
                    hint="Tick any that were really focus time."
                    events={report.events.long}
                    onToggle={(e) => setOverride(e.id, !e.on)}
                  />
                </div>

                <div>
                  <h3>Days off</h3>
                  <p className="weight-hint">
                    Work days taken up by a single event are left out. Untick any you did work. If a holiday is missing,
                    add it to your calendar as an all-day “Busy” event.
                  </p>
                  <EventList
                    title="Left out"
                    events={report.events.daysOff}
                    empty="None in these dates."
                    describe={(e) => plural(e.wholeDays, 'work day')}
                    // Ticked means left out, so its time isn't open.
                    onToggle={(e) => setOverride(e.id, e.on)}
                  />
                </div>

                <div role="radiogroup" aria-label="Short gaps">
                  <h3>Short gaps</h3>
                  <p className="weight-hint">
                    Free stretches under {formatMinutes(settings.minGapMinutes)} between events. Change the length in
                    Forecast settings, under Work hours.
                  </p>
                  {GAP_OPTIONS.map((opt) => (
                    <label key={opt.value} className="radio-option">
                      <input
                        type="radio"
                        name="look-back-gaps"
                        checked={settings.lookBack.gaps === opt.value}
                        onChange={() => setLookBack({ gaps: opt.value })}
                      />
                      {opt.label}
                    </label>
                  ))}
                </div>

                {history.archived.length > 0 && (
                  <div>
                    <h3>Archived projects</h3>
                    <p className="weight-hint">
                      Todoist takes a project out of the one it was in when it's archived, so these can't be matched to
                      your Forecast projects. Tick the ones to count.
                    </p>
                    {history.archived.map((p) => (
                      <label key={p.id} className="lb-event">
                        <input
                          type="checkbox"
                          checked={archivedProjects.includes(p.id)}
                          onChange={(e) =>
                            setLookBack({
                              archivedProjects: e.target.checked
                                ? [...archivedProjects, p.id]
                                : archivedProjects.filter((id) => id !== p.id),
                            })
                          }
                        />
                        <span className="lb-event-title">{p.name}</span>
                        <span className="fc-muted">{plural(p.count, 'task')}</span>
                      </label>
                    ))}
                  </div>
                )}

                <div>
                  <h3>Default task duration</h3>
                  <NumberField
                    label="For tasks with no duration"
                    value={defaultMinutes}
                    min={5}
                    max={480}
                    step={5}
                    suffix="min"
                    onCommit={(n) => setOwnDefault(n === settings.defaultDurationMinutes ? null : n)}
                  />
                  <p className="weight-hint">
                    {ownDefault === null
                      ? 'The same as the Forecast. Try another here to see what it changes; the Forecast keeps its own.'
                      : `Only here: the Forecast uses ${formatMinutes(settings.defaultDurationMinutes)}.`}{' '}
                    Work hours, lunch, the calendar and projects come from Forecast settings.
                  </p>
                </div>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  )
}

// What's typed stays put while it isn't a usable date yet.
function DateField({ value, label, max, onCommit }) {
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  return (
    <input
      type="date"
      aria-label={label}
      value={draft}
      min={EARLIEST}
      max={max}
      onChange={(e) => {
        setDraft(e.target.value)
        if (e.target.value >= EARLIEST && e.target.value <= max) onCommit(e.target.value)
      }}
      onBlur={() => setDraft(value)}
    />
  )
}

function RangePicker({ range, onChange, today }) {
  const yesterday = usableRange({ from: EARLIEST, to: '9999-12-31' }, { today }).to
  return (
    <div className="lb-range">
      <div className="project-switcher">
        {PRESETS.map(({ months, label }) => {
          const preset = presetRange(months, today)
          const active = preset.from === range.from && preset.to === range.to
          return (
            <button
              key={months}
              type="button"
              className={active ? 'is-active' : ''}
              aria-pressed={active}
              onClick={() => onChange(preset)}
            >
              {label}
            </button>
          )
        })}
      </div>
      <div className="lb-dates">
        <DateField label="From" value={range.from} max={yesterday} onCommit={(from) => onChange({ ...range, from })} />
        <span className="fc-muted">to</span>
        <DateField label="To" value={range.to} max={yesterday} onCommit={(to) => onChange({ ...range, to })} />
      </div>
    </div>
  )
}

function Stat({ label, value, sub }) {
  return (
    <div className="fc-stat">
      <span className="fc-stat-label">{label}</span>
      <span className="fc-stat-value">{value}</span>
      <span className="fc-stat-label">{sub}</span>
    </div>
  )
}

function Summary({ report, gaps }) {
  const { totals, range, filled } = report
  const twoYears = range.from.slice(0, 4) !== range.to.slice(0, 4)
  return (
    <>
      <div className="fc-summary">
        <Stat label="Open" value={rounded(totals.open)} sub="after meetings" />
        <Stat
          label="Tasks"
          value={rounded(totals.tasks)}
          sub={totals.assumed > 0 ? `${rounded(totals.assumed)} assumed` : 'all with a duration'}
        />
        <Stat
          label="Unaccounted"
          value={rounded(totals.unaccounted)}
          sub={totals.workDays > 0 ? `${rounded(totals.unaccounted / totals.workDays)} a day` : 'no work days'}
        />
        <Stat label="Filled by tasks" value={percent(filled)} sub="of open time" />
      </div>
      <p className="fc-caption">
        {formatDay(range.from, twoYears)} – {formatDay(range.to, true)} · {plural(totals.workDays, 'work day')}
        {totals.daysOff > 0 && ` · ${plural(totals.daysOff, 'day')} off left out`}
        {gaps === 'separate' && totals.gaps > 0 && (
          <>
            <br />
            Short gaps: <strong>{rounded(totals.gaps)}</strong>, kept out of every number above.
          </>
        )}
      </p>
    </>
  )
}

function BufferCard({ report, settings, defaultMinutes, onChangeSettings }) {
  const { buffer, totals, whatIf, untimed } = report
  // The suggestion only means the same thing on the Forecast if untimed tasks
  // count for the same there.
  const sameDefault = defaultMinutes === settings.defaultDurationMinutes
  const inUse = buffer && sameDefault && buffer.percent === settings.bufferPercent
  return (
    <section className="fc-card lb-buffer" aria-label="Suggested buffer">
      <div className="lb-buffer-head">
        <h3>Suggested buffer</h3>
        <span className="fc-stat-value">{buffer ? `${buffer.percent}%` : 'Not enough yet'}</span>
        <span className="fc-muted">
          {inUse ? 'In use on the Forecast' : `Forecast uses ${Math.round(settings.bufferPercent)}%`}
        </span>
        {buffer && !inUse && (
          <button
            type="button"
            onClick={() => onChangeSettings({ bufferPercent: buffer.percent, defaultDurationMinutes: defaultMinutes })}
          >
            Use {buffer.percent}%{!sameDefault && ` and ${formatMinutes(defaultMinutes)}`}
          </button>
        )}
      </div>
      {!buffer ? (
        <p>Needs at least 10 work days, with tasks checked off.</p>
      ) : (
        <>
          <p>
            {rounded(buffer.unaccounted)} unaccounted against {rounded(totals.tasks)} of tasks, short gaps left out.
            {untimed > 0 &&
              ` At ${formatMinutes(whatIf.minutes)} for tasks with no duration, it would be ${buffer.whatIfPercent}%.`}
          </p>
          {buffer.spread && (
            <p>
              {buffer.spread.low === buffer.spread.high
                ? `At least half of your weeks came out around ${buffer.spread.low}%.`
                : `The middle half of your weeks ran from ${buffer.spread.low}% to ${buffer.spread.high}%.`}
            </p>
          )}
          <p>
            Probably on the high side: unaccounted time also includes breaks and tasks that ran long, not just unplanned
            work.
          </p>
        </>
      )}
    </section>
  )
}

function RowName({ row, by, twoYears }) {
  if (by === 'month') {
    const date = keyToDate(`${row.key}-01`)
    return (twoYears ? MONTH_YEAR_FORMAT : MONTH_FORMAT).format(date)
  }
  return (
    <>
      <span className="lb-wide">Week of </span>
      {formatDay(row.key, false)}
    </>
  )
}

function Results({ report, by, onChangeBy }) {
  const { rows, range } = report
  const twoYears = range.from.slice(0, 4) !== range.to.slice(0, 4)
  const longest = Math.max(1, ...rows.map((r) => Math.max(r.open, r.tasks)))
  return (
    <>
      <div className="lb-results-head">
        <div className="fc-legend" aria-hidden="true">
          <span>
            <i className="lb-timed" />
            Tasks with a duration
          </span>
          <span>
            <i className="lb-assumed" />
            Tasks using the default
          </span>
          <span>
            <i className="lb-unaccounted" />
            Unaccounted
          </span>
        </div>
        <div className="lb-by" role="group" aria-label="Show results by">
          Show by
          <div className="view-switch">
            {GROUPINGS.map((g) => (
              <button
                key={g.value}
                type="button"
                className={by === g.value ? 'is-active' : ''}
                aria-pressed={by === g.value}
                onClick={() => onChangeBy(g.value)}
              >
                {g.label}
              </button>
            ))}
          </div>
        </div>
      </div>
      <table className="lb-table">
        <thead>
          <tr>
            <th scope="col">{by === 'month' ? 'Month' : 'Week'}</th>
            <th scope="col">Open</th>
            <th scope="col">Tasks</th>
            <th scope="col">
              Unacc<span className="lb-wide">ounted</span>
              <span className="lb-narrow">.</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            if (r.workDays === 0) {
              return (
                <tr key={r.key} className="lb-off">
                  <th scope="row">
                    <RowName row={r} by={by} twoYears={twoYears} /> · off
                  </th>
                  <td>–</td>
                  <td>–</td>
                  <td>–</td>
                </tr>
              )
            }
            const size = Math.max(r.open, r.tasks, 1)
            const width = (minutes, of) => ({ width: `${(minutes / of) * 100}%` })
            return (
              <tr key={r.key}>
                <th scope="row">
                  <RowName row={r} by={by} twoYears={twoYears} />
                  <div className="lb-bar" style={width(size, longest)} aria-hidden="true">
                    <span className="lb-timed" style={width(r.timed, size)} />
                    <span className="lb-assumed" style={width(r.assumed, size)} />
                  </div>
                </th>
                <td>{rounded(r.open)}</td>
                <td>{rounded(r.tasks)}</td>
                <td>{rounded(r.unaccounted)}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </>
  )
}

function EventList({ title, hint, events, empty, describe = (e) => formatMinutes(e.minutes), onToggle }) {
  const [all, setAll] = useState(false)
  if (events.length === 0 && !empty) return null
  const shown = all ? events : events.slice(0, SHORT_LIST)
  return (
    <div className="lb-events">
      <strong>
        {title}
        {events.length > 0 && ` · ${events.length}`}
      </strong>
      {(hint || events.length === 0) && <span className="weight-hint">{events.length === 0 ? empty : hint}</span>}
      {shown.map((e) => (
        <label key={e.id} className="lb-event">
          <input type="checkbox" checked={e.on} onChange={() => onToggle(e)} />
          <span className="lb-event-title">{e.title}</span>
          <span className="fc-muted">
            {DATE_FORMAT.format(e.start)} · {describe(e)}
          </span>
        </label>
      ))}
      {events.length > SHORT_LIST && (
        <button type="button" className="link-button" onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show all ${events.length}`}
        </button>
      )}
    </div>
  )
}
