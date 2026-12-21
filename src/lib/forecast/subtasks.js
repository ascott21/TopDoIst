// How the forecast treats parents and their subtasks.
//
// A subtask with its own due date stands on its own. One without takes what
// its parent has: the due date (and its repeat pattern), the lead-time
// label unless it has one itself, any hold label, and whatever the parent is
// blocked by. That goes up as many levels as it has to.
//
// A parent only adds the time its open subtasks don't already cover.

// `isLead(label)` / `isHold(label)` say whether a label is a lead time / a
// hold; `blockerIds(task)` reads a task's "Blocked by:" links. Returns a
// function giving { due, labels, blockerIds, dueFrom } for a task, dueFrom
// being the parent its date came from (null when the date is its own).
export function subtaskInheritance({ tasksById, isLead, isHold, blockerIds }) {
  const cache = new Map()
  const isUnder = (id, ancestorId) => {
    const seen = new Set()
    for (let t = tasksById[id]; t?.parent_id && !seen.has(t.id); t = tasksById[t.parent_id]) {
      if (t.parent_id === ancestorId) return true
      seen.add(t.id)
    }
    return false
  }
  return function effective(task) {
    if (cache.has(task.id)) return cache.get(task.id)
    const labels = task.labels ?? []
    const own = { due: task.due ?? null, labels, blockerIds: blockerIds(task), dueFrom: null }
    cache.set(task.id, own) // also stops a loop of parents, should one turn up
    const parent = task.parent_id ? tasksById[task.parent_id] : null
    if (task.due?.date || !parent) return own
    const from = effective(parent)
    if (!from.due?.date) return own
    const inherited = from.labels.filter((l) => (isLead(l) && !labels.some(isLead)) || (isHold(l) && !labels.some(isHold)))
    // A parent waiting on one of its own subtasks doesn't hold up the others.
    const blockers = from.blockerIds.filter((id) => id !== task.id && !isUnder(id, parent.id))
    const out = {
      due: from.due,
      labels: [...labels, ...inherited],
      blockerIds: [...new Set([...own.blockerIds, ...blockers])],
      dueFrom: from.dueFrom ?? parent,
    }
    cache.set(task.id, out)
    return out
  }
}

// Minutes a parent still needs for itself: its length less its subtasks'.
// For later repeats (`later`), only subtasks that repeat too are taken off;
// a one-off subtask is part of the current one only.
export function minutesBeyondSubtasks(task, { childrenOf, minutesOf, isRecurring, later = false }) {
  const covered = (t) => {
    const below = childrenOf(t).reduce((s, c) => s + covered(c), 0)
    return later && !isRecurring(t) ? below : Math.max(minutesOf(t), below)
  }
  return Math.max(0, minutesOf(task) - childrenOf(task).reduce((s, c) => s + covered(c), 0))
}

// Every open subtask under a task, in Todoist's order, each followed by its
// own: [{ task, depth }], depth 0 for direct subtasks.
export function openSubtasks(taskId, tasks) {
  const byParent = new Map()
  for (const t of tasks) {
    if (!t.parent_id) continue
    if (!byParent.has(t.parent_id)) byParent.set(t.parent_id, [])
    byParent.get(t.parent_id).push(t)
  }
  for (const list of byParent.values()) list.sort((a, b) => (a.child_order ?? 0) - (b.child_order ?? 0))
  const out = []
  const seen = new Set([taskId])
  const walk = (id, depth) => {
    for (const t of byParent.get(id) ?? []) {
      if (seen.has(t.id)) continue
      seen.add(t.id)
      out.push({ task: t, depth })
      walk(t.id, depth + 1)
    }
  }
  walk(taskId, 0)
  return out
}
