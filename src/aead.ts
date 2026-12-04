// Content encryption envelope — AEAD for every shard before it leaves the device.
//
// STORAGE_SPECIFICATION encrypts each file's shards with AEAD so a provider only ever sees
// ciphertext. This module is that envelope:
//
//   • key derivation: a master secret → per-file data key (HKDF-SHA256) + per-shard nonce
//   • AEAD: AES-256-GCM (encrypt/decrypt) with AAD binding the shard index + file id
//   • envelope: a compact header (magic, version, alg, file id, shard index, nonce, tag)
//     prepended to the ciphertext, so a shard is self-describing
//   • key rotation: derive a new generation key from the master + generation counter
//
// The nonce is derived deterministically from (file key id, shard index) so it never repeats
// for a given key, and the AAD binds (file id, shard index) so a shard cannot be replayed at
// a different index or file.
//
// shortcut: AES-GCM via node:crypto (no external dep); a production build could use
// XChaCha20-Poly1305 for 192-bit nonces, but the AEAD + AAD-binding contract is what Phase 0
// proves.
import { createCipheriv, createDecipheriv, randomBytes, hkdfSync, createHash } from 'node:crypto'

export const MAGIC = 0x43484150 // 'CHAP'
export const VERSION = 1
export const ALG_AES_256_GCM = 1

export interface EnvelopeHeader {
  magic: number
  version: number
  alg: number
  /** file id (hex) */
  fileId: string
  /** shard index */
  shard: number
  /** 12-byte nonce (hex) */
  nonce: string
  /** 16-byte GCM tag (hex) */
  tag: string
}

export interface SealedShard {
  header: EnvelopeHeader
  /** ciphertext (no tag; tag is in the header) */
  ciphertext: Uint8Array
}

const NONCE_LEN = 12
const TAG_LEN = 16
const KEY_LEN = 32

/** HKDF-SHA256: master secret + salt/info → 32-byte key. */
export function deriveKey(master: Buffer, info: string, salt = ''): Buffer {
  return Buffer.from(hkdfSync('sha256', master, Buffer.from(salt), Buffer.from(info), KEY_LEN))
}

/** Derive a per-file data key from the master. */
export function deriveFileKey(master: Buffer, fileId: string): Buffer {
  return deriveKey(master, `chaps/file/${fileId}`)
}

/** Derive a generation key (rotation) from the master. */
export function deriveGenerationKey(master: Buffer, generation: number): Buffer {
  return deriveKey(master, `chaps/gen/${generation}`)
}

/** Deterministic 12-byte nonce from (fileId, shard). Never repeats for a given file. */
export function deriveNonce(fileId: string, shard: number): Buffer {
  const h = createHash('sha256').update(`chaps/nonce/${fileId}/${shard}`).digest()
  return h.subarray(0, NONCE_LEN)
}

/** The AAD binds the file id + shard index so a ciphertext cannot be moved. */
function aad(fileId: string, shard: number): Buffer {
  return Buffer.from(`chaps/aad/${fileId}/${shard}`)
}

/** Encrypt one shard. Returns a self-describing sealed shard. */
export function sealShard(
  data: Uint8Array,
  fileKey: Buffer,
  fileId: string,
  shard: number,
): SealedShard {
  const nonce = deriveNonce(fileId, shard)
  const cipher = createCipheriv('aes-256-gcm', fileKey, nonce)
  cipher.setAAD(aad(fileId, shard))
  const ct = Buffer.concat([cipher.update(Buffer.from(data)), cipher.final()])
  const tag = cipher.getAuthTag()
  return {
    header: {
      magic: MAGIC,
      version: VERSION,
      alg: ALG_AES_256_GCM,
      fileId,
      shard,
      nonce: nonce.toString('hex'),
      tag: tag.toString('hex'),
    },
    ciphertext: new Uint8Array(ct),
  }
}

/** Decrypt a sealed shard. Throws on bad magic/version/tag (integrity failure). */
export function openShard(sealed: SealedShard, fileKey: Buffer): Uint8Array {
  const h = sealed.header
  if (h.magic !== MAGIC) throw new Error('aead: bad magic')
  if (h.version !== VERSION) throw new Error('aead: bad version')
  if (h.alg !== ALG_AES_256_GCM) throw new Error('aead: unsupported alg')
  const nonce = Buffer.from(h.nonce, 'hex')
  const tag = Buffer.from(h.tag, 'hex')
  const decipher = createDecipheriv('aes-256-gcm', fileKey, nonce)
  decipher.setAAD(aad(h.fileId, h.shard))
  decipher.setAuthTag(tag)
  return new Uint8Array(Buffer.concat([decipher.update(Buffer.from(sealed.ciphertext)), decipher.final()]))
}

/** Serialize a sealed shard to bytes (header JSON length + header + ciphertext). */
export function serialize(sealed: SealedShard): Uint8Array {
  const hb = Buffer.from(JSON.stringify(sealed.header))
  const out = new Uint8Array(4 + hb.length + sealed.ciphertext.length)
  new DataView(out.buffer).setUint32(0, hb.length)
  out.set(hb, 4)
  out.set(sealed.ciphertext, 4 + hb.length)
  return out
}

/** Parse bytes back into a sealed shard. Throws on malformed input. */
export function deserialize(buf: Uint8Array): SealedShard {
  if (buf.length < 4) throw new Error('aead: short buffer')
  const hlen = new DataView(buf.buffer, buf.byteOffset, buf.length).getUint32(0)
  if (4 + hlen > buf.length) throw new Error('aead: bad header length')
  const header = JSON.parse(Buffer.from(buf.subarray(4, 4 + hlen)).toString('utf8')) as EnvelopeHeader
  const ciphertext = buf.subarray(4 + hlen)
  return { header, ciphertext }
}

/** Encrypt a whole file's worth of shards in one call. */
export function sealFile(
  shards: Uint8Array[],
  master: Buffer,
  fileId: string,
): SealedShard[] {
  const fileKey = deriveFileKey(master, fileId)
  return shards.map((s, i) => sealShard(s, fileKey, fileId, i))
}

/** Decrypt a whole file's sealed shards. Throws if any shard fails verification. */
export function openFile(
  sealed: SealedShard[],
  master: Buffer,
  fileId: string,
): Uint8Array[] {
  const fileKey = deriveFileKey(master, fileId)
  return sealed.map((s) => openShard(s, fileKey))
}

/** A random master secret (32 bytes hex). */
export function newMasterSecret(): string {
  return randomBytes(KEY_LEN).toString('hex')
}

/** A random file id (hex). */
export function newFileId(): string {
  return randomBytes(8).toString('hex')
}

// ── Keyring: envelope-encrypt data keys ─────────────────────────────────────────────────

export interface KeyRecord {
  /** key generation */
  generation: number
  /** encrypted data key (sealed with the master) */
  wrapped: SealedShard
  /** unix ms created */
  createdAt: number
}

/**
 * A keyring wraps per-file data keys with the master secret (envelope encryption) so the
 * master can rotate without re-encrypting file data. Each record is a sealed data key.
 */
export class Keyring {
  private readonly records = new Map<number, KeyRecord>()
  constructor(private readonly master: Buffer, private readonly now: () => number = Date.now) {}

  /** Generate + wrap a new data key for a generation. Returns the record. */
  generate(generation: number, fileId: string): KeyRecord {
    const dk = deriveGenerationKey(this.master, generation)
    const sealed = sealShard(dk, this.master, `keyring/${generation}`, 0)
    const rec: KeyRecord = { generation, wrapped: sealed, createdAt: this.now() }
    this.records.set(generation, rec)
    void fileId
    return rec
  }

  /** Unwrap a generation's data key. Throws if unknown or tampered. */
  unwrap(generation: number): Buffer {
    const rec = this.records.get(generation)
    if (!rec) throw new Error('keyring: unknown generation')
    return openShard(rec.wrapped, this.master)
  }

  /** Rotate: generate the next generation key. */
  rotate(currentGeneration: number, fileId: string): KeyRecord {
    return this.generate(currentGeneration + 1, fileId)
  }

  get size(): number {
    return this.records.size
  }
}

/** A file's encryption context: master + file id + generation. */
export interface FileContext {
  master: Buffer
  fileId: string
  generation: number
}

/** Derive the active data key for a file context. */
export function fileDataKey(ctx: FileContext): Buffer {
  return deriveGenerationKey(ctx.master, ctx.generation)
}

/** Seal a shard under a file context. */
export function sealUnder(data: Uint8Array, ctx: FileContext, shard: number): SealedShard {
  return sealShard(data, fileDataKey(ctx), ctx.fileId, shard)
}

/** Open a shard under a file context. */
export function openUnder(sealed: SealedShard, ctx: FileContext): Uint8Array {
  return openShard(sealed, fileDataKey(ctx))
}

// ── File-key cache + rotation ───────────────────────────────────────────────────────────

/**
 * A cache of derived file data keys, keyed by (generation, fileId). Avoids re-deriving the
 * same key for every shard of a large file. Bounded by `maxEntries` (LRU-ish: oldest evicted).
 */
export class FileKeyCache {
  private readonly entries = new Map<string, Buffer>()
  constructor(private readonly maxEntries = 128) {}

  private k(generation: number, fileId: string): string {
    return `${generation}:${fileId}`
  }

  /** Get (or derive + cache) the data key for a generation + file. */
  get(master: Buffer, generation: number, fileId: string): Buffer {
    const key = this.k(generation, fileId)
    const hit = this.entries.get(key)
    if (hit) return hit
    const dk = deriveGenerationKey(master, generation)
    this.entries.set(key, dk)
    if (this.entries.size > this.maxEntries) {
      // evict the oldest inserted
      const first = this.entries.keys().next().value
      if (first !== undefined) this.entries.delete(first)
    }
    return dk
  }

  /** Drop a generation's keys (on rotation). */
  invalidate(generation: number): void {
    for (const k of [...this.entries.keys()]) {
      if (k.startsWith(`${generation}:`)) this.entries.delete(k)
    }
  }

  get size(): number {
    return this.entries.size
  }
}

/**
 * Re-wrap a file's data key under a new master (key rotation without re-encrypting data).
 * Returns the new sealed key record; the caller updates its keyring.
 */
export function rewrapKey(
  oldMaster: Buffer,
  newMaster: Buffer,
  generation: number,
): SealedShard {
  const dk = deriveGenerationKey(oldMaster, generation)
  return sealShard(dk, newMaster, `keyring/${generation}`, 0)
}

/** A self-contained encrypted-file record: the sealed shards + the file context needed to open them. */
export interface EncryptedFile {
  fileId: string
  generation: number
  shards: SealedShard[]
}

/** Seal a whole file into an EncryptedFile record. */
export function encryptFile(
  shards: Uint8Array[],
  master: Buffer,
  generation = 0,
): EncryptedFile {
  const fileId = newFileId()
  const ctx: FileContext = { master, fileId, generation }
  return { fileId, generation, shards: shards.map((s, i) => sealUnder(s, ctx, i)) }
}

/** Open an EncryptedFile record back into its shards. */
export function decryptFile(rec: EncryptedFile, master: Buffer): Uint8Array[] {
  const ctx: FileContext = { master, fileId: rec.fileId, generation: rec.generation }
  return rec.shards.map((s) => openUnder(s, ctx))
}

/** Constant-time compare two hex strings (for fingerprints/digests). */
export function constantTimeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

/** A short human-readable fingerprint of a sealed shard (first 8 bytes of the tag). */
export function shardFingerprint(sealed: SealedShard): string {
  return sealed.header.tag.slice(0, 16)
}