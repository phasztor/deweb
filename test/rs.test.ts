import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildMatrix,
  splitData,
  encode,
  decode,
  verify,
  encodeFile,
  decodeFile,
  validateParams,
  randomShardId,
  encodeShards,
  decodeShards,
  placeShards,
  buildManifest,
  missingForDecode,
  lossMargin,
} from '../src/rs.js'

test('validateParams accepts valid and rejects invalid', () => {
  assert.doesNotThrow(() => validateParams(3, 5))
  assert.throws(() => validateParams(0, 5), /k must be/)
  assert.throws(() => validateParams(5, 5), /n must be > k/)
  assert.throws(() => validateParams(3, 256), /≤ 255/)
  assert.throws(() => validateParams(1.5, 5), /integers/)
})

test('buildMatrix is systematic (top k×k identity)', () => {
  const m = buildMatrix(3, 5)
  assert.equal(m.length, 5)
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      assert.equal(m[i][j], i === j ? 1 : 0)
    }
  }
})

test('splitData pads the last shard', () => {
  const data = new Uint8Array([1, 2, 3, 4, 5])
  const shards = splitData(data, 3)
  assert.equal(shards.length, 3)
  assert.equal(shards[0].length, 2)
  assert.deepEqual([...shards[0]], [1, 2])
  assert.deepEqual([...shards[2]], [5, 0])
})

test('encode produces n shards, data verbatim', () => {
  const data = new Uint8Array([10, 20, 30, 40])
  const shards = splitData(data, 2)
  const enc = encode(shards, 4)
  assert.equal(enc.length, 4)
  assert.deepEqual([...enc[0]], [10, 20])
  assert.deepEqual([...enc[1]], [30, 40])
})

test('decode from exactly k shards reconstructs the data', () => {
  const data = new Uint8Array(100)
  for (let i = 0; i < 100; i++) data[i] = i % 256
  const { shards, origLen } = encodeFile(data, 4, 7)
  // take any 4 of the 7
  const chosen = [0, 2, 4, 6].map((i) => ({ index: i, data: shards[i] }))
  const out = decodeFile(chosen, 4, 7, origLen)
  assert.deepEqual(out, data)
})

test('decode from all n shards reconstructs the data', () => {
  const data = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9])
  const { shards, origLen } = encodeFile(data, 3, 6)
  const chosen = shards.map((s, i) => ({ index: i, data: s }))
  const out = decodeFile(chosen, 3, 6, origLen)
  assert.deepEqual(out, data)
})

test('decode from parity-only shards reconstructs the data', () => {
  const data = new Uint8Array(50)
  for (let i = 0; i < 50; i++) data[i] = 255 - i
  const { shards, origLen } = encodeFile(data, 3, 6)
  // pick 3 parity shards (indices 3,4,5)
  const chosen = [3, 4, 5].map((i) => ({ index: i, data: shards[i] }))
  const out = decodeFile(chosen, 3, 6, origLen)
  assert.deepEqual(out, data)
})

test('decode throws with fewer than k shards', () => {
  const data = new Uint8Array(20)
  const { shards, origLen } = encodeFile(data, 4, 7)
  const chosen = [0, 1, 2].map((i) => ({ index: i, data: shards[i] }))
  assert.throws(() => decodeFile(chosen, 4, 7, origLen), /need 4 shards/)
})

test('verify returns true for intact shards', () => {
  const data = new Uint8Array(30)
  for (let i = 0; i < 30; i++) data[i] = i
  const { shards } = encodeFile(data, 3, 5)
  const chosen = [0, 1, 3].map((i) => ({ index: i, data: shards[i] }))
  assert.equal(verify(chosen, 3, 5, data), true)
})

test('verify returns false for a tampered shard', () => {
  const data = new Uint8Array(30).fill(9)
  const { shards } = encodeFile(data, 3, 5)
  const chosen = [0, 1, 3].map((i) => ({ index: i, data: shards[i] }))
  chosen[2].data[0] ^= 0xff // corrupt
  assert.equal(verify(chosen, 3, 5, data), false)
})

test('encodeFile + decodeFile round-trips various k,n', () => {
  for (const [k, n] of [[1, 2], [2, 4], [5, 10], [10, 20]] as const) {
    const data = new Uint8Array(k * 7)
    for (let i = 0; i < data.length; i++) data[i] = (i * 31) & 0xff
    const { shards, origLen } = encodeFile(data, k, n)
    // pick the first k
    const chosen = shards.slice(0, k).map((s, i) => ({ index: i, data: s }))
    const out = decodeFile(chosen, k, n, origLen)
    assert.deepEqual(out, data, `k=${k} n=${n}`)
  }
})

test('randomShardId is unique-ish hex', () => {
  const a = randomShardId()
  assert.equal(a.length, 16)
  assert.notEqual(a, randomShardId())
})

test('verify accepts a hex digest', async () => {
  const { createHash } = await import('node:crypto')
  const data = new Uint8Array([5, 10, 15, 20])
  const { shards } = encodeFile(data, 2, 4)
  const chosen = [0, 2].map((i) => ({ index: i, data: shards[i] }))
  const digest = createHash('sha256').update(data).digest('hex')
  assert.equal(verify(chosen, 2, 4, digest), true)
  assert.equal(verify(chosen, 2, 4, 'deadbeef'), false)
})

test('decode reconstructs when shards arrive out of order', () => {
  const data = new Uint8Array(40)
  for (let i = 0; i < 40; i++) data[i] = i
  const { shards, origLen } = encodeFile(data, 4, 8)
  const chosen = [5, 1, 6, 2].map((i) => ({ index: i, data: shards[i] }))
  const out = decodeFile(chosen, 4, 8, origLen)
  assert.deepEqual(out, data)
})

test('encodeShards + decodeShards round-trips', () => {
  const data = new Uint8Array(60)
  for (let i = 0; i < 60; i++) data[i] = (i * 7) & 0xff
  const refs = encodeShards(data, 4, 7)
  assert.equal(refs.length, 7)
  const chosen = [0, 2, 5, 6].map((i) => refs[i])
  const out = decodeShards(chosen, 4, 7, data.length)
  assert.deepEqual(out, data)
})

test('placeShards spreads across domains round-robin', () => {
  const p = placeShards(6, { domainList: ['a', 'b', 'c'] })
  assert.equal(p.get(0), 'a')
  assert.equal(p.get(3), 'a')
  assert.equal(p.get(5), 'c')
})

test('buildManifest records placement', () => {
  const data = new Uint8Array(20)
  const refs = encodeShards(data, 2, 4)
  const m = buildManifest(refs, 2, 4, data.length, { domainList: ['x', 'y'] })
  assert.equal(m.k, 2)
  assert.equal(m.n, 4)
  assert.equal(m.placement.length, 4)
  assert.equal(m.placement[0].domain, 'x')
})

test('missingForDecode returns the shards still needed', () => {
  assert.deepEqual(missingForDecode([0, 1, 2, 3], 3, 5), [])
  assert.deepEqual(missingForDecode([0, 1], 3, 5), [2])
  assert.deepEqual(missingForDecode([], 2, 4), [0, 1])
})

test('lossMargin computes recoverable losses', () => {
  assert.equal(lossMargin(5, 3), 2)
  assert.equal(lossMargin(3, 3), 0)
  assert.equal(lossMargin(2, 3), -1)
})