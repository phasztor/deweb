import { test } from 'node:test'
import assert from 'node:assert/strict'
import { RelayEndpoint, MemoryRelay, HttpRelay, memoryPair, type RelayWire } from '../src/relay.js'

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms))

test('memoryPair delivers a message a→b', async () => {
  const [a, b] = memoryPair<string>('a', 'b')
  const got: string[] = []
  b.on((d) => got.push(d))
  b.start()
  a.send('b', 'hello')
  await tick(50)
  assert.deepEqual(got, ['hello'])
  a.stop()
  b.stop()
})

test('bidirectional delivery', async () => {
  const [a, b] = memoryPair<number>('a', 'b')
  const gotA: number[] = []
  const gotB: number[] = []
  a.on((d) => gotA.push(d))
  b.on((d) => gotB.push(d))
  a.start()
  b.start()
  a.send('b', 1)
  b.send('a', 2)
  await tick(60)
  assert.deepEqual(gotA, [2])
  assert.deepEqual(gotB, [1])
  a.stop()
  b.stop()
})

test('messages are not re-delivered (dedupe by id)', async () => {
  const [a, b] = memoryPair<string>('a', 'b')
  const got: string[] = []
  b.on((d) => got.push(d))
  b.start()
  a.send('b', 'x')
  await tick(80)
  assert.deepEqual(got, ['x']) // still just once despite multiple polls
  a.stop()
  b.stop()
})

test('multiple messages arrive in order', async () => {
  const [a, b] = memoryPair<number>('a', 'b')
  const got: number[] = []
  b.on((d) => got.push(d))
  b.start()
  a.send('b', 1)
  a.send('b', 2)
  a.send('b', 3)
  await tick(80)
  assert.deepEqual(got, [1, 2, 3])
  a.stop()
  b.stop()
})

test('handler per-sender filter', async () => {
  const relay = new MemoryRelay()
  const a = new RelayEndpoint<string>({ id: 'a', transport: relay })
  const b = new RelayEndpoint<string>({ id: 'b', transport: relay })
  const c = new RelayEndpoint<string>({ id: 'c', transport: relay })
  const fromA: string[] = []
  b.on((d) => fromA.push(d), 'a')
  b.start()
  a.send('b', 'via-a')
  c.send('b', 'via-c')
  await tick(60)
  assert.deepEqual(fromA, ['via-a'])
  a.stop(); b.stop(); c.stop()
})

test('ordered mode drops out-of-order frames', async () => {
  const relay = new MemoryRelay()
  const a = new RelayEndpoint<number>({ id: 'a', transport: relay, ordered: false })
  const b = new RelayEndpoint<number>({ id: 'b', transport: relay, ordered: true })
  const got: number[] = []
  b.on((d) => got.push(d))
  b.start()
  // inject frames directly, out of order (seq 1 before seq 0)
  await relay.send({ id: 'x1', from: 'a', to: 'b', seq: 1, data: 11 } as RelayWire)
  await relay.send({ id: 'x0', from: 'a', to: 'b', seq: 0, data: 10 } as RelayWire)
  await tick(60)
  // seq 1 dropped (gap), seq 0 delivered
  assert.deepEqual(got, [10])
  a.stop(); b.stop()
})

test('stop halts delivery', async () => {
  const [a, b] = memoryPair<string>('a', 'b')
  const got: string[] = []
  b.on((d) => got.push(d))
  b.start()
  b.stop()
  a.send('b', 'x')
  await tick(50)
  assert.deepEqual(got, [])
  a.stop()
})

test('onError fires on transport failure', async () => {
  const failing: any = {
    send: () => Promise.reject(new Error('net')),
    poll: () => Promise.reject(new Error('net')),
  }
  const a = new RelayEndpoint<string>({ id: 'a', transport: failing, pollMs: 10 })
  let err = ''
  a.onError = (e) => (err = e)
  a.start()
  await tick(40)
  assert.ok(err.includes('net'))
  a.stop()
})

test('HttpRelay posts to /signal and polls', async () => {
  const calls: any[] = []
  const origFetch = globalThis.fetch
  globalThis.fetch = (async (url: string, init?: any) => {
    calls.push({ url, method: init?.method ?? 'GET' })
    if (url.includes('/signal?')) return { json: async () => ({ since: 1, msgs: [{ from: 'h', data: { hi: 1 } }] }) } as any
    return { ok: true } as any
  }) as any
  const r = new HttpRelay('http://192.168.0.153:8098')
  await r.send({ id: '1', from: 'p', to: 'host', seq: 0, data: { a: 1 } })
  const p = await r.poll('p', 0)
  globalThis.fetch = origFetch
  assert.equal(calls[0].method, 'POST')
  assert.equal(p.msgs.length, 1)
})

test('send returns a unique frame id', () => {
  const [a] = memoryPair<string>('a', 'b')
  const id1 = a.send('b', 1)
  const id2 = a.send('b', 2)
  assert.notEqual(id1, id2)
  a.stop()
})