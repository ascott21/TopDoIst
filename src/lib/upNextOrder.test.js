import test from 'node:test'
import assert from 'node:assert/strict'
import { placeInUpNextOrder } from './upNextOrder.js'

test('moves a task down and up when everything is visible', () => {
  const visibleIds = ['a', 'b', 'c', 'd']
  const ctx = { visibleIds, upNextIds: visibleIds }
  assert.deepEqual(placeInUpNextOrder(visibleIds, { ...ctx, taskId: 'a', index: 2 }), ['b', 'c', 'a', 'd'])
  assert.deepEqual(placeInUpNextOrder(visibleIds, { ...ctx, taskId: 'd', index: 0 }), ['d', 'a', 'b', 'c'])
  assert.deepEqual(placeInUpNextOrder(visibleIds, { ...ctx, taskId: 'a', index: 3 }), ['b', 'c', 'd', 'a'])
})

test('tasks hidden by a project group keep their order and stay in the list', () => {
  const saved = ['home1', 'w1', 'home2', 'w2', 'home3']
  const next = placeInUpNextOrder(saved, { visibleIds: ['w1', 'w2'], taskId: 'w2', index: 0, upNextIds: saved })
  assert.deepEqual(next.filter((id) => id.startsWith('home')), ['home1', 'home2', 'home3'])
  assert.deepEqual(next.filter((id) => id.startsWith('w')), ['w2', 'w1'])
})

test('a task added from the list lands at the position dropped, not counting hidden ones', () => {
  const saved = ['home1', 'home2', 'w1', 'w2']
  const ctx = { visibleIds: ['w1', 'w2'], taskId: 'new', upNextIds: saved }
  assert.deepEqual(placeInUpNextOrder(saved, { ...ctx, index: 1 }), ['home1', 'home2', 'w1', 'new', 'w2'])
  assert.deepEqual(placeInUpNextOrder(saved, { ...ctx, index: 2 }), ['home1', 'home2', 'w1', 'w2', 'new'])
})

test('tasks labelled elsewhere with no saved position are folded in as displayed', () => {
  assert.deepEqual(
    placeInUpNextOrder(['a'], { visibleIds: ['a', 'b', 'c'], taskId: 'c', index: 1, upNextIds: ['a', 'b', 'c'] }),
    ['a', 'c', 'b'],
  )
})

test('works with nothing visible, and forgets tasks no longer in Up Next', () => {
  assert.deepEqual(
    placeInUpNextOrder(['done', 'home1'], { visibleIds: [], taskId: 'new', index: 0, upNextIds: ['home1'] }),
    ['home1', 'new'],
  )
})
