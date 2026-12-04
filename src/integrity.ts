// Content integrity for transfers — a receiver must never accept corrupted or truncated
// data. The chunked transfer layer (transfer.ts) verifies only the byte *count*; two streams
// of the same length but different bytes would pass. This module adds a content hash so the
// receiver can prove the reassembled payload is exactly what the sender offered.
//
// Design:
//   • The sender computes a digest over the whole payload and advertises it in the META
//     frame (as `digest` + `hashAlg`). The receiver recomputes the digest over the
//     reassembled bytes and compares in constant time; on mismatch it ABORTs and reports.
//   • Digest is content-addressed: `hashAlg:digestHex` (e.g. `sha256:ab12…`). A short
//     `digest` prefix is allowed for the wire but the full digest is what is compared.
//   • We prefer BLAKE3 when the runtime exposes it (fast, keyed-capable); otherwise SHA-256
//     from node:crypto. The algorithm is always named so both ends agree.
//
// This is the integrity substrate the storage layer needs before it will place a shard: a
// provider that returns a bit-rotted or truncated shard is detected, not silently accepted.
import { createHash, timingSafeEqual } from 'node:crypto'

export type HashAlg = 'sha256' | 'blake3'

export interface Digest {
  alg: HashAlg
  /** lowercase hex */
  hex: string
}

/** HashAlg → node:crypto name. blake3 is not in node:crypto, so callers must inject it. */
const NODE_HASH: Record<HashAlg, string | null> = {
  sha256: 'sha256',
  blake3: null,
}

/** A blake3 implementation, if the host provides one (e.g. a WASM module). */
export type Blake3Fn = (data: Uint8Array) => Uint8Array

let blake3Impl: Blake3Fn | null = null

/** Register a blake3 implementation (call once at startup if available). */
export function registerBlake3(fn: Blake3Fn): void {
  blake3Impl = fn
}

/** Hash `data` with `alg`. Throws if blake3 is requested but not registered. */
export function hashBytes(data: Uint8Array, alg: HashAlg = 'sha256'): Digest {
  if (alg === 'blake3') {
    if (!blake3Impl) throw new Error('integrity: blake3 requested but not registered')
    return { alg, hex: toHex(blake3Impl(data)) }
  }
  const name = NODE_HASH[alg]
  if (!name) throw new Error(`integrity: unsupported alg ${alg}`)
  return { alg, hex: createHash(name).update(data).digest('hex') }
}

/** Format a digest for the wire: `alg:hex`. */
export function formatDigest(d: Digest): string {
  return `${d.alg}:${d.hex}`
}

/** Parse a wire digest `alg:hex`. Throws on malformed input. */
export function parseDigest(s: string): Digest {
  const i = s.indexOf(':')
  if (i < 0) throw new Error('integrity: bad digest format')
  const alg = s.slice(0, i) as HashAlg
  if (alg !== 'sha256' && alg !== 'blake3') throw new Error('integrity: unknown alg')
  const hex = s.slice(i + 1).toLowerCase()
  if (!/^[0-9a-f]+$/.test(hex)) throw new Error('integrity: bad hex')
  return { alg, hex }
}

/** Constant-time compare two digests of the same algorithm. Returns false on alg mismatch. */
export function verifyDigest(expected: Digest, actual: Digest): boolean {
  if (expected.alg !== actual.alg) return false
  const a = Buffer.from(expected.hex, 'hex')
  const b = Buffer.from(actual.hex, 'hex')
  if (a.length !== b.length || a.length === 0) return false
  return timingSafeEqual(a, b)
}

/** Verify that `data` matches the wire digest string. */
export function verifyWireDigest(data: Uint8Array, wire: string): boolean {
  let expected: Digest
  try {
    expected = parseDigest(wire)
  } catch {
    return false
  }
  const actual = hashBytes(data, expected.alg)
  return verifyDigest(expected, actual)
}

function toHex(b: Uint8Array): string {
  let s = ''
  for (const x of b) s += x.toString(16).padStart(2, '0')
  return s
}

/** A self-describing content hash: `alg:hex` plus the byte length. Used in META frames. */
export interface ContentSeal {
  digest: string
  bytes: number
}

/** Compute a seal over `data`. */
export function seal(data: Uint8Array, alg: HashAlg = 'sha256'): ContentSeal {
  return { digest: formatDigest(hashBytes(data, alg)), bytes: data.length }
}

/** Verify `data` against a seal. Returns { ok, reason }. */
export function verifySeal(data: Uint8Array, s: ContentSeal): { ok: boolean; reason?: string } {
  if (data.length !== s.bytes) {
    return { ok: false, reason: `length ${data.length} != ${s.bytes}` }
  }
  if (!verifyWireDigest(data, s.digest)) {
    return { ok: false, reason: 'digest mismatch' }
  }
  return { ok: true }
}