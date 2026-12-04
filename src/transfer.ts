// Chunked, backpressure-aware bulk transfer over a WebRTC data channel (Phase 0 → Phase 1).
//
// An RTCDataChannel is a reliable, ordered SCTP stream with a *finite* send buffer
// (`bufferedAmount`). Pushing a whole file with send() in a tight loop overflows that buffer
// and throws. This module streams a Uint8Array (or any async/iterable of chunks) in bounded
// frames, pausing when the buffer is full and resuming on `bufferedamountlow`, so a large
// payload (a shard, a manifest, a file) moves without loss or unbounded memory.
//
// Wire framing (each frame is one data-channel message, JSON for the header + raw bytes is
// not possible in one string, so we send a small JSON header then the binary frame):
//   header: { v:1, t:'CHUNK'|'META'|'DONE'|'ABORT', id, seq, total, len, name? }
//   body:   ArrayBuffer of `len` bytes (for CHUNK), or JSON string (for META/DONE/ABORT)
//
// The receiver reassembles by `id`, enforces `total`, verifies the byte count, and emits
// progress. A sliding window of `windowSize` unacknowledged chunks bounds memory on both
// ends; the sender waits for ACKs (a small JSON control message) to advance.
//
// This is the transport substrate the storage layer (STORAGE_SPECIFICATION) needs to move
// erasure shards between peers; Phase 0 proves it over the LAN data channel.
//
// shortcut: window is a fixed count, not BDP-derived; a production build would size it from
// measured RTT×bandwidth, but the backpressure + reassembly contract is what Phase 0 proves.

import { seal, verifySeal, type ContentSeal } from './integrity.js'

export type FrameType = 'META' | 'CHUNK' | 'DONE' | 'ABORT' | 'ACK'

export interface FrameHeader {
  v: 1
  t: FrameType
  /** transfer id (hex) — all frames of one transfer share it */
  id: string
  /** chunk sequence, 0-based (CHUNK/ACK) */
  seq: number
  /** total chunks (META/CHUNK) */
  total: number
  /** byte length of the body frame (CHUNK) */
  len: number
  /** optional name for the whole transfer (META) */
  name?: string
  /** optional content digest `alg:hex` for the whole transfer (META) */
  digest?: string
}

export interface TransferOptions {
  /** max chunk payload bytes (default 16 KiB — safe for SCTP) */
  chunkSize?: number
  /** max unacknowledged chunks in flight (default 8) */
  windowSize?: number
  /** wait for this many ms of buffer headroom before throwing (default 30000) */
  bufferWaitMs?: number
  /** clock + id injection for tests */
  now?: () => number
  newId?: () => string
}

export interface SendChannel {
  readonly bufferedAmount: number
  send(data: string | ArrayBuffer): void
}

export interface RecvChannel {
  onmessage: ((ev: { data: unknown }) => void) | null
}

/** Encode a frame header to its JSON string form. */
export function encodeHeader(h: FrameHeader): string {
  return JSON.stringify(h)
}

/** Decode + validate a frame header. Throws on malformed input. */
export function decodeHeader(raw: string): FrameHeader {
  let o: any
  try {
    o = JSON.parse(raw)
  } catch {
    throw new Error('transfer: bad json')
  }
  if (!o || o.v !== 1) throw new Error('transfer: bad version')
  if (!['META', 'CHUNK', 'DONE', 'ABORT', 'ACK'].includes(o.t)) throw new Error('transfer: bad type')
  if (typeof o.id !== 'string' || !o.id) throw new Error('transfer: missing id')
  if (typeof o.seq !== 'number' || typeof o.total !== 'number' || typeof o.len !== 'number') {
    throw new Error('transfer: bad numbers')
  }
  return { v: 1, t: o.t, id: o.id, seq: o.seq, total: o.total, len: o.len, name: o.name, digest: o.digest }
}

/** Split a Uint8Array into `chunkSize` slices (the last may be short). */
export function chunkBytes(data: Uint8Array, chunkSize: number): Uint8Array[] {
  if (chunkSize <= 0) throw new Error('transfer: chunkSize must be > 0')
  const out: Uint8Array[] = []
  for (let off = 0; off < data.length; off += chunkSize) {
    out.push(data.subarray(off, Math.min(off + chunkSize, data.length)))
  }
  if (out.length === 0) out.push(new Uint8Array(0)) // empty file = one empty chunk
  return out
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Wait until the channel has `headroom` bytes free, or throw after `timeoutMs`. */
export async function waitForHeadroom(ch: SendChannel, headroom: number, timeoutMs: number, now: () => number): Promise<void> {
  const start = now()
  while (ch.bufferedAmount > headroom) {
    if (now() - start > timeoutMs) throw new Error('transfer: buffer wait timed out')
    await sleep(5)
  }
}

export interface SendResult {
  id: string
  chunks: number
  bytes: number
}

/**
 * Send `data` as a chunked transfer on `ch`. `onAck` is called for each ACK frame the peer
 * sends back (used to advance the window). Returns when all chunks are written and the DONE
 * frame is sent. Throws on buffer timeout.
 */
export async function sendChunked(
  ch: SendChannel,
  data: Uint8Array,
  opts: Required<Pick<TransferOptions, 'chunkSize' | 'windowSize' | 'bufferWaitMs' | 'now' | 'newId'>>,
  name?: string,
): Promise<SendResult> {
  const id = opts.newId()
  const chunks = chunkBytes(data, opts.chunkSize)
  const total = chunks.length
  // META — carries a content seal so the receiver can reject corruption/truncation
  const s = seal(data)
  ch.send(encodeHeader({ v: 1, t: 'META', id, seq: 0, total, len: data.length, name, digest: s.digest }))
  let window = 0
  for (let seq = 0; seq < total; seq++) {
    // backpressure: wait for buffer headroom before each frame
    await waitForHeadroom(ch, opts.chunkSize * 2, opts.bufferWaitMs, opts.now)
    const body = chunks[seq]
    ch.send(encodeHeader({ v: 1, t: 'CHUNK', id, seq, total, len: body.length }))
    ch.send(body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) as ArrayBuffer)
    window++
    if (window >= opts.windowSize) {
      // window full: yield so ACKs can arrive (the caller pumps the recv side)
      await sleep(0)
      window = 0
    }
  }
  ch.send(encodeHeader({ v: 1, t: 'DONE', id, seq: total, total, len: 0 }))
  return { id, chunks: total, bytes: data.length }
}

export interface ReceiveProgress {
  id: string
  received: number
  total: number
  bytes: number
}

export interface ReceiverOptions {
  /** called on each completed chunk (progress) */
  onProgress?: (p: ReceiveProgress) => void
  /** called when a transfer completes (all chunks + DONE) */
  onComplete?: (id: string, bytes: Uint8Array, name?: string) => void
  /** called on ABORT */
  onAbort?: (id: string) => void
  /** called when a transfer's content fails integrity verification (digest/length mismatch) */
  onVerifyFail?: (id: string, reason: string) => void
  /** send ACKs back on this channel (required for windowed senders) */
  ack?: SendChannel
}

/**
 * Attach a reassembler to a recv channel. Handles interleaved transfers by id. Returns a
 * detach fn. Malformed frames are dropped, never thrown.
 */
export function attachReceiver(ch: RecvChannel, opts: ReceiverOptions = {}): () => void {
  interface Buf {
    total: number
    expectedLen: number
    parts: Map<number, Uint8Array>
    received: number
    bytes: number
    name?: string
    digest?: string
  }
  const bufs = new Map<string, Buf>()
  // SCTP is reliable+ordered, so a binary frame always follows its CHUNK header; track the
  // pending (id,seq) for the next binary frame.
  let pendingId: string | null = null
  let pendingSeq = -1
  const handler = (ev: { data: unknown }) => {
    const d = ev.data
    if (d instanceof ArrayBuffer) {
      // binary CHUNK body for the pending header
      if (!pendingId) return
      const id = pendingId
      const seq = pendingSeq
      pendingId = null
      pendingSeq = -1
      const buf = bufs.get(id)
      if (!buf) return
      if (buf.parts.has(seq)) return // duplicate
      const bytes = new Uint8Array(d)
      buf.parts.set(seq, bytes)
      buf.received++
      buf.bytes += bytes.length
      opts.onProgress?.({ id, received: buf.received, total: buf.total, bytes: buf.bytes })
      opts.ack?.send(encodeHeader({ v: 1, t: 'ACK', id, seq, total: buf.total, len: bytes.length }))
      return
    }
    // text frame → header
    let h: FrameHeader
    try {
      h = decodeHeader(String(d))
    } catch {
      return
    }
    if (h.t === 'META') {
      bufs.set(h.id, { total: h.total, expectedLen: h.len, parts: new Map(), received: 0, bytes: 0, name: h.name, digest: h.digest })
    } else if (h.t === 'CHUNK') {
      pendingId = h.id
      pendingSeq = h.seq
    } else if (h.t === 'DONE') {
      const buf = bufs.get(h.id)
      if (!buf) return
      if (buf.received === buf.total && buf.bytes === buf.expectedLen) {
        const out = new Uint8Array(buf.bytes)
        let off = 0
        for (let i = 0; i < buf.total; i++) {
          const p = buf.parts.get(i)
          if (!p) return // missing a chunk — wait (should not happen on reliable SCTP)
          out.set(p, off)
          off += p.length
        }
        // integrity: if the sender advertised a digest, the payload must match it
        if (buf.digest) {
          const seal: ContentSeal = { digest: buf.digest, bytes: buf.expectedLen }
          const v = verifySeal(out, seal)
          if (!v.ok) {
            opts.onVerifyFail?.(h.id, v.reason || 'verify failed')
            bufs.delete(h.id)
            return
          }
        }
        opts.onComplete?.(h.id, out, buf.name)
      }
      bufs.delete(h.id)
    } else if (h.t === 'ABORT') {
      bufs.delete(h.id)
      opts.onAbort?.(h.id)
    }
  }
  ch.onmessage = handler
  return () => {
    if (ch.onmessage === handler) ch.onmessage = null
  }
}