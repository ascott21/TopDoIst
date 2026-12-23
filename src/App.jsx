import { useEffect, useMemo, useRef, useState } from 'react'
import {
  DndContext,
  DragOverlay,
  MouseSensor,
  TouchSensor,
  closestCenter,
  pointerWithin,
  useSensor,
  useSensors,
} from '@dnd-kit/core'
import {
  changeTaskLabels,
  clearStoredToken,
  closeTask,
  fetchActiveTasks,
  fetchCommentsForProject,
  fetchCurrentUserOnce,
  fetchLabels,
  fetchProjects,
  fetchSections,
  getStoredToken,
  storeToken,
} from './api/todoist'
import { cachedSessionAuth, endSession, SIGN_IN_URL, SignedOutError, startSession, takeSignInResult, tokenAuth } from './api/session'
import { DEFAULT_WEIGHTS } from './lib/scoring'
import { isListCandidate, leadInfoById, orderUpNext, splitByAvailability } from './lib/taskLists'
import {
  DEFAULT_HOLD_LABELS,
  DEFAULT_LEAD_TIMES,
  normalizeHoldLabels,
  withoutHoldLabels,
} from './lib/leadTime'
import { UP_NEXT_LABEL, hasUpNextLabel, withLabelAdded, withLabelRemoved } from './lib/upNextLabel'
import { placeInUpNextOrder } from './lib/upNextOrder'
import {
  groupDisplayName,
  loadActiveGroupId,
  loadCustomSelection,
  loadProjectGroups,
  saveActiveGroupId,
  saveCustomSelection,
  saveProjectGroups,
} from './lib/projectGroups'
import { selectedIds } from './lib/projectSelection'
import { createRefreshSchedule } from './lib/refreshSchedule'
import { readJson, readText, writeJson, writeText } from './lib/storage'
import { normalizeField } from './lib/syncedSettings'
import { forgetSync, useSettingsSync } from './lib/useSettingsSync'
import SignIn from './components/SignIn'
import SyncChoice from './components/SyncChoice'
import SyncStatus from './components/SyncStatus'
import SettingsPanel from './components/SettingsPanel'
import ProjectSwitcher from './components/ProjectSwitcher'
import TaskTable from './components/TaskTable'
import UpNext, { UP_NEXT_DROPPABLE_ID } from './components/UpNext'
import SectionToggle from './components/SectionToggle'
import DropSection from './components/DropSection'
import ForecastView, { ForecastSearch } from './components/ForecastView'
import ForecastSettings from './components/ForecastSettings'
import LookBackView from './components/LookBackView'
import { loadPlan, savePlan } from './lib/forecast/blocks'
import { plannedSpan } from './lib/forecast/lookup'
import { buildForecast } from './lib/forecast/engine'
import { expandCalendar } from './lib/forecast/ical'
import { addDays, dayKey, keyToDate } from './lib/forecast/days'
import { loadForecastSettings, normalizeForecastSettings, parseSelfEmails, saveForecastSettings } from './lib/forecast/settings'
import { useCalendarFeed } from './lib/forecast/useCalendarFeed'

// A local hint for the order of tasks that carry the Up Next label — the
// label alone decides membership, so ids here for unlabeled tasks are ignored.
const UP_NEXT_ORDER_KEY = 'topdoist:upnext'
const ASSIGNMENT_MODE_KEY = 'topdoist:assignmentMode'
const LEAD_TIMES_KEY = 'topdoist:leadTimes'
const HOLD_LABELS_KEY = 'topdoist:holdLabels'
// Settings for things since removed (label bonuses, focus mode), cleared on load.
for (const key of ['topdoist:labelBonuses', 'topdoist:focusMode']) writeText(key, null)
// Which sections are expanded. Up Next and Tasks start open; On hold and
// Not yet closed.
const SECTION_OPEN_KEYS = {
  upNext: 'topdoist:upNextOpen',
  ranked: 'topdoist:rankedOpen',
  onHold: 'topdoist:onHoldOpen',
  notYet: 'topdoist:notYetOpen',
}
const SECTION_OPEN_DEFAULTS = { upNext: true, ranked: true, onHold: false, notYet: false }
const OPEN_IN_DESKTOP_APP_KEY = 'topdoist:openInDesktopApp'
const HIDE_SUBTASKS_KEY = 'topdoist:hideSubtasks'
const WEIGHTS_KEY = 'topdoist:weights'
const DEFAULT_DURATION_KEY = 'topdoist:defaultDurationMinutes'
// Which view is showing: the ranked task list or the workload forecast.
const VIEW_KEY = 'topdoist:view'
const WHEN_FORMAT = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
// Calendar events are expanded this far ahead — enough for the forecast's
// longest look-ahead (it extends past the horizon to cover task windows).
const CALENDAR_DAYS = 190
const POLL_INTERVAL_MS = 15000
const CLOCK_FORMAT = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
// How often to re-check whether a "Not yet" task has opened, independent of
// the Todoist poll (which pauses while you're mid-drag or the tab is hidden).
const CLOCK_TICK_MS = 60000

// The Tasks section is a drop target only for held tasks: dropping one
// there takes its hold label(s) off.
const RANKED_DROPPABLE_ID = 'ranked'

// closestCenter alone always reports the nearest droppable however far away
// it is, so a task dropped back onto the ranked table would still land in
// Up Next. Only count a drop while the pointer is inside the Up Next
// section; there, pick the closest item to set the position, or the
// section itself when it has no items yet. The one other drop that counts
// is a held task (from On hold) landing anywhere in the Tasks section.
function upNextCollisionDetection(args) {
  const within = pointerWithin(args)
  const isOverUpNext = within.some((c) => c.id === UP_NEXT_DROPPABLE_ID)
  if (!isOverUpNext) {
    const isHeld = Boolean(args.active.data.current?.heldBy)
    return isHeld && within.some((c) => c.id === RANKED_DROPPABLE_ID) ? [{ id: RANKED_DROPPABLE_ID }] : []
  }

  const items = args.droppableContainers.filter((c) => c.id !== UP_NEXT_DROPPABLE_ID && c.id !== RANKED_DROPPABLE_ID)
  const closestItems = closestCenter({ ...args, droppableContainers: items })
  return closestItems.length > 0 ? closestItems : [{ id: UP_NEXT_DROPPABLE_ID }]
}

// Whole rows are drag sources, so a drag can start on a task's link. If
// you press, hold, and let go without moving (or end up back on the link),
// the browser still fires a click there afterwards and would open the task.
// dnd-kit only stops that click's propagation (enough for the checkbox's
// onClick, not for a link's default navigation), so swallow it outright.
// Time-boxed, in case no click follows at all.
function suppressNextClick() {
  const swallow = (e) => {
    e.preventDefault()
    e.stopPropagation()
    cleanup()
  }
  const cleanup = () => {
    window.removeEventListener('click', swallow, true)
    clearTimeout(timer)
  }
  window.addEventListener('click', swallow, true)
  const timer = setTimeout(cleanup, 400)
}

// Read once, before the first render. Having just signed in, a pasted token
// from before is no longer needed.
const signInResult = takeSignInResult()
if (signInResult?.ok) clearStoredToken()

// What this browser already has. If nothing, the server may still know it
// from its cookie (see checkSession).
function initialAuth() {
  const pasted = getStoredToken()
  return pasted ? tokenAuth(pasted) : cachedSessionAuth()
}

// A task's own object never says whether it has comments — the only way
// to find out is to fetch each project's comments and see which tasks
// they belong to (a comment can also be posted on the project itself,
// with no task_id, hence the filter). That's one extra request per
// project, so this only runs on a full (non-silent) load, never on the
// 15s background poll — see the note where it's called.
async function fetchTaskIdsWithComments(auth, projectList) {
  const results = await Promise.allSettled(projectList.map((p) => fetchCommentsForProject(auth, p.id)))
  const ids = new Set()
  for (const result of results) {
    if (result.status !== 'fulfilled') continue
    for (const comment of result.value) {
      if (comment.task_id) ids.add(comment.task_id)
    }
  }
  return ids
}

// What this browser saved for a synced setting, checked the same way as when
// it arrives from another device. Anything missing or damaged falls back to
// its default.
const loadSetting = (field, key) => normalizeField(field, readJson(key))

function loadSectionsOpen() {
  const saved = Object.entries(SECTION_OPEN_KEYS).map(([section, key]) => [section, readText(key)])
  return {
    ...SECTION_OPEN_DEFAULTS,
    ...Object.fromEntries(saved.filter(([, raw]) => raw !== null).map(([section, raw]) => [section, raw === 'true'])),
  }
}

// Matches a task's title, description, labels, project name, and section
// name — whichever the query shows up in, case-insensitively. Touches the
// ranked list, "On hold" and "Not yet"; Up Next is short and manually curated, so
// there's nothing there worth searching.
function taskMatchesSearch(task, query, { projectsById, sectionsById } = {}) {
  if (!query) return true
  const q = query.toLowerCase()
  if (task.content.toLowerCase().includes(q)) return true
  if (task.description && task.description.toLowerCase().includes(q)) return true
  if (task.labels?.some((label) => label.toLowerCase().includes(q))) return true
  if (projectsById?.[task.project_id]?.name.toLowerCase().includes(q)) return true
  if (task.section_id && sectionsById?.[task.section_id]?.name.toLowerCase().includes(q)) return true
  return false
}

export default function App() {
  // How we're getting into Todoist (see src/api/session.js), or null when
  // signed out.
  const [auth, setAuth] = useState(initialAuth)
  const [checkingSession, setCheckingSession] = useState(auth === null)
  const [canRetrySession, setCanRetrySession] = useState(false)
  const [tasks, setTasks] = useState([])
  const [projects, setProjects] = useState([])
  const [sections, setSections] = useState([])
  const [labels, setLabels] = useState([])
  // Which tasks have comments — refreshed only on a full (non-silent)
  // load, not on every 15s poll (see fetchTaskIdsWithComments).
  const [taskIdsWithComments, setTaskIdsWithComments] = useState(() => new Set())
  const [currentUserId, setCurrentUserId] = useState(null)
  const [weights, setWeights] = useState(() => loadSetting('weights', WEIGHTS_KEY))
  const [leadTimes, setLeadTimes] = useState(() => loadSetting('leadTimes', LEAD_TIMES_KEY))
  const [holdLabels, setHoldLabels] = useState(() => loadSetting('holdLabels', HOLD_LABELS_KEY))
  const [sectionsOpen, setSectionsOpen] = useState(loadSectionsOpen)
  // Ticks once a minute so tasks move out of "Not yet" when they open,
  // even between Todoist polls.
  const [now, setNow] = useState(() => new Date())
  const [defaultDurationMinutes, setDefaultDurationMinutes] = useState(() =>
    loadSetting('defaultDurationMinutes', DEFAULT_DURATION_KEY),
  )
  const [projectGroups, setProjectGroups] = useState(loadProjectGroups)
  // The group showing on this device, or null. Without one, the one-off
  // selection made in Settings applies (null = every project).
  const [activeGroupId, setActiveGroupId] = useState(() => loadActiveGroupId(projectGroups))
  const [customProjects, setCustomProjects] = useState(() => (activeGroupId === null ? loadCustomSelection() : null))
  // Saved as plain text rather than JSON.
  const [assignmentMode, setAssignmentMode] = useState(() => normalizeField('assignmentMode', readText(ASSIGNMENT_MODE_KEY)))
  const [openInDesktopApp, setOpenInDesktopApp] = useState(() => readText(OPEN_IN_DESKTOP_APP_KEY) === 'true')
  const [hideSubtasks, setHideSubtasks] = useState(() => loadSetting('hideSubtasks', HIDE_SUBTASKS_KEY))
  const [searchQuery, setSearchQuery] = useState('')
  // The top row's search field, open or not, for each view. Closing it keeps
  // what's searched for (the button stays lit); × or Esc clears it.
  const [searchOpen, setSearchOpen] = useState({ tasks: false, forecast: false })
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [view, setView] = useState(() => (readText(VIEW_KEY) === 'forecast' ? 'forecast' : 'tasks'))
  // The task searched for on the Forecast ("when will I work on X?"); also
  // set by a task's When? button on the Tasks view. Not saved.
  const [forecastTaskId, setForecastTaskId] = useState(null)
  const [forecastSettings, setForecastSettings] = useState(loadForecastSettings)
  const [forecastSettingsOpen, setForecastSettingsOpen] = useState(false)
  // Look back, opened from the foot of the Forecast and shown in its place.
  // The count goes up with each Refresh, to read the history again.
  const [lookBackOpen, setLookBackOpen] = useState(false)
  const [refreshCount, setRefreshCount] = useState(0)
  const lookingBack = view === 'forecast' && lookBackOpen
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(signInResult?.message ?? '')
  const [upNextOrder, setUpNextOrder] = useState(() => loadSetting('upNextOrder', UP_NEXT_ORDER_KEY))
  const [activeDragId, setActiveDragId] = useState(null)
  // Tasks currently being marked complete: shown checked immediately, only
  // actually removed once Todoist confirms the close.
  const [completingIds, setCompletingIds] = useState(() => new Set())

  // Mirrors of state the background poll needs to read without resetting
  // its own effect every time a drag or a write starts/stops (see the
  // polling effect below). pendingWritesRef additionally covers the two
  // label writes (add/remove from Up Next), which have no state of their
  // own the way completingIds already does for completing a task.
  const activeDragIdRef = useRef(activeDragId)
  useEffect(() => {
    activeDragIdRef.current = activeDragId
  }, [activeDragId])
  const completingIdsRef = useRef(completingIds)
  useEffect(() => {
    completingIdsRef.current = completingIds
  }, [completingIds])
  const pendingWritesRef = useRef(0)

  // Bumped by every local change a fetch already in flight can't know about:
  // an Up Next label write, a completion, or signing out. A load whose count
  // moved while it was waiting drops its result, since applying that older
  // data would briefly undo the change (or, after signing out, sign you back
  // in). The next poll picks up the real state.
  const localChangeCountRef = useRef(0)
  // Bookkeeping for loads from Todoist: how many are running, the latest one
  // started and applied, and when the background ones may try again.
  const loadsRef = useRef(null)
  loadsRef.current ??= { running: 0, started: 0, applied: 0, appliedAt: null, schedule: createRefreshSchedule() }
  // When the list on screen is from, once background refreshes keep failing.
  const [staleSince, setStaleSince] = useState(null)

  function isBusy() {
    return activeDragIdRef.current !== null || completingIdsRef.current.size > 0 || pendingWritesRef.current > 0
  }

  // Mouse and touch each get their own sensor. A PointerSensor can't stop a
  // touch from scrolling the page mid-drag (pointermove's preventDefault
  // doesn't block scrolling), so it relies entirely on CSS touch-action,
  // which iOS Safari doesn't reliably honor for a gesture that starts with
  // a press-and-hold — the page would scroll out from under the drag, or
  // Safari would cancel it. TouchSensor calls preventDefault on touchmove
  // once the drag is active (with the non-passive listener iOS needs for
  // that to take effect). Mouse + Touch is dnd-kit's recommended pairing;
  // it's PointerSensor + TouchSensor together that race each other.
  //
  // Both use a short hold before a drag activates, so a plain tap/click
  // still reaches the link or checkbox instead of starting a drag. On
  // touch, moving more than the tolerance during that hold cancels it, so
  // an ordinary swipe anywhere on a row scrolls the page instead of
  // picking the task up. The touch hold is a little longer than the mouse
  // one, so a finger that pauses briefly before scrolling doesn't grab.
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { delay: 200, tolerance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
  )

  useEffect(() => writeJson(UP_NEXT_ORDER_KEY, upNextOrder), [upNextOrder])
  useEffect(() => writeText(ASSIGNMENT_MODE_KEY, assignmentMode), [assignmentMode])
  useEffect(() => saveProjectGroups(projectGroups), [projectGroups])
  useEffect(() => saveActiveGroupId(activeGroupId), [activeGroupId])
  useEffect(() => saveCustomSelection(customProjects), [customProjects])
  useEffect(() => writeJson(LEAD_TIMES_KEY, leadTimes), [leadTimes])
  useEffect(() => writeJson(HOLD_LABELS_KEY, holdLabels), [holdLabels])
  useEffect(() => writeJson(WEIGHTS_KEY, weights), [weights])
  useEffect(() => writeJson(DEFAULT_DURATION_KEY, defaultDurationMinutes), [defaultDurationMinutes])
  useEffect(() => writeJson(HIDE_SUBTASKS_KEY, hideSubtasks), [hideSubtasks])
  useEffect(() => writeJson(OPEN_IN_DESKTOP_APP_KEY, openInDesktopApp), [openInDesktopApp])
  useEffect(() => writeText(VIEW_KEY, view), [view])
  useEffect(() => saveForecastSettings(forecastSettings), [forecastSettings])
  useEffect(() => {
    for (const [section, key] of Object.entries(SECTION_OPEN_KEYS)) writeText(key, String(sectionsOpen[section]))
  }, [sectionsOpen])
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), CLOCK_TICK_MS)
    return () => clearInterval(id)
  }, [])

  // `silent` is what a background poll uses: no "Refreshing…" flicker on
  // the button, and a failure (e.g. one dropped request) is swallowed
  // rather than flashed as an error banner every 15 seconds. If they keep
  // failing, `staleSince` says how old the list is.
  //
  // Returns whether the fetched data was applied.
  async function loadFromTodoist(activeAuth, { silent = false } = {}) {
    const changeCountAtStart = localChangeCountRef.current
    // Also dropped: an answer to an older request than the one last applied.
    const { schedule } = loadsRef.current
    const id = ++loadsRef.current.started
    const isStale = () =>
      localChangeCountRef.current !== changeCountAtStart || isBusy() || id < loadsRef.current.applied
    loadsRef.current.running++

    if (!silent) {
      setLoading(true)
      setError('')
    }
    try {
      const [taskData, projectData, sectionData, labelData, user] = await Promise.all([
        fetchActiveTasks(activeAuth),
        fetchProjects(activeAuth),
        fetchSections(activeAuth),
        fetchLabels(activeAuth),
        fetchCurrentUserOnce(activeAuth),
      ])
      schedule.succeeded()
      if (isStale()) return false

      loadsRef.current.applied = id
      loadsRef.current.appliedAt = new Date()
      setStaleSince(null)
      setTasks(taskData)
      setProjects(projectData)
      setSections(sectionData)
      setLabels(labelData)
      setCurrentUserId(user?.id ?? null)

      // Comment presence costs one request per project, which the 15s
      // background poll can't absorb — only refresh it on a full load, and
      // don't block the rest of the UI on it: let the task list render
      // immediately and the comment icons fill in a moment later.
      if (!silent) {
        fetchTaskIdsWithComments(activeAuth, projectData)
          .then(setTaskIdsWithComments)
          .catch(() => {
            // Comment presence is a supplementary indicator, not core
            // data — a failure here shouldn't show an alarming error for
            // something this secondary.
          })
      }
      return true
    } catch (err) {
      if (err instanceof SignedOutError) {
        handleSignedOut(err.message)
        return false
      }
      schedule.failed(err)
      if (!silent && !isStale()) setError(err.message || 'Something went wrong loading your tasks.')
      else if (silent && schedule.isStruggling()) setStaleSince(loadsRef.current.appliedAt)
      return false
    } finally {
      loadsRef.current.running--
      if (!silent) setLoading(false)
    }
  }

  // Whichever sign-in the tasks were last loaded for.
  const loadedAuthRef = useRef(null)

  // The token is only saved once Todoist has accepted it, so a typo never
  // gets stored.
  async function handleSubmitToken(newToken) {
    const newAuth = tokenAuth(newToken)
    if (await loadFromTodoist(newAuth)) {
      storeToken(newToken)
      loadedAuthRef.current = newAuth
      setAuth(newAuth)
    }
  }

  // Asks the server whether this browser is signed in.
  async function checkSession() {
    setCheckingSession(true)
    setCanRetrySession(false)
    try {
      const session = await startSession()
      setError('')
      setAuth(session)
    } catch (err) {
      // Not being signed in is the normal answer on a new device.
      if (!(err instanceof SignedOutError)) {
        setCanRetrySession(true)
        setError((prev) => prev || err.message)
      }
    } finally {
      setCheckingSession(false)
    }
  }

  useEffect(() => {
    if (!auth) checkSession()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!auth || loadedAuthRef.current === auth) return
    loadedAuthRef.current = auth
    loadFromTodoist(auth)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auth])

  // The settings that follow you between devices. What each is and how it's
  // validated is in src/lib/syncedSettings.js.
  const syncedValues = useMemo(() => {
    const { icalUrl, ...forecastRest } = forecastSettings
    return {
      weights,
      defaultDurationMinutes,
      leadTimes,
      holdLabels,
      assignmentMode,
      hideSubtasks,
      projectGroups,
      upNextOrder,
      forecast: forecastRest,
      calendarUrl: icalUrl,
    }
  }, [
    weights,
    defaultDurationMinutes,
    leadTimes,
    holdLabels,
    assignmentMode,
    hideSubtasks,
    projectGroups,
    upNextOrder,
    forecastSettings,
  ])

  function applySyncedValues(changes) {
    const setters = {
      weights: setWeights,
      defaultDurationMinutes: setDefaultDurationMinutes,
      leadTimes: setLeadTimes,
      holdLabels: setHoldLabels,
      assignmentMode: setAssignmentMode,
      hideSubtasks: setHideSubtasks,
      projectGroups: setProjectGroups,
      upNextOrder: setUpNextOrder,
      forecast: (value) => setForecastSettings((prev) => ({ ...value, icalUrl: prev.icalUrl })),
      calendarUrl: (value) => setForecastSettings((prev) => ({ ...prev, icalUrl: value })),
    }
    for (const [field, value] of Object.entries(changes)) setters[field](value)
  }

  const sync = useSettingsSync({
    userId: auth?.user?.id ?? null,
    values: syncedValues,
    onApply: applySyncedValues,
    isBusy,
    onSignedOut: () => handleSignedOut("You've been signed out. Sign in again to carry on."),
  })

  // Live updates: quietly re-fetch every 15s so a task added or changed
  // from another device (the Todoist app on your phone, say) shows up
  // here without needing to click Refresh. Paused whenever it could step
  // on something in progress — a drag, a completion, or an Up Next label
  // write — or while the tab isn't visible, and it catches up immediately
  // the moment the tab is switched back to instead of waiting out the
  // rest of the interval.
  useEffect(() => {
    if (!auth) return

    const { schedule } = loadsRef.current
    function poll() {
      if (document.visibilityState === 'hidden' || isBusy()) return
      // One at a time, and not while waiting after a failure.
      if (loadsRef.current.running > 0 || !schedule.canRefresh()) return
      loadFromTodoist(auth, { silent: true })
    }
    function wake() {
      schedule.wake()
      poll()
    }

    const intervalId = setInterval(poll, POLL_INTERVAL_MS)
    document.addEventListener('visibilitychange', wake)
    window.addEventListener('online', wake)
    return () => {
      clearInterval(intervalId)
      document.removeEventListener('visibilitychange', wake)
      window.removeEventListener('online', wake)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auth])

  const projectsById = useMemo(() => Object.fromEntries(projects.map((p) => [p.id, p])), [projects])
  const sectionsById = useMemo(() => Object.fromEntries(sections.map((s) => [s.id, s])), [sections])
  const tasksById = useMemo(() => Object.fromEntries(tasks.map((t) => [t.id, t])), [tasks])

  // The projects to show, worked out from the current project tree, so a new
  // sub-project joins on the next refresh. Null means no filter at all.
  const activeGroup = projectGroups.find((g) => g.id === activeGroupId) ?? null
  const projectSelection = activeGroup ? activeGroup.projects : customProjects
  const visibleProjectIds = useMemo(
    () => (projectSelection === null ? null : selectedIds(projectSelection, projects)),
    [projectSelection, projects],
  )

  // Parents of at least one open subtask. Built from the active-task fetch,
  // so it's current on every poll, and it ignores completed subtasks (those
  // aren't fetched) — a parent whose subtasks are all done loses the icon.
  // Shown whether or not subtasks themselves are hidden.
  const taskIdsWithSubtasks = useMemo(
    () => new Set(tasks.filter((t) => t.parent_id).map((t) => t.parent_id)),
    [tasks],
  )

  // Each task's lead-time state: when it opens, whether it's open yet, and
  // whether it carries conflicting lead labels. Recomputed when tasks
  // refresh, when lead-time settings change, and once a minute.
  const leadById = useMemo(
    () => leadInfoById(tasks, { leadTimes, holdLabels, now }),
    [tasks, leadTimes, now, holdLabels],
  )

  // Membership (which tasks are in Up Next) comes from the Up Next label,
  // so it's the same on every device; the order is a synced setting. The
  // project filter applies here too, same as the ranked table below.
  // How each list is made is in src/lib/taskLists.js.
  const upNextTasks = useMemo(
    () => orderUpNext(tasks, { visibleProjectIds, upNextOrder, weights, defaultDurationMinutes, now }),
    [tasks, visibleProjectIds, upNextOrder, weights, defaultDurationMinutes, now],
  )

  const filteredTasks = useMemo(
    () =>
      tasks.filter((t) =>
        isListCandidate(t, { visibleProjectIds, hideSubtasks, assignmentMode, projectsById, currentUserId }),
      ),
    [tasks, visibleProjectIds, assignmentMode, projectsById, currentUserId, hideSubtasks],
  )

  const searchedTasks = useMemo(
    () => filteredTasks.filter((t) => taskMatchesSearch(t, searchQuery, { projectsById, sectionsById })),
    [filteredTasks, searchQuery, projectsById, sectionsById],
  )

  const { ranked, onHold, notYet } = useMemo(
    () => splitByAvailability(searchedTasks, leadById, { weights, defaultDurationMinutes, now }),
    [searchedTasks, leadById, weights, defaultDurationMinutes, now],
  )

  // While searching, any section with matches opens on its own, so a hit is
  // never hidden behind a collapsed header. Up Next isn't searched.
  const searching = searchQuery !== ''
  const rankedExpanded = sectionsOpen.ranked || (searching && ranked.length > 0)
  const onHoldExpanded = sectionsOpen.onHold || (searching && onHold.length > 0)
  const notYetExpanded = sectionsOpen.notYet || (searching && notYet.length > 0)

  function toggleSection(section) {
    setSectionsOpen((prev) => ({ ...prev, [section]: !prev[section] }))
  }

  // The workload forecast. The calendar is only fetched while the Forecast
  // is open; events are expanded once per day (or when the feed or your
  // address changes), the forecast itself whenever tasks or settings change.
  const calendarFeed = useCalendarFeed(forecastSettings.icalUrl, view === 'forecast' && !!auth)
  const todayKey = dayKey(now)
  const calendarOccurrences = useMemo(() => {
    if (!calendarFeed.calendar) return []
    const start = keyToDate(todayKey)
    return expandCalendar(calendarFeed.calendar, {
      rangeStart: start.getTime(),
      rangeEnd: addDays(start, CALENDAR_DAYS).getTime(),
      selfEmails: parseSelfEmails(forecastSettings.selfEmails),
    })
  }, [calendarFeed.calendar, todayKey, forecastSettings.selfEmails])
  // Which days tasks were last shown on, so they don't hop around every time
  // the forecast is recalculated (each minute, as today's time runs down).
  const forecastPlan = useRef(undefined)
  if (forecastPlan.current === undefined) forecastPlan.current = loadPlan()
  const forecast = useMemo(() => {
    if (view !== 'forecast' || lookBackOpen) return null
    return buildForecast({
      tasks,
      projects,
      occurrences: calendarOccurrences,
      settings: forecastSettings,
      leadTimes,
      holdLabels,
      assignmentMode,
      currentUserId,
      now,
      previousPlan: forecastPlan.current,
    })
  }, [view, lookBackOpen, tasks, projects, calendarOccurrences, forecastSettings, leadTimes, holdLabels, assignmentMode, currentUserId, now])
  // Only remember a complete picture: before tasks or the calendar have
  // loaded, the forecast would put everything somewhere else.
  const forecastReady = tasks.length > 0 && (!forecastSettings.icalUrl || !!calendarFeed.calendar)
  useEffect(() => {
    if (!forecast || !forecastReady) return
    forecastPlan.current = forecast.plan
    savePlan(forecast.plan)
  }, [forecast, forecastReady])

  function openLookBack(open) {
    setLookBackOpen(open)
    window.scrollTo({ top: 0 })
  }

  // A task's When? button: the Forecast, with that task searched for.
  function showInForecast(taskId) {
    setLookBackOpen(false)
    setForecastTaskId(taskId)
    setSearchOpen((prev) => ({ ...prev, forecast: true }))
    setView('forecast')
    window.scrollTo({ top: 0 })
  }
  // Its tip, from the plan the Forecast last showed (it isn't worked out
  // while the Tasks view is open).
  const whenTip = (taskId) => {
    const span = plannedSpan(forecastPlan.current, taskId, todayKey)
    if (!span) return null
    const fmt = (key) => WHEN_FORMAT.format(keyToDate(key))
    return span.first === span.last ? `Planned ${fmt(span.first)}` : `Planned ${fmt(span.first)} → ${fmt(span.last)}`
  }

  // Purely local — where a task sits within Up Next isn't something
  // Todoist's API can store, so reordering never touches the network.
  // `targetIndex` is a position among the tasks on screen; any hidden by the
  // project group or filter keep their place.
  function reorderUpNextLocally(taskId, targetIndex) {
    const visibleIds = upNextTasks.map((t) => t.id)
    const upNextIds = tasks.filter(hasUpNextLabel).map((t) => t.id)
    setUpNextOrder((prev) => placeInUpNextOrder(prev, { visibleIds, taskId, index: targetIndex, upNextIds }))
  }

  // Label changes go to Todoist one after another, since each starts by
  // reading what the one before it wrote.
  const labelWritesRef = useRef({ queue: Promise.resolve(), latest: {} })
  function queueLabelWrite(taskId, change) {
    const writes = labelWritesRef.current
    const result = writes.queue.then(() => changeTaskLabels(auth, taskId, change))
    writes.queue = result.catch(() => {})
    return result
  }

  // Writes a label change to Todoist. `change` takes a task's labels and
  // returns the new ones. It's shown right away from the labels we have, then
  // settled by what Todoist has now, so labels added elsewhere since the last
  // refresh are kept. Put back with an error if the save fails.
  async function changeLabels(taskId, change, failureMessage) {
    // Once the same task has been moved again, only that later move counts.
    const { latest } = labelWritesRef.current
    const move = (latest[taskId] = Symbol(taskId))
    const setLabels = (labels) => {
      if (latest[taskId] === move) setTasks((prev) => prev.map((t) => (t.id === taskId ? { ...t, labels } : t)))
    }
    const previousLabels = tasksById[taskId].labels
    setLabels(change(previousLabels))

    localChangeCountRef.current++
    pendingWritesRef.current++
    try {
      setLabels(await queueLabelWrite(taskId, change))
    } catch (err) {
      setLabels(previousLabels)
      setError(err.message || failureMessage)
    } finally {
      pendingWritesRef.current--
    }
  }

  // Pulling a task from the ranked list into Up Next adds the Up Next label
  // in Todoist, so it shows up there on every device, not just here. Adding a
  // held task also releases its hold, so it doesn't land back in On hold if
  // it's later sent down from Up Next.
  function handleAddToUpNext(taskId, targetIndex) {
    if (!tasksById[taskId]) return
    reorderUpNextLocally(taskId, targetIndex)
    changeLabels(
      taskId,
      (labels) => withLabelAdded(withoutHoldLabels(labels, holdLabels), UP_NEXT_LABEL),
      "Couldn't add that task to Up Next. Try again.",
    )
  }

  // The Remove link: strips the Up Next label.
  function handleRemoveFromUpNext(taskId) {
    if (!tasksById[taskId]) return
    setUpNextOrder((prev) => prev.filter((id) => id !== taskId))
    changeLabels(
      taskId,
      (labels) => withLabelRemoved(labels, UP_NEXT_LABEL),
      "Couldn't remove that task from Up Next. Try again.",
    )
  }

  // Dropping a held task on Tasks: strips its hold label(s) so it ranks like
  // any other task (unless a lead time still keeps it in Not yet).
  function handleReleaseHold(taskId) {
    if (!leadById[taskId]?.heldBy) return
    changeLabels(
      taskId,
      (labels) => withoutHoldLabels(labels, holdLabels),
      "Couldn't take that task off hold. Try again.",
    )
  }

  function handleDragStart(event) {
    setActiveDragId(event.active.id)
    // A small buzz, where supported (Android), so a held press clearly
    // reads as "picked up" before you start moving.
    if (typeof TouchEvent !== 'undefined' && event.activatorEvent instanceof TouchEvent) {
      navigator.vibrate?.(10)
    }
  }

  // Esc, a resize, switching apps mid-drag, or the OS taking over the touch
  // all cancel a drag without a drag end. Without this, activeDragId would
  // stay set and the background poll would think a drag was still running.
  function handleDragCancel() {
    setActiveDragId(null)
    suppressNextClick()
  }

  function handleDragEnd(event) {
    setActiveDragId(null)
    suppressNextClick()
    const { active, over } = event
    if (!over) return

    const activeId = active.id
    const overId = over.id
    if (overId === RANKED_DROPPABLE_ID) {
      handleReleaseHold(activeId)
      return
    }
    const displayedIds = upNextTasks.map((t) => t.id)
    const isInUpNext = (id) => displayedIds.includes(id)
    const isDroppingOnUpNext = overId === UP_NEXT_DROPPABLE_ID || isInUpNext(overId)
    if (!isDroppingOnUpNext) return // only dropping into/within Up Next does anything

    if (isInUpNext(activeId)) {
      // Reordering within Up Next — purely local, no API call.
      if (overId !== activeId && isInUpNext(overId)) {
        reorderUpNextLocally(activeId, displayedIds.indexOf(overId))
      }
    } else {
      // Pulled in from the ranked list — this is a real label add.
      const targetIndex = isInUpNext(overId) ? displayedIds.indexOf(overId) : displayedIds.length
      handleAddToUpNext(activeId, targetIndex)
    }
  }

  async function handleComplete(taskId) {
    const task = tasksById[taskId]
    localChangeCountRef.current++
    setCompletingIds((prev) => new Set(prev).add(taskId))
    try {
      await closeTask(auth, taskId)

      // A recurring task doesn't actually disappear when closed — Todoist
      // just advances it to its next occurrence, keeping the same id and
      // labels. Left alone, one that was in Up Next would silently
      // reappear there (now with a new due date) on the next refresh.
      // Stripping the label is best-effort: if it fails, the task still
      // closed successfully, and it just falls back to reappearing in Up
      // Next like it would have before this existed.
      if (task?.due?.is_recurring && hasUpNextLabel(task)) {
        await queueLabelWrite(taskId, (labels) => withLabelRemoved(labels, UP_NEXT_LABEL)).catch(() => {})
      }

      setTasks((prev) => prev.filter((t) => t.id !== taskId))
      setUpNextOrder((prev) => prev.filter((id) => id !== taskId))
      setCompletingIds((prev) => {
        const next = new Set(prev)
        next.delete(taskId)
        return next
      })

      // A recurring task comes back with its next due date, but until the
      // next poll it's simply gone — which on the Forecast takes all its
      // later repeats with it. Fetch it back straight away instead. The
      // short wait lets the completion above clear first, so the load
      // isn't thrown away as stepping on it.
      if (task?.due?.is_recurring) {
        const loadAuth = auth
        setTimeout(() => {
          if (document.visibilityState !== 'hidden') loadFromTodoist(loadAuth, { silent: true })
        }, 500)
      }
    } catch (err) {
      setCompletingIds((prev) => {
        const next = new Set(prev)
        next.delete(taskId)
        return next
      })
      setError(err.message || "Couldn't mark that task complete. Try again.")
    }
  }

  function handleSelectGroup(groupId) {
    setActiveGroupId(groupId)
    setCustomProjects(null)
  }

  // Changing the checklist in Settings. Starting from a group makes a one-off
  // copy of it ("Custom"); the group itself doesn't change.
  function handleCustomProjectsChange(selection) {
    setActiveGroupId(null)
    setCustomProjects(selection)
  }

  function handleProjectGroupsChange(groups) {
    setProjectGroups(groups)
    if (!groups.some((g) => g.id === activeGroupId)) setActiveGroupId(null)
  }

  function handleSetLeadTime(label, value) {
    setLeadTimes((prev) => ({ ...prev, [label]: value }))
  }

  function handleRemoveLeadTime(label) {
    setLeadTimes((prev) => {
      const next = { ...prev }
      delete next[label]
      return next
    })
  }

  function handleResetLeadTimes() {
    setLeadTimes({ ...DEFAULT_LEAD_TIMES })
  }

  function handleResetHoldLabels() {
    setHoldLabels([...DEFAULT_HOLD_LABELS])
  }

  function handleAddHoldLabel(label) {
    setHoldLabels((prev) => normalizeHoldLabels([...prev, label]))
  }

  function handleRemoveHoldLabel(label) {
    setHoldLabels((prev) => prev.filter((l) => l !== label))
  }

  async function handleSignOut() {
    if (auth.kind === 'session') {
      try {
        await endSession()
      } catch (err) {
        // Already signed out is fine; otherwise we'd be back in on reload.
        if (!(err instanceof SignedOutError)) {
          setError(`Couldn't sign out. ${err.message}`)
          return
        }
      }
      forgetSync()
    }
    clearStoredToken()
    handleSignedOut('')
  }

  function handleSignedOut(message) {
    localChangeCountRef.current++
    loadedAuthRef.current = null
    setAuth(null)
    setError(message)
    setTasks([])
    setProjects([])
    setSections([])
    setLabels([])
    setTaskIdsWithComments(new Set())
    setCurrentUserId(null)
    setStaleSince(null)
    loadsRef.current.appliedAt = null
    // Settings are left as they are on this device; the next sign-in syncs
    // them, or asks which to keep if they've drifted apart.
  }

  if (!auth) {
    return (
      <SignIn
        onSubmitToken={handleSubmitToken}
        error={error}
        loading={loading}
        checking={checkingSession}
        onRetry={canRetrySession ? checkSession : null}
      />
    )
  }

  const searchIsOpen = searchOpen[view] && (view === 'tasks' || !!forecast)
  const searchActive = view === 'tasks' ? searchQuery !== '' : forecastTaskId !== null
  const setSearchOpenHere = (open) => setSearchOpen((prev) => ({ ...prev, [view]: open }))
  const closeTasksSearch = () => {
    setSearchQuery('')
    setSearchOpenHere(false)
  }

  const syncStatus = <SyncStatus user={auth.user} status={sync.status} lastSyncedAt={sync.lastSyncedAt} />
  const activeDragTask = activeDragId ? tasksById[activeDragId] : null

  return (
    <div className="app">
      <header className={`app-header${searchIsOpen ? ' is-searching' : ''}`}>
        <div className="app-title">
          <img src="/icon.svg" alt="" width="28" height="28" className="app-logo" />
          <h1>TopDoist</h1>
        </div>
        {searchIsOpen && view === 'tasks' && (
          <div className="app-header-search">
            <div className="search-bar">
              <input
                type="text"
                placeholder="Search tasks…"
                value={searchQuery}
                autoFocus
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') closeTasksSearch()
                }}
                aria-label="Search tasks"
              />
              {searchQuery && (
                <button type="button" className="icon-button" onClick={closeTasksSearch} aria-label="Clear search">
                  ×
                </button>
              )}
            </div>
          </div>
        )}
        {searchIsOpen && view === 'forecast' && (
          <div className="app-header-search">
            <ForecastSearch
              tasks={tasks}
              projectsById={projectsById}
              forecast={forecast}
              selectedTask={forecastTaskId ? tasksById[forecastTaskId] ?? null : null}
              onSelect={setForecastTaskId}
              onClose={() => setSearchOpenHere(false)}
              autoFocus={!forecastTaskId}
            />
          </div>
        )}
        <div className="app-header-actions">
          <button
            type="button"
            className={`icon-button search-toggle${searchIsOpen || searchActive ? ' is-active' : ''}`}
            onClick={() => setSearchOpenHere(!searchIsOpen)}
            aria-label={view === 'forecast' ? 'Find a task in the forecast' : 'Search tasks'}
            aria-pressed={searchIsOpen}
            title={view === 'forecast' ? 'When will I work on…?' : 'Search tasks'}
            disabled={view === 'forecast' && !forecast}
          >
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
              <circle cx="7" cy="7" r="4.6" fill="none" stroke="currentColor" strokeWidth="1.6" />
              <path d="M10.4 10.4L14 14" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
          <button
            type="button"
            onClick={() => {
              loadFromTodoist(auth)
              if (view === 'forecast') calendarFeed.refresh()
              setRefreshCount((n) => n + 1)
            }}
            disabled={loading}
          >
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
          <button
            type="button"
            className="icon-button"
            onClick={() => (view === 'forecast' ? setForecastSettingsOpen(true) : setSettingsOpen(true))}
            aria-label={view === 'forecast' ? 'Open forecast settings' : 'Open settings'}
          >
            ⚙
          </button>
          <button type="button" className="link-button sign-out" onClick={handleSignOut}>
            Sign out
          </button>
        </div>
      </header>

      <div className="view-switch" role="tablist" aria-label="View">
        <button
          type="button"
          role="tab"
          aria-selected={view === 'tasks'}
          className={view === 'tasks' ? 'is-active' : ''}
          onClick={() => setView('tasks')}
        >
          Tasks
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={view === 'forecast'}
          className={view === 'forecast' ? 'is-active' : ''}
          onClick={() => {
            setView('forecast')
            setLookBackOpen(false)
          }}
        >
          Forecast
        </button>
      </div>

      {error && <p className="error">{error}</p>}
      {!error && staleSince && (
        <p className="sync-banner" role="status">
          Todoist isn't answering, so this list is from {CLOCK_FORMAT.format(staleSince)}. Still trying.
        </p>
      )}

      {auth.kind === 'token' && (
        <p className="sync-banner">
          {signInResult?.message || "Settings on this device aren't syncing."}{' '}
          <a href={SIGN_IN_URL}>Sign in with Todoist</a>
        </p>
      )}

      {sync.status === 'choose' && <SyncChoice onChoose={sync.choose} />}

      {view === 'forecast' && forecast && (
        <ForecastView
          forecast={forecast}
          calendarState={calendarFeed}
          settings={forecastSettings}
          onOpenSettings={() => setForecastSettingsOpen(true)}
          openInDesktopApp={openInDesktopApp}
          completingIds={completingIds}
          onComplete={handleComplete}
          tasks={tasks}
          projectsById={projectsById}
          sectionsById={sectionsById}
          selectedTaskId={forecastTaskId}
          onSelectTask={setForecastTaskId}
          onLookBack={() => openLookBack(true)}
        />
      )}

      {lookingBack && (
        <LookBackView
          auth={auth}
          currentUserId={currentUserId}
          projects={projects}
          tasksById={tasksById}
          calendarState={calendarFeed}
          settings={forecastSettings}
          onChangeSettings={(patch) => setForecastSettings((prev) => normalizeForecastSettings({ ...prev, ...patch }))}
          onOpenSettings={() => setForecastSettingsOpen(true)}
          onBack={() => openLookBack(false)}
          onSignedOut={handleSignedOut}
          todayKey={todayKey}
          refreshKey={refreshCount}
        />
      )}

      {view === 'tasks' && (
        <ProjectSwitcher
          groups={projectGroups}
          activeGroupId={activeGroupId}
          customActive={activeGroup === null && customProjects !== null}
          onSelect={handleSelectGroup}
        />
      )}

      {view === 'tasks' && (
        <DndContext
          sensors={sensors}
          collisionDetection={upNextCollisionDetection}
          onDragStart={handleDragStart}
          onDragEnd={handleDragEnd}
          onDragCancel={handleDragCancel}
        >
          <UpNext
            tasks={upNextTasks}
            projectsById={projectsById}
            sectionsById={sectionsById}
            completingIds={completingIds}
            onComplete={handleComplete}
            onRemove={handleRemoveFromUpNext}
            taskIdsWithComments={taskIdsWithComments}
            taskIdsWithSubtasks={taskIdsWithSubtasks}
            openInDesktopApp={openInDesktopApp}
            defaultDurationMinutes={defaultDurationMinutes}
            leadById={leadById}
            expanded={sectionsOpen.upNext}
            onToggle={() => toggleSection('upNext')}
          />

          <main className="app-main">
            <DropSection id={RANKED_DROPPABLE_ID} className="ranked">
              <SectionToggle
                title="Tasks"
                count={ranked.length}
                expanded={rankedExpanded}
                onToggle={() => toggleSection('ranked')}
              />
              {rankedExpanded && (
                <TaskTable
                  ranked={ranked}
                  projectsById={projectsById}
                  sectionsById={sectionsById}
                  completingIds={completingIds}
                  onComplete={handleComplete}
                  taskIdsWithComments={taskIdsWithComments}
                  taskIdsWithSubtasks={taskIdsWithSubtasks}
                  emptyMessage={
                    searchQuery
                      ? onHold.length > 0 || notYet.length > 0
                        ? `No available tasks match "${searchQuery}" — see ${
                            onHold.length > 0 && notYet.length > 0
                              ? 'On hold and Not yet'
                              : onHold.length > 0
                                ? 'On hold'
                                : 'Not yet'
                          } below.`
                        : `No tasks match "${searchQuery}".`
                      : activeGroup
                        ? `No tasks left in ${groupDisplayName(activeGroup)} — everything's either done or in Up Next.`
                        : undefined
                  }
                  openInDesktopApp={openInDesktopApp}
                  leadById={leadById}
                  onWhen={showInForecast}
                  whenTip={whenTip}
                />
              )}
            </DropSection>

            {onHold.length > 0 && (
              <section className="on-hold">
                <SectionToggle
                  title="On hold"
                  count={onHold.length}
                  expanded={onHoldExpanded}
                  onToggle={() => toggleSection('onHold')}
                />
                {onHoldExpanded && (
                  <TaskTable
                    ranked={onHold}
                    projectsById={projectsById}
                    sectionsById={sectionsById}
                    completingIds={completingIds}
                    onComplete={handleComplete}
                    taskIdsWithComments={taskIdsWithComments}
                    taskIdsWithSubtasks={taskIdsWithSubtasks}
                    emptyMessage={null}
                    openInDesktopApp={openInDesktopApp}
                    leadById={leadById}
                    onWhen={showInForecast}
                    whenTip={whenTip}
                  />
                )}
              </section>
            )}

            {notYet.length > 0 && (
              <section className="not-yet">
                <SectionToggle
                  title="Not yet"
                  count={notYet.length}
                  expanded={notYetExpanded}
                  onToggle={() => toggleSection('notYet')}
                />
                {notYetExpanded && (
                  <TaskTable
                    ranked={notYet}
                    projectsById={projectsById}
                    sectionsById={sectionsById}
                    completingIds={completingIds}
                    onComplete={handleComplete}
                    taskIdsWithComments={taskIdsWithComments}
                    taskIdsWithSubtasks={taskIdsWithSubtasks}
                    emptyMessage={null}
                    openInDesktopApp={openInDesktopApp}
                    leadById={leadById}
                    onWhen={showInForecast}
                    whenTip={whenTip}
                    showOpens
                  />
                )}
              </section>
            )}
          </main>

          <DragOverlay>
            {activeDragTask ? <div className="drag-overlay-card">{activeDragTask.content}</div> : null}
          </DragOverlay>
        </DndContext>
      )}

      <ForecastSettings
        open={forecastSettingsOpen}
        onClose={() => setForecastSettingsOpen(false)}
        settings={forecastSettings}
        onChange={(next) => setForecastSettings(normalizeForecastSettings(next))}
        syncStatus={syncStatus}
        projects={projects}
      />

      <SettingsPanel
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        syncStatus={syncStatus}
        showTrmnl={auth.kind === 'session'}
        weights={weights}
        onWeightsChange={setWeights}
        onResetWeights={() => setWeights(DEFAULT_WEIGHTS)}
        defaultDurationMinutes={defaultDurationMinutes}
        onDefaultDurationChange={setDefaultDurationMinutes}
        projects={projects}
        projectGroups={projectGroups}
        onProjectGroupsChange={handleProjectGroupsChange}
        activeGroupName={activeGroup ? groupDisplayName(activeGroup) : null}
        projectSelection={projectSelection}
        onProjectSelectionChange={handleCustomProjectsChange}
        assignmentMode={assignmentMode}
        onAssignmentModeChange={setAssignmentMode}
        leadTimes={leadTimes}
        availableLabels={labels.map((l) => l.name)}
        onSetLeadTime={handleSetLeadTime}
        onRemoveLeadTime={handleRemoveLeadTime}
        onResetLeadTimes={handleResetLeadTimes}
        holdLabels={holdLabels}
        onAddHoldLabel={handleAddHoldLabel}
        onRemoveHoldLabel={handleRemoveHoldLabel}
        onResetHoldLabels={handleResetHoldLabels}
        openInDesktopApp={openInDesktopApp}
        onOpenInDesktopAppChange={setOpenInDesktopApp}
        hideSubtasks={hideSubtasks}
        onHideSubtasksChange={setHideSubtasks}
      />
    </div>
  )
}
