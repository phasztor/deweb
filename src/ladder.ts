// Phase 0 — the connectability ladder (SPEC R1–8). Race the rungs, return the first that
// connects, emit `rung_reached` (R24, local only). Rungs 1–5 race concurrently; 6–8 are
// fallbacks. ~20s budget then "relay-only".
//
// shortcut: only the rungs Trystero gives us (local/Nostr = 1/7) and QR (8) are real;
// timeouts and the race/escalate logic are complete, the exotic transports (mDNS/IPv6-LL/
// portmap/STUN/QUIC/TURN) are stubs that report "unavailable" until the native node lands in
// Phase 1. The ladder contract is what Phase 0 proves.
import type { InvitePayload } from './invite.js'
import { createDiscovery, type Peer } from './discovery.js'
import { race as raceTransports, roomOf, seedDefaults, type Connection } from './transports.js'

export type Rung = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8

export interface RungResult {
  rung: Rung
  transport: string
  peer?: Peer
}

export interface LadderOptions {
  /** total budget ms (default 20000) */
  budgetMs?: number
  /** per-rung timeout ms (default from SPEC R1) */
  timeouts?: Partial<Record<Rung, number>>
  /** discovery strategy for the rendezvous rungs (default 'nostr') */
  discovery?: string
  expectedPeerFp?: string
  /** called on each rung attempt (rung, outcome) — for metrics (R24) */
  onRung?: (rung: Rung, outcome: 'hit' | 'miss' | 'unavailable') => void
  /** test hook: skip real transports (rungs 1/7 report unavailable) — keeps unit tests offline */
  stub?: boolean
  /** consult the pluggable transport registry for rungs 2–6 (default false = legacy stubs) */
  useTransports?: boolean
  /** reorder/skip rungs from a detected network type (nettype.ts Classification) */
  netOrder?: { recommendedRungs: Rung[]; skipRungs: Rung[] }
}

const DEFAULT_TIMEOUTS: Record<Rung, number> = {
  1: 1500, 2: 1500, 3: 2000, 4: 3000, 5: 4000, 6: 0, 7: 0, 8: 0,
}

// Rungs served by the pluggable transport registry (2–6). 1/7 come from the discovery
// strategy (Trystero local + Nostr); 8 is the QR/OOB floor (the invite token itself).
const REGISTRY_RUNGS = new Set<Rung>([2, 3, 4, 5, 6])

function probeRung(rung: Rung, invite: InvitePayload, opts: LadderOptions): Promise<RungResult | null> {
  const t = opts.timeouts?.[rung] ?? DEFAULT_TIMEOUTS[rung]
  // rungs 2–6: consult the pluggable transport registry when enabled
  if (opts.useTransports && REGISTRY_RUNGS.has(rung)) {
    seedDefaults()
    return raceTransports(roomOf(invite), {
      budgetMs: t,
      timeouts: { [rung]: t } as any,
      onlyRung: rung,
      onResult: (r, _n, o) => opts.onRung?.(r, o),
    }).then((conn: Connection | null) =>
      conn ? { rung: conn.rung, transport: conn.transport } : null,
    )
  }
  if (rung === 8) {
    // QR/OOB: the invite token IS the out-of-band exchange; "connect" = the peer scans it.
    // A timeout of 0 disables the rung (used by tests to force relay-only).
    if (opts.timeouts?.[rung] === 0) {
      opts.onRung?.(rung, 'unavailable')
      return Promise.resolve(null)
    }
    opts.onRung?.(rung, 'hit')
    return Promise.resolve({ rung, transport: 'qr' })
  }
  if (rung === 1 || rung === 7) {
    if (opts.stub) {
      opts.onRung?.(rung, 'unavailable')
      return Promise.resolve(null)
    }
    // Both served by the discovery strategy (Trystero). The strategy's transport name
    // distinguishes local (rung 1) vs Nostr rendezvous (rung 7); we report rung 1 as the
    // "first success" for a same-LAN join and rung 7 for a brokered one.
    return new Promise((resolve) => {
      let done = false
      let stopHandle: (() => void) | null = null
      const finish = (r: RungResult | null, o: 'hit' | 'miss') => {
        if (done) return
        done = true
        if (stopHandle) stopHandle()
        opts.onRung?.(rung, o)
        resolve(r)
      }
      const timer = setTimeout(() => finish(null, 'miss'), t || 1)
      createDiscovery(opts.discovery ?? 'nostr')
        .start(invite, {
          onPeer: (peer) => {
            if (opts.expectedPeerFp && peer.fingerprint && peer.fingerprint !== opts.expectedPeerFp) return
            clearTimeout(timer)
            finish({ rung, transport: opts.discovery ?? 'nostr', peer }, 'hit')
          },
        })
        .then((h) => {
          stopHandle = h.stop
          if (done) h.stop()
        })
    })
  }
  // rungs 2–6: no real transport yet
  opts.onRung?.(rung, 'unavailable')
  return Promise.resolve(null)
}

/** Race the ladder. Returns the first rung that connects, or null (relay-only) on budget end. */
export async function connectLadder(invite: InvitePayload, opts: LadderOptions = {}): Promise<RungResult | null> {
  const budget = opts.budgetMs ?? 20000
  let order: Rung[] = [1, 7, 2, 3, 4, 5, 6, 8] // 1/7 race first (real), then 2–6, 8 floor
  // optional: reorder/skip rungs using a detected network type (nettype.ts)
  if (opts.netOrder) {
    const skip = new Set(opts.netOrder.skipRungs)
    order = [...opts.netOrder.recommendedRungs, ...order.filter((r) => !opts.netOrder!.recommendedRungs.includes(r) && !skip.has(r))]
  }
  const deadline = Date.now() + budget
  for (const rung of order) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) break
    const t = Math.min(opts.timeouts?.[rung] ?? DEFAULT_TIMEOUTS[rung] ?? remaining, remaining)
    const perRung = rung === 8 ? opts : { ...opts, timeouts: { ...opts.timeouts, [rung]: t } }
    const r = await probeRung(rung, invite, perRung)
    if (r) return r
  }
  return null // relay-only / declare LOST per R18
}