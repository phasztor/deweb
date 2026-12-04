// Seed directory — the "living bootstrap list" (§5.6). A capped (~2k), consent-based,
// load-balanced, continuously-updated set of reliable peers a fresh node samples to bootstrap.
//
// Lineage: Bitcoin addr pool (cap 2500, random selection, timestamps) + Freenet seednodes
// (volunteer, "we need more to distribute load") + EIP-1459 signed DNS tree (authenticated,
// cacheable) + Tor consensus (signed, real-time). Consent + deficit weighting are the CHAPS twist.

export interface Seed {
  /** dialable address (multiaddr or host:port) */
  endpoint: string
  /** long-term identity, hex */
  pubkey: string
  /** opted in to serve as a seed (Freenet "be a seednode") */
  consented: boolean
  /** last successful contact, unix ms */
  lastSeen: number
  /** how many peers this seed has bootstrapped (contribution load) */
  served: number
}

export type Rng = () => number

export interface SampleOpts {
  n: number
  now?: number
  maxAgeMs?: number
  rng?: Rng
}

const DEFAULT_MAX_AGE = 3 * 24 * 3600 * 1000 // 3 days

export class SeedDirectory {
  private seeds = new Map<string, Seed>()
  constructor(public readonly cap = 2000) {}

  get size() {
    return this.seeds.size
  }

  upsert(s: Seed) {
    this.seeds.set(s.pubkey, s)
    if (this.seeds.size > this.cap) this.evictOne()
  }

  remove(pubkey: string) {
    this.seeds.delete(pubkey)
  }

  recordServed(pubkey: string) {
    const s = this.seeds.get(pubkey)
    if (s) s.served++
  }

  evictStale(now = Date.now(), maxAgeMs = DEFAULT_MAX_AGE) {
    for (const [k, s] of this.seeds) if (now - s.lastSeen > maxAgeMs) this.seeds.delete(k)
  }

  /** Deficit weight: a seed that has served fewer peers is more likely to be picked. */
  weight(s: Seed) {
    return 1 / (s.served + 1)
  }

  /** Weighted random sample WITHOUT replacement, filtered to consented + fresh seeds. */
  sample(opts: SampleOpts): Seed[] {
    const { n, now = Date.now(), maxAgeMs = DEFAULT_MAX_AGE, rng = Math.random } = opts
    const pool = [...this.seeds.values()].filter((s) => s.consented && now - s.lastSeen <= maxAgeMs)
    const out: Seed[] = []
    const k = Math.min(n, pool.length)
    for (let i = 0; i < k; i++) {
      const total = pool.reduce((a, s) => a + this.weight(s), 0)
      let r = rng() * total
      let idx = 0
      for (; idx < pool.length; idx++) {
        r -= this.weight(pool[idx])
        if (r <= 0) break
      }
      if (idx >= pool.length) idx = pool.length - 1
      out.push(pool[idx])
      pool.splice(idx, 1)
    }
    return out
  }

  /** Evict one: non-consented first, then least-recently-seen. */
  private evictOne() {
    let victim: string | null = null
    let best: [number, number] | null = null
    for (const [k, s] of this.seeds) {
      const key: [number, number] = [s.consented ? 1 : 0, s.lastSeen]
      if (!best || key[0] < best[0] || (key[0] === best[0] && key[1] < best[1])) {
        best = key
        victim = k
      }
    }
    if (victim) this.seeds.delete(victim)
  }
}