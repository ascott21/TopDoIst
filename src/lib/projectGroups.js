// Saved project groups ("Work", "Home", …), which one is showing, and the
// one-off selection that applies when none is.
//
// A group is { id, name, projects }, where `projects` is a selection (see
// projectSelection.js).
//
// The groups and the active choice are stored separately on purpose: the
// groups are meant to be the same everywhere (they'll sync once settings
// do), while which one is showing belongs to the device.
import { normalizeSelection } from './projectSelection.js'

const GROUPS_KEY = 'topdoist:projectGroups'
const ACTIVE_KEY = 'topdoist:activeProjectView'
const CUSTOM_KEY = 'topdoist:customProjects'
// Before groups, the checklist was saved here as a plain list of ids.
const LEGACY_CUSTOM_KEY = 'topdoist:selectedProjectIds'

// Validates whatever came out of localStorage into clean groups.
export function normalizeProjectGroups(raw) {
  if (!Array.isArray(raw)) return []
  const seen = new Set()
  const groups = []
  for (const g of raw) {
    if (!g || typeof g !== 'object' || typeof g.id !== 'string' || !g.id || seen.has(g.id)) continue
    seen.add(g.id)
    groups.push({
      id: g.id,
      name: String(g.name ?? ''),
      // null is a real choice (every project); anything else unreadable isn't.
      projects: g.projects === null ? null : (normalizeSelection(g.projects) ?? []),
    })
  }
  return groups
}

export function loadProjectGroups() {
  return normalizeProjectGroups(read(GROUPS_KEY))
}

export function saveProjectGroups(groups) {
  write(GROUPS_KEY, groups)
}

// The showing group's id, or null when there isn't one (or it's gone).
export function loadActiveGroupId(groups) {
  let id = null
  try {
    id = localStorage.getItem(ACTIVE_KEY)
  } catch {
    // ignore storage failures
  }
  return groups.some((g) => g.id === id) ? id : null
}

export function saveActiveGroupId(id) {
  try {
    if (id === null) localStorage.removeItem(ACTIVE_KEY)
    else localStorage.setItem(ACTIVE_KEY, id)
  } catch {
    // ignore storage failures
  }
}

export function loadCustomSelection() {
  return normalizeSelection(read(CUSTOM_KEY) ?? read(LEGACY_CUSTOM_KEY))
}

export function saveCustomSelection(selection) {
  write(CUSTOM_KEY, selection)
  try {
    localStorage.removeItem(LEGACY_CUSTOM_KEY)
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

function read(key) {
  try {
    return JSON.parse(localStorage.getItem(key))
  } catch {
    return null
  }
}

// null removes the key.
function write(key, value) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // ignore storage failures
  }
}
