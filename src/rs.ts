// Reed-Solomon erasure codec over GF(2^8) — the k-of-n shard engine the storage layer needs.
//
// STORAGE_SPECIFICATION shards each file into k data shards + (n-k) parity shards and can
// reconstruct from any k of the n. This module is that codec, pure and dependency-free:
//
//   • GF(2^8) arithmetic (add/xor, multiply, divide, inverse, power) with log/exp tables
//   • Vandermonde / Cauchy systematic matrix construction (k×n) — data shards are verbatim
//   • encode: data shards → n shards (k data + (n-k) parity)
//   • decode: any k of n shards → original data (Gaussian elimination over GF)
//   • verify: re-encode and compare (integrity)
//
// The matrix is systematic: the first k shards ARE the data, so a file can be read without
// decoding when all data shards are present. Any k shards suffice to recover.
//
// shortcut: O(k^2·n) Gaussian decode (fine for Phase 0 k≤16); a production build uses a
// Vandermonde-specific O(k·n) decoder, but the systematic encode/decode contract is what
// Phase 0 proves.
import { randomBytes, createHash } from 'node:crypto'

// ── GF(2^8) tables (primitive poly 0x11d, generator 2) ──────────────────────────────────

const EXP = new Uint8Array(512)
const LOG = new Uint8Array(256)
{
  let x = 1
  for (let i = 0; i < 255; i++) {
    EXP[i] = x
    LOG[x] = i
    x <<= 1
    if (x & 0x100) x ^= 0x11d
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]
}

const gfMul = (a: number, b: number): number => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]])
const gfDiv = (a: number, b: number): number => {
  if (b === 0) throw new Error('gf: divide by zero')
  if (a === 0) return 0
  return EXP[(LOG[a] - LOG[b] + 255) % 255]
}
const gfInv = (a: number): number => {
  if (a === 0) throw new Error('gf: inverse of zero')
  return EXP[255 - LOG[a]]
}
const gfPow = (a: number, n: number): number => {
  if (n === 0) return 1
  if (a === 0) return 0
  return EXP[(LOG[a] * n) % 255]
}

export interface RsParams {
  /** data shards k */
  k: number
  /** total shards n (k < n ≤ 255) */
  n: number
}

export function validateParams(k: number, n: number): void {
  if (!Number.isInteger(k) || !Number.isInteger(n)) throw new Error('rs: k,n must be integers')
  if (k < 1) throw new Error('rs: k must be ≥ 1')
  if (n <= k) throw new Error('rs: n must be > k')
  if (n > 255) throw new Error('rs: n must be ≤ 255')
}

/** Build a systematic k×n encoding matrix: top k×k is identity (data verbatim), bottom
 *  (n-k)×k is a Vandermonde-derived parity block. */
export function buildMatrix(k: number, n: number): number[][] {
  validateParams(k, n)
  const rows: number[][] = []
  // identity for the first k rows
  for (let i = 0; i < k; i++) {
    const row = new Array(n).fill(0)
    row[i] = 1
    rows.push(row)
  }
  // parity rows: row (k+j) has entries 1/(x_i + y_j) style Cauchy for systematic MDS
  // use a Vandermonde over distinct x = 0..n-1 then normalize; simpler: Cauchy matrix
  for (let j = 0; j < n - k; j++) {
    const row = new Array(n).fill(0)
    for (let i = 0; i < k; i++) {
      // Cauchy entry 1/(x_i XOR y_j), x_i = i, y_j = k + j (distinct, no overlap)
      row[i] = gfInv(i ^ (k + j))
    }
    rows.push(row)
  }
  return rows
}

/** Split data into k equal shards (pad the last with zeros). */
export function splitData(data: Uint8Array, k: number): Uint8Array[] {
  if (k < 1) throw new Error('rs: k must be ≥ 1')
  const shardLen = Math.ceil(data.length / k)
  const shards: Uint8Array[] = []
  for (let i = 0; i < k; i++) {
    const s = new Uint8Array(shardLen)
    const start = i * shardLen
    s.set(data.subarray(start, Math.min(start + shardLen, data.length)))
    shards.push(s)
  }
  return shards
}

/** Encode k data shards → n shards (data verbatim + parity). All shards equal length. */
export function encode(dataShards: Uint8Array[], n: number): Uint8Array[] {
  const k = dataShards.length
  validateParams(k, n)
  const shardLen = dataShards[0]?.length ?? 0
  for (const s of dataShards) if (s.length !== shardLen) throw new Error('rs: shards must be equal length')
  const matrix = buildMatrix(k, n)
  const out: Uint8Array[] = dataShards.map((s) => s.slice())
  for (let r = k; r < n; r++) {
    const parity = new Uint8Array(shardLen)
    for (let c = 0; c < k; c++) {
      const coef = matrix[r][c]
      if (coef === 0) continue
      const src = dataShards[c]
      for (let b = 0; b < shardLen; b++) parity[b] ^= gfMul(coef, src[b])
    }
    out.push(parity)
  }
  return out
}

/** Invert a k×k GF matrix via Gauss-Jordan. Returns null if singular. */
function invertMatrix(mat: number[][]): number[][] | null {
  const n = mat.length
  const a = mat.map((row) => row.slice())
  const inv: number[][] = Array.from({ length: n }, (_, i) => {
    const r = new Array(n).fill(0)
    r[i] = 1
    return r
  })
  for (let col = 0; col < n; col++) {
    // find pivot
    let piv = -1
    for (let r = col; r < n; r++) {
      if (a[r][col] !== 0) {
        piv = r
        break
      }
    }
    if (piv < 0) return null
    if (piv !== col) {
      ;[a[col], a[piv]] = [a[piv], a[col]]
      ;[inv[col], inv[piv]] = [inv[piv], inv[col]]
    }
    const d = a[col][col]
    // scale row by 1/d
    for (let c = 0; c < n; c++) {
      a[col][c] = gfDiv(a[col][c], d)
      inv[col][c] = gfDiv(inv[col][c], d)
    }
    // eliminate other rows
    for (let r = 0; r < n; r++) {
      if (r === col) continue
      const f = a[r][col]
      if (f === 0) continue
      for (let c = 0; c < n; c++) {
        a[r][c] ^= gfMul(f, a[col][c])
        inv[r][c] ^= gfMul(f, inv[col][c])
      }
    }
  }
  return inv
}

export interface DecodeResult {
  data: Uint8Array
  /** original shard length */
  shardLen: number
}

/**
 * Decode from any k of n shards. `shards` is a sparse list of {index, data}. Returns the
 * reconstructed data (concatenation of the k data shards, trimmed to the original length
 * when `origLen` is given). Throws if fewer than k shards or the matrix is singular.
 */
export function decode(
  shards: Array<{ index: number; data: Uint8Array }>,
  k: number,
  n: number,
  origLen?: number,
): DecodeResult {
  validateParams(k, n)
  if (shards.length < k) throw new Error(`rs: need ${k} shards, got ${shards.length}`)
  const shardLen = shards[0].data.length
  const matrix = buildMatrix(k, n)
  // pick the first k available shard indices
  const chosen = shards.slice(0, k)
  // build the k×k submatrix from the chosen rows
  const sub = chosen.map((s) => matrix[s.index].slice(0, k))
  const inv = invertMatrix(sub)
  if (!inv) throw new Error('rs: singular matrix (duplicate shard indices?)')
  // recover data shards: data = inv × chosen
  const dataShards: Uint8Array[] = []
  for (let r = 0; r < k; r++) {
    const out = new Uint8Array(shardLen)
    for (let c = 0; c < k; c++) {
      const coef = inv[r][c]
      if (coef === 0) continue
      const src = chosen[c].data
      for (let b = 0; b < shardLen; b++) out[b] ^= gfMul(coef, src[b])
    }
    dataShards.push(out)
  }
  // concatenate
  const total = shardLen * k
  const data = new Uint8Array(origLen !== undefined ? origLen : total)
  let off = 0
  for (const s of dataShards) {
    data.set(s.subarray(0, Math.min(shardLen, data.length - off)), off)
    off += shardLen
  }
  return { data, shardLen }
}

/**
 * Verify a decode against an expected reference. Because re-encoding from the same k shards
 * always reproduces them (the system is determined), corruption can only be detected by
 * comparing to an external reference: the original `expected` bytes or their hex digest.
 * Returns true iff the reconstructed data matches.
 */
export function verify(
  shards: Array<{ index: number; data: Uint8Array }>,
  k: number,
  n: number,
  expected: Uint8Array | string,
): boolean {
  try {
    const { data } = decode(shards, k, n, expected instanceof Uint8Array ? expected.length : undefined)
    if (expected instanceof Uint8Array) {
      if (data.length !== expected.length) return false
      for (let b = 0; b < data.length; b++) if (data[b] !== expected[b]) return false
      return true
    }
    // expected is a hex digest — compare
    return createHash('sha256').update(data).digest('hex') === expected
  } catch {
    return false
  }
}

/** Encode a whole file: split → encode → return n shards + the original length. */
export function encodeFile(data: Uint8Array, k: number, n: number): { shards: Uint8Array[]; origLen: number } {
  const dataShards = splitData(data, k)
  return { shards: encode(dataShards, n), origLen: data.length }
}

/** Decode a whole file from any k shards. */
export function decodeFile(
  shards: Array<{ index: number; data: Uint8Array }>,
  k: number,
  n: number,
  origLen: number,
): Uint8Array {
  return decode(shards, k, n, origLen).data
}

/** A random shard id generator (for placement). */
export function randomShardId(): string {
  return randomBytes(8).toString('hex')
}

// ── Streaming + placement helpers ───────────────────────────────────────────────────────

export interface ShardRef {
  /** shard index 0..n-1 */
  index: number
  /** opaque id for placement/dedup */
  id: string
  /** payload */
  data: Uint8Array
}

/**
 * Encode a file into tagged shards (index + id + data). The ids let a placement layer track
 * which provider holds which shard and detect loss. Returns n ShardRefs.
 */
export function encodeShards(data: Uint8Array, k: number, n: number): ShardRef[] {
  const { shards } = encodeFile(data, k, n)
  return shards.map((s, i) => ({ index: i, id: randomShardId(), data: s }))
}

/**
 * Decode from tagged shards (any k). `origLen` is the original file length. Throws if fewer
 * than k distinct indices are present.
 */
export function decodeShards(refs: ShardRef[], k: number, n: number, origLen: number): Uint8Array {
  // dedupe by index (keep first)
  const seen = new Set<number>()
  const chosen: Array<{ index: number; data: Uint8Array }> = []
  for (const r of refs) {
    if (seen.has(r.index)) continue
    seen.add(r.index)
    chosen.push({ index: r.index, data: r.data })
  }
  return decodeFile(chosen, k, n, origLen)
}

export interface PlacementOptions {
  /** number of distinct domains/providers to spread across (default = n) */
  domains?: number
  /** provided domain list; if shorter than n, shards are assigned round-robin */
  domainList?: string[]
}

/**
 * Assign shards to domains so that no two shards of the same file share a domain when
 * possible (avoids correlated loss). Returns a map shardIndex → domain.
 */
export function placeShards(n: number, opts: PlacementOptions = {}): Map<number, string> {
  const domains = opts.domainList ?? Array.from({ length: opts.domains ?? n }, (_, i) => `d${i}`)
  if (!domains.length) throw new Error('rs: no domains')
  const out = new Map<number, string>()
  for (let i = 0; i < n; i++) out.set(i, domains[i % domains.length])
  return out
}

export interface FileManifest {
  k: number
  n: number
  origLen: number
  /** shard index → placement id */
  placement: Array<{ index: number; domain: string; id: string }>
}

/** Build a manifest describing how a file's shards are placed (for the read path). */
export function buildManifest(refs: ShardRef[], k: number, n: number, origLen: number, opts: PlacementOptions = {}): FileManifest {
  const place = placeShards(n, opts)
  return {
    k,
    n,
    origLen,
    placement: refs.map((r) => ({ index: r.index, domain: place.get(r.index)!, id: r.id })),
  }
}

/**
 * Given a manifest and a set of currently-available shard indices (e.g. from a provider
 * that is up), return the indices still needed to reach k. Useful for the repair path.
 */
export function missingForDecode(available: number[], k: number, n: number): number[] {
  validateParams(k, n)
  const have = new Set(available.filter((i) => i >= 0 && i < n))
  if (have.size >= k) return []
  const need: number[] = []
  for (let i = 0; i < n && have.size < k; i++) {
    if (!have.has(i)) {
      need.push(i)
      have.add(i)
    }
  }
  return need
}

/** Compute how many more shards can be lost before the file becomes unrecoverable. */
export function lossMargin(available: number, k: number): number {
  return available - k
}