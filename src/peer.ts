// Node-side peer + hub — composes the Phase 0 building blocks into one reusable abstraction.
//
// Until now the pieces are separate: SignalingStore (rendezvous), ReconnectSupervisor (FSM +
// backoff), Link (message envelopes), transfer (chunked + verified bulk). Nothing wires them
// into a thing the CLI / storage layer can actually use. This module is that glue:
//
//   Peer      one remote peer: a Link over a data-channel-like handle, with a verified
//             sendFile()/recvFile() and a request/response helper. It is transport-agnostic
//             (a browser RTCPeerConnection data channel in Phase 0, a FakeChannel in tests).
//
//   PeerHub   many Peers keyed by id, with attach/detach, broadcast, and per-peer state.
//             This is what a host keeps: a room of connected peers it can fan a shard out to
//             (the storage layer's multi-peer parallel distribution, AP4).
//
// The hub does not do discovery or reconnection itself — it consumes already-connected
// channels. Pair it with ReconnectSupervisor on the dialing side and SignalingStore for the
// rendezvous; this module owns the *connected* lifetime: messaging, bulk transfer, fan-out.
//
// shortcut: fan-out is sequential per peer; a production build would pipeline across peers
// with per-peer windows, but the Peer/Hub contract + verified transfer is what Phase 0 proves.
import { Link, type ChannelLike, type Envelope, type MsgType } from './protocol.js'
import { sendChunked, attachReceiver, type SendChannel, type RecvChannel } from './transfer.js'
import { seal, verifySeal, type HashAlg } from './integrity.js'

export interface PeerOptions {
  /** this peer's link id (also the /signal routing id) */
  id: string
  /** chunk size for bulk transfer (default 16 KiB) */
  chunkSize?: number
  /** window for bulk transfer (default 8) */
  windowSize?: number
  /** hash algorithm for the content seal (default sha256) */
  hashAlg?: HashAlg
  /** clock + id injection for tests */
  now?: () => number
  newId?: () => string
}

export type PeerState = 'NEW' | 'OPEN' | 'CLOSED'

export interface FileReceipt {
  id: string
  name?: string
  bytes: number
  digest: string
}

/**
 * A connected peer. Wraps a ChannelLike (data channel) with a Link for control messages and
 * a verified chunked transfer for bulk payloads. Both directions are independent.
 */
export class Peer {
  readonly id: string
  readonly link: Link
  state: PeerState = 'NEW'
  /** fired when the underlying channel closes */
  onclose: ((reason?: string) => void) | null = null
  /** fired when a verified file finishes arriving */
  onfile: ((r: FileReceipt) => void) | null = null
  /** fired when a file fails integrity */
  onverifyfail: ((id: string, reason: string) => void) | null = null

  private readonly ch: ChannelLike & Partial<SendChannel & RecvChannel>
  private readonly chunkSize: number
  private readonly windowSize: number
  private readonly hashAlg: HashAlg
  private readonly now: () => number
  private readonly newId: () => string
  private readonly detachReceiver: () => void
  private readonly pendingFiles = new Map<string, { name?: string; digest: string; bytes: number }>()

  constructor(ch: ChannelLike & Partial<SendChannel & RecvChannel>, opts: PeerOptions) {
    this.ch = ch
    this.id = opts.id
    this.chunkSize = opts.chunkSize ?? 16 * 1024
    this.windowSize = opts.windowSize ?? 8
    this.hashAlg = opts.hashAlg ?? 'sha256'
    this.now = opts.now ?? Date.now
    this.newId = opts.newId ?? (() => Math.random().toString(16).slice(2))
    // Link and attachReceiver both want ch.onmessage; give each a proxy that forwards send()
    // to the real channel and lets us multiplex inbound frames (string→Link, ArrayBuffer→bulk).
    const linkCh: ChannelLike = {
      get readyState() { return ch.readyState },
      get bufferedAmount() { return (ch as any).bufferedAmount ?? 0 },
      send: (d) => (ch as any).send(d),
      close: () => ch.close(),
      onmessage: null,
      onclose: null,
      onerror: null,
    }
    const bulkCh: RecvChannel & SendChannel = {
      get readyState() { return ch.readyState },
      get bufferedAmount() { return (ch as any).bufferedAmount ?? 0 },
      send: (d) => (ch as any).send(d),
      close: () => ch.close(),
      onmessage: null,
      onclose: null,
      onerror: null,
    } as any
    this.link = new Link(linkCh, { id: opts.id, now: this.now, newId: this.newId })
    this.state = 'OPEN'
    this.link.onclose = () => {
      this.state = 'CLOSED'
      this.onclose?.('channel_closed')
    }
    // bulk receive: verify the digest advertised in META before emitting onfile
    this.detachReceiver = attachReceiver(bulkCh, {
      ack: bulkCh,
      onProgress: () => {},
      onVerifyFail: (id, reason) => this.onverifyfail?.(id, reason),
      onComplete: (id, bytes, name) => {
        const meta = this.pendingFiles.get(id)
        this.pendingFiles.delete(id)
        const digest = meta?.digest ?? ''
        // attachReceiver already verified against the META digest; record the receipt
        this.onfile?.({ id, name: meta?.name ?? name, bytes: bytes.length, digest })
      },
    })
    // multiplex real inbound frames to the two proxies: transfer frames (META/CHUNK/DONE/
    // ABORT/ACK) go to the bulk reassembler; everything else (HELLO/PING/PONG/DATA/BYE) to Link.
    const BULK_TYPES = new Set(['META', 'CHUNK', 'DONE', 'ABORT', 'ACK'])
    ;(ch as any).onmessage = (ev: { data: unknown }) => {
      if (typeof ev.data === 'string') {
        let t: string | undefined
        try {
          t = JSON.parse(ev.data)?.t
        } catch {
          /* let Link drop it */
        }
        if (t && BULK_TYPES.has(t)) {
          // remember the advertised digest so the receipt can echo it
          if (t === 'META') {
            try {
              const h = JSON.parse(ev.data)
              this.pendingFiles.set(h.id, { name: h.name, digest: h.digest ?? '', bytes: h.len ?? 0 })
            } catch {
              /* ignore */
            }
          }
          bulkCh.onmessage?.(ev)
        } else {
          linkCh.onmessage?.(ev)
        }
      } else {
        bulkCh.onmessage?.(ev)
      }
    }
    ;(ch as any).onclose = () => {
      linkCh.onclose?.()
      bulkCh.onclose?.()
    }
  }

  get open(): boolean {
    return this.state === 'OPEN' && this.link.open
  }

  /** Send a control message (HELLO/PING/PONG/DATA…). */
  send(t: MsgType, body?: unknown, to?: string): string {
    return this.link.send(t, body, to)
  }

  /** Send a control message and await its correlated reply. */
  request(t: MsgType, body?: unknown, timeoutMs?: number): Promise<Envelope> {
    return this.link.request(t, body, timeoutMs)
  }

  /** Subscribe to an inbound control message type. */
  on(t: MsgType, h: (e: Envelope) => void): () => void {
    return this.link.on(t, h)
  }

  /**
   * Send `data` as a verified chunked transfer. The receiver will only emit onfile if the
   * SHA-256 of the reassembled bytes matches the seal advertised here.
   */
  async sendFile(data: Uint8Array, name?: string): Promise<FileReceipt> {
    if (!this.open) throw new Error(`peer ${this.id} not open`)
    const s = seal(data, this.hashAlg)
    const res = await sendChunked(
      this.ch as SendChannel,
      data,
      {
        chunkSize: this.chunkSize,
        windowSize: this.windowSize,
        bufferWaitMs: 30000,
        now: this.now,
        newId: this.newId,
      },
      name,
    )
    return { id: res.id, name, bytes: res.bytes, digest: s.digest }
  }

  close(): void {
    if (this.state === 'CLOSED') return
    this.state = 'CLOSED'
    this.detachReceiver()
    this.link.close()
  }
}

export interface HubOptions {
  /** per-peer default chunk size */
  chunkSize?: number
  /** per-peer default window */
  windowSize?: number
  /** hash algorithm for seals */
  hashAlg?: HashAlg
  /** clock + id injection */
  now?: () => number
  newId?: () => string
}

/**
 * A room of connected peers. The host keeps one of these; it can fan a shard out to every
 * peer (multi-peer parallel distribution) and query aggregate state.
 */
export class PeerHub {
  private readonly peers = new Map<string, Peer>()
  private readonly o: HubOptions

  constructor(opts: HubOptions = {}) {
    this.o = opts
  }

  /** Attach an already-connected channel as a peer. Replaces any peer with the same id. */
  attach(ch: ChannelLike & Partial<SendChannel & RecvChannel>, id: string): Peer {
    const existing = this.peers.get(id)
    if (existing) existing.close()
    const p = new Peer(ch, {
      id,
      chunkSize: this.o.chunkSize,
      windowSize: this.o.windowSize,
      hashAlg: this.o.hashAlg,
      now: this.o.now,
      newId: this.o.newId,
    })
    this.peers.set(id, p)
    return p
  }

  get(id: string): Peer | undefined {
    return this.peers.get(id)
  }

  /** Detach and close a peer. */
  detach(id: string): void {
    const p = this.peers.get(id)
    if (!p) return
    p.close()
    this.peers.delete(id)
  }

  /** Ids of currently-open peers. */
  ids(): string[] {
    return [...this.peers.values()].filter((p) => p.open).map((p) => p.id)
  }

  get size(): number {
    return this.peers.size
  }

  /** Broadcast a control message to every open peer. Returns per-peer envelope ids. */
  broadcast(t: MsgType, body?: unknown): Array<{ id: string; msgId: string }> {
    const out: Array<{ id: string; msgId: string }> = []
    for (const p of this.peers.values()) {
      if (!p.open) continue
      try {
        out.push({ id: p.id, msgId: p.send(t, body) })
      } catch {
        /* skip a peer that died mid-broadcast */
      }
    }
    return out
  }

  /**
   * Fan a file out to every open peer in parallel. Returns one receipt per peer (or an error
   * for the ones that failed). This is the multi-peer distribution primitive (AP4).
   */
  async fanFile(data: Uint8Array, name?: string): Promise<Array<{ id: string; ok: boolean; receipt?: FileReceipt; error?: string }>> {
    const targets = [...this.peers.values()].filter((p) => p.open)
    return Promise.all(
      targets.map(async (p) => {
        try {
          const receipt = await p.sendFile(data, name)
          return { id: p.id, ok: true, receipt }
        } catch (e) {
          return { id: p.id, ok: false, error: (e as Error).message }
        }
      }),
    )
  }

  /** Close every peer and clear the hub. */
  closeAll(): void {
    for (const p of this.peers.values()) p.close()
    this.peers.clear()
  }
}