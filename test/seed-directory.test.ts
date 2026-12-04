import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SeedDirectory, type Seed } from '../src/seed-directory.js'

// deterministic rng (mulberry32) so the statistical test is reproducible
function mulberry32(seed: number) {
  return function () {
    seed |= 0
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const seed = (pubkey: string, over: Partial<Seed> = {}): Seed => ({
  endpoint: `${pubkey}:1`,
  pubkey,
  consented: true,
  lastSeen: Date.now(),
  served: 0,
  ...over,
})

test('sample filters to consented + fresh', () => {
  const d = new SeedDirectory()
  d.upsert(seed('a'))
  d.upsert(seed('b', { consented: false }))
  d.upsert(seed('c', { lastSeen: Date.now() - 10 * 24 * 3600 * 1000 }))
  const got = d.sample({ n: 10 }).map((s) => s.pubkey)
  assert.deepEqual(got, ['a'])
})

test('evictStale removes old seeds', () => {
  const d = new SeedDirectory()
  d.upsert(seed('a', { lastSeen: 0 }))
  d.upsert(seed('b'))
  d.evictStale()
  assert.equal(d.size, 1)
})

test('cap evicts non-consented first', () => {
  const d = new SeedDirectory(2)
  d.upsert(seed('a'))
  d.upsert(seed('b'))
  d.upsert(seed('c', { consented: false }))
  assert.equal(d.size, 2)
  // the non-consented 'c' should have been dropped, a & b remain
  const remaining = [...Array(3)].map((_, i) => d.sample({ n: 1 })[0]?.pubkey)
  assert.ok(!remaining.includes('c'))
})

test('weight decreases with contribution (deficit balancing)', () => {
  const d = new SeedDirectory()
  assert.ok(d.weight(seed('a', { served: 0 })) > d.weight(seed('b', { served: 100 })))
})

test('load is spread: less-served seed is sampled more', () => {
  const d = new SeedDirectory()
  d.upsert(seed('heavy', { served: 50 }))
  d.upsert(seed('light', { served: 0 }))
  const rng = mulberry32(42)
  let light = 0
  const N = 4000
  for (let i = 0; i < N; i++) if (d.sample({ n: 1, rng })[0]?.pubkey === 'light') light++
  assert.ok(light > N * 0.7, `expected light picked >70%, got ${(light / N) * 100}%`)
})