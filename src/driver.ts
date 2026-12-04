// Unified storage Driver layer — rclone-style put/get/stat/list/Free over 270+ providers.
//
// STORAGE_SPECIFICATION wraps every provider's official API behind one Driver interface so
// the rest of the system never touches provider-specific code. This module is that layer:
//
//   • Driver interface: put/get/stat/list/free (bytes) — the rclone contract
//   • DriverRegistry: register providers by name, look them up, list capabilities
//   • TokenBucket: per-account rate limiter (rclone --tpslimit style) with burst
//   • Retrier: exponential backoff + jitter for transient 429/5xx, honoring Retry-After
//   • Metrics: per-driver call counts, bytes moved, errors, 429s
//
// Everything network-facing is injected (a Driver is a plain object), so the registry,
// rate limiter, retry policy, and metrics are fully unit-tested offline. Phase 1 plugs in
// real provider drivers (Google Drive, Dropbox, S3, …); Phase 0 proves the contract.
//
// shortcut: token bucket is a fixed-rate refill on read (lazy), not a background timer; a
// production build may use a timer for smoother bursts, but the rate contract is what Phase
// 0 proves.
import { randomBytes, createHmac } from 'node:crypto'

// ── Driver interface ────────────────────────────────────────────────────────────────────

export interface ObjectStat {
  /** provider-specific object id */
  id: string
  /** size in bytes */
  size: number
  /** last modified, unix ms */
  mtime: number
  /** content hash if the provider exposes one */
  hash?: string
}

export interface PutOpts {
  /** content type hint */
  mime?: string
  /** skip if the object already exists (idempotent) */
  ifNotExists?: boolean
}

export interface Driver {
  readonly name: string
  /** human capabilities for ToS/capability negotiation */
  readonly caps: { maxSize: number; supportsHash: boolean; supportsRange: boolean }
  put(key: string, data: Uint8Array, opts?: PutOpts): Promise<ObjectStat>
  get(key: string): Promise<{ stat: ObjectStat; data: Uint8Array }>
  stat(key: string): Promise<ObjectStat>
  list(prefix: string): Promise<ObjectStat[]>
  /** free bytes available on this account (quota accounting) */
  free(): Promise<number>
}

// ── Token bucket (per-account rate limiter) ─────────────────────────────────────────────

export interface TokenBucketOptions {
  /** sustained rate (tokens/sec) */
  rate: number
  /** burst capacity (tokens) */
  burst: number
  now?: () => number
}

/**
 * A lazy token bucket: tokens refill at `rate`/sec up to `burst` on each read. `take(n)`
 * returns true if n tokens were available (and deducts them), else false. No timers.
 */
export class TokenBucket {
  private tokens: number
  private last: number
  private readonly rate: number
  private readonly burst: number
  private readonly now: () => number

  constructor(opts: TokenBucketOptions) {
    this.rate = opts.rate
    this.burst = opts.burst
    this.tokens = opts.burst
    this.now = opts.now ?? Date.now
    this.last = this.now()
  }

  private refill(): void {
    const t = this.now()
    const elapsed = (t - this.last) / 1000
    if (elapsed > 0) {
      this.tokens = Math.min(this.burst, this.tokens + elapsed * this.rate)
      this.last = t
    }
  }

  /** Try to consume n tokens. Returns true on success. */
  take(n = 1): boolean {
    this.refill()
    if (this.tokens >= n) {
      this.tokens -= n
      return true
    }
    return false
  }

  /** Current token count (after refill). */
  get available(): number {
    this.refill()
    return this.tokens
  }
}

// ── Retry with backoff + jitter ─────────────────────────────────────────────────────────

export interface RetryOptions {
  maxAttempts?: number
  baseMs?: number
  maxMs?: number
  /** parse Retry-After (seconds) from an error; returns ms to wait */
  retryAfterMs?: (err: unknown) => number | null
  now?: () => number
  random?: () => number
}

export interface RetryError {
  err: unknown
  attempt: number
}

/** Retry a fn with exponential backoff + full jitter. Honors an optional Retry-After. */
export async function retry<T>(fn: (attempt: number) => Promise<T>, opts: RetryOptions = {}): Promise<T> {
  const maxAttempts = opts.maxAttempts ?? 4
  const base = opts.baseMs ?? 300
  const max = opts.maxMs ?? 10000
  const rand = opts.random ?? Math.random
  let lastErr: unknown
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      return await fn(attempt)
    } catch (e) {
      lastErr = e
      if (attempt === maxAttempts - 1) break
      let delay = Math.min(max, base * Math.pow(2, attempt)) * (0.5 + rand() * 0.5)
      const ra = opts.retryAfterMs?.(e)
      if (ra != null) delay = Math.max(delay, ra)
      await new Promise((r) => setTimeout(r, delay))
    }
  }
  throw lastErr
}

// ── Registry + metrics ──────────────────────────────────────────────────────────────────

export interface DriverMetrics {
  calls: number
  bytes: number
  errors: number
  rateLimited: number
}

export class DriverRegistry {
  private readonly drivers = new Map<string, Driver>()
  private readonly buckets = new Map<string, TokenBucket>()
  private readonly metrics = new Map<string, DriverMetrics>()

  constructor(private readonly defaultRate?: { rate: number; burst: number }) {}

  /** Register a driver (optionally with its own rate bucket). */
  add(driver: Driver, rate?: { rate: number; burst: number }): void {
    this.drivers.set(driver.name, driver)
    const r = rate ?? this.defaultRate
    if (r) this.buckets.set(driver.name, new TokenBucket(r))
    this.metrics.set(driver.name, { calls: 0, bytes: 0, errors: 0, rateLimited: 0 })
  }

  get(name: string): Driver | undefined {
    return this.drivers.get(name)
  }

  names(): string[] {
    return [...this.drivers.keys()]
  }

  metricsFor(name: string): DriverMetrics | undefined {
    return this.metrics.get(name)
  }

  /** Take a rate token for a driver; returns false if rate-limited. */
  allow(name: string, tokens = 1): boolean {
    const b = this.buckets.get(name)
    if (!b) return true
    const ok = b.take(tokens)
    if (!ok) {
      const m = this.metrics.get(name)
      if (m) m.rateLimited++
    }
    return ok
  }

  /** Record a completed call's metrics. */
  record(name: string, bytes: number, err: boolean): void {
    const m = this.metrics.get(name)
    if (!m) return
    m.calls++
    m.bytes += bytes
    if (err) m.errors++
  }
}

// ── A rate-limited, retrying driver wrapper ─────────────────────────────────────────────

/**
 * Wrap a raw Driver with the registry's rate limiter + retry policy. Every put/get/stat/
 * list/free first takes a token (or throws RateLimited), then runs under retry.
 */
export class LimitedDriver implements Driver {
  readonly name: string
  readonly caps: Driver['caps']
  constructor(
    private readonly inner: Driver,
    private readonly reg: DriverRegistry,
    private readonly retryOpts: RetryOptions = {},
  ) {
    this.name = inner.name
    this.caps = inner.caps
  }

  private async guard<T>(bytes: (r: T) => number, fn: () => Promise<T>): Promise<T> {
    if (!this.reg.allow(this.name)) {
      const e = new Error(`driver ${this.name}: rate limited`)
      ;(e as any).code = 'RATE_LIMITED'
      throw e
    }
    try {
      const r = await retry(fn, this.retryOpts)
      this.reg.record(this.name, bytes(r), false)
      return r
    } catch (e) {
      this.reg.record(this.name, 0, true)
      throw e
    }
  }

  put(key: string, data: Uint8Array, opts?: PutOpts): Promise<ObjectStat> {
    return this.guard(() => 0, () => this.inner.put(key, data, opts))
  }
  get(key: string): Promise<{ stat: ObjectStat; data: Uint8Array }> {
    return this.guard((r) => r.data.length, () => this.inner.get(key))
  }
  stat(key: string): Promise<ObjectStat> {
    return this.guard(() => 0, () => this.inner.stat(key))
  }
  list(prefix: string): Promise<ObjectStat[]> {
    return this.guard((r) => r.length, () => this.inner.list(prefix))
  }
  free(): Promise<number> {
    return this.guard(() => 0, () => this.inner.free())
  }
}

/** A random object key generator (for content-addressed placement). */
export function randomKey(prefix = ''): string {
  return prefix + randomBytes(8).toString('hex')
}

// ── Capability tokens (ToS Plane-2 sharing) ─────────────────────────────────────────────

export interface Capability {
  /** token id (hex) */
  id: string
  /** file/object this token grants access to */
  object: string
  /** granted operations */
  ops: Array<'read' | 'write'>
  /** expiry, unix ms */
  exp: number
  /** optional scope: a single shard index, or undefined = whole object */
  shard?: number
  /** the grantee this token was issued to (device id) */
  grantee: string
}

export interface CapabilitySecret {
  /** the capability (public part) */
  cap: Capability
  /** HMAC tag binding the cap to the issuer (hex) */
  tag: string
}

/** Compute the HMAC tag for a capability (issuer's secret). */
function hmac(key: Buffer, msg: string): string {
  return createHmac('sha256', key).update(msg).digest('hex')
}

/**
 * Issue a capability token: a signed (HMAC-SHA256) grant that a holder can present to a
 * provider-share endpoint. The tag binds (object, ops, exp, grantee, shard) to the issuer.
 */
export function issueCapability(
  cap: Omit<Capability, 'id'>,
  issuerSecret: Buffer,
): CapabilitySecret {
  const id = randomBytes(8).toString('hex')
  const full: Capability = { id, ...cap }
  const tag = hmac(issuerSecret, JSON.stringify(full))
  return { cap: full, tag }
}

/** Verify a capability's tag + expiry. Returns the cap or throws. */
export function verifyCapability(secret: CapabilitySecret, issuerSecret: Buffer, now = Date.now): Capability {
  const expect = hmac(issuerSecret, JSON.stringify(secret.cap))
  if (secret.tag.length !== expect.length) throw new Error('cap: bad tag')
  let diff = 0
  for (let i = 0; i < expect.length; i++) diff |= secret.tag.charCodeAt(i) ^ expect.charCodeAt(i)
  if (diff !== 0) throw new Error('cap: bad tag')
  if (secret.cap.exp < now) throw new Error('cap: expired')
  return secret.cap
}

/** Check whether a capability grants a given op on a shard. */
export function canRead(cap: Capability, shard?: number): boolean {
  if (!cap.ops.includes('read')) return false
  if (cap.shard !== undefined && shard !== undefined && cap.shard !== shard) return false
  return true
}

/** Sum the free bytes across a set of drivers (total pledged capacity). */
export async function totalFree(registry: DriverRegistry, names?: string[]): Promise<number> {
  const list = names ?? registry.names()
  let total = 0
  for (const n of list) {
    const d = registry.get(n)
    if (!d) continue
    try {
      total += await d.free()
    } catch {
      /* skip a driver that errors */
    }
  }
  return total
}