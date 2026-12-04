import { test } from 'node:test'
import assert from 'node:assert/strict'
import { signV4, parseListXml, S3Driver, WebDavDriver, parseWebdavList, multipartPut, multipartGet, type HttpClient, type HttpResponse } from '../src/s3.js'
import type { S3Config } from '../src/s3.js'

const cfg: S3Config = {
  endpoint: 'https://s3.us-east-1.amazonaws.com',
  bucket: 'mybucket',
  accessKey: 'AKIDEXAMPLE',
  secretKey: 'SECRET',
  region: 'us-east-1',
}

const emptyBody = new Uint8Array(0)

/** A fake HTTP client that records requests and returns queued responses. */
function fakeHttp(responses: HttpResponse[]) {
  const calls: Array<{ method: string; url: string; headers: Record<string, string>; body?: Uint8Array }> = []
  const client: HttpClient = async (method, url, headers, body) => {
    calls.push({ method, url, headers, body })
    return responses.shift() ?? { status: 200, headers: {}, body: emptyBody }
  }
  return { client, calls }
}

// ── SigV4 ────────────────────────────────────────────────────────────────────────────────

test('signV4 produces an Authorization header + signed headers', () => {
  const r = signV4(cfg, 'GET', '/mybucket/key', {}, {}, 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  assert.ok(r.headers.Authorization.startsWith('AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/'))
  assert.ok(r.headers.Authorization.includes('SignedHeaders='))
  assert.ok(r.headers.Authorization.includes('Signature='))
  assert.ok(r.url.startsWith('https://s3.us-east-1.amazonaws.com/mybucket/key'))
})

test('signV4 is deterministic for the same inputs', () => {
  const now = new Date('2026-01-01T00:00:00Z')
  const a = signV4(cfg, 'PUT', '/mybucket/k', {}, {}, 'abc', now)
  const b = signV4(cfg, 'PUT', '/mybucket/k', {}, {}, 'abc', now)
  assert.equal(a.headers.Authorization, b.headers.Authorization)
})

test('signV4 includes query params in the canonical request', () => {
  const r = signV4(cfg, 'GET', '/mybucket', { 'list-type': '2', prefix: 'a/b' }, {}, 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  assert.ok(r.url.includes('list-type=2'))
  assert.ok(r.url.includes('prefix=a%2Fb'))
})

// ── parseListXml ───────────────────────────────────────────────────────────────────────────

test('parseListXml extracts keys + sizes + truncation', () => {
  const xml = `<?xml version="1.0"?>
<ListBucketResult>
  <IsTruncated>true</IsTruncated>
  <Contents><Key>a.txt</Key><Size>10</Size><LastModified>2026-01-01T00:00:00Z</LastModified><ETag>"abc"</ETag></Contents>
  <Contents><Key>b.txt</Key><Size>20</Size><LastModified>2026-01-02T00:00:00Z</LastModified><ETag>"def"</ETag></Contents>
</ListBucketResult>`
  const r = parseListXml(xml)
  assert.equal(r.keys.length, 2)
  assert.equal(r.keys[0].key, 'a.txt')
  assert.equal(r.keys[0].size, 10)
  assert.equal(r.keys[0].etag, 'abc')
  assert.equal(r.truncated, true)
})

test('parseListXml handles empty', () => {
  const r = parseListXml('<ListBucketResult></ListBucketResult>')
  assert.equal(r.keys.length, 0)
  assert.equal(r.truncated, false)
})

// ── S3Driver ──────────────────────────────────────────────────────────────────────────────

test('S3Driver.put signs + sends a PUT', async () => {
  const { client, calls } = fakeHttp([{ status: 200, headers: {}, body: emptyBody }])
  const d = new S3Driver(cfg, client)
  const data = new Uint8Array([1, 2, 3])
  const st = await d.put('k', data)
  assert.equal(st.size, 3)
  assert.equal(calls[0].method, 'PUT')
  assert.ok(calls[0].url.includes('/mybucket/k'))
})

test('S3Driver.get returns body + stat', async () => {
  const body = new Uint8Array([9, 8, 7])
  const { client } = fakeHttp([{ status: 200, headers: { 'last-modified': 'Wed, 01 Jan 2026 00:00:00 GMT', etag: '"x"' }, body }])
  const d = new S3Driver(cfg, client)
  const r = await d.get('k')
  assert.deepEqual(r.data, body)
  assert.equal(r.stat.hash, 'x')
})

test('S3Driver.stat uses HEAD + content-length', async () => {
  const { client, calls } = fakeHttp([{ status: 200, headers: { 'content-length': '42', 'last-modified': 'Wed, 01 Jan 2026 00:00:00 GMT' }, body: emptyBody }])
  const d = new S3Driver(cfg, client)
  const st = await d.stat('k')
  assert.equal(st.size, 42)
  assert.equal(calls[0].method, 'HEAD')
})

test('S3Driver.list parses ListObjectsV2', async () => {
  const xml = `<ListBucketResult><Contents><Key>a</Key><Size>5</Size></Contents></ListBucketResult>`
  const { client, calls } = fakeHttp([{ status: 200, headers: {}, body: new TextEncoder().encode(xml) }])
  const d = new S3Driver(cfg, client)
  const list = await d.list('a')
  assert.equal(list.length, 1)
  assert.equal(list[0].id, 'a')
  assert.ok(calls[0].url.includes('list-type=2'))
})

test('S3Driver.put throws on non-2xx', async () => {
  const { client } = fakeHttp([{ status: 403, headers: {}, body: emptyBody }])
  const d = new S3Driver(cfg, client)
  await assert.rejects(() => d.put('k', new Uint8Array([1])), /403/)
})

test('S3Driver.get throws on non-200', async () => {
  const { client } = fakeHttp([{ status: 404, headers: {}, body: emptyBody }])
  const d = new S3Driver(cfg, client)
  await assert.rejects(() => d.get('missing'), /404/)
})

test('S3Driver.free returns 0', async () => {
  const { client } = fakeHttp([])
  const d = new S3Driver(cfg, client)
  assert.equal(await d.free(), 0)
})

// ── WebDAV ────────────────────────────────────────────────────────────────────────────────

test('parseWebdavList extracts hrefs + sizes', () => {
  const xml = `<d:multistatus xmlns:d="DAV:">
    <d:response><d:href>https://dav.example.com/dav/a.txt</d:href><d:propstat><d:prop><d:getcontentlength>12</d:getcontentlength></d:prop></d:propstat></d:response>
    <d:response><d:href>https://dav.example.com/dav/b.txt</d:href><d:propstat><d:prop><d:getcontentlength>34</d:getcontentlength></d:prop></d:propstat></d:response>
  </d:multistatus>`
  const out = parseWebdavList(xml)
  assert.equal(out.length, 2)
  assert.equal(out[0].id, 'dav/a.txt')
  assert.equal(out[0].size, 12)
})

test('WebDavDriver.put + get round-trips', async () => {
  const data = new Uint8Array([4, 5, 6])
  const { client, calls } = fakeHttp([
    { status: 201, headers: {}, body: new Uint8Array(0) },
    { status: 200, headers: {}, body: data },
  ])
  const d = new WebDavDriver('https://dav.example.com/remote.php/dav/files/u', 'u', 'p', client)
  const st = await d.put('k', data)
  assert.equal(st.size, 3)
  const r = await d.get('k')
  assert.deepEqual(r.data, data)
  assert.ok(calls[0].headers.authorization.startsWith('Basic '))
})

test('WebDavDriver.list parses multistatus', async () => {
  const xml = `<d:multistatus xmlns:d="DAV:"><d:response><d:href>/dav/a</d:href><d:propstat><d:prop><d:getcontentlength>5</d:getcontentlength></d:prop></d:propstat></d:response></d:multistatus>`
  const { client } = fakeHttp([{ status: 207, headers: {}, body: new TextEncoder().encode(xml) }])
  const d = new WebDavDriver('https://dav.example.com', 'u', 'p', client)
  const list = await d.list('')
  assert.equal(list.length, 1)
})

test('WebDavDriver.free reads quota', async () => {
  const xml = `<d:multistatus xmlns:d="DAV:"><d:response><d:propstat><d:prop><d:quota-available-bytes>999</d:quota-available-bytes></d:prop></d:propstat></d:response></d:multistatus>`
  const { client } = fakeHttp([{ status: 207, headers: {}, body: new TextEncoder().encode(xml) }])
  const d = new WebDavDriver('https://dav.example.com', 'u', 'p', client)
  assert.equal(await d.free(), 999)
})

// ── multipart ──────────────────────────────────────────────────────────────────────────────

test('multipartPut + multipartGet round-trips', async () => {
  const store = new Map<string, Uint8Array>()
  const fakeDriver = {
    name: 'fake',
    caps: { maxSize: 1e9, supportsHash: true, supportsRange: true },
    put: async (k: string, d: Uint8Array) => { store.set(k, d); return { id: k, size: d.length, mtime: 0, hash: 'h' } },
    get: async (k: string) => ({ stat: { id: k, size: store.get(k)!.length, mtime: 0 }, data: store.get(k)! }),
    stat: async (k: string) => ({ id: k, size: store.get(k)!.length, mtime: 0 }),
    list: async () => [],
    free: async () => 0,
  }
  const data = new Uint8Array(1000)
  for (let i = 0; i < 1000; i++) data[i] = i % 256
  const parts = await multipartPut(fakeDriver as any, fakeHttp([]).client, 'big', data, 128)
  assert.equal(parts.length, Math.ceil(1000 / 128))
  const out = await multipartGet(fakeDriver as any, 'big', parts.length)
  assert.deepEqual(out, data)
})