// Data-channel message protocol — what actually flows once the Phase 0 WebRTC data channel
// is open. Opening the channel proves connectability (rung 1); this proves two-way *data*.
//
// Wire format is a small JSON envelope sent as a UTF-8 string over the RTCDataChannel:
//
//   { v:1, t:'HELLO'|'PING'|'PONG'|'DATA'|'ACK'|'BYE', id, ts, from, to?, body? }
//
// `id` is a per-message unique token used to correlate a request with its reply (PING→PONG,
// DATA→ACK). `from`/`to` are link-level ids (the same ids used for /signal routing) so a
// message can be attributed even when several peers share one channel multiplexer.
//
// The `Link` class wraps any RTCDataChannel-like object and offers:
//   .send(type, body)            → fire-and-forget, returns the envelope id
//   .request(type, body, ms)     → send and await the matching reply (by id), else reject
//   .on(type, handler)           → subscribe to inbound messages of a type
// It is transport-agnostic (browser RTCDataChannel in Phase 0, a fake in tests) and never
// assumes the channel is reliable+ordered beyond what SCTP already guarantees.
import { randomBytes } from 'node:crypto'

export type MsgType = 'HELLO' | 'PING' | 'PONG' | 'DATA' | 'ACK' | 'BYE'

export const MSG_TYPES: readonly MsgType[] = ['HELLO', 'PING', 'PONG', 'DATA', 'ACK', 'BYE'] as const

export interface Envelope {
  /** protocol version */
  v: 1
  /** message type */
  t: MsgType
  /** unique message id (hex) — correlates request/reply */
  id: string
  /** sender timestamp, unix ms */
  ts: number
  /** sender link id */
  from: string
  /** optional recipient link id */
  to?: string
  /** optional payload */
  body?: unknown
}

/** A minimal RTCDataChannel surface — enough for the Link, satisfied by the real browser
 *  object and by the in-memory fake used in tests. */
export interface ChannelLike {
  readonly readyState: string
  readonly bufferedAmount: number
  send(data: string): void
  close(): void
  onmessage: ((ev: { data: unknown }) => void) | null
  onclose: (() => void) | null
  onerror: ((ev: unknown) => void) | null
}

export interface LinkOptions {
  /** this link's id (also used as the /signal routing id) */
  id: string
  /** optional clock for tests */
  now?: () => number
  /** optional id generator for tests */
  newId?: () => string
}

type Handler = (env: Envelope) => void

const DEFAULT_REQUEST_TIMEOUT = 5000

function defaultId(): string {
  return randomBytes(8).toString('hex')
}

/** Encode an envelope to the string form sent over the channel. */
export function encode(env: Envelope): string {
  return JSON.stringify(env)
}

/** Decode + validate a raw inbound string. Throws on malformed input so a bad frame cannot
 *  crash the link (the caller catches and drops). */
export function decode(raw: string): Envelope {
  let o: any
  try {
    o = JSON.parse(raw)
  } catch {
    throw new Error('protocol: bad json')
  }
  if (!o || typeof o !== 'object') throw new Error('protocol: not an object')
  if (o.v !== 1) throw new Error('protocol: unsupported version')
  if (!MSG_TYPES.includes(o.t)) throw new Error('protocol: bad type')
  if (typeof o.id !== 'string' || !o.id) throw new Error('protocol: missing id')
  if (typeof o.from !== 'string' || !o.from) throw new Error('protocol: missing from')
  if (typeof o.ts !== 'number') throw new Error('protocol: missing ts')
  return {
    v: 1,
    t: o.t,
    id: o.id,
    ts: o.ts,
    from: o.from,
    to: typeof o.to === 'string' ? o.to : undefined,
    body: o.body,
  }
}

/** A pending request awaiting its correlated reply. */
interface Pending {
  resolve: (env: Envelope) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export class Link {
  readonly id: string
  private readonly ch: ChannelLike
  private readonly now: () => number
  private readonly newId: () => string
  private readonly handlers = new Map<MsgType, Set<Handler>>()
  private readonly pending = new Map<string, Pending>()
  private closed = false
  /** fired when the underlying channel closes */
  onclose: (() => void) | null = null

  constructor(ch: ChannelLike, opts: LinkOptions) {
    this.ch = ch
    this.id = opts.id
    this.now = opts.now ?? Date.now
    this.newId = opts.newId ?? defaultId
    ch.onmessage = (ev) => this.receive(typeof ev.data === 'string' ? ev.data : String(ev.data))
    ch.onclose = () => {
      this.closed = true
      this.rejectAll(new Error('protocol: channel closed'))
      this.onclose?.()
    }
    ch.onerror = () => {
      /* surface errors via pending rejections on close; nothing to do here */
    }
  }

  get open(): boolean {
    return !this.closed && this.ch.readyState === 'open'
  }

  /** Subscribe to inbound messages of `type`. Returns an unsubscribe fn. */
  on(type: MsgType, h: Handler): () => void {
    let set = this.handlers.get(type)
    if (!set) {
      set = new Set()
      this.handlers.set(type, set)
    }
    set.add(h)
    return () => set!.delete(h)
  }

  /** Fire-and-forget send. Returns the envelope id. Throws if the link is closed. */
  send(t: MsgType, body?: unknown, to?: string): string {
    if (this.closed) throw new Error('protocol: link closed')
    const env: Envelope = { v: 1, t, id: this.newId(), ts: this.now(), from: this.id, to, body }
    this.ch.send(encode(env))
    return env.id
  }

  /** Send `t` and await the first reply whose id matches. Rejects on timeout or close. */
  request(t: MsgType, body?: unknown, timeoutMs = DEFAULT_REQUEST_TIMEOUT, to?: string): Promise<Envelope> {
    if (this.closed) return Promise.reject(new Error('protocol: link closed'))
    const id = this.newId()
    const env: Envelope = { v: 1, t, id, ts: this.now(), from: this.id, to, body }
    return new Promise<Envelope>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`protocol: request ${t} timed out`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      try {
        this.ch.send(encode(env))
      } catch (e) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(e as Error)
      }
    })
  }

  /** Correlate an inbound reply to a pending request, else dispatch to type handlers. */
  private receive(raw: string): void {
    let env: Envelope
    try {
      env = decode(raw)
    } catch {
      return // drop malformed frames silently — never crash the link
    }
    const p = this.pending.get(env.id)
    if (p) {
      this.pending.delete(env.id)
      clearTimeout(p.timer)
      p.resolve(env)
      return
    }
    const set = this.handlers.get(env.t)
    if (set) for (const h of set) h(env)
  }

  private rejectAll(err: Error): void {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer)
      p.reject(err)
    }
    this.pending.clear()
  }

  /** Close the link and reject outstanding requests. */
  close(): void {
    if (this.closed) return
    this.closed = true
    this.rejectAll(new Error('protocol: link closed by peer'))
    try {
      this.ch.close()
    } catch {
      /* ignore */
    }
  }
}

/** An in-memory ChannelLike pair for tests and for the Node host: two linked endpoints where
 *  send() on one delivers onmessage to the other (async, to mimic SCTP). */
export class FakeChannel implements ChannelLike {
  readyState = 'open'
  bufferedAmount = 0
  onmessage: ((ev: { data: unknown }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: ((ev: unknown) => void) | null = null
  peer: FakeChannel | null = null

  send(data: string): void {
    const p = this.peer
    if (!p || p.readyState !== 'open') throw new Error('fake: no peer')
    // deliver on a microtask so callers observe async delivery like the real channel
    queueMicrotask(() => p.onmessage?.({ data }))
  }

  close(): void {
    this.readyState = 'closed'
    this.onclose?.()
    if (this.peer) {
      this.peer.readyState = 'closed'
      this.peer.onclose?.()
    }
  }

  /** Wire two fake channels together. */
  static pair(): [FakeChannel, FakeChannel] {
    const a = new FakeChannel()
    const b = new FakeChannel()
    a.peer = b
    b.peer = a
    return [a, b]
  }
}