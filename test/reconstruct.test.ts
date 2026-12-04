import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  marginOf,
  priorityOf,
  ReconstructionScheduler,
  survivorsAfterLoss,
  DemandTracker,
  RebuildBudget,
  planRebuild,
  orderTasks,
  nextScrubAt,
  dueForScrub,
  markScrubbed,
  mttrisk,
  type FileHealth,
} from '../src/reconstruct.js'

const f = (id: string, k: number, n: number, survivors: number, demand = 0, criticality = 0.5): FileHealth =>
  ({ id, k, n, survivors, demand, criticality })

// ── margin + priority ────────────────────────────────────────────────────────────────────

test('marginOf = survivors − k', () => {
  assert.equal(marginOf(f('a', 3, 5, 4)), 1)
  assert.equal(marginOf(f('a', 3, 5, 2)), -1)
})

test('priority: margin 0 outranks margin 2', () => {
  const a = priorityOf(f('a', 3, 5, 3)) // margin 0
  const b = priorityOf(f('b', 3, 5, 5)) // margin 2
  assert.ok(a.score > b.score)
})

test('priority: unrecoverable scores -Infinity', () => {
  const p = priorityOf(f('x', 3, 5, 2))
  assert.equal(p.recoverable, false)
  assert.equal(p.score, -Infinity)
})

test('priority: demand and criticality raise the score', () => {
  const base = priorityOf(f('a', 3, 5, 3, 0, 0.5))
  const hot = priorityOf(f('a', 3, 5, 3, 1000, 0.5))
  const crit = priorityOf(f('a', 3, 5, 3, 0, 1))
  assert.ok(hot.score > base.score)
  assert.ok(crit.score > base.score)
})

// ── scheduler ────────────────────────────────────────────────────────────────────────────

test('scheduler orders by priority', () => {
  const s = new ReconstructionScheduler()
  s.add(f('safe', 3, 5, 5))
  s.add(f('risky', 3, 5, 3)) // margin 0
  assert.deepEqual(s.list().map((e) => e.id), ['risky', 'safe'])
})

test('selectNext returns highest priority first and removes them', () => {
  const s = new ReconstructionScheduler()
  s.add(f('a', 3, 5, 3))
  s.add(f('b', 3, 5, 4))
  const sel = s.selectNext(1)
  assert.deepEqual(sel, ['a'])
  assert.equal(s.size, 2)
  assert.deepEqual(s.list().map((e) => e.id), ['b'])
})

test('selectNext skips unrecoverable', () => {
  const s = new ReconstructionScheduler()
  s.add(f('dead', 3, 5, 1))
  s.add(f('alive', 3, 5, 3))
  assert.deepEqual(s.selectNext(5), ['alive'])
})

test('selectNext respects the budget', () => {
  const s = new ReconstructionScheduler()
  for (let i = 0; i < 5; i++) s.add(f(`f${i}`, 3, 5, 3))
  assert.equal(s.selectNext(2).length, 2)
})

test('update reorders', () => {
  const s = new ReconstructionScheduler()
  s.add(f('a', 3, 5, 5))
  s.add(f('b', 3, 5, 4))
  s.update('a', { survivors: 3 }) // a now margin 0
  assert.deepEqual(s.list().map((e) => e.id), ['a', 'b'])
})

test('remove drops a file', () => {
  const s = new ReconstructionScheduler()
  s.add(f('a', 3, 5, 3))
  s.remove('a')
  assert.equal(s.size, 0)
})

// ── survivorsAfterLoss ─────────────────────────────────────────────────────────────────────

test('survivorsAfterLoss applies a fraction', () => {
  const out = survivorsAfterLoss([f('a', 3, 5, 4), f('b', 3, 5, 5)], 0.5)
  assert.equal(out[0].survivors, 2)
  assert.equal(out[1].survivors, 3)
})

// ── DemandTracker ──────────────────────────────────────────────────────────────────────────

test('demand tracker counts + evicts LRU', () => {
  const d = new DemandTracker(2)
  d.touch('a')
  d.touch('a')
  d.touch('b')
  assert.equal(d.demand('a'), 2)
  d.touch('c') // evicts LRU (a, least recent)
  assert.equal(d.size, 2)
  assert.equal(d.demand('a'), 0)
  assert.equal(d.demand('b'), 1)
})

// ── RebuildBudget ──────────────────────────────────────────────────────────────────────────

test('rebuild budget limits per window', () => {
  let t = 0
  const b = new RebuildBudget(2, 1000, () => t)
  assert.equal(b.tryConsume(), true)
  assert.equal(b.tryConsume(), true)
  assert.equal(b.tryConsume(), false)
  t = 1500 // new window
  assert.equal(b.tryConsume(), true)
})

// ── planner ──────────────────────────────────────────────────────────────────────────────

test('planRebuild picks highest priority within a shard budget', () => {
  const files = [
    f('safe', 3, 5, 5), // full, needs 0
    f('risky', 3, 5, 3), // margin 0, needs 2 (n−survivors)
    f('hurt', 3, 5, 4), // margin 1, needs 1
  ]
  const { tasks, plannedShards } = planRebuild(files, 2)
  assert.ok(plannedShards <= 2)
  assert.ok(tasks.length >= 1)
  assert.ok(tasks.every((t) => t.needed > 0))
})

test('planRebuild partially plans a file that needs more than the budget', () => {
  const files = [f('a', 5, 8, 5)] // margin 0, needs 3 (n−survivors)
  const r = planRebuild(files, 2)
  assert.equal(r.plannedShards, 2)
  assert.equal(r.tasks[0].needed, 2)
})

test('orderTasks is stable by score', () => {
  const tasks = [
    { id: 'b', needed: 1, score: 0.2 },
    { id: 'a', needed: 1, score: 0.9 },
  ]
  assert.deepEqual(orderTasks(tasks).map((t) => t.id), ['a', 'b'])
})

// ── scrub cadence ────────────────────────────────────────────────────────────────────────

test('nextScrubAt scales by sensitivity', () => {
  const low = { id: 'a', lastScrub: 0, sensitivity: 0 }
  const high = { id: 'b', lastScrub: 0, sensitivity: 1 }
  assert.ok(nextScrubAt(high, 1000, 0) < nextScrubAt(low, 1000, 0))
})

test('dueForScrub returns oldest-due first', () => {
  const entries = [
    { id: 'a', lastScrub: 0, sensitivity: 0 },
    { id: 'b', lastScrub: 0, sensitivity: 1 },
  ]
  const due = dueForScrub(entries, 1000, 600)
  assert.equal(due[0].id, 'b')
})

test('markScrubbed updates lastScrub', () => {
  const e = { id: 'a', lastScrub: 0, sensitivity: 0.5 }
  assert.equal(markScrubbed(e, 100).lastScrub, 100)
})

test('mttrisk estimates time to unrecoverable', () => {
  const f = { id: 'a', k: 3, n: 5, survivors: 4, demand: 0, criticality: 0.5 }
  assert.equal(mttrisk(f, 0.1), 10) // margin 1 / 0.1
  assert.equal(mttrisk(f, 0), Infinity)
})