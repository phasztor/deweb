// S3-compatible storage driver — a real Driver over the S3 REST API (AWS SigV4).
//
// The Driver layer (driver.ts) defines the contract; this is a concrete implementation for
// any S3-compatible provider (AWS S3, Backblaze B2, Cloudflare R2, MinIO, Wasabi, …). It
// signs requests with AWS Signature V4 and maps the S3 REST API onto put/get/stat/list/free:
//
//   put  → PUT /<bucket>/<key>            (SigV4 signed, body = data)
//   get  → GET /<bucket>/<key>            (returns body + HEAD-derived stat)
//   stat → HEAD /<bucket>/<key>           (Content-Length, Last-Modified, ETag)
//   list → GET /<bucket>?list-type=2&prefix=  (ListObjectsV2 XML)
//   free → GET /<bucket>?location + service quota (best-effort; 0 if unknown)
//
// The HTTP surface is injected (`HttpClient`), so signing, request shaping, XML parsing, and
// error mapping are fully unit-tested offline with a fake. Phase 1 plugs in a real fetch.
//
// shortcut: `free()` is best-effort (S3 has no universal quota API); a production build
// tracks Free() from the provider's account API where available, but the put/get/stat/list
// contract is what Phase 0 proves.
import { createHash, createHmac } from 'node:crypto'
import type { Driver, ObjectStat, PutOpts } from './driver.js'

export interface S3Config {
  /** S3 endpoint, e.g. 'https://s3.us-east-1.amazonaws.com' */
  endpoint: string
  /** bucket name */
  bucket: string
  /** access key id */
  accessKey: string
  /** secret access key */
  secretKey: string
  /** region, e.g. 'us-east-1' */
  region: string
}

export interface HttpResponse {
  status: number
  headers: Record<string, string>
  body: Uint8Array
}

/** Injected HTTP surface (fetch-like). */
export type HttpClient = (
  method: string,
  url: string,
  headers: Record<string, string>,
  body?: Uint8Array,
) => Promise<HttpResponse>

// ── SigV4 signing ───────────────────────────────────────────────────────────────────────

const sha256hex = (b: Uint8Array | string) =>
  createHash('sha256').update(b as any).digest('hex')
const hmac = (key: Buffer, msg: string) => createHmac('sha256', key).update(msg).digest()

function uriEncode(s: string): string {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
}

export interface SignedRequest {
  url: string
  headers: Record<string, string>
}

/**
 * Sign an S3 request with AWS SigV4. Returns the URL + headers (including Authorization).
 * `payloadHash` is the hex SHA-256 of the body (or UNSIGNED-PAYLOAD).
 */
export function signV4(
  cfg: S3Config,
  method: string,
  canonicalUri: string,
  query: Record<string, string>,
  headers: Record<string, string>,
  payloadHash: string,
  now = new Date(),
): SignedRequest {
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '')
  const dateStamp = amzDate.slice(0, 8)
  const h: Record<string, string> = {
    ...headers,
    host: new URL(cfg.endpoint).host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  }
  const signedHeaderNames = Object.keys(h).map((k) => k.toLowerCase()).sort()
  const canonicalHeaders = signedHeaderNames.map((k) => `${k}:${String(h[Object.keys(h).find((x) => x.toLowerCase() === k)!]).trim()}\n`).join('')
  const signedHeaders = signedHeaderNames.join(';')
  const canonicalQuery = Object.keys(query).sort().map((k) => `${uriEncode(k)}=${uriEncode(query[k])}`).join('&')
  const canonicalRequest = [
    method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n')
  const scope = `${dateStamp}/${cfg.region}/s3/aws4_request`
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    scope,
    sha256hex(canonicalRequest),
  ].join('\n')
  let k = hmac(Buffer.from(`AWS4${cfg.secretKey}`), dateStamp)
  k = hmac(k, cfg.region)
  k = hmac(k, 's3')
  k = hmac(k, 'aws4_request')
  const sig = createHmac('sha256', k).update(stringToSign).digest('hex')
  const auth = `AWS4-HMAC-SHA256 Credential=${cfg.accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${sig}`
  const url = `${cfg.endpoint.replace(/\/$/, '')}${canonicalUri}${canonicalQuery ? `?${canonicalQuery}` : ''}`
  return { url, headers: { ...h, Authorization: auth } }
}

// ── XML parsing (minimal ListObjectsV2) ─────────────────────────────────────────────────

export interface ListResult {
  keys: Array<{ key: string; size: number; mtime: number; etag: string }>
  truncated: boolean
}

/** Parse a ListObjectsV2 XML body (minimal, regex-based — no external XML dep). */
export function parseListXml(xml: string): ListResult {
  const keys: ListResult['keys'] = []
  const re = /<Contents>([\s\S]*?)<\/Contents>/g
  let m: RegExpExecArray | null
  while ((m = re.exec(xml))) {
    const block = m[1]
    const key = /<Key>([\s\S]*?)<\/Key>/.exec(block)?.[1] ?? ''
    const size = Number(/<Size>([\s\S]*?)<\/Size>/.exec(block)?.[1] ?? 0)
    const mtime = Date.parse(/<LastModified>([\s\S]*?)<\/LastModified>/.exec(block)?.[1] ?? '') || 0
    const etag = (/<ETag>([\s\S]*?)<\/ETag>/.exec(block)?.[1] ?? '').replace(/"/g, '')
    keys.push({ key, size, mtime, etag })
  }
  const truncated = /<IsTruncated>true<\/IsTruncated>/.test(xml)
  return { keys, truncated }
}

// ── The driver ──────────────────────────────────────────────────────────────────────────

export class S3Driver implements Driver {
  readonly name: string
  readonly caps = { maxSize: 5 * 1024 * 1024 * 1024, supportsHash: true, supportsRange: true }
  constructor(
    private readonly cfg: S3Config,
    private readonly http: HttpClient,
    name = `s3:${cfg.bucket}`,
  ) {
    this.name = name
  }

  private sign(method: string, key: string, query: Record<string, string> = {}, body?: Uint8Array) {
    const canonicalUri = `/${this.cfg.bucket}${key ? `/${key.split('/').map(uriEncode).join('/')}` : ''}`
    const payloadHash = body ? sha256hex(body) : sha256hex(new Uint8Array(0))
    return signV4(this.cfg, method, canonicalUri, query, {}, payloadHash)
  }

  async put(key: string, data: Uint8Array, _opts?: PutOpts): Promise<ObjectStat> {
    const r = this.sign('PUT', key, {}, data)
    const res = await this.http('PUT', r.url, r.headers, data)
    if (res.status !== 200 && res.status !== 201) throw new Error(`s3 put ${res.status}`)
    return { id: key, size: data.length, mtime: Date.now(), hash: sha256hex(data) }
  }

  async get(key: string): Promise<{ stat: ObjectStat; data: Uint8Array }> {
    const r = this.sign('GET', key)
    const res = await this.http('GET', r.url, r.headers)
    if (res.status !== 200) throw new Error(`s3 get ${res.status}`)
    const stat: ObjectStat = {
      id: key,
      size: res.body.length,
      mtime: Date.parse(res.headers['last-modified'] ?? '') || Date.now(),
      hash: res.headers['etag']?.replace(/"/g, ''),
    }
    return { stat, data: res.body }
  }

  async stat(key: string): Promise<ObjectStat> {
    const r = this.sign('HEAD', key)
    const res = await this.http('HEAD', r.url, r.headers)
    if (res.status !== 200) throw new Error(`s3 stat ${res.status}`)
    return {
      id: key,
      size: Number(res.headers['content-length'] ?? 0),
      mtime: Date.parse(res.headers['last-modified'] ?? '') || Date.now(),
      hash: res.headers['etag']?.replace(/"/g, ''),
    }
  }

  async list(prefix: string): Promise<ObjectStat[]> {
    const r = this.sign('GET', '', { 'list-type': '2', prefix })
    const res = await this.http('GET', r.url, r.headers)
    if (res.status !== 200) throw new Error(`s3 list ${res.status}`)
    const parsed = parseListXml(new TextDecoder().decode(res.body))
    return parsed.keys.map((k) => ({ id: k.key, size: k.size, mtime: k.mtime, hash: k.etag }))
  }

  async free(): Promise<number> {
    // S3 has no universal quota API; return 0 (unknown) — the vault tracks Free() elsewhere.
    return 0
  }
}

// ── WebDAV driver (second provider shape) ────────────────────────────────────────────────

/**
 * A WebDAV driver (Nextcloud, ownCloud, Box, Yandex Disk, …). Uses PROPFIND for listing,
 * PUT/GET for objects, and the quota API where available. Shares the HttpClient surface.
 */
export class WebDavDriver implements Driver {
  readonly name: string
  readonly caps = { maxSize: 50 * 1024 * 1024 * 1024, supportsHash: false, supportsRange: true }
  constructor(
    private readonly base: string,
    private readonly user: string,
    private readonly pass: string,
    private readonly http: HttpClient,
    name = `webdav:${new URL(base).host}`,
  ) {
    this.name = name
  }

  private auth(): Record<string, string> {
    return { authorization: `Basic ${Buffer.from(`${this.user}:${this.pass}`).toString('base64')}` }
  }

  private url(key: string): string {
    return `${this.base.replace(/\/$/, '')}/${key.split('/').map(encodeURIComponent).join('/')}`
  }

  async put(key: string, data: Uint8Array): Promise<ObjectStat> {
    const res = await this.http('PUT', this.url(key), this.auth(), data)
    if (res.status < 200 || res.status >= 300) throw new Error(`webdav put ${res.status}`)
    return { id: key, size: data.length, mtime: Date.now() }
  }

  async get(key: string): Promise<{ stat: ObjectStat; data: Uint8Array }> {
    const res = await this.http('GET', this.url(key), this.auth())
    if (res.status !== 200) throw new Error(`webdav get ${res.status}`)
    return { stat: { id: key, size: res.body.length, mtime: Date.now() }, data: res.body }
  }

  async stat(key: string): Promise<ObjectStat> {
    const res = await this.http('HEAD', this.url(key), this.auth())
    if (res.status !== 200) throw new Error(`webdav stat ${res.status}`)
    return { id: key, size: Number(res.headers['content-length'] ?? 0), mtime: Date.now() }
  }

  async list(prefix: string): Promise<ObjectStat[]> {
    const body = new TextEncoder().encode(
      `<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getcontentlength/></d:prop></d:propfind>`,
    )
    const res = await this.http('PROPFIND', this.url(prefix), { ...this.auth(), depth: '1' }, body)
    if (res.status < 200 || res.status >= 300) throw new Error(`webdav list ${res.status}`)
    return parseWebdavList(new TextDecoder().decode(res.body))
  }

  async free(): Promise<number> {
    // some WebDAV servers expose quota via PROPFIND on the root
    try {
      const body = new TextEncoder().encode(
        `<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:quota-available-bytes/></d:prop></d:propfind>`,
      )
      const res = await this.http('PROPFIND', this.base, { ...this.auth(), depth: '0' }, body)
      const m = /<[^>]*quota-available-bytes[^>]*>(\d+)</.exec(new TextDecoder().decode(res.body))
      return m ? Number(m[1]) : 0
    } catch {
      return 0
    }
  }
}

/** Parse a WebDAV PROPFIND multistatus XML body (minimal). */
export function parseWebdavList(xml: string): ObjectStat[] {
  const out: ObjectStat[] = []
  const re = /<[^>]*response>([\s\S]*?)<\/[^>]*response>/g
  let m: RegExpExecArray | null
  while ((m = re.exec(xml))) {
    const block = m[1]
    const href = /<[^>]*href>([\s\S]*?)<\/[^>]*href>/.exec(block)?.[1] ?? ''
    const size = Number(/<[^>]*getcontentlength[^>]*>([\s\S]*?)<\/[^>]*getcontentlength>/.exec(block)?.[1] ?? 0)
    const key = decodeURIComponent(href.replace(/^.*?\/\/[^/]+\//, ''))
    if (key) out.push({ id: key, size, mtime: Date.now() })
  }
  return out
}

// ── Multipart upload (large files) ──────────────────────────────────────────────────────

export interface MultipartPart {
  index: number
  etag: string
}

/**
 * Split a large payload into parts and upload each with a distinct key suffix, then
 * assemble. S3 itself has a multipart API; this is a provider-agnostic equivalent that
 * uploads `<key>.partNNN` and returns the part etags for a manifest. The receiver fetches
 * the parts and concatenates. Pure: the HTTP surface is injected.
 */
export async function multipartPut(
  driver: Driver,
  http: HttpClient,
  key: string,
  data: Uint8Array,
  partSize: number,
): Promise<MultipartPart[]> {
  const parts: MultipartPart[] = []
  const n = Math.max(1, Math.ceil(data.length / partSize))
  for (let i = 0; i < n; i++) {
    const off = i * partSize
    const part = data.subarray(off, Math.min(off + partSize, data.length))
    const partKey = `${key}.part${String(i).padStart(4, '0')}`
    const st = await driver.put(partKey, part)
    parts.push({ index: i, etag: st.hash ?? '' })
    void http
  }
  return parts
}

/** Fetch and concatenate the parts of a multipart upload (in order). */
export async function multipartGet(
  driver: Driver,
  key: string,
  partCount: number,
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = []
  for (let i = 0; i < partCount; i++) {
    const partKey = `${key}.part${String(i).padStart(4, '0')}`
    const r = await driver.get(partKey)
    chunks.push(r.data)
  }
  const total = chunks.reduce((a, c) => a + c.length, 0)
  const out = new Uint8Array(total)
  let off = 0
  for (const c of chunks) {
    out.set(c, off)
    off += c.length
  }
  return out
}