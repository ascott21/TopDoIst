import { useEffect, useMemo, useRef, useState } from 'react'
import { addDays, dayKey, keyToDate } from '../lib/forecast/days'
import { hitDays, lookupFamily, searchTasks, sessionBar, sessionPart } from '../lib/forecast/lookup'
import { formatMinutes, formatTaskDuration } from '../lib/duration'
import { taskUrl, formatDue, formatProjectMeta, isOverdue } from '../lib/taskDisplay'
import CompleteCheckbox from './CompleteCheckbox'
import PriorityDot from './PriorityDot'
import SectionToggle from './SectionToggle'

// Which Forecast sections are collapsed (Crunches, and weeks as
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

// 0.75 -> "45m", 1 -> "1h", 2.25 -> "2h 15m", to the nearest minute. Rounded
// before choosing the format, so 59.7 minutes reads "1h", not "60m".
export function formatHours(h) {
  if (!(h > 0.004)) return '0h'
  return formatMinutes(Math.max(1, Math.round(h * 60)))
}

// For the overview (summary cards, week and day rows, crunches): to the
// nearest 10 minutes, so it isn't full of odd minutes. A day's drop-down,
// search results and hover tips stay exact. A few minutes reads "<10m", not "0h".
export function formatRoundedHours(h) {
  if (!(h > 0.004)) return '0h'
  const tens = Math.round((h * 60) / 10)
  return tens === 0 ? '<10m' : formatMinutes(tens * 10)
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

// Free time can go negative (overbooked): "−1h 30m".
function formatSignedHours(h, format = formatHours) {
  return h < -0.004 ? `−${format(-h)}` : format(h)
}

function TaskLink({ task, openInDesktopApp, className }) {
  return (
    <a
      className={className}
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
function DayBar({ day, hitHours = 0 }) {
  // Scaled to the whole work day, so today's bar lines up with the others;
  // the part already gone by is hatched at the start.
  const total = (day.workMinutes + day.elapsedMinutes) / 60
  if (total <= 0) return <div className="fc-bar fc-bar-empty" aria-hidden="true" />
  const capacity = day.capacityHours
  const placed = Math.min(day.taskHours, capacity)
  const buffer = Math.min(day.bufferHours, capacity - placed)
  // A searched-for task's share of the day is outlined, the rest faded.
  const hit = Math.min(hitHours, placed)
  const segments = [
    ['past', day.elapsedMinutes / 60],
    ['meetings', day.meetingMinutes / 60],
    ['gaps', day.gapMinutes / 60],
    ['reserved', day.reservedMinutes / 60],
    [`tasks fc-${day.status} fc-seg-hit`, hit],
    [`tasks fc-${day.status}${hit > 0 ? ' fc-seg-faded' : ''}`, placed - hit],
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

// "part 2 of 3 · next Thu, Dec 24" / "part 3 of 3 · final block"; null for
// a task done in one session.
function partWords(item, session, todayKey) {
  const { index, count, next } = sessionPart(item, session)
  if (count < 2) return null
  return `part ${index + 1} of ${count} · ${next ? `next ${dayLabel(next.key, todayKey)}` : 'final block'}`
}

// A bar the width of the whole task, one segment per session sized by its
// share of the hours: earlier sessions light, this one dark, later ones
// outlined. One solid bar = the whole task in this session.
function SessionMarker({ item, session, label }) {
  const segs = sessionBar(item.sessions, Math.max(0, session))
  return (
    <span className="fc-part-bar" role="img" aria-label={label} title={label}>
      {segs.map((sg, i) => (
        <span key={i} className={`fc-part-seg fc-part-${sg.kind}`} style={{ width: `${sg.width}px` }} />
      ))}
    </span>
  )
}

// "start early · no work time Fri, Dec 25 – Sun, Dec 27"
function startsEarlyWords(item) {
  const { opensKey, byKey } = item.startsEarly
  return `start early · no work time ${rangeLabel(opensKey, byKey)}`
}

// One task in a day's list: just its name until opened (the space right of
// the title, a button at least 44px wide, toggles the details).
// Before a task's name in a day's list, its shape says when it's due and
// its color says its priority (Todoist's p1 red, p2 orange, p3 blue, p4
// gray). A ringed dot: this is the day it's due. A small dot (an empty
// small ring for p4): the last work day before it's due, when the due day
// has no time for it (due 8am Monday, so Friday). A "!": a day after it was
// due — overdue work, or work that had to roll over from a day that's
// already over. Otherwise a short dash, so names stay lined up.
function DueMarker({ item, dayKeyOf, todayKey }) {
  const when = dueLabel(item, todayKey)
  const pri = item.task.priority ?? 1
  const priText = `priority ${5 - pri}`
  const cls = `fc-due-mark fc-pri-${pri}`
  if (dayKeyOf !== item.dueKey && dayKeyOf === item.lastWorkKey) {
    const text = `Last work day before it's due (${when}), ${priText}`
    return (
      <span className={cls} role="img" aria-label={text} title={text}>
        <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
          {pri > 1 ? (
            <circle cx="8" cy="8" r="3.6" fill="currentColor" />
          ) : (
            <circle cx="8" cy="8" r="3.2" fill="none" stroke="currentColor" strokeWidth="1.4" />
          )}
        </svg>
      </span>
    )
  }
  if (dayKeyOf === item.dueKey) {
    return (
      <span className={cls} role="img" aria-label={`Due this day (${when}), ${priText}`} title={`Due this day — ${when}, ${priText}`}>
        <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
          <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.6" />
          <circle cx="8" cy="8" r="2.6" fill="currentColor" />
        </svg>
      </span>
    )
  }
  if (dayKeyOf > item.dueKey) {
    return (
      <span className={cls} role="img" aria-label={`Past due (was due ${when}), ${priText}`} title={`Past due — was due ${when}, ${priText}`}>
        <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
          <circle cx="8" cy="8" r="7" fill="currentColor" />
          <path d="M8 4.2v4.6" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" />
          <circle cx="8" cy="11.6" r="1.05" fill="#fff" />
        </svg>
      </span>
    )
  }
  const label = priText[0].toUpperCase() + priText.slice(1)
  return (
    <span className={cls} role="img" aria-label={label} title={label}>
      <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
        <path d="M4.5 8h7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      </svg>
    </span>
  )
}

function AllocRow({ item, hours, session, dayKeyOf, todayKey, open, onToggle, isHit, openInDesktopApp, completingIds, onComplete }) {
  const words = partWords(item, session, todayKey)
  const detailsId = `fc-alloc-${item.id}-${session}`
  return (
    <li className={['fc-alloc', isHit ? 'is-hit' : '', completingIds.has(item.task.id) ? 'is-completing' : ''].filter(Boolean).join(' ')}>
      <div className="fc-alloc-line">
        <span className="fc-alloc-hours">{formatHours(hours)}</span>
        <ForecastCheck item={item} completingIds={completingIds} onComplete={onComplete} />
        <DueMarker item={item} dayKeyOf={dayKeyOf} todayKey={todayKey} />
        <TaskLink task={item.task} openInDesktopApp={openInDesktopApp} className="fc-alloc-link" />
        {item.startsEarly && (
          <span className="fc-early" title={startsEarlyWords(item)}>
            early
          </span>
        )}
        <button
          type="button"
          className="fc-alloc-more"
          aria-expanded={open}
          aria-controls={detailsId}
          aria-label={`${open ? 'Hide' : 'Show'} details for ${item.task.content}`}
          onClick={onToggle}
        >
          <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" className={open ? 'is-open' : ''}>
            <path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>
      {open && (
        <div className="fc-alloc-meta" id={detailsId}>
          {/* The marker before the name already shows priority by color. */}
          <span>p{5 - (item.task.priority ?? 1)}</span>
          <SessionMarker item={item} session={session} label={words ?? 'whole task'} />
          {words && <span className="fc-part-words">{words}</span>}
          {item.isAsap && !item.rolledOver ? (
            <span className="fc-tag fc-tag-red">overdue · {formatDue(item.due)}</span>
          ) : (
            <span>
              due {dueLabel(item, todayKey)}
              {item.dueFrom && ' (parent)'}
            </span>
          )}
          <span>
            {formatHours(item.taskHours)} total{item.usedDefault ? ' (default)' : ''}
          </span>
          {item.held && <span className="fc-tag">on hold</span>}
          {item.occurrence > 0 && <span className="fc-tag">repeat</span>}
          {item.preds.length > 0 && (
            <span className="fc-tag" title={item.preds.map((p) => p.task.content).join('\n')}>
              after {item.preds.length === 1 ? item.preds[0].task.content : `${item.preds.length} blockers`}
            </span>
          )}
          {item.startsEarly && <span className="fc-tag fc-tag-due">{startsEarlyWords(item)}</span>}
          {item.squeezed && <span className="fc-tag fc-tag-red">chain can't fit before due</span>}
        </div>
      )}
    </li>
  )
}

function DayDetail({ day, todayKey, openInDesktopApp, completingIds, onComplete, isRowOpen, onToggleRow, hitTaskIds }) {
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
          {day.allocations.map(({ item, hours, session }) => (
            <AllocRow
              key={item.id}
              item={item}
              hours={hours}
              session={session}
              dayKeyOf={day.key}
              todayKey={todayKey}
              open={isRowOpen(day.key, item)}
              onToggle={() => onToggleRow(day.key, item)}
              isHit={hitTaskIds.has(item.task.id)}
              openInDesktopApp={openInDesktopApp}
              completingIds={completingIds}
              onComplete={onComplete}
            />
          ))}
          {day.bufferHours > 0.004 && (
            <li className="fc-alloc fc-alloc-buffer">
              <div className="fc-alloc-line">
                <span className="fc-alloc-hours">{formatHours(day.bufferHours)}</span>
                <span>Buffer for unplanned work</span>
              </div>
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

// "3h tasks + 45m buffer", for the combined Tasks column's tip.
function tasksTip(taskHours, bufferHours, what) {
  if (bufferHours <= 0.004) return what
  return `${what}: ${formatHours(taskHours)} tasks + ${formatHours(bufferHours)} buffer for unplanned work`
}

function DayRow({ day, todayKey, expanded, onToggle, openInDesktopApp, completingIds, onComplete, hitHours, dimmed, rowProps }) {
  const noTaskTime = day.capacityHours <= 0.01 && day.taskHours <= 0.05
  const isHit = hitHours > 0
  return (
    <li className={['fc-day', `fc-day-${day.status}`, isHit ? 'is-hit' : '', dimmed ? 'is-dimmed' : ''].filter(Boolean).join(' ')}>
      <button type="button" className="fc-day-head fc-grid" aria-expanded={expanded} onClick={onToggle}>
        <span className="fc-day-name">
          {isHit && <span className="fc-hit-dot" aria-hidden="true" />}
          {dayLabel(day.key, todayKey)}
        </span>
        <DayBar day={day} hitHours={hitHours} />
        {noTaskTime ? (
          <span className="fc-day-none fc-muted">{day.isWorkday ? 'no task time' : 'off'}</span>
        ) : (
          <>
            <span className="fc-num" title="Meetings, reserved time and gaps too short to use">
              {formatRoundedHours(day.busyHours)}
            </span>
            <span className="fc-num" title={tasksTip(day.taskHours, day.bufferHours, 'Planned task work')}>
              {formatRoundedHours(day.taskHours + day.bufferHours)}
            </span>
            <span className={`fc-num fc-free fc-free-${day.status}`} title="Task time left over">
              {formatSignedHours(day.freeHours, formatRoundedHours)}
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
          {...rowProps}
        />
      )}
    </li>
  )
}

// ---- Search ------------------------------------------------------------------

function shortRange(a, b) {
  const da = keyToDate(a)
  if (a === b) return DAY_FORMAT.format(da)
  const db = keyToDate(b)
  return da.getMonth() === db.getMonth()
    ? `${SHORT_DATE.format(da)}–${db.getDate()}`
    : `${SHORT_DATE.format(da)} – ${SHORT_DATE.format(db)}`
}

// The short answer shown beside each suggestion: for a parent, every day it
// or a subtask is planned on.
function searchHint(task, family, forecast) {
  const result = family.own
  const planned = [...hitDays(family).keys()]
  if (family.subtasks.length && planned.length) {
    const later = [result, ...family.subtasks.map((s) => s.result)].some((r) => r.laterHours > 0)
    const range = shortRange(planned[0], planned[planned.length - 1]) + (later ? ' +' : '')
    if (isOverdue(task.due)) return { text: `overdue · ${range}`, tone: 'red' }
    return { text: task.due?.is_recurring ? `repeats · ${range}` : range, tone: 'blue' }
  }
  switch (result.status) {
    case 'planned': {
      const { sessions, laterHours, first } = result
      if (!sessions.length) return { text: `after ${SHORT_DATE.format(keyToDate(forecast.horizonEndKey))}` }
      const range = shortRange(sessions[0].key, sessions[sessions.length - 1].key) + (laterHours > 0 ? ' +' : '')
      if (first.isAsap && !first.rolledOver) return { text: `overdue · ${range}`, tone: 'red' }
      if (first.due.is_recurring) return { text: `repeats · ${range}`, tone: 'blue' }
      return { text: range, tone: 'blue' }
    }
    case 'held':
      return { text: 'on hold' }
    case 'undated':
      return { text: 'no due date' }
    case 'viaSubtasks':
      return { text: 'subtasks not planned' }
    case 'none':
      return { text: 'nothing planned' }
    default:
      return { text: 'not in Forecast' }
  }
}

function dueText(due, todayKey) {
  if (!due?.date) return null
  const key = due.date.slice(0, 10)
  const day = key === todayKey ? 'today' : DAY_FORMAT.format(keyToDate(key))
  const time = due.date.length > 10 ? ` at ${TIME_FORMAT.format(new Date(due.date))}` : ''
  return isOverdue(due) ? { text: `overdue · ${day}${time}`, overdue: true } : { text: `due ${day}${time}` }
}

// The sessions of one task, as a list.
function SessionList({ result, forecast, settings, todayKey }) {
  return (
    <ul className="fc-sessions">
      {result.sessions.map((s) => (
        <li key={s.key}>
          <span className="fc-session-day">{dayLabel(s.key, todayKey)}</span>
          <strong>{formatHours(s.hours)}</strong>
        </li>
      ))}
      {result.laterHours > 0 && (
        <li className="fc-session-later">
          <span className="fc-session-day">After {SHORT_DATE.format(keyToDate(forecast.horizonEndKey))}</span>
          <strong>{formatHours(result.laterHours)}</strong> · past the {settings.horizonWeeks}-week forecast
        </li>
      )}
    </ul>
  )
}

const hasSessions = (result) => result.status === 'planned' && (result.sessions.length > 0 || result.laterHours > 0)

// Why a subtask in a parent's result has no sessions, in a few words.
function subtaskReason(result, settings) {
  switch (result.status) {
    case 'held':
      return 'on hold'
    case 'undated':
      return 'no due date'
    case 'viaSubtasks':
      return null // its own subtasks follow
    case 'notAssigned':
      return 'assigned to someone else'
    case 'notInProjects':
      return 'not in the Forecast'
    default:
      return `nothing in the next ${settings.horizonWeeks} weeks`
  }
}

// What the search found: the task, a line like the rest of the app (project,
// duration, due date, status), and when its work sessions are — or why the
// forecast doesn't have it. A parent also lists its open subtasks the same
// way; its own sessions show only when it has time beyond theirs.
function SearchResult({ task, family, forecast, settings, projectsById, sectionsById, todayKey, openInDesktopApp, onOpenSettings }) {
  const own = formatTaskDuration(task)
  const duration = own ?? (settings.defaultDurationMinutes > 0 ? `${formatMinutes(settings.defaultDurationMinutes)} (default)` : null)
  const result = family.own
  const { subtasks } = family
  const inherited = forecast.inheritedDue.get(task.id)
  const due = dueText(inherited?.due ?? task.due, todayKey)
  const first = result.first
  const tags = []
  if ((inherited?.due ?? task.due)?.is_recurring) tags.push('repeats')
  if (first?.held) tags.push('on hold')
  if (first?.startsEarly) tags.push('starts early')
  if (first?.preds.length) {
    tags.push(first.preds.length === 1 ? `after ${first.preds[0].task.content}` : `after ${first.preds.length} blockers`)
  }
  for (const b of first?.externalBlockers ?? []) tags.push(`after ${b.content}`)

  let reason = null
  let action = null
  const project = projectsById[task.project_id]?.name ?? 'Its project'
  switch (result.status) {
    case 'planned':
      if (!result.sessions.length && !result.laterHours) reason = `Nothing planned for it in the next ${settings.horizonWeeks} weeks.`
      break
    case 'held':
      reason = settings.includeHeld
        ? "On hold with no due date, so the Forecast doesn't count it."
        : "On hold, so the Forecast doesn't count it."
      if (!settings.includeHeld) action = 'Forecast settings'
      break
    case 'undated':
      reason = "Not planned: it has no due date, so the Forecast doesn't count it."
      break
    case 'viaSubtasks':
      if (!subtasks.length) reason = 'Its subtasks cover all of its time.'
      break
    case 'notAssigned':
      reason = "Not in the Forecast: it's assigned to someone else."
      break
    case 'notInProjects':
      reason = `Not in the Forecast: ${project} isn't one of its projects.`
      action = 'Change Forecast projects'
      break
    default:
      reason = `Nothing to plan for it in the next ${settings.horizonWeeks} weeks.`
  }

  return (
    <section className={`fc-result${[result, ...subtasks.map((s) => s.result)].some(hasSessions) ? ' is-planned' : ''}`} aria-live="polite">
      <TaskLink task={task} openInDesktopApp={openInDesktopApp} className="fc-result-title" />
      <div className="fc-result-sub">
        <PriorityDot priority={task.priority} />
        <span>{formatProjectMeta(task, projectsById, sectionsById)}</span>
        {duration && (
          <span className="task-duration">
            <svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true">
              <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.3" />
              <path d="M8 4.8V8l2.2 1.6" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            {duration}
          </span>
        )}
        {due && (
          <span
            className={due.overdue ? 'fc-result-overdue' : undefined}
            title={inherited ? `From its parent, ${inherited.from.content}` : undefined}
          >
            {due.text}
            {inherited && ' (parent)'}
          </span>
        )}
        {tags.map((t) => (
          <span key={t} className="fc-tag">
            {t}
          </span>
        ))}
      </div>
      {hasSessions(result) && (
        <>
          {subtasks.length > 0 && <h3 className="fc-result-heading">The task itself</h3>}
          <SessionList result={result} forecast={forecast} settings={settings} todayKey={todayKey} />
        </>
      )}
      {reason && <p className="fc-result-reason">{reason}</p>}
      {action && (
        <button type="button" className="link-button fc-result-action" onClick={onOpenSettings}>
          {action}
        </button>
      )}
      {subtasks.length > 0 && (
        <>
          <h3 className="fc-result-heading">Subtasks</h3>
          <ul className="fc-subtasks">
            {subtasks.map(({ task: sub, depth, result: r }) => {
              const why = hasSessions(r) ? null : subtaskReason(r, settings)
              return (
                <li key={sub.id} style={depth ? { marginLeft: `${Math.min(depth, 3) * 1.1}rem` } : undefined}>
                  <TaskLink task={sub} openInDesktopApp={openInDesktopApp} className="fc-subtask-title" />
                  {why && <span className="fc-tag">{why}</span>}
                  {hasSessions(r) && <SessionList result={r} forecast={forecast} settings={settings} todayKey={todayKey} />}
                </li>
              )
            })}
          </ul>
        </>
      )}
    </section>
  )
}

// Lives in the app's top row, behind its search button.
export function ForecastSearch({ tasks, projectsById, forecast, selectedTask, onSelect, onClose, autoFocus }) {
  const [query, setQuery] = useState(selectedTask?.content ?? '')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  // Picked from elsewhere (the When? button on Tasks): show its name.
  const shownId = useRef(selectedTask?.id ?? null)
  useEffect(() => {
    if ((selectedTask?.id ?? null) === shownId.current) return
    shownId.current = selectedTask?.id ?? null
    setQuery(selectedTask?.content ?? '')
  }, [selectedTask])

  const matches = useMemo(() => (open ? searchTasks(tasks, query, projectsById) : []), [open, tasks, query, projectsById])
  const pick = (task) => {
    shownId.current = task.id
    setQuery(task.content)
    setOpen(false)
    onSelect(task.id)
  }
  const clear = () => {
    shownId.current = null
    setQuery('')
    setOpen(false)
    onSelect(null)
    onClose?.()
  }
  const listId = 'fc-search-list'
  const showList = open && query.trim() !== ''

  return (
    <div className="fc-search">
      <div className="search-bar">
        <input
          type="text"
          role="combobox"
          aria-expanded={showList}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={showList && matches[active] ? `fc-sug-${matches[active].id}` : undefined}
          aria-label="Find a task in the forecast"
          placeholder="When will I work on…?"
          autoFocus={autoFocus}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setActive(0)
            setOpen(true)
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' && matches.length) {
              e.preventDefault()
              setOpen(true)
              setActive((i) => (i + 1) % matches.length)
            } else if (e.key === 'ArrowUp' && matches.length) {
              e.preventDefault()
              setActive((i) => (i - 1 + matches.length) % matches.length)
            } else if (e.key === 'Enter' && showList && matches[active]) {
              e.preventDefault()
              pick(matches[active])
            } else if (e.key === 'Escape') {
              if (showList) setOpen(false)
              else if (query) clear()
              else onClose?.()
            }
          }}
        />
        {(query || selectedTask) && (
          <button type="button" className="icon-button" onClick={clear} aria-label="Clear search">
            ×
          </button>
        )}
      </div>
      {showList && (
        <ul className="fc-sugs" id={listId} role="listbox" aria-label="Matching tasks">
          {matches.map((task, i) => {
            const hint = searchHint(task, lookupFamily(task, forecast, tasks), forecast)
            return (
              <li
                key={task.id}
                id={`fc-sug-${task.id}`}
                role="option"
                aria-selected={i === active}
                className={`fc-sug${i === active ? ' is-active' : ''}`}
                // Keep focus in the box, so blur doesn't close the list first.
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setActive(i)}
                onClick={() => pick(task)}
              >
                <PriorityDot priority={task.priority} />
                <span className="fc-sug-text">
                  <span className="fc-sug-title">{task.content}</span>
                  <span className="fc-sug-project">{projectsById[task.project_id]?.name ?? ''}</span>
                </span>
                <span className={`fc-sug-hint${hint.tone ? ` fc-sug-hint-${hint.tone}` : ''}`}>{hint.text}</span>
              </li>
            )
          })}
          {matches.length === 0 && <li className="fc-sug-empty">No tasks match.</li>}
        </ul>
      )}
    </div>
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
  tasks,
  projectsById,
  sectionsById,
  selectedTaskId,
  onSelectTask,
}) {
  const selectedTask = selectedTaskId ? tasks.find((t) => t.id === selectedTaskId) ?? null : null
  // The task searched for, and its open subtasks with it.
  const family = useMemo(
    () => (selectedTask ? lookupFamily(selectedTask, forecast, tasks) : null),
    [selectedTask, forecast, tasks],
  )
  const hits = useMemo(() => hitDays(family), [family])
  const hitTaskIds = useMemo(
    () => new Set(family ? [selectedTaskId, ...family.subtasks.map((s) => s.task.id)] : []),
    [family, selectedTaskId],
  )

  // Arriving with a task already picked (its When? button) opens its days.
  const [expanded, setExpanded] = useState(() => new Set(hits.keys()))
  const [collapsed, setCollapsed] = useState(loadCollapsed)
  // While a task is searched for: weeks opened or closed by hand (else the
  // weeks it's planned in are open), and task rows opened or closed by hand
  // (else its own rows are open, the rest closed).
  const [weekOverride, setWeekOverride] = useState({})
  const [rowOverride, setRowOverride] = useState({})
  const hitWeekIds = useMemo(() => {
    const ids = new Set()
    for (const key of hits.keys()) {
      const d = keyToDate(key)
      ids.add(`week:${dayKey(addDays(d, -((d.getDay() + 6) % 7)))}`)
    }
    return ids
  }, [hits])

  // A newly picked task opens every day it's planned on (and only those).
  const lastSelected = useRef(selectedTaskId)
  useEffect(() => {
    if (lastSelected.current === selectedTaskId) return
    lastSelected.current = selectedTaskId
    setWeekOverride({})
    setRowOverride({})
    setExpanded(new Set(hits.keys()))
  }, [selectedTaskId, hits])
  // The task was completed or deleted: drop the search.
  useEffect(() => {
    if (selectedTaskId && tasks.length && !selectedTask) onSelectTask(null)
  }, [selectedTaskId, selectedTask, tasks.length, onSelectTask])

  const isOpen = (id) => {
    if (id in weekOverride) return weekOverride[id]
    return !collapsed.has(id) || hitWeekIds.has(id)
  }
  const toggleSection = (id) => {
    if (hitWeekIds.has(id) || id in weekOverride) {
      setWeekOverride((prev) => ({ ...prev, [id]: !isOpen(id) }))
      return
    }
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }
  const rowKey = (key, item) => `${key}|${item.id}`
  const isRowOpen = (key, item) => {
    const k = rowKey(key, item)
    return k in rowOverride ? rowOverride[k] : item.task.id === selectedTaskId
  }
  const onToggleRow = (key, item) => setRowOverride((prev) => ({ ...prev, [rowKey(key, item)]: !isRowOpen(key, item) }))
  const toggle = (key) =>
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })

  const { days, totals, crunches, notes, todayKey } = forecast
  const showBuffer = settings.bufferPercent > 0
  const sumDays = (key) => days.reduce((s, d) => s + d[key], 0)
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
    <div className="forecast">
      {selectedTask && family && (
        <SearchResult
          task={selectedTask}
          family={family}
          forecast={forecast}
          settings={settings}
          projectsById={projectsById}
          sectionsById={sectionsById}
          todayKey={todayKey}
          openInDesktopApp={openInDesktopApp}
          onOpenSettings={onOpenSettings}
        />
      )}

      <CalendarStatus calendarState={calendarState} settings={settings} onOpenSettings={onOpenSettings} />

      {/* Same order as the week table: busy | tasks (buffer included) | free,
          then the days that are short on free time. */}
      <div className="fc-summary">
        <div className="fc-stat">
          <span className="fc-stat-label">Busy</span>
          <span className="fc-stat-value">{formatRoundedHours(sumDays('busyHours'))}</span>
          <span className="fc-stat-label">meetings, reserved, gaps</span>
        </div>
        <div className="fc-stat" title={tasksTip(sumDays('taskHours'), sumDays('bufferHours'), 'Planned task work')}>
          <span className="fc-stat-label">Tasks</span>
          <span className="fc-stat-value">{formatRoundedHours(sumDays('taskHours') + sumDays('bufferHours'))}</span>
          {sumDays('bufferHours') > 0.05 && (
            <span className="fc-stat-label">incl. {formatRoundedHours(sumDays('bufferHours'))} buffer</span>
          )}
        </div>
        <div className="fc-stat">
          <span className="fc-stat-label">Free</span>
          <span className="fc-stat-value">{formatSignedHours(sumDays('freeHours'), formatRoundedHours)}</span>
          <span className="fc-stat-label">task time left</span>
        </div>
        <div className="fc-stat">
          <span className="fc-stat-label">Flagged days</span>
          {totals.redDays === 0 && totals.yellowDays === 0 ? (
            <span className="fc-stat-value fc-muted">None</span>
          ) : (
            <span className="fc-stat-flags">
              {totals.redDays > 0 && <span className="fc-flag fc-flag-red">{totals.redDays} red</span>}
              {totals.yellowDays > 0 && <span className="fc-flag fc-flag-yellow">{totals.yellowDays} yellow</span>}
            </span>
          )}
        </div>
      </div>
      <p className="fc-caption">
        Next {settings.horizonWeeks} {settings.horizonWeeks === 1 ? 'week' : 'weeks'}
        {totals.overdueHours > 0.01 && <> · includes {formatRoundedHours(totals.overdueHours)} overdue, placed first</>}
      </p>

      {!selectedTask && crunches.length > 0 && (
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
                      <>{formatRoundedHours(c.taskHours)} of work and no task time (check its lead time or your time off)</>
                    ) : (
                      <>
                        {formatRoundedHours(c.short)} short — {formatRoundedHours(c.taskHours)} of work
                        {c.bufferHours > 0.004 && <> + {formatRoundedHours(c.bufferHours)} buffer</>},{' '}
                        {formatRoundedHours(c.capacity)} of task time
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

      {weeks.map((week) => {
        const sum = (key) => week.days.reduce((s, d) => s + d[key], 0)
        const id = weekId(week)
        const open = isOpen(id)
        const red = week.days.filter((d) => d.status === 'red').length
        const yellow = week.days.filter((d) => d.status === 'yellow').length
        const weekHits = week.days.filter((d) => hits.has(d.key)).length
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
                {weekHits > 0 && (
                  <span className="fc-week-hits">
                    {weekHits} {weekHits === 1 ? 'day' : 'days'}
                  </span>
                )}
                {!open && (red > 0 || yellow > 0) && (
                  <span className="fc-week-flags">
                    {red > 0 && <span className="fc-flag fc-flag-red">{red} red</span>}
                    {yellow > 0 && <span className="fc-flag fc-flag-yellow">{yellow} yellow</span>}
                  </span>
                )}
              </button>
              <span className="fc-num" title="Meetings, reserved time and short gaps this week">
                <span className="fc-col-label">Busy</span>
                {formatRoundedHours(sum('busyHours'))}
              </span>
              <span className="fc-num" title={tasksTip(sum('taskHours'), sum('bufferHours'), 'Planned task work this week')}>
                <span className="fc-col-label">Tasks</span>
                {formatRoundedHours(sum('taskHours') + sum('bufferHours'))}
              </span>
              <span className="fc-num" title="Task time left over this week">
                <span className="fc-col-label">Free</span>
                {formatSignedHours(sum('freeHours'), formatRoundedHours)}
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
                    completingIds={completingIds}
                    onComplete={onComplete}
                    hitHours={hits.get(day.key) ?? 0}
                    dimmed={hits.size > 0 && !hits.has(day.key)}
                    rowProps={{ isRowOpen, onToggleRow, hitTaskIds }}
                  />
                ))}
              </ul>
            )}
          </section>
        )
      })}

      <Legend showBuffer={showBuffer} />
      <Notes notes={notes} settings={settings} />
      <CalendarFooter calendarState={calendarState} settings={settings} />
    </div>
  )
}

// Problems with the calendar show at the top, where they're seen first;
// when it's fine, which calendar and when it was fetched sit in the footer
// (CalendarFooter).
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
  return null
}

function CalendarFooter({ calendarState, settings }) {
  if (!settings.icalUrl || calendarState.error || !calendarState.calendar) return null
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
