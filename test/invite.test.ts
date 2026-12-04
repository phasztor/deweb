import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { createInvite, verifyInvite, parseInvite, fingerprint } from '../src/invite.js'
import { loadRegistry, listServerless } from '../src/registry.js'

test('invite round-trips and verifies', () => {
  const { token } = createInvite({ app: 'chaps.test', room: 'room-1', ttlSec: 60 })
  const p = verifyInvite(token)
  assert.equal(p.app, 'chaps.test')
  assert.equal(p.room, 'room-1')
  assert.ok(p.exp > Date.now())
})

test('invite rejects tampering', () => {
  const { token } = createInvite({ app: 'a', room: 'r' })
  const body = token.split('.')[0]
  const forged = body + 'x' + '.' + token.split('.')[1]
  assert.throws(() => verifyInvite(forged), /bad signature|malformed/)
})

test('invite rejects expiry', () => {
  const { token } = createInvite({ app: 'a', room: 'r', ttlSec: -1 })
  assert.throws(() => verifyInvite(token), /expired/)
})

test('invite carries the expected-invitee pin', () => {
  const a = generateKeyPairSync('ed25519')
  const b = generateKeyPairSync('ed25519')
  const bPub = b.publicKey.export({ format: 'der', type: 'spki' }).toString('hex')
  const aPub = a.publicKey.export({ format: 'der', type: 'spki' }).toString('hex')
  const { token } = createInvite({ app: 'a', room: 'r', pinFingerprint: fingerprint(bPub) }, a.privateKey)
  const p = verifyInvite(token)
  assert.equal(p.fp, fingerprint(bPub)) // invite pins B as the expected invitee
  assert.notEqual(fingerprint(aPub), fingerprint(bPub))
  // the inviter is identified by fingerprint(xpub) — the invitee pins this on first contact
  assert.equal(fingerprint(p.xpub), fingerprint(aPub))
})

test('registry loads all technologies and classifies', () => {
  const all = loadRegistry()
  assert.ok(all.length > 200, `expected >200, got ${all.length}`)
  assert.ok(listServerless().length > 20)
  // every entry has a known layer
  for (const t of all) assert.ok(t.layer && t.serverless)
})

test('parseInvite does not verify (unsafe read)', () => {
  const { token } = createInvite({ app: 'a', room: 'r' })
  assert.equal(parseInvite(token).app, 'a')
})