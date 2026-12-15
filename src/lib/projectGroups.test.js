import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ALL_PROJECTS,
  CUSTOM_PROJECTS,
  describeGroup,
  normalizeProjectGroups,
  resolveGroupProjectIds,
  resolveVisibleProjectIds,
  setGroupSubprojects,
  toggleGroupProject,
} from './projectGroups.js'

const projects = [
  { id: 'inbox', name: 'Inbox' },
  { id: 'work', name: 'Work' },
  { id: 'clientA', name: 'Client A', parent_id: 'work' },
  { id: 'phase1', name: 'Phase 1', parent_id: 'clientA' },
  { id: 'home', name: 'Personal' },
  { id: 'travel', name: 'Travel', parent_id: 'home' },
  { id: 'packing', name: 'Packing', parent_id: 'home' },
]
const group = (...members) => ({
  id: 'g1',
  name: 'G',
  projects: members.map(([id, subprojects]) => ({ id, subprojects })),
})

test('a project with subprojects covers every level below it', () => {
  assert.deepEqual(resolveGroupProjectIds(group(['work', true]), projects), ['work', 'clientA', 'phase1'])
})

test('a project without subprojects covers only itself, and single children can be added', () => {
  assert.deepEqual(resolveGroupProjectIds(group(['home', false], ['travel', true]), projects), ['home', 'travel'])
})

test('a subproject created later joins the group on its own', () => {
  const later = [...projects, { id: 'clientB', name: 'Client B', parent_id: 'work' }]
  assert.ok(resolveGroupProjectIds(group(['work', true]), later).includes('clientB'))
})

test('a project deleted in Todoist drops out', () => {
  assert.deepEqual(resolveGroupProjectIds(group(['gone', true], ['inbox', true]), projects), ['inbox'])
})

test('visible projects: all, custom, a group, and a deleted group', () => {
  const ctx = { groups: [group(['inbox', true])], customIds: ['work'], projects }
  assert.equal(resolveVisibleProjectIds(ALL_PROJECTS, ctx), null)
  assert.deepEqual(resolveVisibleProjectIds(CUSTOM_PROJECTS, ctx), ['work'])
  assert.deepEqual(resolveVisibleProjectIds('g1', ctx), ['inbox'])
  assert.equal(resolveVisibleProjectIds('deleted', ctx), null)
})

test('toggling adds with subprojects and removes; subprojects can be turned off', () => {
  const added = toggleGroupProject(group(), 'work')
  assert.deepEqual(added.projects, [{ id: 'work', subprojects: true }])
  assert.deepEqual(setGroupSubprojects(added, 'work', false).projects, [{ id: 'work', subprojects: false }])
  assert.deepEqual(toggleGroupProject(added, 'work').projects, [])
})

test('description skips projects already covered', () => {
  const g = group(['work', true], ['clientA', true], ['home', false], ['travel', true])
  assert.equal(describeGroup(g, projects), 'Work + subprojects, Personal, Travel')
})

test('damaged saved data is cleaned up', () => {
  assert.deepEqual(normalizeProjectGroups('nope'), [])
  assert.deepEqual(
    normalizeProjectGroups([
      null,
      { id: 'all', name: 'Reserved' },
      { id: 'a', name: 'A', projects: [{ id: 1 }, null, { id: 1, subprojects: false }] },
      { id: 'a', name: 'Duplicate' },
      { id: 'b' },
    ]),
    [
      { id: 'a', name: 'A', projects: [{ id: '1', subprojects: false }] },
      { id: 'b', name: '', projects: [] },
    ],
  )
})
