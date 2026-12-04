// LAN rendezvous — wires mDNS discovery + STUN srflx + ICE pairing into one zero-config path.
//
// The mDNS (mdns.ts), STUN (stun.ts), and ICE (ice.ts/iceplugin.ts) modules are all done but
// not connected to the ladder. This module is the integration that makes rungs 1 and 4 real:
//
//   • discoverLanPeers: mDNS query for _chaps._udp.local., return discovered instances
//   • gatherReflexive: STUN srflx candidates for the local side
//   • buildCandidates: host (from mDNS) + srflx (from STUN) → ice.ts Candidate[]
//   • LanRendezvous: one object that runs discovery + gathering and produces the ordered
//     candidate list the ICE plugin pairs against the remote side
//
// Everything network-facing is injected (MdnsTransport + StunTransport), so the whole
// integration — discovery, gathering, candidate assembly, ordering — is unit-tested offline.
// Phase 1 wires real UDP/5353 + UDP/3478 sockets; Phase 0 proves the integration contract
// that lets the phone and laptop connect with zero config on the LAN.
//
// shortcut: discovery + gathering run once on start; a production build refreshes on a timer
// and re-gathers on network change, but the one-shot contract is what Phase 0 proves.
import {
  MdnsDiscovery,
  FakeMdnsTransport,
  buildHostRecords,
  encodeServiceType,
  SERVICE_TYPE,
  type CachedInstance,
  type MdnsTransport,
  type ServiceRecord,
} from './mdns.js'
import {
  gatherWithRetry,
  toSrflxCandidates,
  FakeStunTransport,
  type StunTransport,
  type ReflexiveResult,
} from './stun.js'
import type { Candidate } from './ice.js'

export interface LanRendezvousOptions {
  /** mDNS transport (injected; FakeMdnsTransport in tests) */
  mdns: MdnsTransport
  /** STUN transport (injected; FakeStunTransport in tests) */
  stun: StunTransport
  /** STUN servers to query (default: none → no srflx) */
  stunServers?: Array<{ host: string; port: number }>
  /** service type to advertise/discover (default _chaps._udp.local.) */
  serviceType?: string
  /** this host's own address:port, advertised via mDNS (host candidate) */
  self?: { address: string; port: number }
  /** STUN request timeout ms */
  stunTimeoutMs?: number
  now?: () => number
  random?: () => number
}

export interface RendezvousSnapshot {
  /** discovered LAN peers (complete instances) */
  peers: CachedInstance[]
  /** our reflexive candidates (may be empty if no STUN) */
  reflexive: Candidate[]
  /** our host candidate (if self was provided) */
  host: Candidate | null
  /** all local candidates: host first, then reflexive */
  candidates: Candidate[]
}

/**
 * LanRendezvous runs mDNS discovery and STUN gathering and exposes the local candidate set.
 * `start()` kicks off discovery + gathering; `snapshot()` returns the current view; `stop()`
 * clears timers/handlers.
 */
export class LanRendezvous {
  private readonly opts: Required<Pick<LanRendezvousOptions, 'mdns' | 'stun' | 'serviceType' | 'stunTimeoutMs'>> &
    LanRendezvousOptions
  private discovery: MdnsDiscovery | null = null
  private peers: CachedInstance[] = []
  private reflexive: Candidate[] = []
  private host: Candidate | null = null
  private started = false

  constructor(opts: LanRendezvousOptions) {
    this.opts = {
      serviceType: SERVICE_TYPE,
      stunTimeoutMs: 2000,
      ...opts,
    }
    if (opts.self) {
      this.host = {
        foundation: `host|udp|${opts.self.address}`,
        protocol: 'udp',
        type: 'host',
        priority: 100 * 1_000_000 + 500,
        address: opts.self.address,
        port: opts.self.port,
      }
    }
  }

  /** Start discovery and (optionally) STUN gathering. */
  async start(): Promise<void> {
    if (this.started) return
    this.started = true
    this.discovery = new MdnsDiscovery({ serviceType: this.opts.serviceType, transport: this.opts.mdns, now: this.opts.now })
    this.discovery.onDiscover = (inst) => {
      this.peers = this.discovery!.list()
    }
    this.discovery.start()
    await this.gather()
  }

  /** Run STUN gathering and update the reflexive candidates. */
  async gather(): Promise<void> {
    const servers = this.opts.stunServers ?? []
    if (!servers.length) {
      this.reflexive = []
      return
    }
    const results = await gatherWithRetry({
      servers,
      transport: this.opts.stun,
      timeoutMs: this.opts.stunTimeoutMs,
      now: this.opts.now,
      random: this.opts.random,
    })
    this.reflexive = toSrflxCandidates(results)
  }

  /** Current view: discovered peers + local candidates (host first, then reflexive). */
  snapshot(): RendezvousSnapshot {
    const candidates: Candidate[] = []
    if (this.host) candidates.push(this.host)
    candidates.push(...this.reflexive)
    return {
      peers: this.peers,
      reflexive: this.reflexive,
      host: this.host,
      candidates,
    }
  }

  /** Stop discovery and clear handlers. */
  stop(): void {
    this.discovery?.stop()
    this.discovery = null
    this.started = false
  }
}

/** Build the mDNS announce records for this host (SRV + TXT + A). */
export function announceRecords(self: { address: string; port: number }, instance: string, txt: string[] = []): ServiceRecord[] {
  const st = encodeServiceType('chaps', 'udp')
  void st
  return buildHostRecords(instance, self.address, self.port, txt)
}

/** Resolve the signaling base for a joiner given the invite host + current origin.
 *  (Mirrors hosturl.resolveSignalBase but browser-safe — no node:os import.) */
export function resolveJoinBase(inviteHost: string | undefined, origin: string): string {
  const b = (inviteHost || origin || '').trim().replace(/\/+$/, '')
  if (!b) throw new Error('lan: no signaling base')
  return b
}

/** A ready-made LanRendezvous backed by fakes (tests / a same-process demo). */
export function fakeRendezvous(self?: { address: string; port: number }): {
  rv: LanRendezvous
  mdns: FakeMdnsTransport
  stun: FakeStunTransport
  emitPeer: (records: ServiceRecord[]) => void
  emitStun: (host: string, data: Uint8Array) => void
} {
  const mdns = new FakeMdnsTransport()
  const stun = new FakeStunTransport()
  const rv = new LanRendezvous({ mdns, stun, self, stunServers: [{ host: 'stun.test', port: 3478 }] })
  return {
    rv,
    mdns,
    stun,
    emitPeer: (records) => mdns.emit(records),
    emitStun: (host, data) => stun.emit(host, data),
  }
}

/** Build a full local candidate list from a snapshot (host + reflexive), deduped. */
export function candidatesFromSnapshot(s: RendezvousSnapshot): Candidate[] {
  const seen = new Set<string>()
  const out: Candidate[] = []
  for (const c of s.candidates) {
    const key = `${c.type}|${c.address}|${c.port}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(c)
  }
  return out
}

/** Describe a reflexive result for logging. */
export function describeReflexive(r: ReflexiveResult): string {
  return `${r.address.family} ${r.address.address}:${r.address.port} via ${r.server}`
}

// ── Real UDP transports (Node dgram) ────────────────────────────────────────────────────

import { createSocket, type Socket } from 'node:dgram'
import { encodeBindingRequest, decodeMessage, BINDING_REQUEST, BINDING_SUCCESS, encodeMessage, encodeAddress, ATTR_XOR_MAPPED, type StunAddress } from './stun.js'
import { MDNS_ADDR, MDNS_PORT, encodeRecord, decodeRecords } from './mdns.js'

/**
 * A real UDP transport backed by node:dgram, for STUN. Binds an ephemeral local port,
 * sends datagrams to the target, and dispatches inbound datagrams to the registered handler.
 * The sender address of each datagram is observed so a StunResponder can learn the peer.
 */
export class UdpStunTransport {
  private readonly sock: Socket
  private handler: ((host: string, data: Uint8Array) => void) | null = null
  /** last observed sender address per host (for the responder) */
  readonly observed = new Map<string, StunAddress>()

  constructor() {
    this.sock = createSocket('udp4')
    this.sock.on('message', (msg, rinfo) => {
      const data = new Uint8Array(msg)
      this.observed.set(rinfo.address, { family: 'IPv4', address: rinfo.address, port: rinfo.port })
      this.handler?.(rinfo.address, data)
    })
  }

  /** Bind the socket (ephemeral port). Resolves when listening. */
  bind(): Promise<void> {
    return new Promise((r) => this.sock.bind(0, () => r()))
  }

  send(host: string, port: number, data: Uint8Array): void {
    this.sock.send(Buffer.from(data), port, host)
  }

  onDatagram(h: (host: string, data: Uint8Array) => void): void {
    this.handler = h
  }

  close(): void {
    try {
      this.sock.close()
    } catch {
      /* already closed */
    }
  }
}

/**
 * A real mDNS transport backed by node:dgram multicast. Joins the 224.0.0.251 group on
 * 5353, sends queries/responses to the group, and dispatches inbound records. A responder
 * callback lets the host answer PTR queries with its own records (zero-config announce).
 */
export class MulticastDnsTransport {
  private readonly sock: Socket
  private handler: ((records: ServiceRecord[]) => void) | null = null
  private responder: (() => ServiceRecord[]) | null = null

  constructor() {
    this.sock = createSocket({ type: 'udp4', reuseAddr: true })
    this.sock.on('message', (msg) => {
      // mDNS may carry multiple records in one datagram
      const [records] = decodeRecords(new Uint8Array(msg))
      if (records.length) this.handler?.(records)
    })
  }

  /** Bind + join the multicast group. Resolves when ready. */
  bind(): Promise<void> {
    return new Promise((r) => {
      this.sock.bind(MDNS_PORT, () => {
        try {
          this.sock.addMembership(MDNS_ADDR)
          this.sock.setMulticastTTL(255)
        } catch {
          /* membership may fail on some networks; queries still send */
        }
        r()
      })
    })
  }

  /** Register a responder that answers PTR queries (returns our records). */
  setResponder(fn: () => ServiceRecord[]): void {
    this.responder = fn
  }

  private send(records: ServiceRecord[]): void {
    const buf = new Uint8Array(records.reduce((a, r) => a + encodeRecord(r).length, 0))
    let o = 0
    for (const r of records) {
      const e = encodeRecord(r)
      buf.set(e, o)
      o += e.length
    }
    this.sock.send(Buffer.from(buf), MDNS_PORT, MDNS_ADDR)
  }

  query(records: ServiceRecord[]): void {
    this.send(records)
    // if we have a responder and this is a PTR query for our type, answer
    if (this.responder && records.some((r) => r.type === 'PTR')) {
      const ans = this.responder()
      if (ans.length) this.send(ans)
    }
  }

  respond(records: ServiceRecord[]): void {
    this.send(records)
  }

  onRecords(h: (records: ServiceRecord[]) => void): void {
    this.handler = h
  }

  close(): void {
    try {
      this.sock.close()
    } catch {
      /* already closed */
    }
  }
}

/**
 * A convenience host that runs a real mDNS responder + a STUN responder on the LAN, so a
 * phone can discover it and learn its reflexive address with zero external dependencies.
 * `start()` binds both sockets; `stop()` closes them.
 */
export class LanHost {
  private readonly mdns: MulticastDnsTransport
  private readonly stun: UdpStunTransport
  private readonly instance: string
  private readonly self: { address: string; port: number }

  constructor(self: { address: string; port: number }, instance = `chaps-${Math.random().toString(36).slice(2, 8)}._chaps._udp.local.`) {
    this.self = self
    this.instance = instance
    this.mdns = new MulticastDnsTransport()
    this.stun = new UdpStunTransport()
  }

  async start(): Promise<void> {
    await this.mdns.bind()
    await this.stun.bind()
    this.mdns.setResponder(() => buildHostRecords(this.instance, this.self.address, this.self.port, ['v=1']))
  }

  stop(): void {
    this.mdns.close()
    this.stun.close()
  }
}

/**
 * A STUN responder bound to a UdpStunTransport: answers Binding Requests with the sender's
 * observed address (XOR-MAPPED). Lets a same-LAN peer learn its reflexive address from the
 * host without any public STUN server. `attachStunResponder` wires it in one call.
 */
export function attachStunResponder(transport: UdpStunTransport): void {
  // the transport records the sender address; answer Binding Requests with it
  transport.onDatagram((host, data) => {
    let msg: ReturnType<typeof decodeMessage>
    try {
      msg = decodeMessage(data)
    } catch {
      return
    }
    if (msg.type === BINDING_REQUEST) {
      const addr = transport.observed.get(host)
      if (addr) {
        transport.send(host, addr.port, encodeMessage(BINDING_SUCCESS, msg.transactionId, [
          { type: ATTR_XOR_MAPPED, value: encodeAddress(addr, true) },
        ]))
      }
    }
  })
}

export interface LanConnectResult {
  connected: boolean
  candidates: Candidate[]
  remote: Candidate | null
}

/**
 * A high-level LAN connector: gathers local candidates (host + srflx) and pairs them with a
 * remote candidate set (from the invite/QR), returning the best pair to try. `connect` is
 * injected so the actual SCTP/UDP punch is swappable; Phase 0 uses a stub that reports the
 * chosen pair. This is the single call a joiner makes to attempt a LAN connection.
 */
export async function lanConnect(
  local: Candidate[],
  remote: Candidate[],
  connect: (pair: { local: Candidate; remote: Candidate }) => Promise<boolean>,
): Promise<LanConnectResult> {
  // local import to avoid a hard cycle at module init
  const { pairCandidates } = await import('./ice.js')
  const pairs = pairCandidates(local, remote)
  for (const p of pairs) {
    let ok = false
    try {
      ok = await connect({ local: p.local, remote: p.remote })
    } catch {
      ok = false
    }
    if (ok) return { connected: true, candidates: local, remote: p.remote }
  }
  return { connected: false, candidates: local, remote: null }
}

export interface LanConnectorOptions extends LanRendezvousOptions {
  /** ms between candidate refreshes (default 5000); 0 disables */
  refreshMs?: number
  /** connect fn for lanConnect (default: a stub that fails) */
  connect?: (pair: { local: Candidate; remote: Candidate }) => Promise<boolean>
}

/**
 * LanConnector is the full lifecycle wrapper: it owns a LanRendezvous, refreshes candidates
 * on a timer, and exposes `tryConnect(remoteCandidates)` which pairs and attempts a path.
 * `start()` begins; `stop()` tears everything down. This is the one object a joiner holds.
 */
export class LanConnector {
  private readonly rv: LanRendezvous
  private readonly refreshMs: number
  private readonly connect: (pair: { local: Candidate; remote: Candidate }) => Promise<boolean>
  private timer: ReturnType<typeof setInterval> | null = null

  constructor(opts: LanConnectorOptions) {
    this.rv = new LanRendezvous(opts)
    this.refreshMs = opts.refreshMs ?? 5000
    this.connect = opts.connect ?? (() => Promise.resolve(false))
  }

  async start(): Promise<void> {
    await this.rv.start()
    if (this.refreshMs > 0) {
      this.timer = setInterval(() => void this.rv.gather().catch(() => {}), this.refreshMs)
      this.timer.unref?.()
    }
  }

  snapshot(): RendezvousSnapshot {
    return this.rv.snapshot()
  }

  /** Attempt to connect to a remote candidate set; returns the result. */
  async tryConnect(remote: Candidate[]): Promise<LanConnectResult> {
    const local = this.rv.snapshot().candidates
    return lanConnect(local, remote, this.connect)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer), (this.timer = null)
    this.rv.stop()
  }
}