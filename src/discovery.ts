// Pluggable discovery carriers. Every strategy carries the SAME invite token; only the
// transport differs (QR · mDNS · DHT · open public relay). No identity-bearing platforms.
import type { InvitePayload } from './invite.js'

export interface Peer {
  /** transport-level peer id (per-strategy) */
  id: string
  /** long-term identity (hex pubkey) when the strategy exposes it, e.g. Trystero userId */
  fingerprint?: string
}

export interface DiscoveryHandlers {
  onPeer: (peer: Peer) => void
  onLeave?: (id: string) => void
}

export interface DiscoveryStrategy {
  name: string
  start(invite: InvitePayload, h: DiscoveryHandlers): Promise<{ stop: () => void }>
}

// Nostr over public relays (Trystero default) — the "worst case, open public relays" carrier.
// The relay only relays signaling; the WebRTC data channel is direct (serverless).
export class NostrStrategy implements DiscoveryStrategy {
  name = 'nostr'
  async start(invite: InvitePayload, h: DiscoveryHandlers) {
    const { joinRoom } = await import('trystero')
    const room = joinRoom({ appId: invite.app }, invite.room, {
      onJoinError: () => {},
    })
    room.onPeerJoin(({ peerId, userId }: { peerId: string; userId: string }) => {
      h.onPeer({ id: peerId, fingerprint: userId })
    })
    if (h.onLeave) room.onPeerLeave(({ peerId }: { peerId: string }) => h.onLeave!(peerId))
    return { stop: () => room.leave() }
  }
}

const STRATEGIES: Record<string, () => DiscoveryStrategy> = {
  nostr: () => new NostrStrategy(),
}

export function createDiscovery(name = 'nostr'): DiscoveryStrategy {
  const make = STRATEGIES[name]
  if (!make) throw new Error(`unknown discovery strategy: ${name}`)
  return make()
}

export const discoveryNames = () => Object.keys(STRATEGIES)