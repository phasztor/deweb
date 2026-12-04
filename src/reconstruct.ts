// Reconstruction priority scheduler (DR6) — decides which files to rebuild first.
//
// When shards are lost, the storage layer must choose what to reconstruct first under load.
// STORAGE_SPECIFICATION DR6 prioritises by: margin (n−k, how close to unrecoverable), demand
// (how often the file is requested), and criticality (user-assigned importance). This module
// is that scheduler:
//
//   • FileHealth: per-file recoverability state (survivors, k, n, margin)
//   • priority(file): a score combining margin, demand, criticality (lower margin = higher)
//   • ReconstructionScheduler: a priority queue with admission control + a work budget
//   • selectNext(k): pick the next file to rebuild, skipping unrecoverable ones
//
// Everything is pure (no I/O), so the scoring, ordering, and budget accounting are fully
// unit-tested offline. Phase 1 wires real shard sources; Phase 0 proves the scheduling
// contract that keeps the most-at-risk files repaired first.
//
// shortcut: score is a weighted sum, not a full utility model; a production build tunes
// weights from telemetry, but the ordering + budget contract is what Phase 0 proves.
import { createHash } from 'node:crypto'

export interface FileHealth {
  /** file id */
  id: string
  /** data shards k */
  k: number
  /** total shards n */
  n: number
  /** currently surviving shards */
  survivors: number
  /** request count (demand) */
  demand: number
  /** user-assigned criticality 0..1 (default 0.5) */
  criticality: number
}

export interface PriorityScore {
  id: string
  score: number
  /** n−k survivors margin */
  margin: number
  recoverable: boolean
}

const clamp01 = (x: number) => Math.max(0, Math.min(1, x))

/** margin = survivors − k. ≥0 recoverable; <0 unrecoverable. */
export function marginOf(f: FileHealth): number {
  return f.survivors - f.k
}

/**
 * Priority score (higher = rebuild sooner). Components:
 *   • margin urgency: 1 when margin==0 (one loss from death), decaying as margin grows
 *   • demand: normalised log of request count
 *   • criticality: 0..1
 * Unrecoverable files score -Infinity (never selected).
 */
export function priorityOf(f: FileHealth): PriorityScore {
  const margin = marginOf(f)
  const recoverable = margin >= 0 && f.k > 0
  if (!recoverable) {
    return { id: f.id, score: -Infinity, margin, recoverable: false }
  }
  const marginUrgency = 1 / (1 + Math.max(0, margin)) // 1 at margin 0, →0
  const demand = Math.log10(1 + Math.max(0, f.demand)) / 3 // 1000 reqs ≈ 1
  const crit = clamp01(f.criticality)
  const score = marginUrgency * 0.5 + Math.min(1, demand) * 0.3 + crit * 0.2
  return { id: f.id, score, margin, recoverable: true }
}

export interface ScheduleEntry {
  id: string
  score: number
}

/**
 * A priority scheduler over a set of files. `add`/`update` maintain health; `selectNext`
 * pops the highest-priority recoverable file; `budget` caps how many rebuilds per cycle.
 */
export class ReconstructionScheduler {
  private readonly health = new Map<string, FileHealth>()
  private order: string[] = []

  /** Add or replace a file's health. */
  add(f: FileHealth): void {
    this.health.set(f.id, f)
    this.rebuild()
  }

  /** Update one file's health (e.g. survivors changed). */
  update(id: string, patch: Partial<FileHealth>): void {
    const f = this.health.get(id)
    if (!f) return
    this.health.set(id, { ...f, ...patch })
    this.rebuild()
  }

  /** Remove a file. */
  remove(id: string): void {
    this.health.delete(id)
    this.rebuild()
  }

  get size(): number {
    return this.health.size
  }

  /** The current priority order (highest first), recoverable only. */
  list(): ScheduleEntry[] {
    return this.order.map((id) => {
      const p = priorityOf(this.health.get(id)!)
      return { id, score: p.score }
    })
  }

  /**
   * Select up to `budget` files to reconstruct, highest priority first. Unrecoverable files
   * are skipped. Returns the selected ids (and removes them from the queue).
   */
  selectNext(budget: number): string[] {
    const out: string[] = []
    for (const id of this.order) {
      if (out.length >= budget) break
      const f = this.health.get(id)
      if (!f) continue
      const p = priorityOf(f)
      if (!p.recoverable) continue
      out.push(id)
    }
    // remove selected from the order
    const sel = new Set(out)
    this.order = this.order.filter((id) => !sel.has(id))
    return out
  }

  /** Recompute the priority order. */
  private rebuild(): void {
    this.order = [...this.health.keys()]
      .map((id) => ({ id, p: priorityOf(this.health.get(id)!) }))
      .filter((x) => x.p.recoverable)
      .sort((a, b) => b.p.score - a.p.score || stableKey(a.id).localeCompare(stableKey(b.id)))
      .map((x) => x.id)
  }
}

function stableKey(s: string): string {
  return createHash('sha256').update(s).digest('hex')
}

/** Compute the expected number of files that survive a correlated outage of `lost` shards. */
export function survivorsAfterLoss(files: FileHealth[], lostFraction: number): FileHealth[] {
  const f = clamp01(lostFraction)
  return files.map((file) => ({
    ...file,
    survivors: Math.max(0, Math.round(file.survivors * (1 - f))),
  }))
}

// ── Demand tracker (LRU + frequency) ────────────────────────────────────────────────────

/**
 * Tracks per-file demand with a frequency sketch + recency, so hot files rise in priority.
 * `touch(id)` records a request; `demand(id)` returns the current weight. Bounded by
 * `maxEntries` (least-recently-used evicted).
 */
export class DemandTracker {
  private readonly freq = new Map<string, number>()
  private readonly recency = new Map<string, number>()
  private clock = 0
  constructor(private readonly maxEntries = 10_000) {}

  touch(id: string): void {
    this.clock++
    this.freq.set(id, (this.freq.get(id) ?? 0) + 1)
    this.recency.set(id, this.clock)
    if (this.freq.size > this.maxEntries) {
      // evict the least-recently-used
      let oldestId = ''
      let oldest = Infinity
      for (const [k, t] of this.recency) {
        if (t < oldest) {
          oldest = t
          oldestId = k
        }
      }
      if (oldestId) {
        this.freq.delete(oldestId)
        this.recency.delete(oldestId)
      }
    }
  }

  /** Current demand weight for a file (0 if unseen). */
  demand(id: string): number {
    return this.freq.get(id) ?? 0
  }

  /** Recency (higher = more recent); 0 if unseen. */
  lastSeen(id: string): number {
    return this.recency.get(id) ?? 0
  }

  get size(): number {
    return this.freq.size
  }
}

// ── Rebuild budget window ───────────────────────────────────────────────────────────────

/**
 * A sliding-window budget: at most `limit` rebuilds per `windowMs`. `tryConsume()` returns
 * true if a rebuild slot is available (and consumes it), else false. Lazy refill on read.
 */
export class RebuildBudget {
  private windowStart: number
  private used = 0
  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {
    this.windowStart = this.now()
  }

  private maybeReset(): void {
    const t = this.now()
    if (t - this.windowStart >= this.windowMs) {
      this.windowStart = t
      this.used = 0
    }
  }

  /** Try to consume one rebuild slot. */
  tryConsume(): boolean {
    this.maybeReset()
    if (this.used >= this.limit) return false
    this.used++
    return true
  }

  /** Remaining slots in the current window. */
  get remaining(): number {
    this.maybeReset()
    return Math.max(0, this.limit - this.used)
  }
}

// ── Reconstruction planner (batch + dependency order) ────────────────────────────────────

export interface RebuildTask {
  id: string
  /** shards still needed to reach k */
  needed: number
  score: number
}

/**
 * Plan a batch of rebuilds under a budget: pick the highest-priority files, compute how
 * many shards each needs, and stop when the budget (in shard-rebuilds) is exhausted. Files
 * needing more shards than remain are partially planned (rebuild what fits).
 */
export function planRebuild(
  files: FileHealth[],
  shardBudget: number,
): { tasks: RebuildTask[]; plannedShards: number } {
  const ranked = files
    .map((f) => ({ f, p: priorityOf(f) }))
    .filter((x) => x.p.recoverable)
    .sort((a, b) => b.p.score - a.p.score)
  const tasks: RebuildTask[] = []
  let remaining = Math.max(0, shardBudget)
  for (const { f, p } of ranked) {
    if (remaining <= 0) break
    // restore full redundancy: n − survivors shards to re-encode
    const needed = Math.min(f.n - f.survivors, remaining)
    if (needed <= 0) continue
    tasks.push({ id: f.id, needed, score: p.score })
    remaining -= needed
  }
  return { tasks, plannedShards: shardBudget - remaining }
}

/** Order tasks so that files closest to unrecoverable come first (stable). */
export function orderTasks(tasks: RebuildTask[]): RebuildTask[] {
  return [...tasks].sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
}

// ── Scrub cadence (DR9) ─────────────────────────────────────────────────────────────────

export interface ScrubEntry {
  id: string
  /** last scrub, unix ms */
  lastScrub: number
  /** bit-rot sensitivity 0..1 (higher = scrub sooner) */
  sensitivity: number
}

/**
 * Compute the next scrub time for an entry: base interval scaled by sensitivity (higher
 * sensitivity → shorter interval). Returns the due timestamp.
 */
export function nextScrubAt(e: ScrubEntry, baseMs: number, now = Date.now): number {
  const sens = clamp01(e.sensitivity)
  const interval = baseMs * (1 - sens * 0.5) // 0.5×..1× base
  return e.lastScrub + interval
}

/** Select entries due for a scrub at `now`, oldest-due first. */
export function dueForScrub(entries: ScrubEntry[], baseMs: number, now = Date.now): ScrubEntry[] {
  return entries
    .filter((e) => nextScrubAt(e, baseMs, now) <= now)
    .sort((a, b) => nextScrubAt(a, baseMs, now) - nextScrubAt(b, baseMs, now))
}

/** Mark an entry scrubbed now. */
export function markScrubbed(e: ScrubEntry, now = Date.now): ScrubEntry {
  return { ...e, lastScrub: now }
}

/** Estimate the mean time to unrecoverable (MTTU) for a file at the current loss rate. */
export function mttrisk(f: FileHealth, lossRatePerSec: number): number {
  const margin = Math.max(0, marginOf(f))
  if (lossRatePerSec <= 0) return Infinity
  return margin / lossRatePerSec
}