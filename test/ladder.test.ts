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