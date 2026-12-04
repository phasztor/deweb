// Room + presence registry — the headless host's view of who is in the room.
//
// The browser host page keeps a PeerHub of *connected* data channels. A headless Node host
// (Termux, a router, an always-on box) has no WebRTC, but it still runs the signaling store
// and can track *presence*: which joiners have checked in, when, and whether they are still
// alive. This module is that registry:
//
//   • join(id, meta)      register a joiner (idempotent; refreshes lastSeen)
//   • leave(id)           remove a joiner
//   • markSeen(id)        heartbeat (updates lastSeen)
//   • sweep(now)          evict joiners idle past ttlMs → returns the evicted ids
//   • members()           snapshot of live members
//   • count / has(id)
//
// It is pure bookkeeping over an in-memory map with an injectable clock, so it is fully
// unit-testable and can back both a real host and tests. Pair it with SignalingStore (the
// transport) and PeerHub (the connected data channels) on a full host.
//
// shortcut: presence is process-local; a multi-process host would need a shared store, but
// the single-process Phase 0 host is what this proves.

export interface MemberMeta {
  /** device label, e.g. 'phone' */
  name?: string
  /** user agent / platform, optional */
  ua?: string
  /** arbitrary JSON the joiner attached at join time */
  [k: string]: unknown
}

export interface Member extends MemberMeta {
  id: string
  /** unix ms of first join */
  joinedAt: number
  /** unix ms of last heartbeat */
  lastSeen: number
}

export interface RoomOptions {
  /** evict members idle longer than this (ms, default 60000) */
  ttlMs?: number
  /** clock injection (default Date.now) */
  now?: () => number
}

const DEFAULT_TTL = 60_000

export class Room {
  private readonly members = new Map<string, Member>()
  private readonly ttlMs: number
  private readonly now: () => number

  constructor(opts: RoomOptions = {}) {
    this.ttlMs = opts.ttlMs ?? DEFAULT_TTL
    this.now = opts.now ?? Date.now
  }

  /** Register or refresh a joiner. Returns the member record. */
  join(id: string, meta: MemberMeta = {}): Member {
    if (!id) throw new Error('room: missing id')
    const t = this.now()
    const existing = this.members.get(id)
    if (existing) {
      existing.lastSeen = t
      Object.assign(existing, meta)
      return existing
    }
    const m: Member = { id, joinedAt: t, lastSeen: t, ...meta }
    this.members.set(id, m)
    return m
  }

  /** Remove a joiner. Returns true if it existed. */
  leave(id: string): boolean {
    return this.members.delete(id)
  }

  /** Heartbeat a joiner. Returns false if it was not present (caller may re-join). */
  markSeen(id: string): boolean {
    const m = this.members.get(id)
    if (!m) return false
    m.lastSeen = this.now()
    return true
  }

  /** Evict members idle past the TTL. Returns the evicted ids. */
  sweep(): string[] {
    const cutoff = this.now() - this.ttlMs
    const evicted: string[] = []
    for (const [id, m] of this.members) {
      if (m.lastSeen < cutoff) {
        this.members.delete(id)
        evicted.push(id)
      }
    }
    return evicted
  }

  /** Snapshot of live members (insertion order). */
  list(): Member[] {
    return [...this.members.values()]
  }

  /** Live member count. */
  get count(): number {
    return this.members.size
  }

  has(id: string): boolean {
    return this.members.has(id)
  }

  get(id: string): Member | undefined {
    return this.members.get(id)
  }

  /** Clear all members (host shutdown). */
  clear(): void {
    this.members.clear()
  }
}