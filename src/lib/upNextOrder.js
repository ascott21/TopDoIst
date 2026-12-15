// Works out the saved Up Next order after a task is dropped at a position in
// the list on screen.
//
// The list on screen can be a subset of Up Next: a project group or filter
// hides the rest. Positions are therefore relative to the tasks you can see,
// and hidden tasks keep their place in the saved order, so rearranging your
// Work tasks never shuffles the personal ones.
//
// - savedOrder: the saved ids, possibly with tasks no longer in Up Next
// - visibleIds: the ids on screen, in order
// - index: where the task goes among the visible tasks, not counting itself
// - upNextIds: every task in Up Next, hidden ones included
export function placeInUpNextOrder(savedOrder, { visibleIds, taskId, index, upNextIds }) {
  const inUpNext = new Set(upNextIds)
  const saved = new Set(savedOrder)
  // Visible tasks with no saved position yet come after those that have one,
  // which is also how they're displayed.
  const order = [...savedOrder.filter((id) => inUpNext.has(id)), ...visibleIds.filter((id) => !saved.has(id))].filter(
    (id) => id !== taskId,
  )

  const others = visibleIds.filter((id) => id !== taskId)
  const next = others[index]
  const last = others[others.length - 1]
  let insertAt = order.length
  if (next !== undefined) insertAt = order.indexOf(next)
  else if (last !== undefined) insertAt = order.indexOf(last) + 1

  return [...order.slice(0, insertAt), taskId, ...order.slice(insertAt)]
}
