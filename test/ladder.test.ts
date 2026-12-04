import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createInvite } from '../src/invite.js'
import { connectLadder } from '../src/ladder.js'

const app = 'chaps.test'

test('rung 8 (QR) is an immediate hit when earlier rungs are unavailable', async () => {
  const { payload } = createInvite({ app, room: 'r8' })
  const seen: Array<[number, string]> = []
  const r = await connectLadder(payload, {
    budgetMs: 2000,
    timeouts: { 1: 1, 7: 1 }, // real rungs miss instantly
    stub: true,
    onRung: (rung, o) => seen.push([rung, o]),
  })
  assert.equal(r?.rung, 8)
  assert.equal(r?.transport, 'qr')
  assert.ok(seen.some(([rung]) => rung === 8))
})

test('all rungs unavailable within budget ⇒ null (relay-only)', async () => {
  const { payload } = createInvite({ app, room: 'rnone' })
  const r = await connectLadder(payload, {
    budgetMs: 50,
    timeouts: { 1: 1, 7: 1, 8: 0 }, // 8 disabled to force null
    stub: true,
  })
  // rung 8 is the floor; with it disabled and 1/7 missing, result is null
  assert.equal(r, null)
})

test('rung_reported fires per attempt (R24 metric)', async () => {
  const { payload } = createInvite({ app, room: 'rmetric' })
  const calls: number[] = []
  await connectLadder(payload, {
    budgetMs: 2000,
    timeouts: { 1: 1, 7: 1 },
    stub: true,
    onRung: (rung) => calls.push(rung),
  })
  assert.ok(calls.length >= 3) // 1, 7, then 8 (or 2..)
  assert.ok(calls.includes(8))
})

test('useTransports consults the registry for rung 2', async () => {
  const { register, clearRegistry, resetSeed, seedDefaults } = await import('../src/transports.js')
  clearRegistry()
  resetSeed()
  seedDefaults() // seed the 8 stubs first
  register('ipv6ll', async () => ({ rung: 2, transport: 'ipv6ll', handle: 1 }), { rung: 2, priority: 1, needsNetwork: false }) // override rung 2
  const { payload } = createInvite({ app, room: 'rtrans' })
  const r = await connectLadder(payload, {
    budgetMs: 2000,
    timeouts: { 1: 1, 7: 1, 2: 100 },
    stub: true,
    useTransports: true,
  })
  assert.equal(r?.rung, 2)
  assert.equal(r?.transport, 'ipv6ll')
  clearRegistry()
  resetSeed()
})

test('netOrder reorders rungs (captive portal → QR first)', async () => {
  const { payload } = createInvite({ app, room: 'rnet' })
  const tried: number[] = []
  const r = await connectLadder(payload, {
    budgetMs: 2000,
    timeouts: { 1: 1, 7: 1 },
    stub: true,
    netOrder: { recommendedRungs: [8], skipRungs: [1, 2, 3, 4, 5, 6, 7] },
    onRung: (rung) => tried.push(rung),
  })
  assert.equal(r?.rung, 8)
  // only rung 8 should be attempted (all others skipped)
  assert.deepEqual(tried, [8])
})

test('netOrder still falls through to remaining rungs if the recommended miss', async () => {
  const { payload } = createInvite({ app, room: 'rnet2' })
  const tried: number[] = []
  const r = await connectLadder(payload, {
    budgetMs: 2000,
    timeouts: { 1: 1, 7: 1, 8: 0 }, // disable the QR floor so it must fall through
    stub: true,
    netOrder: { recommendedRungs: [2], skipRungs: [] },
    onRung: (rung) => tried.push(rung),
  })
  // rung 2 misses (stub), then the rest run; 8 disabled → null
  assert.equal(r, null)
  assert.equal(tried[0], 2) // recommended rung tried first
})