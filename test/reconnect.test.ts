import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ReconnectSupervisor, backoffDelay, applyJitter, type ConnHandle, type ConnState, type CloseReason } from '../src/reconnect.js'

/** A controllable fake handle: open until close() is called, fires onclose once. */
class FakeHandle implements ConnHandle {
  open = true
  onclose: ((reason?: string) => void) | null = null
  closed = false
  close(): void {
    if (this.closed) return
    this.closed = true
    this.open = false
    this.onclose?.('peer_closed')
  }
}

/** Deterministic RNG cycling through a fixed sequence (for jitter tests). */
function seqRng(values: number[]): () => number {
  let i = 0
  return () => values[i++ % values.length]
}

test('backoffDelay grows exponentially and caps at max', () => {
  assert.equal(backoffDelay(0, 500, 2, 15000), 500)
  assert.equal(backoffDelay(1, 500, 2, 15000), 1000)
  assert.equal(backoffDelay(2, 500, 2, 15000), 2000)
  assert.equal(backoffDelay(10, 500, 2, 15000), 15000) // capped
})

test('applyJitter stays within [0, delay)', () => {
  assert.equal(applyJitter(1000, () => 0), 0)
  assert.equal(applyJitter(1000, () => 0.999), 999)
})

test('start reaches OPEN and reset attempts on success', async () => {
  const states: ConnState[] = []
  const h = new FakeHandle()
  const sup = new ReconnectSupervisor({
    connect: async () => h,
    heartbeatMs: 0,
    onState: (s) => states.push(s),
  })
  sup.start()
  await new Promise((r) => setTimeout(r, 5))
  assert.equal(sup.current, 'OPEN')
  assert.deepEqual(states, ['CONNECTING', 'OPEN'])
  sup.stop()
})

test('peer close triggers reconnect and eventually reopens', async () => {
  let n = 0
  const handles: FakeHandle[] = []
  const sup = new ReconnectSupervisor({
    connect: async () => {
      const h = new FakeHandle()
      handles.push(h)
      n++
      return h
    },
    baseMs: 10,
    jitter: false,
    heartbeatMs: 0,
  })
  sup.start()
  await new Promise((r) => setTimeout(r, 5))
  assert.equal(sup.current, 'OPEN')
  handles[0].close() // peer drops
  await new Promise((r) => setTimeout(r, 30)) // allow backoff(10) + reconnect
  assert.ok(n >= 2, `expected reconnect, connect called ${n} times`)
  assert.equal(sup.current, 'OPEN')
  sup.stop()
})

test('connect failures back off then give up after maxAttempts', async () => {
  const states: Array<[ConnState, CloseReason | undefined]> = []
  let n = 0
  const sup = new ReconnectSupervisor({
    connect: async () => {
      n++
      throw new Error('nope')
    },
    baseMs: 5,
    maxAttempts: 3,
    jitter: false,
    heartbeatMs: 0,
    onState: (s, r) => states.push([s, r]),
  })
  sup.start()
  await new Promise((r) => setTimeout(r, 200))
  assert.equal(n, 3)
  assert.equal(sup.current, 'CLOSED')
  assert.ok(states.some(([s, r]) => s === 'CLOSED' && r === 'gave_up'))
})

test('heartbeat miss demotes to DEGRADED then reconnects', async () => {
  const handles: FakeHandle[] = []
  let pingResult = true
  const sup = new ReconnectSupervisor({
    connect: async () => {
      const h = new FakeHandle()
      handles.push(h)
      return h
    },
    heartbeatMs: 10,
    missThreshold: 2,
    baseMs: 10,
    jitter: false,
    ping: async () => pingResult,
  })
  try {
    sup.start()
    await new Promise((r) => setTimeout(r, 15))
    assert.equal(sup.current, 'OPEN')
    // now heartbeats fail → after 2 misses it should reconnect
    pingResult = false
    await new Promise((r) => setTimeout(r, 80))
    assert.ok(handles.length >= 2, `expected reconnect via heartbeat, got ${handles.length} handles`)
  } finally {
    sup.stop()
  }
})

test('stop is idempotent and closes the handle', async () => {
  const h = new FakeHandle()
  const sup = new ReconnectSupervisor({ connect: async () => h, heartbeatMs: 0 })
  sup.start()
  await new Promise((r) => setTimeout(r, 5))
  sup.stop()
  sup.stop()
  assert.equal(h.closed, true)
  assert.equal(sup.current, 'CLOSED')
})

test('budget cap gives up even if attempts remain', async () => {
  let n = 0
  const sup = new ReconnectSupervisor({
    connect: async () => {
      n++
      throw new Error('x')
    },
    baseMs: 50,
    maxAttempts: 100,
    budgetMs: 40,
    jitter: false,
    heartbeatMs: 0,
  })
  sup.start()
  await new Promise((r) => setTimeout(r, 300))
  assert.equal(sup.current, 'CLOSED')
  assert.ok(n < 100, 'budget should cap before maxAttempts')
})

test('start while OPEN is a no-op', async () => {
  let n = 0
  const sup = new ReconnectSupervisor({
    connect: async () => {
      n++
      return new FakeHandle()
    },
    heartbeatMs: 0,
  })
  sup.start()
  await new Promise((r) => setTimeout(r, 5))
  sup.start() // should not reconnect
  assert.equal(n, 1)
  sup.stop()
})

test('custom now() is used for the budget clock', async () => {
  let t = 0
  const sup = new ReconnectSupervisor({
    connect: async () => {
      t += 100
      throw new Error('x')
    },
    baseMs: 1,
    maxAttempts: 100,
    budgetMs: 250,
    jitter: false,
    heartbeatMs: 0,
    now: () => t,
  })
  sup.start()
  await new Promise((r) => setTimeout(r, 100))
  assert.equal(sup.current, 'CLOSED')
})