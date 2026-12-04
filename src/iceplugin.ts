// ICE transport plugin — turns the candidate/pairing core (ice.ts) into a real ladder plugin.
//
// The registry (transports.ts) and the pairing core (ice.ts) are both done; nothing connects
// them. This module is that bridge: `makeIcePlugin` builds a TransportPlugin that, for a given
// rung, gathers local + remote candidates from injected sources, pairs them, and tries the
// best pair via an injected `connect(pair)` function. In Phase 0 `connect` is a stub that
// reports failure (no native ICE), but the gather→pair→try→escalate flow is real and tested;
// Phase 1 drops in a real UDP/QUIC connect.
//
// Why a factory (not a singleton): each rung (4 = STUN, 5 = QUIC) has its own candidate
// sources and connect fn, so the plugin is parameterised. The registry stores the produced
// plugin under a name.
//
// shortcut: connect() is injected and stubbed in Phase 0; the gather/pair/try contract is
// what this proves — Phase 1 supplies a real socket connect.
import type { RoomDescriptor, Connection, TransportPlugin, Rung } from './transports.js'
import {
  gatherCandidates,
  pairCandidates,
  type Candidate,
  type CandidatePair,
  type CandidateSource,
} from './ice.js'

/** Try to connect over a specific candidate pair. Returns a Connection handle or null. */
export type PairConnector = (pair: CandidatePair, timeoutMs: number) => Promise<unknown | null>

export interface IcePluginOptions {
  rung: Rung
  /** transport name reported in the Connection, e.g. 'stun' or 'quic' */
  name: string
  /** local candidate source (host addresses, etc.) */
  local: CandidateSource
  /** remote candidate source (the peer's candidates, from signaling) */
  remote: CandidateSource
  /** connect over the best pair; return a handle or null */
  connect: PairConnector
  /** max pairs to try before giving up (default 3) */
  maxPairs?: number
}

/**
 * Build a TransportPlugin that gathers, pairs, and tries the best N pairs. Returns the first
 * Connection whose handle is non-null, else null (so the ladder escalates to the next rung).
 */
export function makeIcePlugin(opts: IcePluginOptions): TransportPlugin {
  const maxPairs = opts.maxPairs ?? 3
  return async (room: RoomDescriptor, timeoutMs: number): Promise<Connection | null> => {
    // gather both sides (room may carry the peer's candidates in future; sources are injected)
    const [local, remote] = await Promise.all([gatherCandidates(opts.local), gatherCandidates(opts.remote)])
    if (!local.length || !remote.length) return null
    const pairs = pairCandidates(local, remote)
    const perPair = Math.max(1, Math.floor(timeoutMs / Math.min(maxPairs, pairs.length)))
    for (const pair of pairs.slice(0, maxPairs)) {
      let handle: unknown | null = null
      try {
        handle = await opts.connect(pair, perPair)
      } catch {
        handle = null
      }
      if (handle) {
        return { rung: opts.rung, transport: opts.name, handle }
      }
    }
    return null
  }
}

/** A connector that always fails (Phase 0 stub) — the gather/pair flow still runs. */
export const failConnector: PairConnector = () => Promise.resolve(null)

/** A connector that always succeeds with a synthetic handle (tests / Phase 1 fake). */
export function okConnector(tag = 'ok'): PairConnector {
  return (pair) => Promise.resolve({ tag, local: pair.local.address, remote: pair.remote.address })
}

/** Build a host↔host ICE plugin (same-LAN Phase 0 shape) with an injected connector. */
export function makeHostIcePlugin(
  rung: Rung,
  name: string,
  localAddr: string,
  localPort: number,
  remoteAddr: string,
  remotePort: number,
  connect: PairConnector,
): TransportPlugin {
  return makeIcePlugin({
    rung,
    name,
    local: () => Promise.resolve([{ foundation: 'host|udp|local', protocol: 'udp' as const, type: 'host' as const, priority: 1, address: localAddr, port: localPort }]),
    remote: () => Promise.resolve([{ foundation: 'host|udp|remote', protocol: 'udp' as const, type: 'host' as const, priority: 1, address: remoteAddr, port: remotePort }]),
    connect,
  })
}

/** Describe a candidate pair for logging (no secrets). */
export function describePair(pair: CandidatePair): string {
  const c = (x: Candidate) => `${x.type} ${x.address}:${x.port}/${x.protocol}`
  return `${c(pair.local)} <-> ${c(pair.remote)} (prio ${pair.priority}, ${pair.direct ? 'direct' : 'relayed'})`
}