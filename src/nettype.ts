// Network-type / NAT detection — decides which rung of the connectability ladder to try first.
//
// A brand-new device on an unknown network should not blindly race every rung from the top:
// some environments make whole classes of transport impossible (UDP-blocked → no QUIC/STUN;
// symmetric NAT / CGNAT → no direct hole-punch; IPv6-only → no IPv4 STUN). Detecting the
// environment lets the ladder *order* its attempts and skip the dead ones, which is the
// difference between connecting in 2s and giving up after a 20s budget.
//
// This module is pure + injectable: a `NetProbe` supplies raw observations (has IPv4, has
// IPv6, UDP reachable, STUN reflexive reachable, mDNS seen, UPnP available) and `classify`
// turns them into a `NetType` + an ordered `recommendedRungs` list. No real sockets here —
// the probe is injected, so the whole decision procedure is unit-tested offline.
//
// The 8-rung SPEC ladder is mapped to network types:
//   OPEN / FULL_CONE   → 1,2,3,4,5,6,7,8 (everything)
//   SYMMETRIC_NAT      → 3,6,7,8 (skip direct STUN/QUIC hole-punch; go TURN/relay)
//   CGNAT / DOUBLE_NAT → 6,7,8 (carrier NAT: relay only)
//   UDP_BLOCKED        → 6,7,8 (no UDP transports; TURN-TCP/relay)
//   IPV6_ONLY          → 2,5,7,8 (IPv6 link-local + QUIC; no IPv4 STUN)
//   CAPTIVE_PORTAL     → 8 (out-of-band QR; the portal blocks everything else)
//   DNS_BLOCKED        → 7,8 (relay by IP / QR)
//   UNKNOWN            → 1..8 (full race)
//
// shortcut: classification is a decision table over injected observations; a production build
// fills NetProbe with real STUN/mDNS/UPnP results, but the table + ordering is what Phase 0
// proves and Phase 1 reuses.
import type { Rung } from './transports.js'

export type NetType =
  | 'OPEN'
  | 'FULL_CONE'
  | 'SYMMETRIC_NAT'
  | 'CGNAT'
  | 'UDP_BLOCKED'
  | 'IPV6_ONLY'
  | 'CAPTIVE_PORTAL'
  | 'DNS_BLOCKED'
  | 'UNKNOWN'

/** Raw observations a probe collects about the local network. */
export interface NetObservation {
  hasIPv4: boolean
  hasIPv6: boolean
  /** a UDP socket can reach the internet (STUN/QUIC possible) */
  udpReachable: boolean
  /** a STUN server returned a server-reflexive candidate */
  stunReflexive: boolean
  /** an mDNS responder was seen on the LAN */
  mdnsSeen: boolean
  /** UPnP/NAT-PMP/PCP port mapping is available */
  upnpAvailable: boolean
  /** an HTTP request was intercepted/redirected (captive portal) */
  captivePortal: boolean
  /** DNS resolution fails but IP literals work */
  dnsBlocked: boolean
}

/** A probe supplies observations; injectable so tests need no real network. */
export type NetProbe = () => Promise<NetObservation>

export interface Classification {
  type: NetType
  /** rungs to try, best-first (subset of 1..8) */
  recommendedRungs: Rung[]
  /** rungs that are known-impossible in this environment (skip them) */
  skipRungs: Rung[]
  /** one-line human reason */
  reason: string
}

const ALL: Rung[] = [1, 2, 3, 4, 5, 6, 7, 8]

/** The decision table: ordered rules, first match wins. */
interface Rule {
  when: (o: NetObservation) => boolean
  type: NetType
  rungs: Rung[]
  reason: string
}

const RULES: Rule[] = [
  {
    when: (o) => o.captivePortal,
    type: 'CAPTIVE_PORTAL',
    rungs: [8],
    reason: 'captive portal intercepts HTTP — only out-of-band QR works',
  },
  {
    when: (o) => !o.hasIPv4 && o.hasIPv6,
    type: 'IPV6_ONLY',
    rungs: [2, 5, 7, 8],
    reason: 'IPv6-only network — IPv4 STUN/TURN unusable',
  },
  {
    when: (o) => !o.udpReachable,
    type: 'UDP_BLOCKED',
    rungs: [6, 7, 8],
    reason: 'UDP blocked — QUIC/STUN/hole-punch impossible; TURN-TCP/relay only',
  },
  {
    when: (o) => o.dnsBlocked,
    type: 'DNS_BLOCKED',
    rungs: [7, 8],
    reason: 'DNS blocked — relay by IP literal or QR',
  },
  {
    when: (o) => o.hasIPv4 && !o.stunReflexive && o.upnpAvailable,
    type: 'CGNAT',
    rungs: [6, 7, 8],
    reason: 'no STUN reflexive + no port map — carrier NAT, relay only',
  },
  {
    when: (o) => o.hasIPv4 && o.stunReflexive && !o.upnpAvailable,
    type: 'SYMMETRIC_NAT',
    rungs: [3, 6, 7, 8],
    reason: 'symmetric NAT — direct hole-punch unreliable; prefer TURN/relay',
  },
  {
    when: (o) => o.hasIPv4 && o.stunReflexive,
    type: 'FULL_CONE',
    rungs: [1, 2, 3, 4, 5, 6, 7, 8],
    reason: 'STUN reflexive + open — full ladder available',
  },
  {
    when: (o) => o.hasIPv4 && o.mdnsSeen,
    type: 'OPEN',
    rungs: [1, 2, 3, 4, 5, 6, 7, 8],
    reason: 'mDNS peer visible on LAN — start local, fall back through the ladder',
  },
]

/** Classify observations into a NetType + recommended/skip rung sets. First matching rule wins. */
export function classify(o: NetObservation): Classification {
  for (const r of RULES) {
    if (r.when(o)) {
      const skipRungs = ALL.filter((x) => !r.rungs.includes(x))
      return { type: r.type, recommendedRungs: r.rungs, skipRungs, reason: r.reason }
    }
  }
  return { type: 'UNKNOWN', recommendedRungs: ALL, skipRungs: [], reason: 'no observations matched — full race' }
}

/** Probe + classify in one call. */
export async function detect(probe: NetProbe): Promise<Classification> {
  let obs: NetObservation
  try {
    obs = await probe()
  } catch {
    return { type: 'UNKNOWN', recommendedRungs: ALL, skipRungs: [], reason: 'probe failed — full race' }
  }
  return classify(obs)
}

/**
 * Reorder a candidate rung list so the recommended rungs come first (in their given order),
 * then the rest. Used by the ladder to prioritise the network-appropriate transports.
 */
export function prioritize(rungs: Rung[], rec: Rung[]): Rung[] {
  const recSet = new Set(rec)
  const first = rec.filter((r) => rungs.includes(r))
  const rest = rungs.filter((r) => !recSet.has(r))
  return [...first, ...rest]
}

/** A default probe that reports "unknown" by throwing — callers inject a real one. */
export const unknownProbe: NetProbe = () => Promise.reject(new Error('no probe'))

/** Build an observation with sensible defaults; override only what a probe knows. */
export function obs(partial: Partial<NetObservation>): NetObservation {
  return {
    hasIPv4: true,
    hasIPv6: false,
    udpReachable: true,
    stunReflexive: true,
    mdnsSeen: false,
    upnpAvailable: false,
    captivePortal: false,
    dnsBlocked: false,
    ...partial,
  }
}