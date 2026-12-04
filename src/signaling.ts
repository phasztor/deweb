// Signaling store — the rendezvous for the LAN-direct WebRTC path (Phase 0, rung 1).
//
// In Phase 0 the two devices are on the same LAN and one of them (the host) already runs an
// HTTP server. Rather than depend on any external relay/tracker WebSocket (which strict
// networks and sandboxes block), the host's own server brokers the offer/answer exchange:
//
//   join  ──POST /signal {from,to,data}──▶  host server  ──GET /signal?to=host──▶  host
//   host  ──POST /signal {from,to,data}──▶  host server  ──GET /signal?to=join──▶  join
//
// The store is in-memory and ephemeral: messages are queued per recipient and drained by
// polling. It is deliberately tiny and dependency-free so it can run inside the Termux/Node
// CLI and be unit-tested without a browser.
//
// Wire format (JSON):
//   POST /signal  body = { from: string, to: string, data: unknown }   → 200 "ok"
//   GET  /signal?to=<id>&since=<n>  → { since: number, msgs: Array<{from,data}> }
//
// `since` is the recipient's cursor: the number of messages it has already consumed. The
// response returns the new cursor (total queued) and only the messages after `since`.

export interface SignalMessage {
  from: string
  data: unknown
}

export interface SignalPoll {
  /** new cursor — pass back as `since` next time */
  since: number
  /** messages queued after the caller's previous cursor */
  msgs: SignalMessage[]
}

/** Per-recipient queue with a hard cap so a stuck/absent peer cannot grow memory forever. */
interface Queue {
  msgs: SignalMessage[]
  /** monotonic id of the last message we handed out, used as the cursor */
  cursor: number
  /** last time this recipient polled (ms) — for TTL eviction */
  seen: number
}

export interface SignalingOptions {
  /** max messages retained per recipient before oldest are dropped (default 1000) */
  maxPerRecipient?: number
  /** evict recipients idle longer than this (ms, default 120000) */
  ttlMs?: number
  /** clock injection for tests (default Date.now) */
  now?: () => number
}

const DEFAULT_MAX = 1000
const DEFAULT_TTL = 120_000

export class SignalingStore {
  private readonly queues = new Map<string, Queue>()
  private readonly maxPerRecipient: number
  private readonly ttlMs: number
  private readonly now: () => number

  constructor(opts: SignalingOptions = {}) {
    this.maxPerRecipient = opts.maxPerRecipient ?? DEFAULT_MAX
    this.ttlMs = opts.ttlMs ?? DEFAULT_TTL
    this.now = opts.now ?? Date.now
  }

  /** Enqueue a message for `to`. `from` is the sender id (echoed back to the recipient). */
  post(from: string, to: string, data: unknown): void {
    if (!to) throw new Error('signal: missing recipient')
    this.evictIdle()
    let q = this.queues.get(to)
    if (!q) {
      q = { msgs: [], cursor: 0, seen: this.now() }
      this.queues.set(to, q)
    }
    q.msgs.push({ from, data })
    // enforce the per-recipient cap by dropping the oldest (cursor keeps counting so a
    // slow consumer still advances rather than re-reading dropped messages forever)
    if (q.msgs.length > this.maxPerRecipient) {
      const drop = q.msgs.length - this.maxPerRecipient
      q.msgs.splice(0, drop)
      q.cursor += drop
    }
  }

  /** Drain messages for `to` after cursor `since`. Updates the recipient's `seen` time. */
  poll(to: string, since: number): SignalPoll {
    this.evictIdle()
    const q = this.queues.get(to)
    if (!q) return { since, msgs: [] }
    q.seen = this.now()
    // If the caller's cursor is at or behind the oldest retained message (because the cap
    // dropped some), start from the oldest survivor; otherwise start after `since`.
    const offset = since <= q.cursor ? 0 : since - q.cursor
    const msgs = q.msgs.slice(offset)
    return { since: q.cursor + q.msgs.length, msgs }
  }

  /** Drop recipients that have not polled within the TTL (their queue is abandoned). */
  private evictIdle(): void {
    if (this.ttlMs <= 0) return
    const cutoff = this.now() - this.ttlMs
    for (const [id, q] of this.queues) {
      if (q.seen < cutoff) this.queues.delete(id)
    }
  }

  /** Test/introspection helper: how many recipients currently have queued state. */
  get size(): number {
    return this.queues.size
  }
}

/** CORS headers so a join page served from a *different* origin (the phone's Termux server)
 *  may POST/GET the host's /signal endpoint. Phase 0 has no auth on the LAN; the invite token
 *  is the only capability and it is not a secret (see invite.ts §6.5). */
export const SIGNAL_CORS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
  'access-control-allow-headers': 'content-type',
}

/** Parse a POST /signal body into {from,to,data}; throws on malformed input. */
export function parseSignalBody(raw: string): { from: string; to: string; data: unknown } {
  let obj: any
  try {
    obj = JSON.parse(raw || '{}')
  } catch {
    throw new Error('signal: bad json')
  }
  if (!obj || typeof obj !== 'object') throw new Error('signal: bad body')
  const { from, to, data } = obj
  if (typeof to !== 'string' || !to) throw new Error('signal: missing recipient')
  if (typeof from !== 'string' || !from) throw new Error('signal: missing sender')
  return { from, to, data }
}