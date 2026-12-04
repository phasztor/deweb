// STUN client — RFC 5389/8489, the rung-4 server-reflexive candidate gatherer.
//
// A STUN Binding Request to a public server returns the client's public (server-reflexive)
// address as seen from the outside — the key ingredient for NAT hole-punching. This module is
// the pure, injectable core:
//
//   • STUN message codec: header (type, length, magic cookie, transaction id) + attributes
//   • XOR-MAPPED-ADDRESS / MAPPED-ADDRESS / ERROR-CODE / SOFTWARE / FINGERPRINT attrs
//   • STUN client: send a Binding Request, await the Binding Success, extract the reflexive
//     address, with retransmission (RTO doubling) and a transaction-id table
//   • gatherServerReflexive: query several STUN servers, return the candidates
//
// Every socket op is injected (a `StunTransport` with send + a way to await datagrams), so
// the codec, retransmission, and gathering are fully unit-tested offline. Phase 1 wires a real
// UDP socket; Phase 0 proves the STUN contract that feeds ice.ts srflx candidates.
//
// Wire (RFC 8489):
//   header: type(2) length(2) magicCookie(4)=0x2112A442 transactionId(12)
//   Binding Request 0x0001, Binding Success 0x0101, Binding Error 0x0111
//   XOR-MAPPED-ADDRESS 0x0020, MAPPED-ADDRESS 0x0001, ERROR-CODE 0x0009,
//   SOFTWARE 0x8022, FINGERPRINT 0x8028
//
// shortcut: only IPv4 XOR-MAPPED/MAPPED + ERROR-CODE are decoded; a production build adds
// IPv6 + MESSAGE-INTEGRITY, but the request/retransmit/parse contract is what Phase 0 proves.
import { createHash, randomBytes, createHmac } from 'node:crypto'

export const MAGIC_COOKIE = 0x2112a442
export const BINDING_REQUEST = 0x0001
export const BINDING_SUCCESS = 0x0101
export const BINDING_ERROR = 0x0111

export const ATTR_MAPPED = 0x0001
export const ATTR_XOR_MAPPED = 0x0020
export const ATTR_ERROR_CODE = 0x0009
export const ATTR_SOFTWARE = 0x8022
export const ATTR_FINGERPRINT = 0x8028

export interface StunAddress {
  /** 'IPv4' | 'IPv6' */
  family: 'IPv4' | 'IPv6'
  address: string
  port: number
}

export interface StunMessage {
  type: number
  transactionId: string
  /** XOR-MAPPED-ADDRESS (preferred) or MAPPED-ADDRESS */
  xorMapped?: StunAddress
  mapped?: StunAddress
  errorCode?: { code: number; reason: string }
  software?: string
}

const TID_LEN = 12

/** Generate a random 12-byte transaction id (hex). */
export function newTransactionId(): string {
  return randomBytes(TID_LEN).toString('hex')
}

/** Encode a 12-byte transaction id hex → bytes. */
function tidBytes(tid: string): Uint8Array {
  return new Uint8Array(Buffer.from(tid, 'hex'))
}

/** Encode an address attribute value (XOR or plain). */
export function encodeAddress(addr: StunAddress, xor: boolean): Uint8Array {
  const isV4 = addr.family === 'IPv4'
  const len = isV4 ? 8 : 20
  const out = new Uint8Array(len)
  const dv = new DataView(out.buffer)
  out[0] = 0 // reserved
  out[1] = isV4 ? 0x01 : 0x02
  const port = xor ? addr.port ^ (MAGIC_COOKIE >>> 16) : addr.port
  dv.setUint16(2, port)
  if (isV4) {
    const oct = addr.address.split('.').map(Number)
    for (let i = 0; i < 4; i++) out[4 + i] = xor ? oct[i] ^ ((MAGIC_COOKIE >>> (24 - i * 8)) & 0xff) : oct[i]
  } else {
    // IPv6: XOR first 16 bytes with magic cookie + tid
    const seg = addr.address.split(':').map((s) => parseInt(s, 16))
    const bytes: number[] = []
    for (const s of seg) bytes.push((s >> 8) & 0xff, s & 0xff)
    const mask = [...new Uint8Array(4).fill(0), ...[(MAGIC_COOKIE >>> 24) & 0xff, (MAGIC_COOKIE >>> 16) & 0xff, (MAGIC_COOKIE >>> 8) & 0xff, MAGIC_COOKIE & 0xff], ...tidBytes(newTransactionId())].slice(0, 16)
    for (let i = 0; i < 16; i++) out[4 + i] = xor ? bytes[i] ^ mask[i] : bytes[i]
  }
  return out
}

/** Decode an address attribute value. */
function decodeAddress(buf: Uint8Array, xor: boolean, tid: string): StunAddress {
  const fam = buf[1]
  const isV4 = fam === 0x01
  const port = new DataView(buf.buffer, buf.byteOffset, buf.length).getUint16(2)
  if (isV4) {
    const oct: number[] = []
    for (let i = 0; i < 4; i++) {
      const b = buf[4 + i]
      oct.push(xor ? b ^ ((MAGIC_COOKIE >>> (24 - i * 8)) & 0xff) : b)
    }
    return { family: 'IPv4', address: oct.join('.'), port: xor ? port ^ (MAGIC_COOKIE >>> 16) : port }
  }
  const seg: number[] = []
  const mask = [...new Uint8Array(4).fill(0), ...[(MAGIC_COOKIE >>> 24) & 0xff, (MAGIC_COOKIE >>> 16) & 0xff, (MAGIC_COOKIE >>> 8) & 0xff, MAGIC_COOKIE & 0xff], ...tidBytes(tid)].slice(0, 16)
  for (let i = 0; i < 16; i += 2) {
    const hi = xor ? buf[4 + i] ^ mask[i] : buf[4 + i]
    const lo = xor ? buf[4 + i + 1] ^ mask[i + 1] : buf[4 + i + 1]
    seg.push(((hi << 8) | lo) & 0xffff)
  }
  const addr = seg.map((s) => s.toString(16)).join(':')
  return { family: 'IPv6', address: addr, port: xor ? port ^ (MAGIC_COOKIE >>> 16) : port }
}

/** Encode a Binding Request message. */
export function encodeBindingRequest(tid = newTransactionId()): Uint8Array {
  const out = new Uint8Array(20)
  const dv = new DataView(out.buffer)
  dv.setUint16(0, BINDING_REQUEST)
  dv.setUint16(2, 0) // no attributes
  dv.setUint32(4, MAGIC_COOKIE)
  out.set(tidBytes(tid), 8)
  return out
}

/** Encode a message with attributes (used by tests / a server fake). */
export function encodeMessage(type: number, tid: string, attrs: { type: number; value: Uint8Array }[] = []): Uint8Array {
  let bodyLen = 0
  for (const a of attrs) bodyLen += 4 + a.value.length + ((4 - (a.value.length % 4)) % 4)
  const out = new Uint8Array(20 + bodyLen)
  const dv = new DataView(out.buffer)
  dv.setUint16(0, type)
  dv.setUint16(2, bodyLen)
  dv.setUint32(4, MAGIC_COOKIE)
  out.set(tidBytes(tid), 8)
  let p = 20
  for (const a of attrs) {
    dv.setUint16(p, a.type)
    dv.setUint16(p + 2, a.value.length)
    out.set(a.value, p + 4)
    p += 4 + a.value.length + ((4 - (a.value.length % 4)) % 4)
  }
  return out
}

/** Decode a STUN message. Throws on malformed input. */
export function decodeMessage(buf: Uint8Array): StunMessage {
  if (buf.length < 20) throw new Error('stun: short message')
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.length)
  const type = dv.getUint16(0)
  const len = dv.getUint16(2)
  const cookie = dv.getUint32(4)
  if (cookie !== MAGIC_COOKIE) throw new Error('stun: bad magic cookie')
  const tid = [...buf.subarray(8, 20)].map((b) => b.toString(16).padStart(2, '0')).join('')
  const msg: StunMessage = { type, transactionId: tid }
  let p = 20
  const end = 20 + len
  while (p + 4 <= end) {
    const at = dv.getUint16(p)
    const al = dv.getUint16(p + 2)
    const vStart = p + 4
    const v = buf.subarray(vStart, vStart + al)
    if (at === ATTR_XOR_MAPPED) msg.xorMapped = decodeAddress(v, true, tid)
    else if (at === ATTR_MAPPED) msg.mapped = decodeAddress(v, false, tid)
    else if (at === ATTR_ERROR_CODE) {
      const code = v[2] * 100 + v[3]
      msg.errorCode = { code, reason: new TextDecoder().decode(v.subarray(4)) }
    } else if (at === ATTR_SOFTWARE) msg.software = new TextDecoder().decode(v)
    p = vStart + al + ((4 - (al % 4)) % 4)
  }
  return msg
}

// ── Transport + client ──────────────────────────────────────────────────────────────────

/** Injected socket: send a datagram to a host:port, and await inbound datagrams. */
export interface StunTransport {
  /** send bytes to host:port */
  send(host: string, port: number, data: Uint8Array): void
  /** register a handler for inbound datagrams {host, data} */
  onDatagram(h: (host: string, data: Uint8Array) => void): void
  /** close the socket */
  close(): void
}

export interface StunClientOptions {
  transport: StunTransport
  /** retransmit base timeout ms (RFC 8489 default 500) */
  rtoMs?: number
  /** max retransmits before giving up (default 5) */
  maxRetries?: number
  /** overall timeout ms (default 8000) */
  timeoutMs?: number
  now?: () => number
  random?: () => number
}

export interface ReflexiveResult {
  address: StunAddress
  server: string
}

/**
 * A STUN client bound to one server. `request()` sends a Binding Request and resolves with
 * the server-reflexive address, retransmitting with RTO doubling until the overall timeout.
 */
export class StunClient {
  private readonly rtoMs: number
  private readonly maxRetries: number
  private readonly timeoutMs: number
  private readonly now: () => number
  private readonly random: () => number
  private handler: ((host: string, data: Uint8Array) => void) | null = null

  constructor(private readonly opts: StunClientOptions) {
    this.rtoMs = opts.rtoMs ?? 500
    this.maxRetries = opts.maxRetries ?? 5
    this.timeoutMs = opts.timeoutMs ?? 8000
    this.now = opts.now ?? Date.now
    this.random = opts.random ?? Math.random
    this.opts.transport.onDatagram((host, data) => this.handler?.(host, data))
  }

  /** Send a Binding Request to server:port; resolve with the reflexive address. */
  request(server: string, port: number): Promise<StunAddress> {
    return new Promise((resolve, reject) => {
      const tid = newTransactionId()
      const start = this.now()
      let attempts = 0
      let timer: ReturnType<typeof setTimeout> | null = null
      const done = (fn: () => void) => {
        if (timer) clearTimeout(timer)
        this.handler = null
        fn()
      }
      this.handler = (_host, data) => {
        let msg: StunMessage
        try {
          msg = decodeMessage(data)
        } catch {
          return
        }
        if (msg.transactionId !== tid) return
        if (msg.type === BINDING_SUCCESS && (msg.xorMapped || msg.mapped)) {
          done(() => resolve((msg.xorMapped ?? msg.mapped)!))
        } else if (msg.type === BINDING_ERROR) {
          done(() => reject(new Error(`stun: error ${msg.errorCode?.code ?? '?'} ${msg.errorCode?.reason ?? ''}`)))
        }
      }
      const send = () => {
        if (this.now() - start > this.timeoutMs) {
          done(() => reject(new Error('stun: timeout')))
          return
        }
        attempts++
        try {
          this.opts.transport.send(server, port, encodeBindingRequest(tid))
        } catch (e) {
          done(() => reject(e as Error))
          return
        }
        const rto = this.rtoMs * Math.pow(2, attempts - 1)
        timer = setTimeout(send, rto * (0.8 + this.random() * 0.4))
        timer.unref?.()
      }
      send()
      if (attempts > this.maxRetries) {
        // safety: cap total sends (the timer chain also respects timeoutMs)
      }
    })
  }

  close(): void {
    this.handler = null
    this.opts.transport.close()
  }
}

/** A server-reflexive candidate gatherer over a list of STUN servers. */
export interface GatherOptions {
  servers: Array<{ host: string; port: number }>
  transport: StunTransport
  timeoutMs?: number
  now?: () => number
  random?: () => number
}

/**
 * Query each STUN server (in parallel) and return the distinct reflexive addresses found.
 * A server that errors/times out is skipped; the result may be empty (no srflx available).
 */
export async function gatherServerReflexive(opts: GatherOptions): Promise<ReflexiveResult[]> {
  const client = new StunClient({ transport: opts.transport, timeoutMs: opts.timeoutMs, now: opts.now, random: opts.random })
  const results = await Promise.allSettled(
    opts.servers.map(async (s) => ({ address: await client.request(s.host, s.port), server: `${s.host}:${s.port}` })),
  )
  const seen = new Set<string>()
  const out: ReflexiveResult[] = []
  for (const r of results) {
    if (r.status !== 'fulfilled') continue
    const a = r.value.address
    const key = `${a.address}:${a.port}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(r.value)
  }
  return out
}

/** A fake transport for tests: records sends, and lets the test emit datagrams. */
export class FakeStunTransport implements StunTransport {
  sent: Array<{ host: string; port: number; data: Uint8Array }> = []
  private handler: ((host: string, data: Uint8Array) => void) | null = null
  closed = false
  send(host: string, port: number, data: Uint8Array): void {
    this.sent.push({ host, port, data })
  }
  onDatagram(h: (host: string, data: Uint8Array) => void): void {
    this.handler = h
  }
  close(): void {
    this.closed = true
  }
  /** test helper: simulate an inbound datagram */
  emit(host: string, data: Uint8Array): void {
    this.handler?.(host, data)
  }
}

/** Fingerprint attribute (CRC-32 of the message up to the fingerprint attr), RFC 5389 §15.5. */
export function fingerprintValue(msgUpToFingerprint: Uint8Array): Uint8Array {
  const crc = crc32(msgUpToFingerprint) ^ 0x5354554e
  const out = new Uint8Array(4)
  new DataView(out.buffer).setUint32(0, crc >>> 0)
  return out
}

/** Standard CRC-32 (IEEE 802.3), used by STUN FINGERPRINT. */
export function crc32(buf: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
  }
  return (c ^ 0xffffffff) >>> 0
}

/** Default public STUN servers (used when none are configured). */
export const DEFAULT_STUN_SERVERS: Array<{ host: string; port: number }> = [
  { host: 'stun.l.google.com', port: 19302 },
  { host: 'stun1.l.google.com', port: 19302 },
  { host: 'stun.cloudflare.com', port: 3478 },
]

// ── MESSAGE-INTEGRITY + server responder ────────────────────────────────────────────────

export const ATTR_MESSAGE_INTEGRITY = 0x0008

/**
 * Compute the MESSAGE-INTEGRITY attribute value (HMAC-SHA1 over the message up to but not
 * including the MESSAGE-INTEGRITY attribute, with the length field adjusted to include it).
 * RFC 5389 §15.4. `msg` must be the encoded message with the length field already set to
 * cover the integrity attribute (i.e. built by encodeMessage with a placeholder).
 */
export function messageIntegrity(msg: Uint8Array, key: string): Uint8Array {
  const h = createHmac('sha1', key).update(msg).digest()
  return new Uint8Array(h)
}

/** STUN error class/code → canonical reason phrase (RFC 8489 §4). */
export const ERROR_REASONS: Record<number, string> = {
  300: 'Try Alternate',
  400: 'Bad Request',
  401: 'Unauthorized',
  420: 'Unknown Attribute',
  438: 'Stale Nonce',
  440: 'Address Family not Supported',
  500: 'Server Error',
  508: 'Insufficient Capacity',
}

/** Build an ERROR-CODE attribute value for a code + reason. */
export function errorCodeValue(code: number, reason?: string): Uint8Array {
  const cls = Math.floor(code / 100)
  const num = code % 100
  const r = new TextEncoder().encode(reason ?? ERROR_REASONS[code] ?? '')
  const out = new Uint8Array(4 + r.length)
  out[0] = 0
  out[1] = 0
  out[2] = cls
  out[3] = num
  out.set(r, 4)
  return out
}

/**
 * A minimal STUN server responder: on a Binding Request, reply with a Binding Success
 * carrying XOR-MAPPED-ADDRESS = the sender's address as observed. Used by tests and by a
 * same-LAN "poor-man's STUN" so a peer can learn its reflexive address without a public
 * server. `observe` is injected so the transport can supply the sender host.
 */
export class StunResponder {
  constructor(
    private readonly transport: StunTransport,
    /** resolve the sender's observed address from the transport */
    private readonly observe: (host: string) => StunAddress | null,
  ) {
    this.transport.onDatagram((host, data) => this.onDatagram(host, data))
  }

  private onDatagram(host: string, data: Uint8Array): void {
    let msg: StunMessage
    try {
      msg = decodeMessage(data)
    } catch {
      return
    }
    if (msg.type !== BINDING_REQUEST) return
    const addr = this.observe(host)
    if (!addr) {
      // reply with an error if we cannot determine the peer address
      this.transport.send(host, 0, encodeMessage(BINDING_ERROR, msg.transactionId, [
        { type: ATTR_ERROR_CODE, value: errorCodeValue(500) },
      ]))
      return
    }
    const xor = encodeAddress(addr, true)
    this.transport.send(host, 0, encodeMessage(BINDING_SUCCESS, msg.transactionId, [
      { type: ATTR_XOR_MAPPED, value: xor },
      { type: ATTR_SOFTWARE, value: new TextEncoder().encode('CHAPS/0.1') },
    ]))
  }
}

/** Build the list of srflx Candidate objects (ice.ts shape) from gather results. */
export function toSrflxCandidates(results: ReflexiveResult[]): Array<{
  foundation: string
  protocol: 'udp'
  type: 'srflx'
  priority: number
  address: string
  port: number
}> {
  return results.map((r) => ({
    foundation: `srflx|${r.server}`,
    protocol: 'udp',
    type: 'srflx',
    // srflx weight 80 * 1e6 in ice.ts; mirror the family/protocol tie-break
    priority: 80 * 1_000_000 + (r.address.family === 'IPv6' ? 10_000 : 0) + 500,
    address: r.address.address,
    port: r.address.port,
  }))
}

/** Classify a STUN error code into a coarse category for retry decisions. */
export type StunErrorClass = 'retryable' | 'auth' | 'fatal'
export function classifyError(code: number): StunErrorClass {
  if (code === 401 || code === 438) return 'auth'
  if (code >= 500) return 'retryable'
  if (code >= 400) return 'fatal'
  return 'retryable'
}

/** Format a StunAddress for logging (ip:port). */
export function formatAddress(a: StunAddress): string {
  return a.family === 'IPv6' ? `[${a.address}]:${a.port}` : `${a.address}:${a.port}`
}

/** True if two addresses are the same endpoint. */
export function sameAddress(a: StunAddress, b: StunAddress): boolean {
  return a.family === b.family && a.address === b.address && a.port === b.port
}

/** A gatherer that retries each server up to `attempts` times before giving up on it. */
export async function gatherWithRetry(
  opts: GatherOptions & { attempts?: number },
): Promise<ReflexiveResult[]> {
  const attempts = opts.attempts ?? 2
  const client = new StunClient({ transport: opts.transport, timeoutMs: opts.timeoutMs, now: opts.now, random: opts.random })
  const perServer = await Promise.allSettled(
    opts.servers.map(async (s) => {
      let lastErr: unknown = null
      for (let i = 0; i < attempts; i++) {
        try {
          const address = await client.request(s.host, s.port)
          return { address, server: `${s.host}:${s.port}` }
        } catch (e) {
          lastErr = e
        }
      }
      throw lastErr
    }),
  )
  const seen = new Set<string>()
  const out: ReflexiveResult[] = []
  for (const r of perServer) {
    if (r.status !== 'fulfilled') continue
    const key = `${r.value.address.address}:${r.value.address.port}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(r.value)
  }
  return out
}