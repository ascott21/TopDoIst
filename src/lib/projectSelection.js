// A choice of projects, as used by project groups, the Tasks view's project
// checklist, and the forecast's.
//
// It's either null (every project, including ones created later) or a list
// of { id, subprojects }. With `subprojects` on, everything nested under that
// project counts too, looked up fresh each time rather than saved, so a
// sub-project created later is included on its own.

// Validates whatever came out of localStorage. Older versions saved plain
// lists of ids, which named every project individually.
export function normalizeSelection(raw) {
  if (!Array.isArray(raw)) return null
  const members = new Map()
  for (const item of raw) {
    if (typeof item === 'string' || typeof item === 'number') members.set(String(item), false)
    else if (item?.id != null) members.set(String(item.id), item.subprojects !== false)
  }
  return toSelection(members)
}

// Every project the selection covers right now, as a Set of ids. Projects
// deleted in Todoist since it was saved drop out.
export function selectedIds(selection, projects) {
  if (selection === null) return new Set(projects.map((p) => p.id))
  const members = toMembers(selection, projects)
  return new Set(projects.filter((p) => members.has(p.id) || coveringAncestor(members, p.id, projects)).map((p) => p.id))
}

export function isEverythingSelected(selection, projects) {
  return projects.length > 0 && selectedIds(selection, projects).size === projects.length
}

// Whether a project's sub-projects are included as a whole.
export function includesSubprojects(selection, projectId, projects) {
  const members = toMembers(selection, projects)
  return members.get(projectId) === true || Boolean(coveringAncestor(members, projectId, projects))
}

// Ticking a project brings its sub-projects along. Unticking takes out the
// project and any sub-projects that came with it; if it was itself only there
// because of a project above, that one stops including its sub-projects as a
// whole and keeps the others individually.
export function toggleProject(selection, projectId, projects) {
  const members = toMembers(selection, projects)
  if (selectedIds(selection, projects).has(projectId)) {
    makeDirect(members, projectId, projects)
    members.delete(projectId)
  } else {
    members.set(projectId, true)
    dropDescendants(members, projectId, projects)
  }
  return finish(members, projects)
}

// Turns "+ subprojects" on or off for a selected project. Off leaves just the
// project itself.
export function setSubprojects(selection, projectId, on, projects) {
  const members = toMembers(selection, projects)
  makeDirect(members, projectId, projects)
  members.set(projectId, on)
  dropDescendants(members, projectId, projects)
  return finish(members, projects)
}

export function toggleEverything(selection, projects) {
  return isEverythingSelected(selection, projects) ? [] : null
}

// The same choice spelled out as a list, for callers where null means
// something else.
export function asList(selection, projects) {
  return selection ?? toSelection(toMembers(null, projects))
}

// "Work + subprojects, Personal", in the order the projects are given.
export function describeSelection(selection, projects) {
  if (selection === null) return 'All projects'
  const members = toMembers(selection, projects)
  const parentIds = new Set(projects.map((p) => p.parent_id).filter(Boolean))
  return projects
    .filter((p) => members.has(p.id) && !coveringAncestor(members, p.id, projects))
    .map((p) => (members.get(p.id) && parentIds.has(p.id) ? `${p.name} + subprojects` : p.name))
    .join(', ')
}

function toMembers(selection, projects) {
  if (selection !== null) return new Map(selection.map((m) => [m.id, m.subprojects]))
  const ids = new Set(projects.map((p) => p.id))
  return new Map(projects.filter((p) => !ids.has(p.parent_id)).map((p) => [p.id, true]))
}

function toSelection(members) {
  return [...members].map(([id, subprojects]) => ({ id, subprojects }))
}

// Once every project is ticked it's "all projects", so ones created later are
// included too.
function finish(members, projects) {
  const selection = toSelection(members)
  return isEverythingSelected(selection, projects) ? null : selection
}

// Ids of the projects above one, nearest first.
function ancestorIds(projectId, projects) {
  const parentOf = new Map(projects.map((p) => [p.id, p.parent_id]))
  const ids = []
  let id = parentOf.get(projectId)
  while (id && parentOf.has(id) && !ids.includes(id)) {
    ids.push(id)
    id = parentOf.get(id)
  }
  return ids
}

// The topmost project above this one that brings its sub-projects along.
function coveringAncestor(members, projectId, projects) {
  return ancestorIds(projectId, projects).findLast((id) => members.get(id) === true)
}

// Makes a project selected in its own right, not through one above it.
// Each covering project is replaced by itself plus its direct sub-projects,
// working down, so what's covered doesn't change.
function makeDirect(members, projectId, projects) {
  let above
  while ((above = coveringAncestor(members, projectId, projects))) {
    members.set(above, false)
    for (const p of projects) if (p.parent_id === above) members.set(p.id, true)
  }
}

function dropDescendants(members, projectId, projects) {
  for (const id of [...members.keys()]) {
    if (ancestorIds(id, projects).includes(projectId)) members.delete(id)
  }
}
