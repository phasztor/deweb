// Transport plugin wiring — turns mDNS discovery and STUN gathering into real ladder plugins.
//
// transports.ts seedDefaults registers null-stubs for rungs 1 (mDNS) and 4 (STUN). The
// mdns.ts / stun.ts / ice.ts modules are done but not exposed as TransportPlugins. This
// module builds those plugins from injected transports, so the ladder can actually use them:
//
//   • makeMdnsPlugin: a rung-1 plugin that queries mDNS for a _chaps._udp.local. peer and
//     returns a Connection whose handle is the discovered instance (address:port)
//   • makeStunPlugin: a rung-4 plugin that gathers srflx candidates via STUN and returns a
//     Connection whose handle is the candidate list (for the ICE pairer)
//   • registerLanPlugins: register both into the registry in one call
//
// Everything is injected (MdnsTransport, StunTransport, a clock), so the plugins are fully
// unit-tested offline with the fakes. Phase 1 passes real dgram transports; Phase 0 proves
// the plugin contract that makes rungs 1 and 4 real instead of "unavailable".
//
// shortcut: the mDNS plugin resolves the first discovered peer and returns; a production
// build would keep listening and re-resolve on peer churn, but the one-shot contract is what
// Phase 0 proves.
import type { RoomDescriptor, Connection, TransportPlugin, Rung } from './transports.js'
import { register } from './transports.js'
import {
  MdnsDiscovery,
  SERVICE_TYPE,
  type MdnsTransport,
  type CachedInstance,
  type ServiceRecord,
} from './mdns.js'
import {
  gatherWithRetry,
  toSrflxCandidates,
  type StunTransport,
  type ReflexiveResult,
} from './stun.js'
import type { Candidate } from './ice.js'

export interface MdnsPluginOptions {
  /** mDNS transport (injected; FakeMdnsTransport in tests) */
  transport: MdnsTransport
  /** service type to discover (default _chaps._udp.local.) */
  serviceType?: string
  /** how long to wait for a peer before giving up (ms, default 3000) */
  waitMs?: number
  /** poll interval while waiting (ms, default 200) */
  pollMs?: number
  now?: () => number
}

/**
 * Build a rung-1 mDNS transport plugin. On invoke it queries for the service type and waits
 * up to `waitMs` for a complete peer instance to appear, then returns a Connection whose
 * handle is that instance. Returns null if no peer is found in time (ladder escalates).
 */
export function makeMdnsPlugin(opts: MdnsPluginOptions): TransportPlugin {
  const serviceType = opts.serviceType ?? SERVICE_TYPE
  const waitMs = opts.waitMs ?? 3000
  const pollMs = opts.pollMs ?? 200
  return (_room: RoomDescriptor, timeoutMs: number): Promise<Connection | null> => {
    const budget = Math.min(timeoutMs || waitMs, waitMs)
    return new Promise<Connection | null>((resolve) => {
      const discovery = new MdnsDiscovery({ serviceType, transport: opts.transport, now: opts.now })
      let settled = false
      const finish = (c: Connection | null) => {
        if (settled) return
        settled = true
        discovery.stop()
        resolve(c)
      }
      discovery.onDiscover = (inst: CachedInstance) => {
        finish({ rung: 1, transport: 'mdns', handle: inst })
      }
      discovery.start()
      // poll the cache as a fallback (discovery.onDiscover should fire, but be safe)
      const iv = setInterval(() => {
        const list = discovery.list()
        if (list.length) {
          clearInterval(iv)
          finish({ rung: 1, transport: 'mdns', handle: list[0] })
        }
      }, pollMs)
      setTimeout(() => {
        clearInterval(iv)
        finish(null)
      }, budget)
    })
  }
}

export interface StunPluginOptions {
  /** STUN transport (injected; FakeStunTransport in tests) */
  transport: StunTransport
  /** STUN servers to query */
  servers: Array<{ host: string; port: number }>
  /** per-request timeout ms (default 2000) */
  timeoutMs?: number
  /** attempts per server (default 2) */
  attempts?: number
  now?: () => number
  random?: () => number
}

/**
 * Build a rung-4 STUN transport plugin. On invoke it gathers srflx candidates via STUN and
 * returns a Connection whose handle is the candidate list. Returns null if no srflx is
 * obtained (no STUN reachable / UDP blocked → ladder escalates to TURN/relay).
 */
export function makeStunPlugin(opts: StunPluginOptions): TransportPlugin {
  return (_room: RoomDescriptor, timeoutMs: number): Promise<Connection | null> => {
    const budget = Math.min(timeoutMs || opts.timeoutMs || 2000, opts.timeoutMs ?? 2000)
    return gatherWithRetry({
      servers: opts.servers,
      transport: opts.transport,
      timeoutMs: budget,
      attempts: opts.attempts,
      now: opts.now,
      random: opts.random,
    }).then((results: ReflexiveResult[]) => {
      if (!results.length) return null
      const candidates: Candidate[] = toSrflxCandidates(results)
      return { rung: 4, transport: 'stun', handle: candidates }
    })
  }
}

/** Register the mDNS + STUN plugins into the ladder registry under their default names. */
export function registerLanPlugins(opts: { mdns: MdnsPluginOptions; stun: StunPluginOptions }): void {
  register('mdns', makeMdnsPlugin(opts.mdns), { rung: 1, priority: 0, needsNetwork: false })
  register('stun', makeStunPlugin(opts.stun), { rung: 4, priority: 3, needsNetwork: true })
}

/** Build a Connection from a discovered mDNS instance (for callers that already have one). */
export function mdnsConnection(inst: CachedInstance): Connection {
  return { rung: 1, transport: 'mdns', handle: inst }
}

/** Extract the address:port string from an mDNS Connection handle. */
export function mdnsEndpoint(conn: Connection): string | null {
  const h = conn.handle as CachedInstance | undefined
  return h && h.address ? `${h.address}:${h.port}` : null
}

/** Extract the srflx candidate list from a STUN Connection handle. */
export function stunCandidates(conn: Connection): Candidate[] {
  return (conn.handle as Candidate[] | undefined) ?? []
}

/** Pick the best srflx candidate (highest priority) from a STUN Connection. */
export function bestSrflx(conn: Connection): Candidate | null {
  const cs = stunCandidates(conn)
  if (!cs.length) return null
  return cs.reduce((a, b) => (b.priority > a.priority ? b : a))
}

/** Describe an mDNS Connection for logging. */
export function describeMdns(conn: Connection): string {
  const ep = mdnsEndpoint(conn)
  return ep ? `mdns peer ${ep}` : 'mdns peer (no endpoint)'
}

/** Describe a STUN Connection for logging. */
export function describeStun(conn: Connection): string {
  const cs = stunCandidates(conn)
  return `stun srflx x${cs.length}`
}

/** A no-op mDNS transport for tests that want a plugin that never finds a peer. */
export function emptyMdnsTransport(): MdnsTransport {
  return {
    query: () => {},
    respond: () => {},
    onRecords: () => {},
  }
}

/** A no-op STUN transport for tests that want a plugin that never gets srflx. */
export function emptyStunTransport(): StunTransport {
  return {
    send: () => {},
    onDatagram: () => {},
    close: () => {},
  }
}

// ── Orchestrator: the full LAN connect sequence ─────────────────────────────────────────

export interface OrchestratorOptions {
  mdns: MdnsTransport
  stun: StunTransport
  stunServers: Array<{ host: string; port: number }>
  serviceType?: string
  /** connect fn over an ICE pair (injected; stub in Phase 0) */
  connect: (local: Candidate, remote: Candidate) => Promise<boolean>
  /** per-step timeouts */
  mdnsWaitMs?: number
  stunTimeoutMs?: number
  now?: () => number
  random?: () => number
}

export interface StepLog {
  step: 'mdns' | 'stun' | 'pair' | 'connect' | 'done'
  ok: boolean
  detail: string
}

export interface OrchestratorResult {
  connected: boolean
  peer: CachedInstance | null
  local: Candidate[]
  remote: Candidate | null
  log: StepLog[]
}

/**
 * Run the full zero-config LAN connect sequence:
//   1. mDNS discovery → find a peer instance
//   2. STUN gather → local srflx candidates
//   3. ICE pair → order local×remote candidates
//   4. connect → try each pair until one works
// Returns a detailed step log so a caller can see exactly where it failed. This is the
// single high-level call a joiner makes; it composes the mDNS/STUN/ICE plugins.
 */
export async function lanConnectSequence(opts: OrchestratorOptions): Promise<OrchestratorResult> {
  const log: StepLog[] = []
  const serviceType = opts.serviceType ?? SERVICE_TYPE

  // 1. mDNS discovery
  const mdnsConn = await makeMdnsPlugin({
    transport: opts.mdns,
    serviceType,
    waitMs: opts.mdnsWaitMs,
    now: opts.now,
  })({ app: 'chaps', room: 'demo' }, opts.mdnsWaitMs ?? 3000)
  if (!mdnsConn) {
    log.push({ step: 'mdns', ok: false, detail: 'no peer discovered' })
    return { connected: false, peer: null, local: [], remote: null, log }
  }
  const peer = mdnsConn.handle as CachedInstance
  log.push({ step: 'mdns', ok: true, detail: `found ${peer.address}:${peer.port}` })

  // 2. STUN gather
  const stunConn = await makeStunPlugin({
    transport: opts.stun,
    servers: opts.stunServers,
    timeoutMs: opts.stunTimeoutMs,
    now: opts.now,
    random: opts.random,
  })({ app: 'chaps', room: 'demo' }, opts.stunTimeoutMs ?? 2000)
  const local: Candidate[] = stunConn ? stunCandidates(stunConn) : []
  log.push({ step: 'stun', ok: local.length > 0, detail: `${local.length} srflx candidates` })

  // 3. ICE pair (local import to avoid init cycle)
  const { pairCandidates } = await import('./ice.js')
  const remote: Candidate[] = [{
    foundation: `host|${peer.address}`,
    protocol: 'udp',
    type: 'host',
    priority: 100_000_000,
    address: peer.address,
    port: peer.port,
  }]
  const pairs = pairCandidates(local.length ? local : remote, remote)
  log.push({ step: 'pair', ok: pairs.length > 0, detail: `${pairs.length} pairs` })

  // 4. connect
  for (const p of pairs) {
    let ok = false
    try {
      ok = await opts.connect(p.local, p.remote)
    } catch {
      ok = false
    }
    if (ok) {
      log.push({ step: 'connect', ok: true, detail: `${p.local.type}->${p.remote.type}` })
      log.push({ step: 'done', ok: true, detail: 'connected' })
      return { connected: true, peer, local, remote: p.remote, log }
    }
  }
  log.push({ step: 'connect', ok: false, detail: 'all pairs failed' })
  return { connected: false, peer, local, remote: null, log }
}

/** Render a step log as a human-readable multi-line string. */
export function describeSteps(log: StepLog[]): string {
  const icon = (ok: boolean) => (ok ? '✓' : '✗')
  return log.map((s) => `${icon(s.ok)} ${s.step}: ${s.detail}`).join('\n')
}

export interface PluginHostOptions {
  mdns: MdnsTransport
  stun: StunTransport
  stunServers: Array<{ host: string; port: number }>
  serviceType?: string
  connect?: (local: Candidate, remote: Candidate) => Promise<boolean>
  mdnsWaitMs?: number
  stunTimeoutMs?: number
  now?: () => number
  random?: () => number
}

/**
 * PluginHost is the long-lived object a joiner holds: it runs the connect sequence on demand
 * and remembers the last result. `connect()` runs the sequence; `last()` returns the previous
 * result; `dispose()` clears state. It is the stateful wrapper around lanConnectSequence.
 */
export class PluginHost {
  private readonly opts: PluginHostOptions
  private lastResult: OrchestratorResult | null = null

  constructor(opts: PluginHostOptions) {
    this.opts = opts
  }

  async connect(): Promise<OrchestratorResult> {
    this.lastResult = await lanConnectSequence({
      ...this.opts,
      connect: this.opts.connect ?? (() => Promise.resolve(false)),
    })
    return this.lastResult
  }

  last(): OrchestratorResult | null {
    return this.lastResult
  }

  dispose(): void {
    this.lastResult = null
  }
}

/** Build a PluginHost backed by fakes (tests / a same-process demo). */
export function fakePluginHost(self?: { address: string; port: number }): {
  host: PluginHost
  emitPeer: (records: ServiceRecord[]) => void
  answerStun: () => void
} {
  const mdns = new (class {
    private h: ((r: ServiceRecord[]) => void) | null = null
    query() {}
    respond() {}
    onRecords(h: (r: ServiceRecord[]) => void) { this.h = h }
    emit(r: ServiceRecord[]) { this.h?.(r) }
  })()
  let stunReq: { host: string; data: Uint8Array } | null = null
  const stun = emptyStunTransport()
  const origSend = stun.send
  stun.send = (host, _port, data) => { stunReq = { host, data }; origSend.call(stun, host, _port, data) }
  let stunHandler: ((h: string, d: Uint8Array) => void) | null = null
  stun.onDatagram = (h) => (stunHandler = h)
  const host = new PluginHost({
    mdns: mdns as any,
    stun,
    stunServers: [{ host: 'stun.test', port: 3478 }],
    self,
    connect: () => Promise.resolve(true),
  } as any)
  return {
    host,
    emitPeer: (r) => mdns.emit(r),
    answerStun: () => {
      if (!stunReq) return
      const req = stunReq.data
      const tid = [...req.subarray(8, 20)].map((b) => b.toString(16).padStart(2, '0')).join('')
      void import('./stun.js').then(({ encodeMessage, encodeAddress, BINDING_SUCCESS, ATTR_XOR_MAPPED }) => {
        const resp = encodeMessage(BINDING_SUCCESS, tid, [
          { type: ATTR_XOR_MAPPED, value: encodeAddress({ family: 'IPv4', address: '203.0.113.9', port: 5000 }, true) },
        ])
        stunHandler?.(stunReq!.host, resp)
      })
    },
  }
}

/** True if two IPv4 addresses are in the same /24 (a cheap same-LAN heuristic). */
export function sameLan24(a: string, b: string): boolean {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  if (pa.length !== 4 || pb.length !== 4) return false
  return pa[0] === pb[0] && pa[1] === pb[1] && pa[2] === pb[2]
}

/**
 * Fast path: if mDNS yields a peer on the same /24 as us, skip STUN entirely and connect
 * directly over the host candidate. Falls back to the full sequence otherwise. This is the
 * common case for the laptop↔phone LAN test and avoids any external dependency.
 */
export async function lanConnectFast(
  opts: OrchestratorOptions & { selfAddress: string },
): Promise<OrchestratorResult> {
  const log: StepLog[] = []
  const mdnsConn = await makeMdnsPlugin({
    transport: opts.mdns,
    serviceType: opts.serviceType ?? SERVICE_TYPE,
    waitMs: opts.mdnsWaitMs,
    now: opts.now,
  })({ app: 'chaps', room: 'demo' }, opts.mdnsWaitMs ?? 3000)
  if (!mdnsConn) {
    log.push({ step: 'mdns', ok: false, detail: 'no peer discovered' })
    return { connected: false, peer: null, local: [], remote: null, log }
  }
  const peer = mdnsConn.handle as CachedInstance
  log.push({ step: 'mdns', ok: true, detail: `found ${peer.address}:${peer.port}` })

  const remote: Candidate = {
    foundation: `host|${peer.address}`,
    protocol: 'udp',
    type: 'host',
    priority: 100_000_000,
    address: peer.address,
    port: peer.port,
  }
  const local: Candidate = {
    foundation: `host|${opts.selfAddress}`,
    protocol: 'udp',
    type: 'host',
    priority: 100_000_000,
    address: opts.selfAddress,
    port: 0,
  }

  if (sameLan24(opts.selfAddress, peer.address)) {
    log.push({ step: 'stun', ok: true, detail: 'skipped (same /24)' })
    let ok = false
    try {
      ok = await opts.connect(local, remote)
    } catch {
      ok = false
    }
    log.push({ step: 'connect', ok, detail: 'direct host candidate' })
    return { connected: ok, peer, local: [local], remote: ok ? remote : null, log }
  }
  // different subnet → full sequence
  return lanConnectSequence(opts)
}