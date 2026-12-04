import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  sealShard,
  openShard,
  serialize,
  deserialize,
  sealFile,
  openFile,
  deriveKey,
  deriveFileKey,
  deriveGenerationKey,
  deriveNonce,
  newMasterSecret,
  newFileId,
  Keyring,
  sealUnder,
  openUnder,
  FileKeyCache,
  rewrapKey,
  encryptFile,
  decryptFile,
  constantTimeEqualHex,
  shardFingerprint,
  MAGIC,
  VERSION,
  type FileContext,
} from '../src/aead.js'

const master = Buffer.from(newMasterSecret(), 'hex')

test('seal + open round-trips a shard', () => {
  const data = new Uint8Array([1, 2, 3, 4, 5])
  const key = deriveFileKey(master, 'f1')
  const sealed = sealShard(data, key, 'f1', 0)
  const out = openShard(sealed, key)
  assert.deepEqual(out, data)
})

test('sealed header is self-describing', () => {
  const key = deriveFileKey(master, 'f1')
  const sealed = sealShard(new Uint8Array([9]), key, 'f1', 3)
  assert.equal(sealed.header.magic, MAGIC)
  assert.equal(sealed.header.version, VERSION)
  assert.equal(sealed.header.fileId, 'f1')
  assert.equal(sealed.header.shard, 3)
  assert.equal(sealed.header.nonce.length, 24)
  assert.equal(sealed.header.tag.length, 32)
})

test('tampered ciphertext fails to open', () => {
  const key = deriveFileKey(master, 'f1')
  const sealed = sealShard(new Uint8Array(10).fill(7), key, 'f1', 0)
  sealed.ciphertext[0] ^= 0xff
  assert.throws(() => openShard(sealed, key))
})

test('wrong key fails to open', () => {
  const sealed = sealShard(new Uint8Array(5), deriveFileKey(master, 'f1'), 'f1', 0)
  assert.throws(() => openShard(sealed, deriveFileKey(master, 'f2')))
})

test('shard replay at a different index fails (AAD binding)', () => {
  const key = deriveFileKey(master, 'f1')
  const sealed = sealShard(new Uint8Array([1, 2, 3]), key, 'f1', 0)
  sealed.header.shard = 1 // try to move it
  assert.throws(() => openShard(sealed, key))
})

test('serialize + deserialize round-trips', () => {
  const key = deriveFileKey(master, 'f1')
  const sealed = sealShard(new Uint8Array([5, 6, 7]), key, 'f1', 2)
  const bytes = serialize(sealed)
  const back = deserialize(bytes)
  assert.deepEqual(back.header, sealed.header)
  assert.deepEqual(back.ciphertext, sealed.ciphertext)
  assert.deepEqual(openShard(back, key), new Uint8Array([5, 6, 7]))
})

test('deserialize rejects malformed', () => {
  assert.throws(() => deserialize(new Uint8Array(2)), /short/)
  const bad = new Uint8Array(8)
  new DataView(bad.buffer).setUint32(0, 999) // huge header len
  assert.throws(() => deserialize(bad), /header length/)
})

test('sealFile + openFile round-trips multiple shards', () => {
  const shards = [new Uint8Array([1]), new Uint8Array([2]), new Uint8Array([3])]
  const sealed = sealFile(shards, master, 'fileA')
  const out = openFile(sealed, master, 'fileA')
  assert.equal(out.length, 3)
  assert.deepEqual(out[0], shards[0])
  assert.deepEqual(out[2], shards[2])
})

test('openFile fails if a shard is tampered', () => {
  const shards = [new Uint8Array(4).fill(1), new Uint8Array(4).fill(2)]
  const sealed = sealFile(shards, master, 'fileB')
  sealed[1].ciphertext[0] ^= 0xff
  assert.throws(() => openFile(sealed, master, 'fileB'))
})

test('deriveNonce is deterministic + unique per shard', () => {
  const a = deriveNonce('f1', 0)
  const b = deriveNonce('f1', 0)
  const c = deriveNonce('f1', 1)
  assert.deepEqual(a, b)
  assert.notDeepEqual(a, c)
})

test('deriveKey is deterministic', () => {
  const a = deriveKey(master, 'info')
  const b = deriveKey(master, 'info')
  assert.deepEqual(a, b)
  assert.equal(a.length, 32)
})

test('generation keys differ', () => {
  const g0 = deriveGenerationKey(master, 0)
  const g1 = deriveGenerationKey(master, 1)
  assert.notDeepEqual(g0, g1)
})

test('Keyring generate + unwrap + rotate', () => {
  const kr = new Keyring(master)
  kr.generate(0, 'f1')
  const k0 = kr.unwrap(0)
  assert.equal(k0.length, 32)
  kr.rotate(0, 'f1')
  assert.equal(kr.size, 2)
  assert.notDeepEqual(kr.unwrap(0), kr.unwrap(1))
})

test('Keyring unwrap unknown throws', () => {
  const kr = new Keyring(master)
  assert.throws(() => kr.unwrap(5), /unknown/)
})

test('sealUnder + openUnder round-trips with a file context', () => {
  const ctx: FileContext = { master, fileId: 'ctx1', generation: 2 }
  const sealed = sealUnder(new Uint8Array([10, 20, 30]), ctx, 0)
  const out = openUnder(sealed, ctx)
  assert.deepEqual(out, new Uint8Array([10, 20, 30]))
})

test('newMasterSecret + newFileId are hex', () => {
  assert.equal(newMasterSecret().length, 64)
  assert.equal(newFileId().length, 16)
})

test('FileKeyCache caches + invalidates', () => {
  const c = new FileKeyCache(2)
  const k0 = c.get(master, 0, 'f1')
  const k0b = c.get(master, 0, 'f1')
  assert.deepEqual(k0, k0b) // cached
  c.invalidate(0)
  assert.equal(c.size, 0)
})

test('rewrapKey re-encrypts under a new master', () => {
  const newMaster = Buffer.from(newMasterSecret(), 'hex')
  const wrapped = rewrapKey(master, newMaster, 3)
  const dk = openShard(wrapped, newMaster)
  assert.equal(dk.length, 32)
})

test('encryptFile + decryptFile round-trips', () => {
  const shards = [new Uint8Array([1, 2]), new Uint8Array([3, 4])]
  const rec = encryptFile(shards, master, 1)
  assert.equal(rec.fileId.length, 16)
  assert.equal(rec.generation, 1)
  const out = decryptFile(rec, master)
  assert.deepEqual(out[0], shards[0])
  assert.deepEqual(out[1], shards[1])
})

test('decryptFile fails on tampered shard', () => {
  const rec = encryptFile([new Uint8Array(4).fill(5)], master)
  rec.shards[0].ciphertext[0] ^= 0xff
  assert.throws(() => decryptFile(rec, master))
})

test('constantTimeEqualHex compares hex strings', () => {
  assert.equal(constantTimeEqualHex('abcd', 'abcd'), true)
  assert.equal(constantTimeEqualHex('abcd', 'abce'), false)
  assert.equal(constantTimeEqualHex('abc', 'abcd'), false)
})

test('shardFingerprint is the tag prefix', () => {
  const sealed = sealShard(new Uint8Array([1]), deriveFileKey(master, 'f1'), 'f1', 0)
  assert.equal(shardFingerprint(sealed), sealed.header.tag.slice(0, 16))
})