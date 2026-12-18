import { useEffect, useState } from 'react'
import { addDays, dayKey, keyToDate } from '../lib/forecast/days'
import { taskUrl, formatDue } from '../lib/taskDisplay'
import CompleteCheckbox from './CompleteCheckbox'
import PriorityDot from './PriorityDot'
import SectionToggle from './SectionToggle'

// Which Forecast sections are collapsed (Crunches, Start by, and weeks as
// "week:YYYY-MM-DD" of their Monday). Everything starts open; remembered in
// this browser like the Tasks view's sections.
const COLLAPSED_KEY = 'topdoist:forecastCollapsed'

function loadCollapsed() {
  try {
    const raw = JSON.parse(localStorage.getItem(COLLAPSED_KEY))
    return new Set(Array.isArray(raw) ? raw : [])
  } catch {
    return new Set()
  }
}

const DAY_FORMAT = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
const WEEKDAY_FORMAT = new Intl.DateTimeFormat(undefined, { weekday: 'short' })
const SHORT_DATE = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
const TIME_FORMAT = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })

// 0.75 -> "45m", 2.25 -> "2.3h"
export function formatHours(h) {
  if (!(h > 0.004)) return '0h'
  if (h < 1) return `${Math.max(1, Math.round(h * 60))}m`
  return `${Math.round(h * 10) / 10}h`
}

function dayLabel(key, todayKey) {
  if (key === todayKey) return 'Today'
  return DAY_FORMAT.format(keyToDate(key))
}

function rangeLabel(startKey, endKey) {
  if (startKey === endKey) return DAY_FORMAT.format(keyToDate(startKey))
  const a = keyToDate(startKey)
  const b = keyToDate(endKey)
  return `${WEEKDAY_FORMAT.format(a)} ${SHORT_DATE.format(a)} – ${WEEKDAY_FORMAT.format(b)} ${SHORT_DATE.format(b)}`
}

// "today at 10:00 AM", "Tue, Dec 15" — with the time only when it has one.
function dueLabel(item, todayKey) {
  const day = item.dueKey === todayKey ? 'today' : DAY_FORMAT.format(keyToDate(item.dueKey))
  return item.due.date.length > 10 ? `${day} at ${TIME_FORMAT.format(new Date(item.due.date))}` : day
}

// Free time can go negative (overbooked): "−1.5h".
function formatSignedHours(h) {
  return h < -0.004 ? `−${formatHours(-h)}` : formatHours(h)
}

function TaskLink({ task, openInDesktopApp }) {
  return (
    <a
      href={taskUrl(task, { desktopApp: openInDesktopApp })}
      {...(openInDesktopApp ? {} : { target: '_blank', rel: 'noreferrer' })}
    >
      {task.content}
    </a>
  )
}

// Only a task's current occurrence can be ticked off: closing a recurring
// task in Todoist completes the one that's due now and moves it on, so a
// checkbox on a later repeat would complete the wrong one. Later repeats get
// an empty slot the same width, so titles stay lined up.
function ForecastCheck({ item, completingIds, onComplete }) {
  if (item.occurrence > 0) return <span className="fc-check-spacer" aria-hidden="true" />
  return <CompleteCheckbox checked={completingIds.has(item.task.id)} onComplete={() => onComplete(item.task.id)} />
}

// The day's work window as one bar: meetings, short gaps, reserved time,
// then tasks and their buffer against what's left. Anything past capacity is shown as
// an overflow note rather than stretching the bar.
function DayBar({ day }) {
  // Scaled to the whole work day, so today's bar lines up with the others;
  // the part already gone by is hatched at the start.
  const total = (day.workMinutes + day.elapsedMinutes) / 60
  if (total <= 0) return <div className="fc-bar fc-bar-empty" aria-hidden="true" />
  const capacity = day.capacityHours
  const placed = Math.min(day.taskHours, capacity)
  const buffer = Math.min(day.bufferHours, capacity - placed)
  const segments = [
    ['past', day.elapsedMinutes / 60],
    ['meetings', day.meetingMinutes / 60],
    ['gaps', day.gapMinutes / 60],
    ['reserved', day.reservedMinutes / 60],
    [`tasks fc-${day.status}`, placed],
    [`buffer fc-${day.status}`, buffer],
    ['free', Math.max(0, capacity - placed - buffer)],
  ]
  return (
    <div className="fc-bar" aria-hidden="true">
      {segments.map(([cls, h]) =>
        h > 0.01 ? (
          <span key={cls} className={`fc-seg fc-seg-${cls}`} style={{ width: `${(h / total) * 100}%` }} />
        ) : null,
      )}
    </div>
  )
}

function eventTime(ev, dayDate) {
  if (ev.allDay) return 'All day'
  const start = new Date(ev.start)
  const end = new Date(ev.end)
  const startsBefore = start < dayDate
  const endsAfter = end > addDays(dayDate, 1)
  return `${startsBefore ? '…' : TIME_FORMAT.format(start)}–${endsAfter ? '…' : TIME_FORMAT.format(end)}`
}

function DayDetail({ day, todayKey, openInDesktopApp, completingIds, onComplete }) {
  const events = day.events.filter((e) => !e.allDay || e.busy || e.reason !== 'free')
  return (
    <div className="fc-detail">
      <div className="fc-detail-numbers">
        {day.isWorkday ? (
          <>
            {day.elapsedMinutes > 0.5 ? 'Rest of the work day' : 'Work day'} {formatHours(day.workMinutes / 60)} −
            meetings {formatHours(day.meetingMinutes / 60)}
            {day.gapMinutes > 0.5 && <> − short gaps {formatHours(day.gapMinutes / 60)}</>}
            {day.reservedMinutes > 0.5 && <> − reserved {formatHours(day.reservedMinutes / 60)}</>} ={' '}
            <strong>{formatHours(day.capacityHours)}</strong> for tasks
          </>
        ) : (
          'Not a work day'
        )}
      </div>

      {day.allocations.length > 0 && (
        <ul className="fc-alloc-list">
          {day.allocations.map(({ item, hours }) => (
            <li key={item.id} className={`fc-alloc${completingIds.has(item.task.id) ? ' is-completing' : ''}`}>
              <span className="fc-alloc-hours">{formatHours(hours)}</span>
              <span className="fc-alloc-body">
                <span className="fc-alloc-title">
                  <ForecastCheck item={item} completingIds={completingIds} onComplete={onComplete} />
                  <PriorityDot priority={item.task.priority} />
                  <TaskLink task={item.task} openInDesktopApp={openInDesktopApp} />
                </span>
                <span className="fc-alloc-meta">
                  {item.isAsap && !item.rolledOver ? (
                    <span className="fc-tag fc-tag-red">overdue · {formatDue(item.task.due)}</span>
                  ) : (
                    <span>due {dueLabel(item, todayKey)}</span>
                  )}
                  <span>{formatHours(item.taskHours)} total</span>
                  {item.held && <span className="fc-tag">on hold</span>}
                  {item.occurrence > 0 && <span className="fc-tag">repeat</span>}
                  {item.usedDefault && <span className="fc-tag">default estimate</span>}
                  {item.preds.length > 0 && (
                    <span className="fc-tag" title={item.preds.map((p) => p.task.content).join('\n')}>
                      after {item.preds.length === 1 ? item.preds[0].task.content : `${item.preds.length} blockers`}
                    </span>
                  )}
                  {item.squeezed && <span className="fc-tag fc-tag-red">chain can't fit before due</span>}
                </span>
              </span>
            </li>
          ))}
          {day.bufferHours > 0.004 && (
            <li className="fc-alloc fc-alloc-buffer">
              <span className="fc-alloc-hours">{formatHours(day.bufferHours)}</span>
              <span className="fc-alloc-body">Buffer for unplanned work</span>
            </li>
          )}
        </ul>
      )}

      {events.length > 0 && (
        <ul className="fc-event-list">
          {events.map((ev) => (
            <li key={ev.id ?? `${ev.summary}${ev.start}`} className={`fc-event${ev.busy ? '' : ' fc-event-ignored'}`}>
              <span className="fc-event-time">{eventTime(ev, day.date)}</span>
              <span className="fc-event-title">{ev.summary}</span>
              {ev.reason !== 'busy' && <span className="fc-tag">{ev.reason}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function DayRow({ day, todayKey, expanded, onToggle, openInDesktopApp, showBuffer, completingIds, onComplete }) {
  const noTaskTime = day.capacityHours <= 0.01 && day.taskHours <= 0.05
  return (
    <li className={`fc-day fc-day-${day.status}`}>
      <button type="button" className="fc-day-head fc-grid" aria-expanded={expanded} onClick={onToggle}>
        <span className="fc-day-name">{dayLabel(day.key, todayKey)}</span>
        <DayBar day={day} />
        {noTaskTime ? (
          <span className="fc-day-none fc-muted">{day.isWorkday ? 'no task time' : 'off'}</span>
        ) : (
          <>
            <span className="fc-num" title="Meetings, reserved time and gaps too short to use">
              {formatHours(day.busyHours)}
            </span>
            <span className="fc-num" title="Planned task work">
              {formatHours(day.taskHours)}
            </span>
            {showBuffer && (
              <span className="fc-num fc-muted" title="Room kept for unplanned work">
                {formatHours(day.bufferHours)}
              </span>
            )}
            <span className={`fc-num fc-free fc-free-${day.status}`} title="Task time left over">
              {formatSignedHours(day.freeHours)}
            </span>
          </>
        )}
      </button>
      {expanded && (
        <DayDetail
          day={day}
          todayKey={todayKey}
          openInDesktopApp={openInDesktopApp}
          completingIds={completingIds}
          onComplete={onComplete}
        />
      )}
    </li>
  )
}

function groupWeeks(days) {
  const weeks = []
  for (const day of days) {
    const monday = addDays(day.date, -((day.date.getDay() + 6) % 7)).getTime()
    let week = weeks[weeks.length - 1]
    if (!week || week.monday !== monday) {
      week = { monday, days: [] }
      weeks.push(week)
    }
    week.days.push(day)
  }
  return weeks
}

export default function ForecastView({
  forecast,
  calendarState,
  settings,
  onOpenSettings,
  openInDesktopApp,
  completingIds,
  onComplete,
}) {
  const [expanded, setExpanded] = useState(() => new Set())
  const [collapsed, setCollapsed] = useState(loadCollapsed)
  const isOpen = (id) => !collapsed.has(id)
  const toggleSection = (id) =>
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  const toggle = (key) =>
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })

  const { days, totals, crunches, startBy, notes, todayKey } = forecast
  const showBuffer = settings.bufferPercent > 0
  // Non-work days with nothing on them would just be noise.
  const shown = days.filter((d) => d.isWorkday || d.taskHours > 0.05 || d.events.some((e) => e.busy && !e.allDay))
  const weeks = groupWeeks(shown)
  const weekId = (week) => `week:${dayKey(new Date(week.monday))}`

  // Saved, dropping weeks that have scrolled out of view.
  const currentWeekIds = weeks.map(weekId).join(',')
  useEffect(() => {
    const keep = new Set(currentWeekIds.split(','))
    try {
      localStorage.setItem(
        COLLAPSED_KEY,
        JSON.stringify([...collapsed].filter((id) => !id.startsWith('week:') || keep.has(id))),
      )
    } catch {
      // ignore storage failures
    }
  }, [collapsed, currentWeekIds])
  // Day indexes (0 = today) can run past the horizon for crunch ranges.
  const idxKey = (i) => days[i]?.key ?? dayKey(addDays(keyToDate(todayKey), i))

  return (
    <div className={`forecast${showBuffer ? ' has-buffer' : ''}`}>
      <CalendarStatus calendarState={calendarState} settings={settings} onOpenSettings={onOpenSettings} />

      <div className="fc-summary">
        <div className="fc-stat">
          <span className="fc-stat-value">{formatHours(totals.dueHours)}</span>
          <span className="fc-stat-label">of task work due</span>
          {totals.aheadHours > 0.05 && (
            <span className="fc-stat-label" title="Planned in these weeks for tasks due after them">
              + {formatHours(totals.aheadHours)} on later tasks
            </span>
          )}
          {totals.bufferHours > 0.05 && (
            <span className="fc-stat-label" title={`Room kept for unplanned work: ${settings.bufferPercent}% of planned tasks`}>
              + {formatHours(totals.bufferHours)} buffer
            </span>
          )}
        </div>
        <div className="fc-stat">
          <span className="fc-stat-value">{formatHours(totals.capacityHours)}</span>
          <span className="fc-stat-label">of task time available</span>
        </div>
        <div className={`fc-stat${totals.redDays ? ' fc-stat-red' : ''}`}>
          <span className="fc-stat-value">{totals.redDays}</span>
          <span className="fc-stat-label">{totals.redDays === 1 ? 'red day' : 'red days'}</span>
        </div>
        <div className={`fc-stat${totals.yellowDays ? ' fc-stat-yellow' : ''}`}>
          <span className="fc-stat-value">{totals.yellowDays}</span>
          <span className="fc-stat-label">{totals.yellowDays === 1 ? 'yellow day' : 'yellow days'}</span>
        </div>
      </div>
      <p className="fc-caption">
        Next {settings.horizonWeeks} {settings.horizonWeeks === 1 ? 'week' : 'weeks'}
        {totals.overdueHours > 0.01 && <> · includes {formatHours(totals.overdueHours)} overdue, placed first</>}
      </p>

      {crunches.length > 0 && (
        <section className="fc-card fc-card-alert">
          <SectionToggle
            title="Crunches"
            count={crunches.length}
            expanded={isOpen('crunches')}
            onToggle={() => toggleSection('crunches')}
          />
          {isOpen('crunches') && (
            <>
              <p className="fc-card-hint">
                The work that has to start and finish in these ranges is more than the time in them. Moving work around
                inside the range can't fix it — something has to move out, shrink, or get help.
              </p>
              <ul className="fc-list">
                {crunches.map((c) => (
                  <li key={`${c.start}-${c.end}`}>
                    <strong>{rangeLabel(idxKey(c.start), idxKey(c.end))}</strong>:{' '}
                    {c.capacity < 0.05 ? (
                      <>{formatHours(c.taskHours)} of work and no task time (check its lead time or your time off)</>
                    ) : (
                      <>
                        {formatHours(c.short)} short — {formatHours(c.taskHours)} of work
                        {c.bufferHours > 0.004 && <> + {formatHours(c.bufferHours)} buffer</>},{' '}
                        {formatHours(c.capacity)} of task time
                      </>
                    )}
                    <span className="fc-list-sub">
                      {[...c.items]
                        .sort((a, b) => b.hours - a.hours)
                        .slice(0, 4)
                        .map((it) => `${it.task.content} (${formatHours(it.taskHours)})`)
                        .join(' · ')}
                      {c.items.length > 4 && ` · +${c.items.length - 4} more`}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}

      {startBy.length > 0 && (
        <section className="fc-card">
          <SectionToggle
            title="Start by"
            count={startBy.length}
            expanded={isOpen('startBy')}
            onToggle={() => toggleSection('startBy')}
          />
          {isOpen('startBy') && (
            <>
              <p className="fc-card-hint">
                The last day each bigger task can start and still be done on time, given everything else due around it.
              </p>
              <ul className="fc-list">
                {startBy.map(({ item, latestStart, cantFit, shortHours }) => (
                  <li
                    key={item.id}
                    className={[
                      'fc-startby',
                      cantFit || latestStart <= 0 ? 'fc-urgent' : '',
                      completingIds.has(item.task.id) ? 'is-completing' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                  >
                    <ForecastCheck item={item} completingIds={completingIds} onComplete={onComplete} />
                    <span>
                      <strong>
                        {cantFit
                          ? `${formatHours(shortHours)} short`
                          : latestStart <= 0
                            ? 'Today'
                            : dayLabel(idxKey(latestStart), todayKey)}
                      </strong>{' '}
                      <TaskLink task={item.task} openInDesktopApp={openInDesktopApp} />{' '}
                      <span className="fc-muted">
                        {formatHours(item.taskHours)} · due {dueLabel(item, todayKey)}
                        {item.held && ' · on hold'}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}

      {weeks.map((week) => {
        const sum = (key) => week.days.reduce((s, d) => s + d[key], 0)
        const id = weekId(week)
        const open = isOpen(id)
        const red = week.days.filter((d) => d.status === 'red').length
        const yellow = week.days.filter((d) => d.status === 'yellow').length
        return (
          <section key={week.monday} className={`fc-week${open ? '' : ' is-collapsed'}`}>
            <div className="fc-week-head fc-grid">
              {/* Totals stay visible while collapsed, like Up Next's queued time. */}
              <button
                type="button"
                className="section-toggle fc-week-toggle"
                aria-expanded={open}
                onClick={() => toggleSection(id)}
              >
                <span className="section-chevron" aria-hidden="true">
                  {open ? '▾' : '▸'}
                </span>
                Week of {SHORT_DATE.format(new Date(week.monday))}
                {!open && (red > 0 || yellow > 0) && (
                  <span className="fc-week-flags">
                    {red > 0 && <span className="fc-flag fc-flag-red">{red} red</span>}
                    {yellow > 0 && <span className="fc-flag fc-flag-yellow">{yellow} yellow</span>}
                  </span>
                )}
              </button>
              <span className="fc-num" title="Meetings, reserved time and short gaps this week">
                <span className="fc-col-label">Busy</span>
                {formatHours(sum('busyHours'))}
              </span>
              <span className="fc-num" title="Planned task work this week">
                <span className="fc-col-label">Tasks</span>
                {formatHours(sum('taskHours'))}
              </span>
              {showBuffer && (
                <span className="fc-num" title="Room kept for unplanned work this week">
                  <span className="fc-col-label">Buffer</span>
                  {formatHours(sum('bufferHours'))}
                </span>
              )}
              <span className="fc-num" title="Task time left over this week">
                <span className="fc-col-label">Free</span>
                {formatSignedHours(sum('freeHours'))}
              </span>
            </div>
            {open && (
              <ul className="fc-days">
                {week.days.map((day) => (
                  <DayRow
                    key={day.key}
                    day={day}
                    todayKey={todayKey}
                    expanded={expanded.has(day.key)}
                    onToggle={() => toggle(day.key)}
                    openInDesktopApp={openInDesktopApp}
                    showBuffer={showBuffer}
                    completingIds={completingIds}
                    onComplete={onComplete}
                  />
                ))}
              </ul>
            )}
          </section>
        )
      })}

      <Legend showBuffer={showBuffer} />
      <Notes notes={notes} settings={settings} />
    </div>
  )
}

function CalendarStatus({ calendarState, settings, onOpenSettings }) {
  if (!settings.icalUrl) {
    return (
      <div className="fc-banner">
        No calendar connected, so meetings aren't counted yet.{' '}
        <button type="button" className="link-button" onClick={onOpenSettings}>
          Add your calendar's secret iCal address
        </button>
      </div>
    )
  }
  if (calendarState.error) {
    return (
      <div className="fc-banner fc-banner-error">
        Calendar: {calendarState.error}{' '}
        <button type="button" className="link-button" onClick={calendarState.refresh}>
          Try again
        </button>
      </div>
    )
  }
  if (!calendarState.calendar) {
    return <div className="fc-banner">Loading calendar…</div>
  }
  return (
    <div className="fc-status">
      Calendar{calendarState.calendar.name ? `: ${calendarState.calendar.name}` : ''} · updated{' '}
      {TIME_FORMAT.format(calendarState.fetchedAt)}
      {calendarState.loading && ' · refreshing…'}
    </div>
  )
}

function Legend({ showBuffer }) {
  return (
    <div className="fc-legend" aria-hidden="true">
      <span>
        <i className="fc-seg-meetings" />
        Meetings
      </span>
      <span>
        <i className="fc-seg-gaps" />
        Short gaps
      </span>
      <span>
        <i className="fc-seg-reserved" />
        Reserved
      </span>
      <span className="fc-legend-note">(together: Busy)</span>
      <span>
        <i className="fc-seg-tasks fc-ok" />
        Tasks
      </span>
      {showBuffer && (
        <span>
          <i className="fc-seg-buffer fc-ok" />
          Buffer
        </span>
      )}
      <span>
        <i className="fc-seg-free" />
        Free
      </span>
      <span>
        <i className="fc-seg-past" />
        Already passed (today)
      </span>
    </div>
  )
}

function Notes({ notes, settings }) {
  const lines = []
  if (notes.unexpanded.length) {
    lines.push(
      <>
        Couldn't read the repeat pattern of {notes.unexpanded.map((t) => `"${t.content}" (${t.due.string})`).join(', ')}{' '}
        — only the next occurrence is counted.
      </>,
    )
  }
  if (notes.defaultCount) {
    lines.push(
      <>
        {notes.defaultCount} {notes.defaultCount === 1 ? 'task has' : 'tasks have'} no duration and{' '}
        {notes.defaultCount === 1 ? 'uses' : 'use'} the {formatHours(settings.defaultDurationMinutes / 60)} default.
      </>,
    )
  }
  if (notes.heldCounted) {
    lines.push(
      <>
        {notes.heldCounted} on-hold {notes.heldCounted === 1 ? 'task is' : 'tasks are'} counted in{' '}
        {notes.heldCounted === 1 ? 'its' : 'their'} last {settings.heldWorkDays} work{' '}
        {settings.heldWorkDays === 1 ? 'day' : 'days'} before due.
      </>,
    )
  }
  if (notes.undated.length) {
    lines.push(
      <>
        Not counted: {notes.undated.length} {notes.undated.length === 1 ? 'task' : 'tasks'} with no due date.
      </>,
    )
  }
  if (notes.held.length) {
    lines.push(
      <>
        Not counted: {notes.held.length} on hold{settings.includeHeld ? ' with no due date' : ''} (
        {notes.held
          .map((t) => t.content)
          .slice(0, 3)
          .join(', ')}
        {notes.held.length > 3 ? ', …' : ''}).
      </>,
    )
  }
  if (!lines.length) return null
  return (
    <ul className="fc-notes">
      {lines.map((l, i) => (
        <li key={i}>{l}</li>
      ))}
    </ul>
  )
}
