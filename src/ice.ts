// ICE-style candidate gathering + pairing — the core of a hole-punch (rungs 4/5).
//
// A direct WebRTC/QUIC connection needs two things the current code lacks: (1) a set of
// *candidates* for each side (host addresses + server-reflexive addresses from STUN), and
// (2) a *pairing* that orders the cross-product by priority so the fastest path (same LAN
// host↔host) is tried before a reflexive relay. This module is that pure core:
//
//   • gatherCandidates(probe)      → Candidate[] for one side (host + srflx)
//   • pairCandidates(a, b)         → CandidatePair[] ordered by RFC-8445-style priority
//   • bestPair(pairs)              → the single pair to try first
//
// Everything network-facing is injected (a `CandidateSource`), so the gathering, pairing,
// and priority math are fully unit-tested offline. Phase 1 wires a real STUN source; Phase 0
// proves the pairing contract.
//
// Priority follows the spirit of RFC 8445 §5.7: prefer host candidates (same LAN, lowest
// latency) over reflexive; prefer IPv6 over IPv4 within a type when both exist; break ties by
// a stable hash so both sides compute the same order without coordination.
//
// shortcut: priority is a deterministic formula, not the full RFC tie-breaker with component
// IDs and foundation strings; the ordering contract + pairing is what Phase 0 proves.
import { createHash } from 'node:crypto'

export type CandidateType = 'host' | 'srflx' | 'prflx' | 'relay'

export interface Candidate {
  /** foundation — groups equivalent candidates (same base, type, protocol) */
  foundation: string
  /** transport protocol */
  protocol: 'udp' | 'tcp'
  /** candidate type */
  type: CandidateType
  /** priority (higher = preferred), computed by `priorityOf` */
  priority: number
  /** address (ip or hostname) */
  address: string
  /** port */
  port: number
}

export interface CandidatePair {
  local: Candidate
  remote: Candidate
  /** pair priority = local.priority + remote.priority (higher = preferred) */
  priority: number
  /** true if the pair is a direct (non-relayed) path */
  direct: boolean
}

/** A source supplies one side's candidates; injectable so tests need no real STUN. */
export type CandidateSource = () => Promise<Candidate[]>

const TYPE_WEIGHT: Record<CandidateType, number> = {
  host: 100,
  prflx: 90,
  srflx: 80,
  relay: 10,
}

/** RFC-8445-style priority: type weight dominates, then IPv6 > IPv4, then a stable tie-break. */
export function priorityOf(type: CandidateType, address: string, protocol: 'udp' | 'tcp' = 'udp'): number {
  const isV6 = address.includes(':')
  const famBonus = isV6 ? 10 : 0
  const protoBonus = protocol === 'udp' ? 5 : 0
  const tie = stableHash(`${type}|${address}|${protocol}`) % 1000
  return TYPE_WEIGHT[type] * 1_000_000 + famBonus * 1_000 + protoBonus * 100 + tie
}

/** A small deterministic hash (FNV-1a 32-bit) for stable tie-breaking across peers. */
export function stableHash(s: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h >>> 0
}

/** Build a Candidate with a computed priority + foundation. */
export function makeCandidate(
  type: CandidateType,
  address: string,
  port: number,
  protocol: 'udp' | 'tcp' = 'udp',
): Candidate {
  return {
    foundation: `${type}|${protocol}|${address.replace(/\./g, '-')}`,
    protocol,
    type,
    priority: priorityOf(type, address, protocol),
    address,
    port,
  }
}

/** Gather one side's candidates from the injected source. Throws → empty list. */
export async function gatherCandidates(src: CandidateSource): Promise<Candidate[]> {
  try {
    const cs = await src()
    // de-dupe by foundation+port, keep highest priority
    const byKey = new Map<string, Candidate>()
    for (const c of cs) {
      const k = `${c.foundation}|${c.port}`
      const ex = byKey.get(k)
      if (!ex || c.priority > ex.priority) byKey.set(k, c)
    }
    return [...byKey.values()]
  } catch {
    return []
  }
}

/** Pair every local candidate with every remote candidate, ordered best-first. */
export function pairCandidates(local: Candidate[], remote: Candidate[]): CandidatePair[] {
  const pairs: CandidatePair[] = []
  for (const l of local) {
    for (const r of remote) {
      pairs.push({
        local: l,
        remote: r,
        priority: l.priority + r.priority,
        direct: l.type !== 'relay' && r.type !== 'relay',
      })
    }
  }
  pairs.sort((a, b) => b.priority - a.priority || stablePairKey(a).localeCompare(stablePairKey(b)))
  return pairs
}

function stablePairKey(p: CandidatePair): string {
  return `${p.local.foundation}|${p.remote.foundation}`
}

/** The single best pair to try first (highest priority). Null if either side is empty. */
export function bestPair(pairs: CandidatePair[]): CandidatePair | null {
  return pairs.length ? pairs[0] : null
}

/** A ready-made host-only source (useful for same-LAN Phase 0). */
export function hostSource(address: string, port: number, protocol: 'udp' | 'tcp' = 'udp'): CandidateSource {
  return () => Promise.resolve([makeCandidate('host', address, port, protocol)])
}

/** A ready-made STUN srflx source from a fixed reflexive address (Phase 1 wires real STUN). */
export function srflxSource(address: string, port: number, protocol: 'udp' | 'tcp' = 'udp'): CandidateSource {
  return () => Promise.resolve([makeCandidate('srflx', address, port, protocol)])
}

/** SHA-256 of a candidate list — lets two peers verify they computed the same pairing. */
export function pairingDigest(pairs: CandidatePair[]): string {
  const h = createHash('sha256')
  for (const p of pairs) h.update(stablePairKey(p))
  return h.digest('hex')
}