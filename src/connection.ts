// Connection lifecycle (§6.5): untrusted rendezvous → mutual auth → serverless direct.
//  ① verify the invite (signature + expiry + optional fingerprint pin)
//  ② discovery carries the invite to a temporary rendezvous (public relay / mDNS / DHT / QR)
//  ③ on peer join, authenticate: pin the peer's long-term key, reject mismatches
//  ④ the transport (Trystero/WebRTC) is already direct — relay is out of the loop
import { verifyInvite, fingerprint, type InvitePayload } from './invite.js'
import { createDiscovery, type Peer } from './discovery.js'

export interface ConnectionOptions {
  discovery?: string
  /** pin the expected peer fingerprint (mutual-auth: only this key may join) */
  expectedPeerFp?: string
}

export interface Connection {
  invite: InvitePayload
  onAuthenticatedPeer: (cb: (peer: Peer) => void) => void
  stop: () => void
}

export async function connect(token: string, opts: ConnectionOptions = {}): Promise<Connection> {
  const invite = verifyInvite(token) // ① throws on bad/expired/forged
  const strategy = createDiscovery(opts.discovery ?? 'nostr')
  const authCbs: Array<(p: Peer) => void> = []
  let stopped = false
  // ③ the invite may pin the expected invitee; otherwise the caller may supply one
  const expectedFp = opts.expectedPeerFp ?? invite.fp

  const handle = await strategy.start(invite, {
    onPeer: (peer) => {
      if (expectedFp && peer.fingerprint && fingerprint(peer.fingerprint) !== expectedFp) {
        return // silently drop — do not reveal why to an unauthenticated peer
      }
      for (const cb of authCbs) cb(peer) // ④ direct, authenticated peer
    },
  })

  return {
    invite,
    onAuthenticatedPeer: (cb) => authCbs.push(cb),
    stop: () => {
      if (stopped) return
      stopped = true
      handle.stop()
    },
  }
}