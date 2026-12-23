// This browser's saved settings (localStorage). Nothing here throws: storage
// can be blocked or full (private browsing, for one), and what's saved can be
// damaged, neither of which should stop the app. Reading gives null when
// there's nothing usable; callers check the shape of what comes back.

export function readText(key) {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

// null removes the key.
export function writeText(key, value) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    // Not saved; the app carries on with what it has.
  }
}

export function readJson(key) {
  try {
    return JSON.parse(readText(key))
  } catch {
    return null
  }
}

export function writeJson(key, value) {
  writeText(key, value === null ? null : JSON.stringify(value))
}

// A saved list of section ids, e.g. the collapsed ones.
export function readList(key) {
  const raw = readJson(key)
  return Array.isArray(raw) ? raw.filter((id) => typeof id === 'string') : []
}
