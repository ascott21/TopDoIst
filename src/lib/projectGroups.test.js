import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeProjectGroups } from './projectGroups.js'

test('damaged saved groups are cleaned up, and "every project" survives', () => {
  assert.deepEqual(normalizeProjectGroups('nope'), [])
  assert.deepEqual(
    normalizeProjectGroups([
      null,
      { id: 'a', name: 'A', projects: [{ id: 1 }, null, { id: 1, subprojects: false }] },
      { id: 'a', name: 'Duplicate' },
      { id: 'b' },
      { id: 'c', name: 'Everything', projects: null },
    ]),
    [
      { id: 'a', name: 'A', projects: [{ id: '1', subprojects: false }] },
      { id: 'b', name: '', projects: [] },
      { id: 'c', name: 'Everything', projects: null },
    ],
  )
})
