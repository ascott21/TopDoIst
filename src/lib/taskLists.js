// How tasks are sorted into Up Next, the ranked list, On hold and Not yet.
// Shared by the app and the server (for TRMNL), so both always agree.
import { passesAssignmentFilter } from './assignment.js'
import { leadInfo } from './leadTime.js'
import { rankTasks } from './scoring.js'
import { hasUpNextLabel } from './upNextLabel.js'

// Up Next, filtered to the visible projects (null = all). Tasks with a saved
// position come in that order; anything labeled from elsewhere follows,
// most urgent first.
export function orderUpNext(tasks, { visibleProjectIds, upNextOrder, weights, defaultDurationMinutes, now }) {
  const labeled = tasks.filter(
    (t) => hasUpNextLabel(t) && (visibleProjectIds === null || visibleProjectIds.has(t.project_id)),
  )
  const byId = new Map(labeled.map((t) => [t.id, t]))
  const ordered = upNextOrder.map((id) => byId.get(id)).filter(Boolean)
  const orderedIds = new Set(ordered.map((t) => t.id))
  const unordered = rankTasks(
    labeled.filter((t) => !orderedIds.has(t.id)),
    { weights, defaultDurationMinutes, now },
  ).map((r) => r.task)
  return [...ordered, ...unordered]
}

// Whether a task can appear in the ranked list, On hold or Not yet. Hiding
// subtasks doesn't apply to Up Next: a subtask you've put there yourself
// stays, the same way Up Next overrides lead times and holds.
export function isListCandidate(task, { visibleProjectIds, hideSubtasks, assignmentMode, projectsById, currentUserId }) {
  if (hasUpNextLabel(task)) return false
  if (hideSubtasks && task.parent_id) return false
  if (visibleProjectIds !== null && !visibleProjectIds.has(task.project_id)) return false
  return passesAssignmentFilter(task, { mode: assignmentMode, project: projectsById[task.project_id], currentUserId })
}

// Tasks whose lead time has opened (or that have none) are ranked as usual.
// Tasks with a hold label go in On hold, ranked by score, whatever their
// dates. The rest wait in Not yet, soonest-opening first.
export function splitByAvailability(tasks, leadById, { weights, defaultDurationMinutes, now }) {
  const options = { weights, defaultDurationMinutes, now }
  const opens = (r) => leadById[r.task.id]?.opensAt?.getTime() ?? Number.POSITIVE_INFINITY
  return {
    ranked: rankTasks(
      tasks.filter((t) => leadById[t.id]?.isAvailable !== false),
      options,
    ),
    onHold: rankTasks(
      tasks.filter((t) => leadById[t.id]?.heldBy),
      options,
    ),
    notYet: rankTasks(
      tasks.filter((t) => leadById[t.id]?.isAvailable === false && !leadById[t.id]?.heldBy),
      options,
    ).sort((a, b) => opens(a) - opens(b)),
  }
}

export function leadInfoById(tasks, { leadTimes, holdLabels, now }) {
  return Object.fromEntries(tasks.map((t) => [t.id, leadInfo(t, leadTimes, now, holdLabels)]))
}

// Everything at once, for the server.
export function buildTaskLists({ tasks, projects, visibleProjectIds, settings, currentUserId, now }) {
  const projectsById = Object.fromEntries(projects.map((p) => [p.id, p]))
  const { weights, defaultDurationMinutes, upNextOrder, leadTimes, holdLabels, hideSubtasks, assignmentMode } = settings
  const upNext = orderUpNext(tasks, { visibleProjectIds, upNextOrder, weights, defaultDurationMinutes, now })
  const candidates = tasks.filter((t) =>
    isListCandidate(t, { visibleProjectIds, hideSubtasks, assignmentMode, projectsById, currentUserId }),
  )
  const leadById = leadInfoById(tasks, { leadTimes, holdLabels, now })
  return { upNext, ...splitByAvailability(candidates, leadById, { weights, defaultDurationMinutes, now }) }
}
