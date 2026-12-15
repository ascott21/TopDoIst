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
  clearStoredToken,
  closeTask,
  fetchActiveTasks,
  fetchCommentsForProject,
  fetchCurrentUser,
  fetchLabels,
  fetchProjects,
  fetchSections,
  getStoredToken,
  storeToken,
  updateTaskLabels,
} from './api/todoist'
import { DEFAULT_WEIGHTS, DEFAULT_DEFAULT_DURATION_MINUTES, rankTasks } from './lib/scoring'
import {
  DEFAULT_HOLD_LABELS,
  DEFAULT_LEAD_TIMES,
  leadInfo,
  normalizeHoldLabels,
  normalizeLeadTimes,
  withoutHoldLabels,
} from './lib/leadTime'
import { DEFAULT_ASSIGNMENT_MODE, passesAssignmentFilter } from './lib/assignment'
import { UP_NEXT_LABEL, hasUpNextLabel, withLabelAdded, withLabelRemoved } from './lib/upNextLabel'
import { placeInUpNextOrder } from './lib/upNextOrder'
import {
  ALL_PROJECTS,
  CUSTOM_PROJECTS,
  groupDisplayName,
  loadActiveView,
  loadProjectGroups,
  resolveVisibleProjectIds,
  saveActiveView,
  saveProjectGroups,
} from './lib/projectGroups'
import TokenGate from './components/TokenGate'
import SettingsPanel from './components/SettingsPanel'
import ProjectSwitcher from './components/ProjectSwitcher'
import TaskTable from './components/TaskTable'
import UpNext, { UP_NEXT_DROPPABLE_ID } from './components/UpNext'
import SectionToggle from './components/SectionToggle'
import DropSection from './components/DropSection'
import ForecastView from './components/ForecastView'
import ForecastSettings from './components/ForecastSettings'
import { buildForecast } from './lib/forecast/engine'
import { expandCalendar } from './lib/forecast/ical'
import { addDays, dayKey, keyToDate } from './lib/forecast/days'
import { loadForecastSettings, normalizeForecastSettings, parseSelfEmails, saveForecastSettings } from './lib/forecast/settings'
import { useCalendarFeed } from './lib/forecast/useCalendarFeed'

// A local hint for the order of tasks that carry the Up Next label — the
// label alone decides membership, so ids here for unlabeled tasks are ignored.
const UP_NEXT_ORDER_KEY = 'topdoist:upnext'
const ASSIGNMENT_MODE_KEY = 'topdoist:assignmentMode'
const PROJECT_FILTER_KEY = 'topdoist:selectedProjectIds'
const LEAD_TIMES_KEY = 'topdoist:leadTimes'
const HOLD_LABELS_KEY = 'topdoist:holdLabels'
// Label bonuses were replaced by lead times; the old setting is cleared on load.
const LEGACY_LABEL_BONUSES_KEY = 'topdoist:labelBonuses'
// Which sections are expanded. Up Next and Tasks start open; On hold and
// Not yet closed.
const SECTION_OPEN_KEYS = {
  upNext: 'topdoist:upNextOpen',
  ranked: 'topdoist:rankedOpen',
  onHold: 'topdoist:onHoldOpen',
  notYet: 'topdoist:notYetOpen',
}
const SECTION_OPEN_DEFAULTS = { upNext: true, ranked: true, onHold: false, notYet: false }
// Focus mode was removed (the section toggles cover it); its old setting is cleared on load.
const LEGACY_FOCUS_MODE_KEY = 'topdoist:focusMode'
const OPEN_IN_DESKTOP_APP_KEY = 'topdoist:openInDesktopApp'
const HIDE_SUBTASKS_KEY = 'topdoist:hideSubtasks'
const WEIGHTS_KEY = 'topdoist:weights'
const DEFAULT_DURATION_KEY = 'topdoist:defaultDurationMinutes'
// Which view is showing: the ranked task list or the workload forecast.
const VIEW_KEY = 'topdoist:view'
// Calendar events are expanded this far ahead — enough for the forecast's
// longest look-ahead (it extends past the horizon to cover task windows).
const CALENDAR_DAYS = 190
const POLL_INTERVAL_MS = 15000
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

function loadUpNextOrder() {
  try {
    return JSON.parse(localStorage.getItem(UP_NEXT_ORDER_KEY)) ?? []
  } catch {
    return []
  }
}

function saveUpNextOrder(ids) {
  try {
    localStorage.setItem(UP_NEXT_ORDER_KEY, JSON.stringify(ids))
  } catch {
    // ignore storage failures
  }
}

// A task's own object never says whether it has comments — the only way
// to find out is to fetch each project's comments and see which tasks
// they belong to (a comment can also be posted on the project itself,
// with no task_id, hence the filter). That's one extra request per
// project, so this only runs on a full (non-silent) load, never on the
// 15s background poll — see the note where it's called.
async function fetchTaskIdsWithComments(activeToken, projectList) {
  const results = await Promise.allSettled(projectList.map((p) => fetchCommentsForProject(activeToken, p.id)))
  const ids = new Set()
  for (const result of results) {
    if (result.status !== 'fulfilled') continue
    for (const comment of result.value) {
      if (comment.task_id) ids.add(comment.task_id)
    }
  }
  return ids
}

function loadAssignmentMode() {
  try {
    return localStorage.getItem(ASSIGNMENT_MODE_KEY) ?? DEFAULT_ASSIGNMENT_MODE
  } catch {
    return DEFAULT_ASSIGNMENT_MODE
  }
}

// The projects ticked by hand in Settings, shown while the "Custom" view is
// active. `null` means there's no such selection — the default. Once the
// user unchecks anything, this holds the explicit list of project ids still
// selected.
function loadCustomProjectIds() {
  try {
    const raw = localStorage.getItem(PROJECT_FILTER_KEY)
    return raw == null ? null : JSON.parse(raw)
  } catch {
    return null
  }
}

function loadLeadTimes() {
  try {
    localStorage.removeItem(LEGACY_LABEL_BONUSES_KEY)
    const raw = localStorage.getItem(LEAD_TIMES_KEY)
    return raw == null ? { ...DEFAULT_LEAD_TIMES } : normalizeLeadTimes(JSON.parse(raw))
  } catch {
    return { ...DEFAULT_LEAD_TIMES }
  }
}

// Sort key for "Not yet": soonest opening first.
function opensSortKey(lead) {
  return lead?.opensAt ? lead.opensAt.getTime() : Number.POSITIVE_INFINITY
}

function loadHoldLabels() {
  try {
    const raw = localStorage.getItem(HOLD_LABELS_KEY)
    return raw == null ? [...DEFAULT_HOLD_LABELS] : normalizeHoldLabels(JSON.parse(raw))
  } catch {
    return [...DEFAULT_HOLD_LABELS]
  }
}

function loadSectionsOpen() {
  const out = { ...SECTION_OPEN_DEFAULTS }
  try {
    for (const [section, key] of Object.entries(SECTION_OPEN_KEYS)) {
      const raw = localStorage.getItem(key)
      if (raw !== null) out[section] = raw === 'true'
    }
  } catch {
    // ignore storage failures
  }
  return out
}

// Merged over the defaults so a weight added in a later version still gets
// a value for anyone with an older saved set.
function loadWeights() {
  try {
    const raw = localStorage.getItem(WEIGHTS_KEY)
    return raw == null ? DEFAULT_WEIGHTS : { ...DEFAULT_WEIGHTS, ...JSON.parse(raw) }
  } catch {
    return DEFAULT_WEIGHTS
  }
}

// Stored as a number of minutes, or absent for "no default".
function loadDefaultDurationMinutes() {
  try {
    const minutes = parseFloat(localStorage.getItem(DEFAULT_DURATION_KEY))
    return Number.isFinite(minutes) && minutes > 0 ? minutes : DEFAULT_DEFAULT_DURATION_MINUTES
  } catch {
    return DEFAULT_DEFAULT_DURATION_MINUTES
  }
}

function loadView() {
  try {
    localStorage.removeItem(LEGACY_FOCUS_MODE_KEY)
    return localStorage.getItem(VIEW_KEY) === 'forecast' ? 'forecast' : 'tasks'
  } catch {
    return 'tasks'
  }
}

function loadOpenInDesktopApp() {
  try {
    return localStorage.getItem(OPEN_IN_DESKTOP_APP_KEY) === 'true'
  } catch {
    return false
  }
}

// Off by default, so subtasks rank alongside everything else until you
// choose otherwise.
function loadHideSubtasks() {
  try {
    return localStorage.getItem(HIDE_SUBTASKS_KEY) === 'true'
  } catch {
    return false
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
  const [token, setToken] = useState(() => getStoredToken())
  const [tasks, setTasks] = useState([])
  const [projects, setProjects] = useState([])
  const [sections, setSections] = useState([])
  const [labels, setLabels] = useState([])
  // Which tasks have comments — refreshed only on a full (non-silent)
  // load, not on every 15s poll (see fetchTaskIdsWithComments).
  const [taskIdsWithComments, setTaskIdsWithComments] = useState(() => new Set())
  const [currentUserId, setCurrentUserId] = useState(null)
  const [weights, setWeights] = useState(loadWeights)
  const [leadTimes, setLeadTimes] = useState(loadLeadTimes)
  const [holdLabels, setHoldLabels] = useState(loadHoldLabels)
  const [sectionsOpen, setSectionsOpen] = useState(loadSectionsOpen)
  // Ticks once a minute so tasks move out of "Not yet" when they open,
  // even between Todoist polls.
  const [now, setNow] = useState(() => new Date())
  const [defaultDurationMinutes, setDefaultDurationMinutes] = useState(loadDefaultDurationMinutes)
  const [customProjectIds, setCustomProjectIds] = useState(loadCustomProjectIds)
  const [projectGroups, setProjectGroups] = useState(loadProjectGroups)
  // Which projects are showing on this device: everything, a group's id, or
  // the hand-picked selection.
  const [savedProjectView, setSavedProjectView] = useState(() => loadActiveView(customProjectIds !== null))
  const [assignmentMode, setAssignmentMode] = useState(loadAssignmentMode)
  const [openInDesktopApp, setOpenInDesktopApp] = useState(loadOpenInDesktopApp)
  const [hideSubtasks, setHideSubtasks] = useState(loadHideSubtasks)
  const [searchQuery, setSearchQuery] = useState('')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [view, setView] = useState(loadView)
  const [forecastSettings, setForecastSettings] = useState(loadForecastSettings)
  const [forecastSettingsOpen, setForecastSettingsOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [upNextOrder, setUpNextOrder] = useState(loadUpNextOrder)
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

  useEffect(() => saveUpNextOrder(upNextOrder), [upNextOrder])
  useEffect(() => {
    try {
      localStorage.setItem(ASSIGNMENT_MODE_KEY, assignmentMode)
    } catch {
      // ignore storage failures
    }
  }, [assignmentMode])
  useEffect(() => {
    try {
      if (customProjectIds === null) localStorage.removeItem(PROJECT_FILTER_KEY)
      else localStorage.setItem(PROJECT_FILTER_KEY, JSON.stringify(customProjectIds))
    } catch {
      // ignore storage failures
    }
  }, [customProjectIds])
  useEffect(() => saveProjectGroups(projectGroups), [projectGroups])
  useEffect(() => saveActiveView(savedProjectView), [savedProjectView])
  useEffect(() => {
    try {
      localStorage.setItem(LEAD_TIMES_KEY, JSON.stringify(leadTimes))
    } catch {
      // ignore storage failures
    }
  }, [leadTimes])
  useEffect(() => {
    try {
      localStorage.setItem(HOLD_LABELS_KEY, JSON.stringify(holdLabels))
    } catch {
      // ignore storage failures
    }
  }, [holdLabels])
  useEffect(() => {
    try {
      for (const [section, key] of Object.entries(SECTION_OPEN_KEYS)) {
        localStorage.setItem(key, String(sectionsOpen[section]))
      }
    } catch {
      // ignore storage failures
    }
  }, [sectionsOpen])
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), CLOCK_TICK_MS)
    return () => clearInterval(id)
  }, [])
  useEffect(() => {
    try {
      localStorage.setItem(WEIGHTS_KEY, JSON.stringify(weights))
    } catch {
      // ignore storage failures
    }
  }, [weights])
  useEffect(() => {
    try {
      if (defaultDurationMinutes === null) localStorage.removeItem(DEFAULT_DURATION_KEY)
      else localStorage.setItem(DEFAULT_DURATION_KEY, String(defaultDurationMinutes))
    } catch {
      // ignore storage failures
    }
  }, [defaultDurationMinutes])
  useEffect(() => {
    try {
      localStorage.setItem(OPEN_IN_DESKTOP_APP_KEY, String(openInDesktopApp))
    } catch {
      // ignore storage failures
    }
  }, [openInDesktopApp])
  useEffect(() => {
    try {
      localStorage.setItem(VIEW_KEY, view)
    } catch {
      // ignore storage failures
    }
  }, [view])
  useEffect(() => saveForecastSettings(forecastSettings), [forecastSettings])
  useEffect(() => {
    try {
      localStorage.setItem(HIDE_SUBTASKS_KEY, String(hideSubtasks))
    } catch {
      // ignore storage failures
    }
  }, [hideSubtasks])

  // `silent` is what a background poll uses: no "Refreshing…" flicker on
  // the button, and a failure (e.g. one dropped request) is swallowed
  // rather than flashed as an error banner every 15 seconds — the manual
  // Refresh button is still there if something's actually wrong.
  //
  // Returns whether the fetched data was applied.
  async function loadFromTodoist(activeToken, { silent = false } = {}) {
    const changeCountAtStart = localChangeCountRef.current
    const isStale = () => localChangeCountRef.current !== changeCountAtStart || isBusy()

    if (!silent) {
      setLoading(true)
      setError('')
    }
    try {
      const [taskData, projectData, sectionData, labelData, user] = await Promise.all([
        fetchActiveTasks(activeToken),
        fetchProjects(activeToken),
        fetchSections(activeToken),
        fetchLabels(activeToken),
        fetchCurrentUser(activeToken),
      ])
      if (isStale()) return false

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
        fetchTaskIdsWithComments(activeToken, projectData)
          .then(setTaskIdsWithComments)
          .catch(() => {
            // Comment presence is a supplementary indicator, not core
            // data — a failure here shouldn't show an alarming error for
            // something this secondary.
          })
      }
      return true
    } catch (err) {
      if (!silent && !isStale()) setError(err.message || 'Something went wrong loading your tasks.')
      return false
    } finally {
      if (!silent) setLoading(false)
    }
  }

  // The token is only saved once Todoist has accepted it, so a typo never
  // gets stored.
  async function handleSubmitToken(newToken) {
    if (await loadFromTodoist(newToken)) {
      storeToken(newToken)
      setToken(newToken)
    }
  }

  useEffect(() => {
    if (token) loadFromTodoist(token)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Live updates: quietly re-fetch every 15s so a task added or changed
  // from another device (the Todoist app on your phone, say) shows up
  // here without needing to click Refresh. Paused whenever it could step
  // on something in progress — a drag, a completion, or an Up Next label
  // write — or while the tab isn't visible, and it catches up immediately
  // the moment the tab is switched back to instead of waiting out the
  // rest of the interval.
  useEffect(() => {
    if (!token) return

    function poll() {
      if (document.visibilityState === 'hidden' || isBusy()) return
      loadFromTodoist(token, { silent: true })
    }

    const intervalId = setInterval(poll, POLL_INTERVAL_MS)
    document.addEventListener('visibilitychange', poll)
    return () => {
      clearInterval(intervalId)
      document.removeEventListener('visibilitychange', poll)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token])

  const projectsById = useMemo(() => Object.fromEntries(projects.map((p) => [p.id, p])), [projects])
  const sectionsById = useMemo(() => Object.fromEntries(sections.map((s) => [s.id, s])), [sections])
  const tasksById = useMemo(() => Object.fromEntries(tasks.map((t) => [t.id, t])), [tasks])

  // A saved view can point at something that's since gone (a deleted group);
  // that shows everything.
  const activeGroup = projectGroups.find((g) => g.id === savedProjectView) ?? null
  const projectView =
    activeGroup || (savedProjectView === CUSTOM_PROJECTS && customProjectIds !== null) ? savedProjectView : ALL_PROJECTS

  // The projects to show, or null for no filter. Groups are worked out from
  // the current project tree, so a new sub-project joins on the next refresh.
  const selectedProjectIds = useMemo(
    () => resolveVisibleProjectIds(projectView, { groups: projectGroups, customIds: customProjectIds, projects }),
    [projectView, projectGroups, customProjectIds, projects],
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
    () => Object.fromEntries(tasks.map((t) => [t.id, leadInfo(t, leadTimes, now, holdLabels)])),
    [tasks, leadTimes, now, holdLabels],
  )

  // Membership (which tasks are in Up Next) comes from the Up Next label,
  // so it's the same on every device. Order is a local hint layered on top
  // — tasks with a saved position show in that order; anything labeled
  // from elsewhere that we have no saved position for is appended, most
  // urgent first, until it's dragged into a specific spot on this device.
  // The project filter applies here too, same as the ranked table below —
  // a task in an unchecked project stays out of view entirely rather than
  // still showing up just because it's labeled Up Next.
  const labeledUpNextTasks = useMemo(
    () =>
      tasks.filter(
        (t) => hasUpNextLabel(t) && (selectedProjectIds === null || selectedProjectIds.includes(t.project_id)),
      ),
    [tasks, selectedProjectIds],
  )

  const upNextTasks = useMemo(() => {
    const labeledIds = new Set(labeledUpNextTasks.map((t) => t.id))
    const ordered = upNextOrder.filter((id) => labeledIds.has(id)).map((id) => tasksById[id]).filter(Boolean)
    const orderedIds = new Set(ordered.map((t) => t.id))
    const unordered = rankTasks(
      labeledUpNextTasks.filter((t) => !orderedIds.has(t.id)),
      { weights, defaultDurationMinutes, now },
    ).map((r) => r.task)
    return [...ordered, ...unordered]
  }, [labeledUpNextTasks, upNextOrder, tasksById, weights, defaultDurationMinutes, now])

  const filteredTasks = useMemo(() => {
    return tasks.filter((t) => {
      if (hasUpNextLabel(t)) return false
      // Hiding subtasks applies to the ranked list, On hold and Not yet only — a
      // subtask you've put in Up Next yourself stays there, the same way Up
      // Next overrides lead times and holds.
      if (hideSubtasks && t.parent_id) return false
      if (selectedProjectIds !== null && !selectedProjectIds.includes(t.project_id)) return false
      if (!passesAssignmentFilter(t, { mode: assignmentMode, project: projectsById[t.project_id], currentUserId })) {
        return false
      }
      return true
    })
  }, [tasks, selectedProjectIds, assignmentMode, projectsById, currentUserId, hideSubtasks])

  const searchedTasks = useMemo(
    () => filteredTasks.filter((t) => taskMatchesSearch(t, searchQuery, { projectsById, sectionsById })),
    [filteredTasks, searchQuery, projectsById, sectionsById],
  )

  // Tasks whose lead time has opened (or that have none) are ranked as usual.
  // Tasks with a hold label (e.g. "waiting") go in their own "On hold"
  // section, ranked by score, whatever their dates. The rest wait in "Not
  // yet", soonest-opening first. Up Next is exempt: putting a task there
  // yourself overrides its lead time or hold.
  const ranked = useMemo(
    () =>
      rankTasks(
        searchedTasks.filter((t) => leadById[t.id]?.isAvailable !== false),
        { weights, defaultDurationMinutes, now },
      ),
    [searchedTasks, leadById, weights, defaultDurationMinutes, now],
  )

  const onHold = useMemo(
    () =>
      rankTasks(
        searchedTasks.filter((t) => leadById[t.id]?.heldBy),
        { weights, defaultDurationMinutes, now },
      ),
    [searchedTasks, leadById, weights, defaultDurationMinutes, now],
  )

  const notYet = useMemo(
    () =>
      rankTasks(
        searchedTasks.filter((t) => leadById[t.id]?.isAvailable === false && !leadById[t.id]?.heldBy),
        { weights, defaultDurationMinutes, now },
      ).sort((a, b) => opensSortKey(leadById[a.task.id]) - opensSortKey(leadById[b.task.id])),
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
  const calendarFeed = useCalendarFeed(forecastSettings.icalUrl, view === 'forecast' && !!token)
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
  const forecast = useMemo(() => {
    if (view !== 'forecast') return null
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
    })
  }, [view, tasks, projects, calendarOccurrences, forecastSettings, leadTimes, holdLabels, assignmentMode, currentUserId, now])

  // Purely local — where a task sits within Up Next isn't something
  // Todoist's API can store, so reordering never touches the network.
  // `targetIndex` is a position among the tasks on screen; any hidden by the
  // project group or filter keep their place.
  function reorderUpNextLocally(taskId, targetIndex) {
    const visibleIds = upNextTasks.map((t) => t.id)
    const upNextIds = tasks.filter(hasUpNextLabel).map((t) => t.id)
    setUpNextOrder((prev) => placeInUpNextOrder(prev, { visibleIds, taskId, index: targetIndex, upNextIds }))
  }

  // Pulling a task from the ranked list into Up Next is a real write: it
  // adds the Up Next label in Todoist (preserving whatever labels the task
  // already had) so it shows up in Up Next on every device, not just here.
  // Shown in place immediately; rolled back with an error if the save fails.
  async function handleAddToUpNext(taskId, targetIndex) {
    const task = tasksById[taskId]
    if (!task) return
    const previousLabels = task.labels
    // Adding a held task to Up Next also releases its hold, so it doesn't
    // land back in On hold if it's later sent down from Up Next.
    const newLabels = withLabelAdded(withoutHoldLabels(task.labels, holdLabels), UP_NEXT_LABEL)

    setTasks((prev) => prev.map((t) => (t.id === taskId ? { ...t, labels: newLabels } : t)))
    reorderUpNextLocally(taskId, targetIndex)

    localChangeCountRef.current++
    pendingWritesRef.current++
    try {
      await updateTaskLabels(token, taskId, newLabels)
    } catch (err) {
      setTasks((prev) => prev.map((t) => (t.id === taskId ? { ...t, labels: previousLabels } : t)))
      setError(err.message || "Couldn't add that task to Up Next. Try again.")
    } finally {
      pendingWritesRef.current--
    }
  }

  // The Remove link: strips the Up Next label (also a real write), same
  // optimistic-then-rollback treatment.
  async function handleRemoveFromUpNext(taskId) {
    const task = tasksById[taskId]
    if (!task) return
    const previousLabels = task.labels
    const newLabels = withLabelRemoved(task.labels, UP_NEXT_LABEL)

    setTasks((prev) => prev.map((t) => (t.id === taskId ? { ...t, labels: newLabels } : t)))
    setUpNextOrder((prev) => prev.filter((id) => id !== taskId))

    localChangeCountRef.current++
    pendingWritesRef.current++
    try {
      await updateTaskLabels(token, taskId, newLabels)
    } catch (err) {
      setTasks((prev) => prev.map((t) => (t.id === taskId ? { ...t, labels: previousLabels } : t)))
      setError(err.message || "Couldn't remove that task from Up Next. Try again.")
    } finally {
      pendingWritesRef.current--
    }
  }

  // Dropping a held task on Tasks: strips its hold label(s) so it ranks like
  // any other task (unless a lead time still keeps it in Not yet). Same
  // optimistic-then-rollback treatment as the Up Next writes.
  async function handleReleaseHold(taskId) {
    const task = tasksById[taskId]
    if (!task) return
    const previousLabels = task.labels
    const newLabels = withoutHoldLabels(task.labels, holdLabels)
    if (newLabels.length === previousLabels.length) return

    setTasks((prev) => prev.map((t) => (t.id === taskId ? { ...t, labels: newLabels } : t)))

    localChangeCountRef.current++
    pendingWritesRef.current++
    try {
      await updateTaskLabels(token, taskId, newLabels)
    } catch (err) {
      setTasks((prev) => prev.map((t) => (t.id === taskId ? { ...t, labels: previousLabels } : t)))
      setError(err.message || "Couldn't take that task off hold. Try again.")
    } finally {
      pendingWritesRef.current--
    }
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
      await closeTask(token, taskId)

      // A recurring task doesn't actually disappear when closed — Todoist
      // just advances it to its next occurrence, keeping the same id and
      // labels. Left alone, one that was in Up Next would silently
      // reappear there (now with a new due date) on the next refresh.
      // Stripping the label is best-effort: if it fails, the task still
      // closed successfully, and it just falls back to reappearing in Up
      // Next like it would have before this existed.
      if (task?.due?.is_recurring && hasUpNextLabel(task)) {
        const newLabels = withLabelRemoved(task.labels, UP_NEXT_LABEL)
        await updateTaskLabels(token, taskId, newLabels).catch(() => {})
      }

      setTasks((prev) => prev.filter((t) => t.id !== taskId))
      setUpNextOrder((prev) => prev.filter((id) => id !== taskId))
      setCompletingIds((prev) => {
        const next = new Set(prev)
        next.delete(taskId)
        return next
      })
    } catch (err) {
      setCompletingIds((prev) => {
        const next = new Set(prev)
        next.delete(taskId)
        return next
      })
      setError(err.message || "Couldn't mark that task complete. Try again.")
    }
  }

  function isProjectSelected(projectId) {
    return selectedProjectIds === null || selectedProjectIds.includes(projectId)
  }

  // Judged against the projects that exist now rather than the saved list,
  // which can still hold ids of projects deleted since it was saved.
  const allProjectsSelected = projects.length > 0 && projects.every((p) => isProjectSelected(p.id))

  // Rebuilt from the current projects on every toggle, so ids of deleted
  // projects drop out. Selecting every project goes back to `null` (no
  // filter), so projects created later show up too. Starting from a group
  // makes a one-off copy of it ("Custom"); the group itself doesn't change.
  function handleToggleProject(projectId) {
    const selected = new Set(projects.filter((p) => isProjectSelected(p.id)).map((p) => p.id))
    if (selected.has(projectId)) selected.delete(projectId)
    else selected.add(projectId)
    applyCustomProjects(selected.size === projects.length ? null : Array.from(selected))
  }

  function handleToggleAllProjects() {
    applyCustomProjects(allProjectsSelected ? [] : null)
  }

  function applyCustomProjects(ids) {
    setCustomProjectIds(ids)
    setSavedProjectView(ids === null ? ALL_PROJECTS : CUSTOM_PROJECTS)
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

  function handleSignOut() {
    localChangeCountRef.current++
    clearStoredToken()
    setToken('')
    setTasks([])
    setProjects([])
    setSections([])
    setLabels([])
    setTaskIdsWithComments(new Set())
    setCurrentUserId(null)
    // upNextOrder is left as-is, same as the other local preferences
    // (weights, assignment mode, project filter and groups, lead times) — it's
    // just an ordering hint keyed by task id, harmless to keep around.
  }

  if (!token) {
    return <TokenGate onSubmit={handleSubmitToken} error={error} loading={loading} />
  }

  const activeDragTask = activeDragId ? tasksById[activeDragId] : null

  return (
    <div className="app">
      <header className="app-header">
        <div className="app-title">
          <img src="/icon.svg" alt="" width="28" height="28" className="app-logo" />
          <h1>TopDoist</h1>
        </div>
        <div className="app-header-actions">
          <button
            type="button"
            onClick={() => {
              loadFromTodoist(token)
              if (view === 'forecast') calendarFeed.refresh()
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
          <button type="button" className="link-button" onClick={handleSignOut}>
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
          onClick={() => setView('forecast')}
        >
          Forecast
        </button>
      </div>

      {error && <p className="error">{error}</p>}

      {view === 'forecast' && forecast && (
        <ForecastView
          forecast={forecast}
          calendarState={calendarFeed}
          settings={forecastSettings}
          onOpenSettings={() => setForecastSettingsOpen(true)}
          openInDesktopApp={openInDesktopApp}
        />
      )}

      {view === 'tasks' && (
        <ProjectSwitcher
          groups={projectGroups}
          activeView={projectView}
          hasCustomSelection={customProjectIds !== null}
          onSelect={setSavedProjectView}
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
            <div className="search-bar">
              <input
                type="text"
                placeholder="Search tasks…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                aria-label="Search tasks"
              />
              {searchQuery && (
                <button
                  type="button"
                  className="icon-button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear search"
                >
                  ×
                </button>
              )}
            </div>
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
        projects={projects}
      />

      <SettingsPanel
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        weights={weights}
        onWeightsChange={setWeights}
        onResetWeights={() => setWeights(DEFAULT_WEIGHTS)}
        defaultDurationMinutes={defaultDurationMinutes}
        onDefaultDurationChange={setDefaultDurationMinutes}
        projects={projects}
        projectGroups={projectGroups}
        onProjectGroupsChange={setProjectGroups}
        activeGroupName={activeGroup ? groupDisplayName(activeGroup) : null}
        isProjectSelected={isProjectSelected}
        allProjectsSelected={allProjectsSelected}
        onToggleProject={handleToggleProject}
        onToggleAllProjects={handleToggleAllProjects}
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
