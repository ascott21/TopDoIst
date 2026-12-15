// Saved project groups ("Work", "Non-work", …) and which one is showing.
//
// A group is { id, name, projects: [{ id, subprojects }] }. With
// `subprojects` on, everything nested under that project counts too, looked
// up fresh each time rather than saved, so a sub-project created later joins
// the group on its own.
//
// The groups and the active choice are stored separately on purpose: the
// groups are meant to be the same everywhere (they'll sync once settings
// do), while which one is showing belongs to the device.

const GROUPS_KEY = 'topdoist:projectGroups'
const ACTIVE_KEY = 'topdoist:activeProjectView'

// The two choices that aren't a group: no filter at all, and the projects
// ticked by hand in Settings.
export const ALL_PROJECTS = 'all'
export const CUSTOM_PROJECTS = 'custom'

// Validates whatever came out of localStorage into clean groups.
export function normalizeProjectGroups(raw) {
  if (!Array.isArray(raw)) return []
  const seen = new Set([ALL_PROJECTS, CUSTOM_PROJECTS])
  const groups = []
  for (const g of raw) {
    if (!g || typeof g !== 'object' || typeof g.id !== 'string' || !g.id || seen.has(g.id)) continue
    seen.add(g.id)
    const members = new Map()
    for (const p of Array.isArray(g.projects) ? g.projects : []) {
      if (p?.id != null) members.set(String(p.id), { id: String(p.id), subprojects: p.subprojects !== false })
    }
    groups.push({ id: g.id, name: String(g.name ?? ''), projects: [...members.values()] })
  }
  return groups
}

export function loadProjectGroups() {
  try {
    return normalizeProjectGroups(JSON.parse(localStorage.getItem(GROUPS_KEY)))
  } catch {
    return []
  }
}

export function saveProjectGroups(groups) {
  try {
    localStorage.setItem(GROUPS_KEY, JSON.stringify(groups))
  } catch {
    // ignore storage failures
  }
}

// `hasCustomSelection` covers a browser from before groups existed: a saved
// hand-picked selection keeps applying.
export function loadActiveView(hasCustomSelection) {
  const fallback = hasCustomSelection ? CUSTOM_PROJECTS : ALL_PROJECTS
  try {
    return localStorage.getItem(ACTIVE_KEY) ?? fallback
  } catch {
    return fallback
  }
}

export function saveActiveView(view) {
  try {
    localStorage.setItem(ACTIVE_KEY, view)
  } catch {
    // ignore storage failures
  }
}

export function createProjectGroup(name) {
  return {
    id: `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    name: name.trim(),
    projects: [],
  }
}

export function groupDisplayName(group) {
  return group.name.trim() || 'Untitled'
}

// Ids of every project nested under a project, at any depth.
function descendantIds(projectId, projects) {
  const found = new Set([projectId])
  let grew = true
  while (grew) {
    grew = false
    for (const p of projects) {
      if (p.parent_id && found.has(p.parent_id) && !found.has(p.id)) {
        found.add(p.id)
        grew = true
      }
    }
  }
  found.delete(projectId)
  return found
}

// Projects that are in the group only because a project above them includes
// its sub-projects.
export function inheritedProjectIds(group, projects) {
  const ids = new Set()
  for (const member of group.projects) {
    if (!member.subprojects) continue
    for (const id of descendantIds(member.id, projects)) ids.add(id)
  }
  return ids
}

// Every project the group covers right now. Projects deleted in Todoist
// since the group was saved drop out.
export function resolveGroupProjectIds(group, projects) {
  const ids = inheritedProjectIds(group, projects)
  for (const member of group.projects) ids.add(member.id)
  return projects.filter((p) => ids.has(p.id)).map((p) => p.id)
}

// The project ids to show, or null for no filter. A view pointing at a group
// that's gone shows everything rather than nothing.
export function resolveVisibleProjectIds(view, { groups, customIds, projects }) {
  if (view === CUSTOM_PROJECTS) return customIds
  const group = groups.find((g) => g.id === view)
  return group ? resolveGroupProjectIds(group, projects) : null
}

// Adds a project to the group (with its sub-projects) or takes it out.
export function toggleGroupProject(group, projectId) {
  const isMember = group.projects.some((m) => m.id === projectId)
  return {
    ...group,
    projects: isMember
      ? group.projects.filter((m) => m.id !== projectId)
      : [...group.projects, { id: projectId, subprojects: true }],
  }
}

export function setGroupSubprojects(group, projectId, subprojects) {
  return {
    ...group,
    projects: group.projects.map((m) => (m.id === projectId ? { ...m, subprojects } : m)),
  }
}

// "Work + subprojects, Personal" — listed in the order given, which the
// caller passes in sidebar order. Skips projects already covered by one above.
export function describeGroup(group, orderedProjects) {
  const members = new Map(group.projects.map((m) => [m.id, m]))
  const inherited = inheritedProjectIds(group, orderedProjects)
  const parents = new Set(orderedProjects.map((p) => p.parent_id).filter(Boolean))
  return orderedProjects
    .filter((p) => members.has(p.id) && !inherited.has(p.id))
    .map((p) => (members.get(p.id).subprojects && parents.has(p.id) ? `${p.name} + subprojects` : p.name))
    .join(', ')
}
