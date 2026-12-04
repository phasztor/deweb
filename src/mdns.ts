// mDNS / DNS-SD discovery — rung 1, the same-LAN zero-config carrier.
//
// Before any relay or hole-punch, two devices on the same Wi-Fi should find each other by
// multicast DNS with zero configuration. This module is the pure, injectable core of that:
//
//   • encodeServiceType / parseServiceType   DNS-SD service type ↔ labels
//   • encodeName / decodeName                DNS wire-format name encoding (length-prefixed)
//   • ServiceRecord                          PTR/SRV/TXT/A record model
//   • encodeRecord / decodeRecords           mDNS packet record codec (subset)
//   • DiscoveryCache                         TTL-bounded cache of discovered instances
//   • ProbeStateMachine                      probe → announce → resolve, with conflict detect
//   • MdnsDiscovery                          ties it together over an injected transport
//
// Every socket op is injected (a `MdnsTransport` with query/respond), so the probe/announce
// state machine, cache expiry, and conflict resolution are fully unit-tested offline. Phase 1
// wires a real UDP/5353 multicast socket; Phase 0 proves the discovery contract that lets the
// phone and laptop find each other on the LAN without any relay.
//
// Wire subset (RFC 6762 / 6763), enough for CHAPS peer discovery:
//   PTR  _chaps._udp.local.  → <instance>._chaps._udp.local.
//   SRV  <instance>          → priority weight port <target host>
//   TXT  <instance>          → "v=1" "app=..." "room=..." "fp=..."
//   A    <target host>       → IPv4
//
// shortcut: only PTR/SRV/TXT/A are decoded (no AAAA/PTR-any/NSEC); a production build adds
// IPv6 + DNSSEC, but the probe/announce/cache contract is what Phase 0 proves.
import { createHash } from 'node:crypto'

export const SERVICE_TYPE = '_chaps._udp.local.'
export const MDNS_PORT = 5353
export const MDNS_ADDR = '224.0.0.251'

// ── Name encoding (DNS wire format) ─────────────────────────────────────────────────────

/** Encode a dotted DNS name to wire form (length-prefixed labels, null-terminated). */
export function encodeName(name: string): Uint8Array {
  const labels = name.replace(/\.$/, '').split('.').filter(Boolean)
  const out: number[] = []
  for (const l of labels) {
    const bytes = new TextEncoder().encode(l)
    out.push(bytes.length, ...bytes)
  }
  out.push(0)
  return new Uint8Array(out)
}

/** Decode a DNS wire-format name starting at `off`. Returns [name, newOffset]. */
export function decodeName(buf: Uint8Array, off: number): [string, number] {
  const labels: string[] = []
  let p = off
  while (p < buf.length) {
    const len = buf[p]
    if (len === 0) {
      p++
      break
    }
    if ((len & 0xc0) === 0xc0) {
      // compression pointer — resolve
      const ptr = ((len & 0x3f) << 8) | buf[p + 1]
      const [sub] = decodeName(buf, ptr)
      labels.push(sub.replace(/\.$/, ''))
      p += 2
      break
    }
    labels.push(new TextDecoder().decode(buf.subarray(p + 1, p + 1 + len)))
    p += 1 + len
  }
  return [labels.join('.') + (labels.length ? '.' : ''), p]
}

// ── Service type helpers ────────────────────────────────────────────────────────────────

export interface ServiceType {
  /** e.g. 'chaps' */
  app: string
  /** e.g. 'udp' */
  proto: string
  /** full type, e.g. '_chaps._udp.local.' */
  full: string
}

/** Parse '_chaps._udp.local.' → {app, proto, full}. */
export function parseServiceType(full: string): ServiceType {
  const m = /^_([^._]+)\._([^._]+)\.local\.?$/.exec(full.trim())
  if (!m) throw new Error(`mdns: bad service type ${full}`)
  return { app: m[1], proto: m[2], full: `_chaps._udp.local.` === full ? full : `_${m[1]}._${m[2]}.local.` }
}

/** Build a service type from app/proto. */
export function encodeServiceType(app: string, proto = 'udp'): ServiceType {
  const full = `_${app}._${proto}.local.`
  return { app, proto, full }
}

// ── Record model + codec ────────────────────────────────────────────────────────────────

export type RecordType = 'PTR' | 'SRV' | 'TXT' | 'A'
export const RR_TYPE: Record<RecordType, number> = { PTR: 12, SRV: 33, TXT: 16, A: 1 }
export const RR_CLASS: Record<RecordType, number> = { PTR: 1, SRV: 1, TXT: 1, A: 1 }

export interface ServiceRecord {
  type: RecordType
  /** owner name */
  name: string
  /** TTL seconds */
  ttl: number
  /** PTR: target instance name */
  target?: string
  /** SRV */
  priority?: number
  weight?: number
  port?: number
  /** SRV target host */
  host?: string
  /** TXT key=value strings */
  txt?: string[]
  /** A address */
  address?: string
}

const TYPE_BY_NUM: Record<number, RecordType> = { 12: 'PTR', 33: 'SRV', 16: 'TXT', 1: 'A' }

/** Encode one record to wire bytes (no name compression on the rdata owner). */
export function encodeRecord(r: ServiceRecord): Uint8Array {
  const name = encodeName(r.name)
  let rdata: Uint8Array
  if (r.type === 'PTR') {
    rdata = encodeName(r.target!)
  } else if (r.type === 'SRV') {
    rdata = new Uint8Array(6 + encodeName(r.host!).length)
    const dv = new DataView(rdata.buffer)
    dv.setUint16(0, r.priority ?? 0)
    dv.setUint16(2, r.weight ?? 0)
    dv.setUint16(4, r.port ?? 0)
    rdata.set(encodeName(r.host!), 6)
  } else if (r.type === 'TXT') {
    const parts = (r.txt ?? []).map((s) => new TextEncoder().encode(s))
    const len = parts.reduce((a, p) => a + 1 + p.length, 0)
    rdata = new Uint8Array(len)
    let o = 0
    for (const p of parts) {
      rdata[o++] = p.length
      rdata.set(p, o)
      o += p.length
    }
  } else {
    // A
    rdata = new Uint8Array(4)
    rdata.set(r.address!.split('.').map(Number), 0)
  }
  const head = new Uint8Array(name.length + 10)
  head.set(name, 0)
  const view = new DataView(head.buffer)
  view.setUint16(name.length, RR_TYPE[r.type])
  view.setUint16(name.length + 2, RR_CLASS[r.type])
  view.setUint32(name.length + 4, r.ttl)
  view.setUint16(name.length + 8, rdata.length)
  const out = new Uint8Array(head.length + rdata.length)
  out.set(head, 0)
  out.set(rdata, head.length)
  return out
}

/** Decode a sequence of records from a buffer. Returns [records, newOffset]. */
export function decodeRecords(buf: Uint8Array, off = 0, count = Infinity): [ServiceRecord[], number] {
  const out: ServiceRecord[] = []
  let p = off
  while (p < buf.length && out.length < count) {
    const [name, np] = decodeName(buf, p)
    if (np + 10 > buf.length) break
    const dv = new DataView(buf.buffer, buf.byteOffset + np, 10)
    const typeNum = dv.getUint16(0)
    const ttl = dv.getUint32(4)
    const rdlen = dv.getUint16(8)
    const rdStart = np + 10
    const rdEnd = rdStart + rdlen
    const type = TYPE_BY_NUM[typeNum]
    if (!type) break
    let rec: ServiceRecord = { type, name, ttl }
    if (type === 'PTR') {
      const [t] = decodeName(buf, rdStart)
      rec.target = t
    } else if (type === 'SRV') {
      const pdv = new DataView(buf.buffer, buf.byteOffset + rdStart, 6)
      rec.priority = pdv.getUint16(0)
      rec.weight = pdv.getUint16(2)
      rec.port = pdv.getUint16(4)
      const [h] = decodeName(buf, rdStart + 6)
      rec.host = h
    } else if (type === 'TXT') {
      const parts: string[] = []
      let q = rdStart
      while (q < rdEnd) {
        const l = buf[q]
        parts.push(new TextDecoder().decode(buf.subarray(q + 1, q + 1 + l)))
        q += 1 + l
      }
      rec.txt = parts
    } else {
      rec.address = [...buf.subarray(rdStart, rdStart + 4)].join('.')
    }
    out.push(rec)
    p = rdEnd
  }
  return [out, p]
}

// ── Discovery cache ─────────────────────────────────────────────────────────────────────

export interface CachedInstance {
  instance: string
  host: string
  port: number
  address: string
  txt: Record<string, string>
  expiresAt: number
}

function txtToMap(parts: string[] | undefined): Record<string, string> {
  const m: Record<string, string> = {}
  for (const p of parts ?? []) {
    const i = p.indexOf('=')
    if (i > 0) m[p.slice(0, i)] = p.slice(i + 1)
  }
  return m
}

/**
 * A TTL-bounded cache of discovered service instances. Records are applied in any order
 * (mDNS is unordered); an instance is complete once SRV + A (+ TXT) are known.
 */
export class DiscoveryCache {
  private readonly instances = new Map<string, Partial<CachedInstance>>()
  /** A records seen before their SRV (host unknown yet) */
  private readonly pendingA = new Map<string, string>()
  constructor(private readonly now: () => number = Date.now) {}

  /** Apply a batch of records; returns the instances that became complete. */
  apply(records: ServiceRecord[], serviceType: string): CachedInstance[] {
    const completed: CachedInstance[] = []
    for (const r of records) {
      if (r.ttl === 0) {
        // goodbye: remove
        this.instances.delete(r.name)
        continue
      }
      if (r.type === 'PTR' && r.name === serviceType && r.target) {
        const inst = this.instances.get(r.target) ?? { instance: r.target }
        inst.expiresAt = this.now() + r.ttl * 1000
        this.instances.set(r.target, inst)
      } else if (r.type === 'SRV') {
        const inst = this.instances.get(r.name) ?? { instance: r.name }
        inst.host = r.host
        inst.port = r.port
        inst.expiresAt = this.now() + r.ttl * 1000
        // apply a pending A record if the host matches
        const a = this.pendingA.get(r.host ?? '')
        if (a) {
          inst.address = a
          this.pendingA.delete(r.host!)
        }
        this.instances.set(r.name, inst)
      } else if (r.type === 'TXT') {
        const inst = this.instances.get(r.name) ?? { instance: r.name }
        inst.txt = txtToMap(r.txt)
        inst.expiresAt = this.now() + r.ttl * 1000
        this.instances.set(r.name, inst)
      } else if (r.type === 'A') {
        // attach address to any instance whose host matches; else remember for later
        let attached = false
        for (const inst of this.instances.values()) {
          if (inst.host === r.name) {
            inst.address = r.address
            attached = true
          }
        }
        if (!attached) this.pendingA.set(r.name, r.address!)
      }
    }
    for (const inst of this.instances.values()) {
      if (inst.host && inst.port && inst.address && !('done' in inst)) {
        ;(inst as any).done = true
        completed.push(inst as CachedInstance)
      }
    }
    return completed
  }

  /** Purge expired instances; returns the purged instance names. */
  sweep(): string[] {
    const out: string[] = []
    for (const [k, inst] of this.instances) {
      if ((inst.expiresAt ?? 0) < this.now()) {
        this.instances.delete(k)
        out.push(k)
      }
    }
    return out
  }

  /** All currently-complete instances. */
  list(): CachedInstance[] {
    return [...this.instances.values()].filter((i) => i.host && i.port && i.address) as CachedInstance[]
  }

  get size(): number {
    return this.instances.size
  }
}

// ── Probe / announce state machine ──────────────────────────────────────────────────────

export type ProbeState = 'INIT' | 'PROBING' | 'ANNOUNCING' | 'RESOLVED' | 'CONFLICT'

export interface ProbeOptions {
  /** our instance name, e.g. 'laptop-abc._chaps._udp.local.' */
  instance: string
  serviceType: string
  host: string
  port: number
  txt?: string[]
  /** number of probe queries before announcing (default 3) */
  probeCount?: number
  /** ms between probes (default 250) */
  probeIntervalMs?: number
  now?: () => number
  random?: () => number
}

/**
 * The probe→announce state machine (RFC 6762 §8.1): send probe queries, listen for conflicts
 * (a record with the same name but different data), and on no conflict announce. If a conflict
 * arrives, transition to CONFLICT so the caller can pick a new name.
 */
export class ProbeStateMachine {
  state: ProbeState = 'INIT'
  private probesSent = 0
  private timer: ReturnType<typeof setTimeout> | null = null
  private readonly probeCount: number
  private readonly probeIntervalMs: number
  private readonly now: () => number
  private readonly random: () => number
  onState: ((s: ProbeState) => void) | null = null
  onConflict: ((other: ServiceRecord) => void) | null = null

  constructor(private readonly opts: ProbeOptions) {
    this.probeCount = opts.probeCount ?? 3
    this.probeIntervalMs = opts.probeIntervalMs ?? 250
    this.now = opts.now ?? Date.now
    this.random = opts.random ?? Math.random
  }

  /** Begin probing. `send` is called with each probe query's records. */
  start(send: (records: ServiceRecord[]) => void): void {
    this.setState('PROBING')
    const probe = () => {
      if (this.state !== 'PROBING') return
      send(this.probeRecords())
      this.probesSent++
      if (this.probesSent >= this.probeCount) {
        // no conflict observed → announce
        this.setState('ANNOUNCING')
        send(this.announceRecords())
        this.setState('RESOLVED')
      } else {
        this.timer = setTimeout(probe, this.probeIntervalMs * (0.5 + this.random() * 0.5))
        this.timer.unref?.()
      }
    }
    probe()
  }

  /** Feed an observed record; if it conflicts with our probe, go to CONFLICT. */
  observe(r: ServiceRecord): void {
    if (this.state !== 'PROBING' && this.state !== 'ANNOUNCING') return
    if (r.name !== this.opts.instance) return
    // a record for our instance that disagrees with our data is a conflict
    if (r.type === 'SRV' && (r.host !== this.opts.host || r.port !== this.opts.port)) {
      this.setState('CONFLICT')
      this.onConflict?.(r)
    } else if (r.type === 'TXT' && JSON.stringify(txtToMap(r.txt)) !== JSON.stringify(txtToMap(this.opts.txt))) {
      this.setState('CONFLICT')
      this.onConflict?.(r)
    }
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer), (this.timer = null)
  }

  private probeRecords(): ServiceRecord[] {
    return [{ type: 'SRV', name: this.opts.instance, ttl: 0, priority: 0, weight: 0, port: this.opts.port, host: this.opts.host }]
  }

  private announceRecords(): ServiceRecord[] {
    return [
      { type: 'SRV', name: this.opts.instance, ttl: 120, priority: 0, weight: 0, port: this.opts.port, host: this.opts.host },
      { type: 'TXT', name: this.opts.instance, ttl: 120, txt: this.opts.txt ?? [] },
      { type: 'A', name: this.opts.host, ttl: 120, address: this.opts.host },
    ]
  }

  private setState(s: ProbeState): void {
    this.state = s
    this.onState?.(s)
  }
}

// ── Transport + high-level discovery ────────────────────────────────────────────────────

/** Injected multicast surface: query the group, and respond to queries. */
export interface MdnsTransport {
  /** send a query (records) to the multicast group */
  query(records: ServiceRecord[]): void
  /** send a response (records) to the multicast group */
  respond(records: ServiceRecord[]): void
  /** register a handler for inbound records */
  onRecords(h: (records: ServiceRecord[]) => void): void
}

export interface MdnsDiscoveryOptions {
  serviceType: string
  transport: MdnsTransport
  now?: () => number
}

/**
 * High-level discovery: periodically queries for the service type, applies responses to the
 * cache, and exposes the list of discovered instances. `start()` begins querying; `stop()`
 * clears the interval.
 */
export class MdnsDiscovery {
  private readonly cache: DiscoveryCache
  private timer: ReturnType<typeof setTimeout> | null = null
  private readonly serviceType: string
  private readonly transport: MdnsTransport
  private readonly now: () => number

  constructor(opts: MdnsDiscoveryOptions) {
    this.serviceType = opts.serviceType
    this.transport = opts.transport
    this.now = opts.now ?? Date.now
    this.cache = new DiscoveryCache(this.now)
    this.transport.onRecords((records) => {
      const done = this.cache.apply(records, this.serviceType)
      for (const inst of done) this.onDiscover?.(inst)
    })
  }

  onDiscover: ((inst: CachedInstance) => void) | null = null

  /** Start querying for peers. */
  start(): void {
    const q = () => {
      this.transport.query([{ type: 'PTR', name: this.serviceType, ttl: 0, target: this.serviceType }])
      this.cache.sweep()
      this.timer = setTimeout(q, 1000)
      this.timer.unref?.()
    }
    q()
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer), (this.timer = null)
  }

  list(): CachedInstance[] {
    return this.cache.list()
  }
}

/** A fake transport that records sent records and lets tests inject inbound ones. */
export class FakeMdnsTransport implements MdnsTransport {
  sent: ServiceRecord[][] = []
  private handler: ((records: ServiceRecord[]) => void) | null = null
  query(records: ServiceRecord[]): void {
    this.sent.push(records)
  }
  respond(records: ServiceRecord[]): void {
    this.sent.push(records)
  }
  onRecords(h: (records: ServiceRecord[]) => void): void {
    this.handler = h
  }
  /** test helper: simulate inbound records */
  emit(records: ServiceRecord[]): void {
    this.handler?.(records)
  }
}

/** Stable instance-name fingerprint from a pubkey (for conflict-free naming). */
export function instanceFingerprint(pubHex: string): string {
  return createHash('sha256').update(pubHex, 'hex').digest('hex').slice(0, 12)
}

/** Build the full set of records a host should announce for an instance (SRV + TXT + A). */
export function buildHostRecords(
  instance: string,
  host: string,
  port: number,
  txt: string[] = [],
  ttl = 120,
): ServiceRecord[] {
  return [
    { type: 'SRV', name: instance, ttl, priority: 0, weight: 0, port, host },
    { type: 'TXT', name: instance, ttl, txt },
    { type: 'A', name: host, ttl, address: host },
  ]
}

/** De-duplicate a record list by (type, name, target/host/address), keeping the first. */
export function dedupeRecords(records: ServiceRecord[]): ServiceRecord[] {
  const seen = new Set<string>()
  const out: ServiceRecord[] = []
  for (const r of records) {
    const key = `${r.type}|${r.name}|${r.target ?? r.host ?? r.address ?? ''}|${r.port ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(r)
  }
  return out
}