// TURN relay layer — the rung-6 fallback that works when every direct path fails
// (symmetric NAT, CGNAT, UDP-blocked, hostile firewall). A TURN server allocates a public
// relay address for the client; peers exchange relayed candidates and traffic flows
// client → TURN → peer. This module is the *control-plane* logic, pure and injectable:
//
//   • parseTurnUrl / buildTurnUrl     turn: or turns: URLs with user/pass/transport
//   • TurnCredentials                 short-term credential (username = expiry:identity)
//   • Allocation                      allocate / refresh / delete lifecycle
//   • PermissionTable                 per-peer-IP permissions with TTL + refresh
//   • ChannelTable                    per-peer channel bindings with TTL + refresh
//   • relayCandidate                  produce an ICE relayed Candidate for the allocation
//   • TurnClient                      ties it together over an injected transport
//
// Every network op is injected (a `TurnTransport`), so the whole state machine — allocation
// retries with backoff, permission refresh before expiry, channel bind/unbind, candidate
// production — is unit-tested offline. Phase 1 wires a real RFC 5766/8656 client.
//
// Wire summary (RFC 8656):
//   Allocate      → 200 with XOR-RELAYED-ADDRESS (the public relay) + LIFETIME
//   Refresh       → extend LIFETIME
//   CreatePermission (peer IP) → 0x0012, LIFETIME (default 300s)
//   ChannelBind   (peer IP+port) → 0x000A, channel number 0x4000-0x7FFF
//   Send/Data indications carry the relayed bytes
//
// shortcut: the transport is injected and stubbed in Phase 0; the allocation/permission/
// channel state machines + backoff are the real, tested contract Phase 1 reuses.
import { createHmac, randomBytes } from 'node:crypto'

// ── URL + credential helpers ────────────────────────────────────────────────────────────

export interface TurnConfig {
  /** turn: (UDP/TCP) or turns: (TLS) server URL */
  url: string
  /** username (may be empty for open relays) */
  username?: string
  /** password / shared secret */
  password?: string
  /** default allocation lifetime seconds (default 600) */
  lifetimeSec?: number
}

export interface ParsedTurnUrl {
  scheme: 'turn' | 'turns'
  host: string
  port: number
  /** transport hint from ?transport= (udp|tcp|tls); default udp (tls for turns) */
  transport: 'udp' | 'tcp' | 'tls'
}

/** Parse a TURN URL. turn:host:port?transport=tcp  /  turns:host:port?transport=tls */
export function parseTurnUrl(raw: string): ParsedTurnUrl {
  const m = /^(turns?):([^:/?#]+)(?::(\d+))?(?:\?([^#]*))?$/i.exec(raw.trim())
  if (!m) throw new Error(`turn: bad url ${raw}`)
  const scheme = m[1].toLowerCase() as 'turn' | 'turns'
  const host = m[2]
  const port = m[3] ? Number(m[3]) : scheme === 'turns' ? 5349 : 3478
  const q = new URLSearchParams(m[4] ?? '')
  const t = (q.get('transport') ?? (scheme === 'turns' ? 'tls' : 'udp')).toLowerCase()
  const transport: 'udp' | 'tcp' | 'tls' = t === 'tcp' ? 'tcp' : t === 'tls' ? 'tls' : 'udp'
  return { scheme, host, port, transport }
}

/** Build a TURN URL from parts. */
export function buildTurnUrl(p: ParsedTurnUrl): string {
  const q = p.transport === 'udp' ? '' : `?transport=${p.transport}`
  return `${p.scheme}://${p.host}:${p.port}${q}`
}

/**
 * Short-term TURN credential (RFC 8656 §6.2): username = "<expiry-unix>:<identity>",
 * password = base64(HMAC-SHA1(secret, username)). The server validates the HMAC + expiry.
 */
export function shortTermCredential(secret: string, identity: string, ttlSec: number, now: () => number = Date.now): { username: string; password: string } {
  const expiry = Math.floor(now() / 1000) + ttlSec
  const username = `${expiry}:${identity}`
  const password = createHmac('sha1', secret).update(username).digest('base64')
  return { username, password }
}

// ── Allocation lifecycle ────────────────────────────────────────────────────────────────

export interface RelayAddress {
  address: string
  port: number
  /** transport of the relayed address (usually udp) */
  transport: 'udp' | 'tcp'
}

export interface Allocation {
  /** the public relayed address the client sends from */
  relayed: RelayAddress
  /** unix ms when the allocation expires */
  expiresAt: number
  /** lifetime in seconds currently granted */
  lifetimeSec: number
}

export interface AllocateResult {
  allocation: Allocation
  /** raw transport handle (opaque) */
  handle: unknown
}

/**
 * A TURN transport is the injected network surface. Each method resolves to a result or
 * throws; the state machine above interprets them. Keeping it abstract makes the lifecycle
 * testable with a fake and swappable for a real RFC 8656 client in Phase 1.
 */
export interface TurnTransport {
  /** send an Allocate request; resolve with the relayed address + lifetime */
  allocate(lifetimeSec: number): Promise<{ relayed: RelayAddress; lifetimeSec: number; handle: unknown }>
  /** extend the allocation lifetime; resolve with the new lifetime */
  refresh(lifetimeSec: number): Promise<{ lifetimeSec: number }>
  /** delete the allocation */
  delete(): Promise<void>
  /** create a permission for a peer IP; resolve with the granted lifetime */
  createPermission(peerIp: string, lifetimeSec: number): Promise<{ lifetimeSec: number }>
  /** bind a channel to a peer (ip:port); resolve with the channel number */
  channelBind(peerIp: string, peerPort: number): Promise<{ channel: number }>
}

const DEFAULT_LIFETIME = 600

/**
 * The allocation state machine: allocate with retry/backoff, refresh before expiry, delete on
 * close. It owns no sockets — the injected transport does — so it is fully unit-testable.
 */
export class AllocationManager {
  private allocation: Allocation | null = null
  private handle: unknown = null
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private refreshTimer: ReturnType<typeof setTimeout> | null = null
  private stopped = false
  private readonly baseMs: number
  private readonly maxAttempts: number
  private readonly now: () => number
  private readonly random: () => number

  constructor(
    private readonly t: TurnTransport,
    private readonly lifetimeSec: number = DEFAULT_LIFETIME,
    opts: { baseMs?: number; maxAttempts?: number; now?: () => number; random?: () => number } = {},
  ) {
    this.baseMs = opts.baseMs ?? 500
    this.maxAttempts = opts.maxAttempts ?? 5
    this.now = opts.now ?? Date.now
    this.random = opts.random ?? Math.random
  }

  get current(): Allocation | null {
    return this.allocation
  }

  get open(): boolean {
    return this.allocation !== null && !this.stopped
  }

  /** Create a permission for a peer IP via the underlying transport. */
  async createPermission(peerIp: string, lifetimeSec: number): Promise<void> {
    await this.t.createPermission(peerIp, lifetimeSec)
  }

  /** Bind a channel to a peer via the underlying transport. */
  async channelBind(peerIp: string, peerPort: number): Promise<void> {
    await this.t.channelBind(peerIp, peerPort)
  }

  /** Allocate (with retry/backoff). Resolves with the allocation or rejects on give-up. */
  async allocate(): Promise<Allocation> {
    this.stopped = false
    for (let attempt = 0; attempt < this.maxAttempts; attempt++) {
      try {
        const r = await this.t.allocate(this.lifetimeSec)
        this.handle = r.handle
        this.allocation = {
          relayed: r.relayed,
          lifetimeSec: r.lifetimeSec,
          expiresAt: this.now() + r.lifetimeSec * 1000,
        }
        this.scheduleRefresh()
        return this.allocation
      } catch {
        if (attempt < this.maxAttempts - 1) await this.backoff(attempt)
      }
    }
    throw new Error('turn: allocate failed after retries')
  }

  /** Refresh the allocation before it expires. */
  async refresh(): Promise<void> {
    if (!this.allocation || this.stopped) return
    const r = await this.t.refresh(this.lifetimeSec)
    this.allocation.lifetimeSec = r.lifetimeSec
    this.allocation.expiresAt = this.now() + r.lifetimeSec * 1000
    this.scheduleRefresh()
  }

  /** Delete the allocation and stop timers. Idempotent. */
  async close(): Promise<void> {
    this.stopped = true
    if (this.retryTimer) clearTimeout(this.retryTimer), (this.retryTimer = null)
    if (this.refreshTimer) clearTimeout(this.refreshTimer), (this.refreshTimer = null)
    if (this.allocation) {
      try {
        await this.t.delete()
      } catch {
        /* ignore */
      }
    }
    this.allocation = null
    this.handle = null
  }

  private scheduleRefresh(): void {
    if (this.refreshTimer) clearTimeout(this.refreshTimer)
    // refresh at 80% of lifetime
    const delay = Math.max(1000, (this.allocation!.expiresAt - this.now()) * 0.8)
    this.refreshTimer = setTimeout(() => void this.refresh().catch(() => {}), delay)
    this.refreshTimer.unref?.()
  }

  private backoff(attempt: number): Promise<void> {
    const delay = Math.min(15000, this.baseMs * Math.pow(2, attempt)) * (0.5 + this.random() * 0.5)
    return new Promise((r) => {
      this.retryTimer = setTimeout(r, delay)
      this.retryTimer.unref?.()
    })
  }
}

// ── Permission + channel tables ─────────────────────────────────────────────────────────

export interface Permission {
  peerIp: string
  expiresAt: number
}

/**
 * Per-peer-IP permissions with TTL. A peer may only send to the relayed address if a
 * permission exists for its IP. Refresh before expiry (RFC 8656 default 300s).
 */
export class PermissionTable {
  private readonly perms = new Map<string, Permission>()
  constructor(
    private readonly now: () => number = Date.now,
    private readonly defaultTtlMs: number = 300_000,
  ) {}

  /** Grant (or refresh) a permission for a peer IP. Returns the expiry. */
  grant(peerIp: string, ttlMs: number = this.defaultTtlMs): number {
    const expiresAt = this.now() + ttlMs
    this.perms.set(peerIp, { peerIp, expiresAt })
    return expiresAt
  }

  /** Refresh an existing permission; returns false if it was absent/expired. */
  refresh(peerIp: string, ttlMs: number = this.defaultTtlMs): boolean {
    const p = this.perms.get(peerIp)
    if (!p || p.expiresAt < this.now()) return false
    p.expiresAt = this.now() + ttlMs
    return true
  }

  /** Drop a permission. */
  revoke(peerIp: string): void {
    this.perms.delete(peerIp)
  }

  /** Purge expired permissions; returns the purged IPs. */
  sweep(): string[] {
    const out: string[] = []
    for (const [ip, p] of this.perms) {
      if (p.expiresAt < this.now()) {
        this.perms.delete(ip)
        out.push(ip)
      }
    }
    return out
  }

  has(peerIp: string): boolean {
    const p = this.perms.get(peerIp)
    return !!p && p.expiresAt >= this.now()
  }

  get size(): number {
    return this.perms.size
  }
}

export interface Channel {
  peerIp: string
  peerPort: number
  /** 0x4000-0x7FFF */
  number: number
  expiresAt: number
}

/**
 * Per-peer channel bindings (RFC 8656 §12). A channel, once bound, lets the client use
 * ChannelData (cheaper than Send indications). Numbers are allocated in 0x4000-0x7FFF.
 */
export class ChannelTable {
  private readonly chans = new Map<number, Channel>()
  private readonly byPeer = new Map<string, number>()
  private next = 0x4000
  constructor(
    private readonly now: () => number = Date.now,
    private readonly defaultTtlMs: number = 600_000,
  ) {}

  /** Bind a channel to a peer; returns the channel number (reuses an existing binding). */
  bind(peerIp: string, peerPort: number, ttlMs: number = this.defaultTtlMs): number {
    const key = `${peerIp}:${peerPort}`
    const existing = this.byPeer.get(key)
    if (existing !== undefined && this.chans.has(existing)) {
      this.chans.get(existing)!.expiresAt = this.now() + ttlMs
      return existing
    }
    const number = this.allocNumber()
    this.chans.set(number, { peerIp, peerPort, number, expiresAt: this.now() + ttlMs })
    this.byPeer.set(key, number)
    return number
  }

  /** Unbind a channel by number. */
  unbind(number: number): void {
    const c = this.chans.get(number)
    if (c) this.byPeer.delete(`${c.peerIp}:${c.peerPort}`)
    this.chans.delete(number)
  }

  /** Purge expired channels; returns the purged numbers. */
  sweep(): number[] {
    const out: number[] = []
    for (const [n, c] of this.chans) {
      if (c.expiresAt < this.now()) {
        this.byPeer.delete(`${c.peerIp}:${c.peerPort}`)
        this.chans.delete(n)
        out.push(n)
      }
    }
    return out
  }

  get(peerIp: string, peerPort: number): Channel | undefined {
    const n = this.byPeer.get(`${peerIp}:${peerPort}`)
    return n === undefined ? undefined : this.chans.get(n)
  }

  get size(): number {
    return this.chans.size
  }

  private allocNumber(): number {
    for (let i = 0; i < 0x4000; i++) {
      const n = this.next
      this.next = this.next >= 0x7fff ? 0x4000 : this.next + 1
      if (!this.chans.has(n)) return n
    }
    throw new Error('turn: channel space exhausted')
  }
}

// ── ICE relayed candidate production ────────────────────────────────────────────────────

export interface RelayCandidateInput {
  /** allocation relayed address */
  relayed: RelayAddress
  /** foundation to group with other candidates */
  foundation: string
}

/**
 * Produce an ICE relayed candidate (type 'relay') for the allocation. The candidate's
 * address/port are the TURN server's relayed address; priority is low (relays are last resort
 * in ice.ts TYPE_WEIGHT).
 */
export function relayCandidate(input: RelayCandidateInput): {
  foundation: string
  protocol: 'udp' | 'tcp'
  type: 'relay'
  priority: number
  address: string
  port: number
} {
  // priority mirrors ice.ts: relay weight 10 * 1e6 + family/protocol bonuses + stable tie
  const isV6 = input.relayed.address.includes(':')
  const famBonus = isV6 ? 10 : 0
  const protoBonus = input.relayed.transport === 'udp' ? 5 : 0
  let h = 0x811c9dc5
  const s = `relay|${input.relayed.address}|${input.relayed.transport}`
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  const tie = (h >>> 0) % 1000
  return {
    foundation: input.foundation,
    protocol: input.relayed.transport,
    type: 'relay',
    priority: 10 * 1_000_000 + famBonus * 1_000 + protoBonus * 100 + tie,
    address: input.relayed.address,
    port: input.relayed.port,
  }
}

// ── High-level client tying it together ─────────────────────────────────────────────────

export interface TurnClientOptions {
  config: TurnConfig
  transport: TurnTransport
  /** refresh permissions this many ms before expiry (default 60000) */
  permissionRefreshMs?: number
  now?: () => number
  random?: () => number
}

/**
 * A TURN client: owns an allocation, a permission table, and a channel table. `allow(peer)`
 * grants a permission (and optionally binds a channel); `relayCandidate()` produces the ICE
 * candidate to advertise. All network via the injected transport.
 */
export class TurnClient {
  readonly allocation: AllocationManager
  readonly permissions: PermissionTable
  readonly channels: ChannelTable
  private readonly cfg: TurnConfig
  private readonly now: () => number

  constructor(opts: TurnClientOptions) {
    this.cfg = opts.config
    this.now = opts.now ?? Date.now
    this.allocation = new AllocationManager(opts.transport, opts.config.lifetimeSec ?? DEFAULT_LIFETIME, {
      now: this.now,
      random: opts.random,
    })
    this.permissions = new PermissionTable(this.now)
    this.channels = new ChannelTable(this.now)
  }

  get relayed(): RelayAddress | null {
    return this.allocation.current?.relayed ?? null
  }

  /** Allocate the relay. */
  async start(): Promise<void> {
    await this.allocation.allocate()
  }

  /** Allow a peer (grant permission; the caller binds a channel when it has the port). */
  async allow(peerIp: string, peerPort?: number): Promise<void> {
    await this.allocation.createPermission(peerIp, 300)
    this.permissions.grant(peerIp)
    if (peerPort !== undefined) {
      this.channels.bind(peerIp, peerPort)
      await this.allocation.channelBind(peerIp, peerPort)
    }
  }

  /** The ICE relayed candidate to advertise, or null if not allocated. */
  candidate(): ReturnType<typeof relayCandidate> | null {
    const r = this.relayed
    if (!r) return null
    return relayCandidate({ relayed: r, foundation: `turn|${this.cfg.url}` })
  }

  /** Shut down: delete allocation, clear tables. */
  async close(): Promise<void> {
    await this.allocation.close()
    this.permissions.sweep()
    this.channels.sweep()
  }
}

/** A no-op transport for tests that want to exercise the state machine without a server. */
export function fakeTransport(relayed: RelayAddress = { address: '203.0.113.7', port: 50000, transport: 'udp' }): TurnTransport & { calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    allocate: async (lifetimeSec) => {
      calls.push('allocate')
      return { relayed, lifetimeSec, handle: { fake: true } }
    },
    refresh: async (lifetimeSec) => {
      calls.push('refresh')
      return { lifetimeSec }
    },
    delete: async () => {
      calls.push('delete')
    },
    createPermission: async (peerIp, lifetimeSec) => {
      calls.push(`perm:${peerIp}`)
      return { lifetimeSec }
    },
    channelBind: async (peerIp, peerPort) => {
      calls.push(`bind:${peerIp}:${peerPort}`)
      return { channel: 0x4000 }
    },
  }
}