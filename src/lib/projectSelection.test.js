import test from 'node:test'
import assert from 'node:assert/strict'
import {
  describeSelection,
  includesSubprojects,
  normalizeSelection,
  selectedIds,
  setSubprojects,
  toggleEverything,
  toggleProject,
} from './projectSelection.js'
import { normalizeForecastSettings, resolveForecastProjectIds } from './forecast/settings.js'

const projects = [
  { id: 'inbox', name: 'Inbox' },
  { id: 'work', name: 'Work' },
  { id: 'clientA', name: 'Client A', parent_id: 'work' },
  { id: 'phase1', name: 'Phase 1', parent_id: 'clientA' },
  { id: 'phase2', name: 'Phase 2', parent_id: 'clientA' },
  { id: 'clientB', name: 'Client B', parent_id: 'work' },
  { id: 'home', name: 'Personal' },
  { id: 'travel', name: 'Travel', parent_id: 'home' },
]
const all = projects.map((p) => p.id)
const ids = (selection, list = projects) => [...selectedIds(selection, list)]
const without = (...gone) => all.filter((id) => !gone.includes(id))

test('ticking a project brings every level below it', () => {
  assert.deepEqual(ids(toggleProject([], 'work', projects)), ['work', 'clientA', 'phase1', 'phase2', 'clientB'])
})

test('unticking a project takes its subprojects out with it', () => {
  assert.deepEqual(ids(toggleProject(null, 'work', projects)), ['inbox', 'home', 'travel'])
})

test('unticking one subproject, at any depth, changes nothing else', () => {
  assert.deepEqual(ids(toggleProject(null, 'clientB', projects)), without('clientB'))
  const next = toggleProject(null, 'phase1', projects)
  assert.deepEqual(ids(next), without('phase1'))
  assert.equal(includesSubprojects(next, 'work', projects), false)
  assert.equal(includesSubprojects(next, 'home', projects), true)
})

test('"+ subprojects" takes them all out, and all back in', () => {
  const off = setSubprojects(null, 'work', false, projects)
  assert.deepEqual(ids(off), ['inbox', 'work', 'home', 'travel'])
  assert.equal(setSubprojects(off, 'work', true, projects), null)
})

test('"+ subprojects" works on a project that is itself a subproject', () => {
  assert.deepEqual(ids(setSubprojects(null, 'clientA', false, projects)), without('phase1', 'phase2'))
})

test('a new subproject is included only where "+ subprojects" is on', () => {
  const later = [...projects, { id: 'new', name: 'New', parent_id: 'work' }]
  assert.ok(ids([{ id: 'work', subprojects: true }], later).includes('new'))
  assert.ok(!ids([{ id: 'work', subprojects: false }], later).includes('new'))
})

test('ticking the last missing project means every project, including later ones', () => {
  assert.equal(toggleProject(toggleProject(null, 'phase1', projects), 'phase1', projects), null)
  assert.equal(toggleEverything([], projects), null)
  assert.deepEqual(toggleEverything(null, projects), [])
})

test('every single change from any state affects only the project and what is below it', () => {
  const below = (id) => projects.filter((p) => p.parent_id === id).flatMap((p) => [p.id, ...below(p.id)])
  let selection = null
  let seed = 7
  for (let i = 0; i < 3000; i++) {
    seed = (seed * 1103515245 + 12345) % 2147483648
    const id = all[seed % all.length]
    const before = new Set(ids(selection))
    const useSub = before.has(id) && below(id).length > 0 && seed % 3 === 0
    const on = !includesSubprojects(selection, id, projects)
    const next = useSub ? setSubprojects(selection, id, on, projects) : toggleProject(selection, id, projects)
    const after = new Set(ids(next))
    const affected = new Set([id, ...below(id)])
    for (const p of all) if (!affected.has(p)) assert.equal(after.has(p), before.has(p), `${id} changed ${p}`)
    assert.equal(after.has(id), useSub ? true : !before.has(id))
    if (useSub) for (const p of below(id)) assert.equal(after.has(p), on)
    selection = next
  }
})

test('an older saved list keeps exactly the projects it named', () => {
  assert.deepEqual(ids(normalizeSelection(['work', 'clientB', 'deleted'])), ['work', 'clientB'])
  assert.equal(normalizeSelection(null), null)
})

test('descriptions', () => {
  assert.equal(describeSelection(null, projects), 'All projects')
  const s = normalizeSelection([{ id: 'work' }, { id: 'clientA' }, { id: 'home', subprojects: false }, { id: 'travel' }])
  assert.equal(describeSelection(s, projects), 'Work + subprojects, Personal, Travel')
})

test('forecast: automatic is Work and everything under it; older saved lists carry over', () => {
  const covered = (raw) => [...resolveForecastProjectIds(normalizeForecastSettings(raw), projects)]
  assert.deepEqual(covered({}), ['work', 'clientA', 'phase1', 'phase2', 'clientB'])
  assert.deepEqual(covered({ projectIds: ['work', 'travel'] }), ['work', 'travel'])
  assert.deepEqual(covered({ projectIds: ['work'], projects: [{ id: 'home', subprojects: true }] }), ['home', 'travel'])
  assert.deepEqual(covered({ projectIds: [] }), [])
})
