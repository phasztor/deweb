// Invite token — the one artifact every discovery carrier (QR · mDNS · DHT · public relay)
// carries. It is a *waiting room*, not a secret and not the data path (§6.5 of the design doc).
//
//   chaps:<base64url(payload)>.<base64url(ed25519 signature over the payload part)>
//
// The signature binds the token to the inviter's long-term key so a relay cannot forge or
// silently swap it. `fp` pins the inviter's key for continuity (TOFU); `exp`+`n` stop replay.
import { generateKeyPairSync, createPublicKey, sign, verify, createHash, randomBytes } from 'node:crypto'

export const PREFIX = 'chaps:'

export interface InvitePayload {
  /** format version */
  v: 1
  /** app/room namespace, e.g. 'chaps.example.com' */
  app: string
  /** room id derived from the invite (both peers must agree) */
  room: string
  /** inviter long-term public key, hex (ed25519) */
  xpub: string
  /** optional pinned fingerprint of the *expected* peer (hex sha256 of pubkey) */
  fp?: string
  /** expiry, unix ms */
  exp: number
  /** nonce, hex */
  n: string
  /** optional LAN signaling base URL of the host, e.g. 'http://192.168.0.153:8098'.
   *  When present the joiner posts /signal here (not its own origin) so a phone whose
   *  join page is served by its own Termux localhost still reaches the laptop host. */
  host?: string
}

const b64u = (b: Buffer) => b.toString('base64url')
const unb64u = (s: string) => Buffer.from(s, 'base64url')

export function fingerprint(pubHex: string): string {
  return createHash('sha256').update(pubHex, 'hex').digest('hex')
}

export interface CreateOpts {
  app: string
  room: string
  /** seconds until expiry (default 600) */
  ttlSec?: number
  /** pin this peer's fingerprint (the invitee is expected to be this key) */
  pinFingerprint?: string
  /** LAN signaling base URL of the host (e.g. 'http://192.168.0.153:8098') */
  host?: string
}

export function createInvite(opts: CreateOpts, signingKey?: ReturnType<typeof generateKeyPairSync>['privateKey']): { token: string; payload: InvitePayload } {
  const key = signingKey ?? generateKeyPairSync('ed25519').privateKey
  const xpub = createPublicKey(key).export({ format: 'der', type: 'spki' }).toString('hex')
  const payload: InvitePayload = {
    v: 1,
    app: opts.app,
    room: opts.room,
    xpub,
    fp: opts.pinFingerprint,
    exp: Date.now() + (opts.ttlSec ?? 600) * 1000,
    n: randomBytes(8).toString('hex'),
    host: opts.host,
  }
  const body = b64u(Buffer.from(JSON.stringify(payload)))
  const sig = b64u(sign(null, Buffer.from(body), key))
  return { token: PREFIX + body + '.' + sig, payload }
}

export function parseInvite(token: string): InvitePayload {
  if (!token.startsWith(PREFIX)) throw new Error('bad prefix')
  const body = token.slice(PREFIX.length).split('.')[0]
  return JSON.parse(unb64u(body).toString('utf8'))
}

/** Verify signature + expiry. Throws on failure. Returns the payload (pin the inviter via
 *  fingerprint(payload.xpub)). The optional `payload.fp` is the *expected invitee* pin and is
 *  enforced by the inviter on peer-join (see connection.ts), not here. */
export function verifyInvite(token: string): InvitePayload {
  if (!token.startsWith(PREFIX)) throw new Error('malformed: bad prefix')
  const parts = token.slice(PREFIX.length).split('.')
  if (parts.length !== 2 || !parts[0] || !parts[1]) throw new Error('malformed')
  const [body, sig] = parts
  let payload: InvitePayload
  try {
    payload = JSON.parse(unb64u(body).toString('utf8'))
  } catch {
    throw new Error('malformed')
  }
  const ok = verify(null, Buffer.from(body), { key: Buffer.from(payload.xpub, 'hex'), format: 'der', type: 'spki' }, unb64u(sig))
  if (!ok) throw new Error('bad signature')
  if (payload.exp < Date.now()) throw new Error('expired')
  return payload
}