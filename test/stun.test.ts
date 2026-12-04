import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  encodeBindingRequest,
  encodeMessage,
  decodeMessage,
  newTransactionId,
  encodeAddress,
  gatherServerReflexive,
  gatherWithRetry,
  StunClient,
  StunResponder,
  FakeStunTransport,
  toSrflxCandidates,
  classifyError,
  errorCodeValue,
  ERROR_REASONS,
  formatAddress,
  sameAddress,
  crc32,
  fingerprintValue,
  messageIntegrity,
  BINDING_REQUEST,
  BINDING_SUCCESS,
  BINDING_ERROR,
  ATTR_XOR_MAPPED,
  ATTR_MAPPED,
  ATTR_ERROR_CODE,
  ATTR_SOFTWARE,
  MAGIC_COOKIE,
  type StunAddress,
} from '../src/stun.js'

const v4: StunAddress = { family: 'IPv4', address: '203.0.113.9', port: 54321 }

function successResponse(tid: string, addr: StunAddress): Uint8Array {
  const xor = (encodeAddress as any)(addr, true) as Uint8Array
  return encodeMessage(BINDING_SUCCESS, tid, [{ type: ATTR_XOR_MAPPED, value: xor }])
}

// ── codec ───────────────────────────────────────────────────────────────────────────────

test('newTransactionId is 12 bytes hex', () => {
  const t = newTransactionId()
  assert.equal(t.length, 24)
  assert.notEqual(t, newTransactionId())
})

test('encodeBindingRequest has correct header', () => {
  const tid = newTransactionId()
  const m = encodeBindingRequest(tid)
  assert.equal(m.length, 20)
  const dv = new DataView(m.buffer)
  assert.equal(dv.getUint16(0), BINDING_REQUEST)
  assert.equal(dv.getUint16(2), 0)
  assert.equal(dv.getUint32(4), MAGIC_COOKIE)
})

test('decodeMessage parses XOR-MAPPED-ADDRESS', () => {
  const tid = newTransactionId()
  const m = decodeMessage(successResponse(tid, v4))
  assert.equal(m.type, BINDING_SUCCESS)
  assert.equal(m.transactionId, tid)
  assert.deepEqual(m.xorMapped, v4)
})

test('decodeMessage parses MAPPED-ADDRESS (non-xor)', () => {
  const tid = newTransactionId()
  const mapped = (encodeAddress as any)(v4, false)
  const m = decodeMessage(encodeMessage(BINDING_SUCCESS, tid, [{ type: ATTR_MAPPED, value: mapped }]))
  assert.deepEqual(m.mapped, v4)
})

test('decodeMessage parses ERROR-CODE + SOFTWARE', () => {
  const tid = newTransactionId()
  const m = decodeMessage(encodeMessage(BINDING_ERROR, tid, [
    { type: ATTR_ERROR_CODE, value: errorCodeValue(401) },
    { type: ATTR_SOFTWARE, value: new TextEncoder().encode('srv') },
  ]))
  assert.equal(m.errorCode!.code, 401)
  assert.equal(m.errorCode!.reason, 'Unauthorized')
  assert.equal(m.software, 'srv')
})

test('decodeMessage rejects bad magic cookie', () => {
  const bad = new Uint8Array(20)
  new DataView(bad.buffer).setUint32(4, 0xdeadbeef)
  assert.throws(() => decodeMessage(bad), /magic cookie/)
})

test('decodeMessage rejects short message', () => {
  assert.throws(() => decodeMessage(new Uint8Array(10)), /short/)
})

test('ipv6 XOR-MAPPED round-trips', () => {
  const v6: StunAddress = { family: 'IPv6', address: '2001:db8::1', port: 4000 }
  const tid = newTransactionId()
  const m = decodeMessage(successResponse(tid, v6))
  assert.equal(m.xorMapped!.family, 'IPv6')
  assert.equal(m.xorMapped!.port, 4000)
})

// ── client ──────────────────────────────────────────────────────────────────────────────

test('StunClient.request resolves on success', async () => {
  const t = new FakeStunTransport()
  const c = new StunClient({ transport: t, rtoMs: 10, timeoutMs: 1000 })
  const p = c.request('stun.example.com', 3478)
  // the request was sent; emit a success for its transaction id
  const sent = t.sent[0]
  const reqTid = [...sent.data.subarray(8, 20)].map((b) => b.toString(16).padStart(2, '0')).join('')
  t.emit('stun.example.com', successResponse(reqTid, v4))
  const addr = await p
  assert.deepEqual(addr, v4)
})

test('StunClient.request rejects on error response', async () => {
  const t = new FakeStunTransport()
  const c = new StunClient({ transport: t, rtoMs: 10, timeoutMs: 1000 })
  const p = c.request('s', 1)
  const reqTid = [...t.sent[0].data.subarray(8, 20)].map((b) => b.toString(16).padStart(2, '0')).join('')
  t.emit('s', encodeMessage(BINDING_ERROR, reqTid, [{ type: ATTR_ERROR_CODE, value: errorCodeValue(500) }]))
  await assert.rejects(() => p, /error 500/)
})

test('StunClient.request times out', async () => {
  const t = new FakeStunTransport()
  const c = new StunClient({ transport: t, rtoMs: 5, timeoutMs: 30 })
  await assert.rejects(() => c.request('s', 1), /timeout/)
})

test('StunClient retransmits with backoff', async () => {
  const t = new FakeStunTransport()
  const c = new StunClient({ transport: t, rtoMs: 5, timeoutMs: 60 })
  const p = c.request('s', 1).catch(() => {})
  await new Promise((r) => setTimeout(r, 40))
  assert.ok(t.sent.length >= 2) // retransmitted
  await p
})

// ── gather ──────────────────────────────────────────────────────────────────────────────

test('gatherServerReflexive returns distinct addresses', async () => {
  const t = new FakeStunTransport()
  const g = gatherServerReflexive({ servers: [{ host: 's1', port: 1 }, { host: 's2', port: 2 }], transport: t, timeoutMs: 200 })
  // emit a success for each request as it appears
  const iv = setInterval(() => {
    while (t.sent.length) {
      const s = t.sent.shift()!
      const tid = [...s.data.subarray(8, 20)].map((b) => b.toString(16).padStart(2, '0')).join('')
      t.emit(s.host, successResponse(tid, v4))
    }
  }, 5)
  const res = await g
  clearInterval(iv)
  assert.equal(res.length, 1) // same addr from both → deduped
  assert.equal(res[0].address.address, '203.0.113.9')
})

test('gatherWithRetry retries a flaky server', async () => {
  const t = new FakeStunTransport()
  let n = 0
  const iv = setInterval(() => {
    while (t.sent.length) {
      const s = t.sent.shift()!
      n++
      if (n >= 2) {
        const tid = [...s.data.subarray(8, 20)].map((b) => b.toString(16).padStart(2, '0')).join('')
        t.emit(s.host, successResponse(tid, v4))
      }
    }
  }, 5)
  const res = await gatherWithRetry({ servers: [{ host: 's', port: 1 }], transport: t, timeoutMs: 200, attempts: 3 })
  clearInterval(iv)
  assert.equal(res.length, 1)
})

// ── responder ─────────────────────────────────────────────────────────────────────────────

test('StunResponder answers a Binding Request with XOR-MAPPED', () => {
  const t = new FakeStunTransport()
  new StunResponder(t, (host) => ({ family: 'IPv4', address: '198.51.100.7', port: 9999 }))
  // simulate an inbound request
  t.emit('1.2.3.4', encodeBindingRequest())
  assert.equal(t.sent.length, 1)
  const m = decodeMessage(t.sent[0].data)
  assert.equal(m.type, BINDING_SUCCESS)
  assert.equal(m.xorMapped!.address, '198.51.100.7')
})

// ── candidates + helpers ──────────────────────────────────────────────────────────────────

test('toSrflxCandidates maps to srflx candidates', () => {
  const c = toSrflxCandidates([{ address: v4, server: 's:1' }])
  assert.equal(c[0].type, 'srflx')
  assert.equal(c[0].address, '203.0.113.9')
  assert.ok(c[0].priority >= 80_000_000)
})

test('classifyError buckets codes', () => {
  assert.equal(classifyError(401), 'auth')
  assert.equal(classifyError(438), 'auth')
  assert.equal(classifyError(500), 'retryable')
  assert.equal(classifyError(400), 'fatal')
})

test('errorCodeValue encodes class + number + reason', () => {
  const v = errorCodeValue(404)
  assert.equal(v[2], 4)
  assert.equal(v[3], 4)
})

test('ERROR_REASONS has common codes', () => {
  assert.equal(ERROR_REASONS[401], 'Unauthorized')
  assert.equal(ERROR_REASONS[500], 'Server Error')
})

test('formatAddress + sameAddress', () => {
  assert.equal(formatAddress(v4), '203.0.113.9:54321')
  assert.equal(sameAddress(v4, { ...v4 }), true)
  assert.equal(sameAddress(v4, { ...v4, port: 1 }), false)
})

test('crc32 of empty is 0', () => {
  assert.equal(crc32(new Uint8Array(0)), 0)
})

test('fingerprintValue is 4 bytes', () => {
  const f = fingerprintValue(new Uint8Array([1, 2, 3]))
  assert.equal(f.length, 4)
})

test('messageIntegrity is 20 bytes (SHA-1)', () => {
  const m = messageIntegrity(new Uint8Array([0, 1, 2]), 'key')
  assert.equal(m.length, 20)
})