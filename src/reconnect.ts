// Reconnect + connection-state resilience (Phase 0 hardening).
//
// A phone on a LAN connection is not stable: the screen sleeps, Wi-Fi roams, the laptop
// sleeps. When the SCTP data channel closes, the Phase 0 join currently just stops — the
// user must re-scan and re-join. This module adds a supervisor that:
//
//   • tracks connection state as an explicit FSM (NEW → CONNECTING → OPEN → DEGRADED → CLOSED)
//   • re-runs a caller-supplied connect() with exponential backoff + full jitter
//   • caps attempts and total elapsed time, then gives up with a terminal reason
//   • heartbeats an OPEN link and demotes to DEGRADED when heartbeats are missed, then
//     triggers a reconnect rather than waiting for the OS to notice the dead channel
//
// It is transport-agnostic: connect() returns a handle with { open, close, onclose } (the
// Phase 0 browser data channel + Link satisfy this; tests use a fake). No timers leak: the
// supervisor owns and clears every timeout, and stop() is idempotent.
//
// shortcut: heartbeat is a fixed-interval ping with a miss counter; a production build would
// use adaptive intervals and SCTP-level keepalive, but the FSM + backoff contract is what
// Phase 0 needs to prove reconnection works.

export type ConnState = 'NEW' | 'CONNECTING' | 'OPEN' | 'DEGRADED' | 'CLOSED'

export type CloseReason =
  | 'peer_closed'
  | 'heartbeat_missed'
  | 'connect_failed'
  | 'gave_up'
  | 'stopped'
  | 'idle_timeout'

export interface ConnHandle {
  readonly open: boolean
  close(): void
  onclose: ((reason?: string) => void) | null
}

export interface ReconnectOptions {
  /** initial backoff (ms, default 500) */
  baseMs?: number
  /** backoff ceiling (ms, default 15000) */
  maxMs?: number
  /** backoff multiplier (default 2) */
  factor?: number
  /** full-jitter: actual = random(0, computed) (default true) */
  jitter?: boolean
  /** max consecutive failed attempts before giving up (default 8) */
  maxAttempts?: number
  /** total budget from first attempt before giving up (ms, default 120000) */
  budgetMs?: number
  /** heartbeat interval while OPEN (ms, default 5000); 0 disables */
  heartbeatMs?: number
  /** missed heartbeats before demoting to DEGRADED (default 2) */
  missThreshold?: number
  /** connect() — establishes a handle; must call onclose when the channel drops */
  connect: () => Promise<ConnHandle>
  /** ping() — returns true if the peer answered (default: handle.open) */
  ping?: (h: ConnHandle) => Promise<boolean>
  /** clock + rng injection for tests */
  now?: () => number
  random?: () => number
  /** state-change callback (state, reason?) */
  onState?: (state: ConnState, reason?: CloseReason) => void
}

/** Compute the next backoff delay (before jitter) for a 0-based attempt index. */
export function backoffDelay(attempt: number, base: number, factor: number, max: number): number {
  return Math.min(max, base * Math.pow(factor, attempt))
}

/** Apply full jitter to a computed delay: random in [0, delay]. */
export function applyJitter(delay: number, random: () => number): number {
  return Math.floor(random() * delay)
}

interface SupervisorState {
  state: ConnState
  attempts: number
  startedAt: number
}

export class ReconnectSupervisor {
  private readonly o: Required<
    Pick<ReconnectOptions, 'baseMs' | 'maxMs' | 'factor' | 'jitter' | 'maxAttempts' | 'budgetMs' | 'heartbeatMs' | 'missThreshold'>
  > &
    Pick<ReconnectOptions, 'connect' | 'ping' | 'now' | 'random' | 'onState'>
  private handle: ConnHandle | null = null
  private state: ConnState = 'NEW'
  private attempts = 0
  private startedAt = 0
  private stopped = false
  private hbTimer: ReturnType<typeof setTimeout> | null = null
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private misses = 0
  private reason: CloseReason | undefined

  constructor(opts: ReconnectOptions) {
    this.o = {
      baseMs: opts.baseMs ?? 500,
      maxMs: opts.maxMs ?? 15000,
      factor: opts.factor ?? 2,
      jitter: opts.jitter ?? true,
      maxAttempts: opts.maxAttempts ?? 8,
      budgetMs: opts.budgetMs ?? 120000,
      heartbeatMs: opts.heartbeatMs ?? 5000,
      missThreshold: opts.missThreshold ?? 2,
      connect: opts.connect,
      ping: opts.ping,
      now: opts.now,
      random: opts.random,
      onState: opts.onState,
    }
  }

  get current(): ConnState {
    return this.state
  }

  /** Start the connect/reconnect loop. Idempotent. */
  start(): void {
    if (this.stopped || this.state === 'CONNECTING' || this.state === 'OPEN') return
    this.startedAt = this.o.now ? this.o.now() : Date.now()
    this.attempts = 0
    this.setState('CONNECTING')
    void this.attempt()
  }

  /** Stop permanently; closes the handle and clears timers. Idempotent. */
  stop(): void {
    if (this.stopped) return
    this.stopped = true
    this.clearTimers()
    this.handle?.close()
    this.handle = null
    this.setState('CLOSED', 'stopped')
  }

  private setState(s: ConnState, reason?: CloseReason): void {
    if (this.state === s && !reason) return
    this.state = s
    if (reason) this.reason = reason
    this.o.onState?.(s, reason)
  }

  private clearTimers(): void {
    if (this.hbTimer) clearTimeout(this.hbTimer), (this.hbTimer = null)
    if (this.retryTimer) clearTimeout(this.retryTimer), (this.retryTimer = null)
  }

  private async attempt(): Promise<void> {
    if (this.stopped) return
    this.setState('CONNECTING')
    try {
      const h = await this.o.connect()
      if (this.stopped) {
        h.close()
        return
      }
      this.handle = h
      this.attempts = 0 // reset on success
      this.misses = 0
      h.onclose = (r) => this.onHandleClose(r)
      this.setState('OPEN')
      this.startHeartbeat()
    } catch (e) {
      this.onConnectFailed(e)
    }
  }

  private onConnectFailed(_e: unknown): void {
    if (this.stopped) return
    this.attempts++
    const now = this.o.now ? this.o.now() : Date.now()
    const overBudget = now - this.startedAt > this.o.budgetMs
    if (this.attempts >= this.o.maxAttempts || overBudget) {
      this.setState('CLOSED', 'gave_up')
      return
    }
    const delay = this.o.jitter
      ? applyJitter(backoffDelay(this.attempts - 1, this.o.baseMs, this.o.factor, this.o.maxMs), this.o.random ?? Math.random)
      : backoffDelay(this.attempts - 1, this.o.baseMs, this.o.factor, this.o.maxMs)
    this.setState('DEGRADED', 'connect_failed')
    this.retryTimer = setTimeout(() => void this.attempt(), delay)
  }

  private onHandleClose(reason?: string): void {
    if (this.stopped) return
    this.clearTimers()
    this.handle = null
    // an OPEN/DEGRADED channel that dropped should reconnect (unless we are already giving up)
    this.setState('DEGRADED', (reason as CloseReason) || 'peer_closed')
    this.attempts = 0
    const delay = this.o.jitter
      ? applyJitter(this.o.baseMs, this.o.random ?? Math.random)
      : this.o.baseMs
    this.retryTimer = setTimeout(() => void this.attempt(), delay)
  }

  private startHeartbeat(): void {
    if (this.o.heartbeatMs <= 0) return
    const tick = async () => {
      if (this.stopped || !this.handle) return
      let alive = this.handle.open
      if (alive && this.o.ping) {
        try {
          alive = await this.o.ping(this.handle)
        } catch {
          alive = false
        }
      }
      if (alive) {
        this.misses = 0
        if (this.state === 'DEGRADED') this.setState('OPEN')
      } else {
        this.misses++
        if (this.misses >= this.o.missThreshold) {
          // demote + force a reconnect by closing the (dead) handle
          this.setState('DEGRADED', 'heartbeat_missed')
          const h = this.handle
          this.handle = null
          h?.close()
          this.onHandleClose('heartbeat_missed')
          return
        }
        if (this.state === 'OPEN') this.setState('DEGRADED')
      }
      this.hbTimer = setTimeout(tick, this.o.heartbeatMs)
    }
    this.hbTimer = setTimeout(tick, this.o.heartbeatMs)
  }
}