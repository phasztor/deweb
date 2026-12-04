import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Room } from '../src/room.js'

test('join registers a member with timestamps', () => {
  let t = 1000
  const r = new Room({ now: () => t })
  const m = r.join('p1', { name: 'phone' })
  assert.equal(m.id, 'p1')
  assert.equal(m.name, 'phone')
  assert.equal(m.joinedAt, 1000)
  assert.equal(m.lastSeen, 1000)
  assert.equal(r.count, 1)
})

test('join is idempotent and refreshes lastSeen + meta', () => {
  let t = 1000
  const r = new Room({ now: () => t })
  r.join('p1', { name: 'phone' })
  t = 2000
  const m = r.join('p1', { ua: 'android' })
  assert.equal(r.count, 1)
  assert.equal(m.joinedAt, 1000) // unchanged
  assert.equal(m.lastSeen, 2000) // refreshed
  assert.equal(m.ua, 'android')
})

test('leave removes a member', () => {
  const r = new Room()
  r.join('p1')
  assert.equal(r.leave('p1'), true)
  assert.equal(r.leave('p1'), false)
  assert.equal(r.count, 0)
})

test('markSeen updates lastSeen; unknown id returns false', () => {
  let t = 1000
  const r = new Room({ now: () => t })
  r.join('p1')
  t = 5000
  assert.equal(r.markSeen('p1'), true)
  assert.equal(r.get('p1')!.lastSeen, 5000)
  assert.equal(r.markSeen('nope'), false)
})

test('sweep evicts idle members past the TTL', () => {
  let t = 1000
  const r = new Room({ ttlMs: 500, now: () => t })
  r.join('p1')
  t = 1400 // 400ms idle — alive
  assert.deepEqual(r.sweep(), [])
  t = 1600 // 600ms idle — evicted
  assert.deepEqual(r.sweep(), ['p1'])
  assert.equal(r.count, 0)
})

test('list returns a snapshot in insertion order', () => {
  const r = new Room()
  r.join('a')
  r.join('b')
  r.join('c')
  assert.deepEqual(r.list().map((m) => m.id), ['a', 'b', 'c'])
})

test('has/get work', () => {
  const r = new Room()
  r.join('x', { name: 'laptop' })
  assert.equal(r.has('x'), true)
  assert.equal(r.get('x')!.name, 'laptop')
  assert.equal(r.has('y'), false)
  assert.equal(r.get('y'), undefined)
})

test('clear empties the room', () => {
  const r = new Room()
  r.join('a')
  r.join('b')
  r.clear()
  assert.equal(r.count, 0)
})

test('join with empty id throws', () => {
  const r = new Room()
  assert.throws(() => r.join(''), /id/)
})