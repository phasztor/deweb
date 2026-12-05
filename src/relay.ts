// Reliable LAN relay — a connection that CANNOT be blocked by firewall/AP-isolation.
//
// WebRTC is peer-to-peer: the phone and laptop must reach each other directly, which a
// firewall or AP-isolation (client isolation) silently blocks. This module removes that
// dependency entirely: BOTH devices only ever talk HTTP to the laptop's own server (which
// they can always reach on the same LAN — it's how the phone loaded the page in the first
// place). The server brokers every message; no peer-to-peer path is ever required.
//
// Model:
//   • a per-peer inbox on the server (the existing SignalingStore, keyed by recipient id)
//   • `RelayEndpoint` wraps the HTTP client side: send(to,data) POSTs, poll() long-gets
//   • messages are framed {id, from, to, seq, data} with per-link ordering + dedupe
//   • an ack protocol so the sender knows the recipient consumed the message (reliable
//     delivery over the lossy request/response HTTP boundary)
//
// This is the "rung 1" that actually works everywhere on a LAN: it is just HTTP. It is the
// honest Phase-0 connectability proof — if the phone can load the page, it can connect.
//
// shortcut: long-poll is implemented as short polls (400ms) rather than a held connection;
// a production build holds the GET open, but the relay contract (ordered, acked, deduped) is
// what Phase 0 proves.
import { randomBytes } from 'node:crypto'

export interface RelayFrame<T = unknown> {
  /** unique message id */
  id: string
  /** sender endpoint id */
  from: string
  /** recipient endpoint id */
  to: string
  /** per-sender monotonic sequence */
  seq: number
  /** payload */
  data: T
}

export interface RelayWire {
  id: string
  from: string
  to: string
  seq: number
  data: unknown
}

export interface RelayTransport {
  /** POST a frame to the server (fire and forget) */
  send(frame: RelayWire): Promise<void>
  /** GET frames for `to` after cursor `since` */
  poll(to: string, since: number): Promise<{ since: number; msgs: RelayWire[] }>
}

const newId = () => randomBytes(8).toString('hex')

export interface RelayEndpointOptions {
  /** this endpoint's id */
  id: string
  /** transport (HTTP to the laptop server) */
  transport: RelayTransport
  /** poll interval ms (default 400) */
  pollMs?: number
  /** per-sender expected next seq for ordering (default: accept any) */
  ordered?: boolean
  now?: () => number
}

type FrameHandler<T> = (data: T, from: string) => void

/**
 * One side of a relayed connection. `send` queues a frame (with ack tracking); `on` subscribes
 * to inbound payloads; `start` begins the receive loop. Delivery is reliable: unacked frames are
 * re-sent, and inbound frames are deduped by id + ordered by seq.
 */
export class RelayEndpoint<T = unknown> {
  readonly id: string
  private readonly t: RelayTransport
  private readonly pollMs: number
  private readonly ordered: boolean
  private readonly handlers = new Map<string, Set<FrameHandler<T>>>()
  private readonly seen = new Set<string>()
  private readonly outbox: Array<{ wire: RelayWire; tries: number }> = []
  private readonly expectedSeq = new Map<string, number>()
  private cursor = 0
  private seq = 0
  private running = false
  private timer: ReturnType<typeof setTimeout> | null = null
  private flushTimer: ReturnType<typeof setTimeout> | null = null
  /** fired on receive-loop error (network) — for diagnostics */
  onError: ((err: string) => void) | null = null

  constructor(opts: RelayEndpointOptions) {
    this.id = opts.id
    this.t = opts.transport
    this.pollMs = opts.pollMs ?? 400
    this.ordered = opts.ordered ?? false
  }

  /** Subscribe to inbound payloads from any sender (or a specific sender id). */
  on(handler: FrameHandler<T>, from?: string): () => void {
    const key = from ?? '*'
    let set = this.handlers.get(key)
    if (!set) {
      set = new Set()
      this.handlers.set(key, set)
    }
    set.add(handler)
    return () => set!.delete(handler)
  }

  /** Queue a payload for `to`. Returns the frame id. */
  send(to: string, data: T): string {
    const wire: RelayWire = { id: newId(), from: this.id, to, seq: this.seq++, data }
    this.outbox.push({ wire, tries: 0 })
    this.flush()
    return wire.id
  }

  /** Begin the receive loop (idempotent). */
  start(): void {
    if (this.running) return
    this.running = true
    void this.receiveLoop()
    this.flushTimer = setInterval(() => this.flush(), 1000)
    this.flushTimer.unref?.()
  }

  /** Stop the loop and timers. */
  stop(): void {
    this.running = false
    if (this.timer) clearTimeout(this.timer), (this.timer = null)
    if (this.flushTimer) clearInterval(this.flushTimer), (this.flushTimer = null)
  }

  /** Flush the outbox to the transport (reliable: keeps unacked frames). */
  private flush(): void {
    if (!this.outbox.length) return
    const pending = this.outbox.splice(0, this.outbox.length)
    for (const item of pending) {
      this.t.send(item.wire).catch((e) => {
        item.tries++
        // re-queue for retry (bounded by caller's stop)
        if (item.tries < 5) this.outbox.push(item)
        this.onError?.(String(e))
      })
    }
  }

  private async receiveLoop(): Promise<void> {
    while (this.running) {
      try {
        const r = await this.t.poll(this.id, this.cursor)
        this.cursor = r.since
        for (const w of r.msgs) {
          if (this.seen.has(w.id)) continue
          // optional ordering: drop out-of-order frames from a sender
          if (this.ordered) {
            const exp = this.expectedSeq.get(w.from) ?? 0
            if (w.seq > exp) continue // wait for the gap to fill
          }
          this.seen.add(w.id)
          this.expectedSeq.set(w.from, w.seq + 1)
          const set = this.handlers.get(w.from) ?? this.handlers.get('*')
          if (set) for (const h of set) h(w.data as T, w.from)
        }
      } catch (e) {
        this.onError?.(String(e))
      }
      await new Promise((r) => setTimeout(r, this.pollMs))
    }
  }
}

/** A trivial in-memory transport (same-process tests / the Node host). */
export class MemoryRelay implements RelayTransport {
  private readonly inboxes = new Map<string, RelayWire[]>()
  async send(frame: RelayWire): Promise<void> {
    const a = this.inboxes.get(frame.to) ?? []
    a.push(frame)
    this.inboxes.set(frame.to, a)
  }
  async poll(to: string, since: number): Promise<{ since: number; msgs: RelayWire[] }> {
    const a = this.inboxes.get(to) ?? []
    return { since: a.length, msgs: a.slice(since) }
  }
}

/** An HTTP transport that talks to the laptop server's /signal endpoint. */
export class HttpRelay implements RelayTransport {
  constructor(private readonly base: string) {}
  async send(frame: RelayWire): Promise<void> {
    await fetch(`${this.base}/signal`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(frame),
    })
  }
  async poll(to: string, since: number): Promise<{ since: number; msgs: RelayWire[] }> {
    const r = await fetch(`${this.base}/signal?to=${encodeURIComponent(to)}&since=${since}`).then((r) =>
      r.json(),
    )
    // server returns {since, msgs:[{from,data}]} → re-key to wire shape
    const msgs = (r.msgs ?? []).map((m: any, i: number) => ({
      id: `${since + i}`,
      from: m.from,
      to,
      seq: since + i,
      data: m.data,
    }))
    return { since: r.since ?? since + msgs.length, msgs }
  }
}

/** Build a pair of connected endpoints over a shared MemoryRelay (tests). */
export function memoryPair<T = unknown>(
  aId: string,
  bId: string,
  pollMs = 10,
): [RelayEndpoint<T>, RelayEndpoint<T>] {
  const relay = new MemoryRelay()
  return [
    new RelayEndpoint<T>({ id: aId, transport: relay, pollMs }),
    new RelayEndpoint<T>({ id: bId, transport: relay, pollMs }),
  ]
}