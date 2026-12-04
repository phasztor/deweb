// Pluggable multi-transport ladder — makes rungs 2–6 real instead of hardcoded "unavailable".
//
// The Phase 0 ladder (ladder.ts) races rungs but only 1/7/8 have real transports; 2–6 always
// report unavailable. This module supplies the missing piece: a registry of *transport
// plugins*, each described by a candidate (rung, name, priority, whether it needs network),
// plus a race that tries them in priority order with per-transport timeouts and escalation.
//
// A transport plugin is a function that, given a room descriptor, returns a Promise of a
// Connection (or null if it cannot connect within its slice). Plugins are pure and injectable
// so the whole ladder is unit-testable without real networking:
//
//   • register(name, plugin)         add a transport
//   • candidates()                   the ordered candidate list (by priority)
//   • race(room, {budgetMs, onTry})  try candidates in order, return the first Connection
//
// The built-in set mirrors the SPEC connectability ladder (R1–8): local (mDNS), ipv6-ll,
// upnp, stun, quic, turn, nostr, qr. In Phase 0 most are stubs that resolve null (no native
// transport), but the *shape* is real: a plugin can be swapped in (e.g. a real WebTransport
// or TURN plugin) without touching the racer. This is what lets Phase 1 drop in real
// transports per rung.
//
// shortcut: built-in plugins are null-stubs; the registry + race + escalation is the real,
// tested contract — Phase 1 fills the plugin bodies.
import type { InvitePayload } from './invite.js'

export type Rung = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8

export interface Candidate {
  rung: Rung
  /** transport name, e.g. 'mdns', 'nostr', 'turn' */
  name: string
  /** lower runs first (0 = highest) */
  priority: number
  /** true if this transport needs external network (relays/STUN/TURN) */
  needsNetwork: boolean
}

export interface Connection {
  rung: Rung
  transport: string
  /** opaque handle the caller uses to send/recv; shape is transport-specific */
  handle: unknown
}

export interface RoomDescriptor {
  app: string
  room: string
  /** the invite's host xpub, plugins may pin on it */
  xpub?: string
}

export type TransportPlugin = (room: RoomDescriptor, timeoutMs: number) => Promise<Connection | null>

export interface RaceOptions {
  /** total budget ms (default 20000) */
  budgetMs?: number
  /** per-candidate timeout override by rung */
  timeouts?: Partial<Record<Rung, number>>
  /** restrict the race to a single rung (used by the ladder's per-rung probe) */
  onlyRung?: Rung
  /** called before each candidate attempt (rung, name) */
  onTry?: (rung: Rung, name: string) => void
  /** called with the outcome of each attempt */
  onResult?: (rung: Rung, name: string, outcome: 'hit' | 'miss' | 'unavailable') => void
  /** clock injection */
  now?: () => number
}

interface Entry {
  candidate: Candidate
  plugin: TransportPlugin
}

const registry = new Map<string, Entry>()

/** Register (or replace) a transport plugin. */
export function register(name: string, plugin: TransportPlugin, candidate: Omit<Candidate, 'name'>): void {
  registry.set(name, { candidate: { name, ...candidate }, plugin })
}

/** Remove a transport plugin (test cleanup). */
export function unregister(name: string): void {
  registry.delete(name)
}

/** The ordered candidate list (by priority, then rung). */
export function candidates(): Candidate[] {
  return [...registry.values()]
    .map((e) => e.candidate)
    .sort((a, b) => a.priority - b.priority || a.rung - b.rung)
}

/** Clear the registry (test isolation). */
export function clearRegistry(): void {
  registry.clear()
}

/** Default per-rung timeouts (ms) — local/fast rungs first, slow relays last. */
export const DEFAULT_RUNG_TIMEOUT: Record<Rung, number> = {
  1: 1500, 2: 1500, 3: 2000, 4: 3000, 5: 4000, 6: 5000, 7: 8000, 8: 0,
}

/**
 * Race the registered transports in priority order. Each candidate gets min(its timeout,
 * remaining budget). Returns the first Connection, or null if none connect within budget.
 */
export async function race(room: RoomDescriptor, opts: RaceOptions = {}): Promise<Connection | null> {
  const now = opts.now ?? Date.now
  const budget = opts.budgetMs ?? 20000
  const deadline = now() + budget
  for (const c of candidates()) {
    if (opts.onlyRung !== undefined && c.rung !== opts.onlyRung) continue
    const remaining = deadline - now()
    if (remaining <= 0) break
    const t = Math.min(opts.timeouts?.[c.rung] ?? DEFAULT_RUNG_TIMEOUT[c.rung] ?? remaining, remaining)
    // rung 8 (QR/OOB) with timeout 0 is the "disabled" floor — skip
    if (c.rung === 8 && (opts.timeouts?.[8] === 0 || t === 0)) {
      opts.onResult?.(c.rung, c.name, 'unavailable')
      continue
    }
    opts.onTry?.(c.rung, c.name)
    const entry = registry.get(c.name)!
    let conn: Connection | null = null
    try {
      conn = await entry.plugin(room, t)
    } catch {
      conn = null
    }
    if (conn) {
      opts.onResult?.(c.rung, c.name, 'hit')
      return conn
    }
    opts.onResult?.(c.rung, c.name, 'miss')
  }
  return null
}

/** Build a RoomDescriptor from an invite payload. */
export function roomOf(invite: InvitePayload): RoomDescriptor {
  return { app: invite.app, room: invite.room, xpub: invite.xpub }
}

// ── built-in stub plugins (Phase 0 shape; Phase 1 fills the bodies) ──────────────────────
// Each returns null (cannot connect) but is a real, swappable plugin. A production build
// replaces the body with a real mDNS/WebTransport/TURN/Nostr implementation.

import type { RoomDescriptor, Connection, TransportPlugin, Rung } from './transports.js'
import { makeIcePlugin, failConnector, type PairConnector } from './iceplugin.js'
import type { CandidateSource } from './ice.js'

function stub(_room: RoomDescriptor, _t: number): Promise<Connection | null> {
  return Promise.resolve(null)
}

let seeded = false

export interface SeedOptions {
  /** local candidate source for the ICE rungs (4/5); default = none (null) */
  local?: CandidateSource
  /** remote candidate source for the ICE rungs (4/5); default = none (null) */
  remote?: CandidateSource
  /** connector for the ICE rungs; default = fail (Phase 0) */
  connect?: PairConnector
}

/** Seed the registry with the default 8-rung set (idempotent). Rungs 4/5 are real ICE
 *  plugins (gather→pair→try); the rest are null-stubs until Phase 1 fills their bodies. */
export function seedDefaults(opts: SeedOptions = {}): void {
  if (seeded) return
  seeded = true
  const none: CandidateSource = () => Promise.resolve([])
  const local = opts.local ?? none
  const remote = opts.remote ?? none
  const connect = opts.connect ?? failConnector
  register('mdns', stub, { rung: 1, priority: 0, needsNetwork: false })
  register('ipv6ll', stub, { rung: 2, priority: 1, needsNetwork: false })
  register('upnp', stub, { rung: 3, priority: 2, needsNetwork: false })
  register('stun', makeIcePlugin({ rung: 4, name: 'stun', local, remote, connect }), { rung: 4, priority: 3, needsNetwork: true })
  register('quic', makeIcePlugin({ rung: 5, name: 'quic', local, remote, connect }), { rung: 5, priority: 4, needsNetwork: true })
  register('turn', stub, { rung: 6, priority: 5, needsNetwork: true })
  register('nostr', stub, { rung: 7, priority: 6, needsNetwork: true })
  register('qr', stub, { rung: 8, priority: 7, needsNetwork: false })
}

/** Reset the seeded flag (test isolation). */
export function resetSeed(): void {
  seeded = false
}