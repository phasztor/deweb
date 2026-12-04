# CHAPS

Serverless-first, WebRTC + libp2p decentralised P2P network. See
[`CHAPS-research-and-architecture.md`](./CHAPS-research-and-architecture.md) for the full design
and the annotated inventory of all 200+ source technologies.

## What's here (integration scaffold)

| Path | Role |
|------|------|
| `data/technologies.tsv` | raw capture of all 242 links (url, status, title) |
| `src/registry.ts` | **the integration point** — classifies every link by layer + serverless-relevance |
| `src/invite.ts` | invite token: `chaps:<payload>.<ed25519 sig>` — the one artifact every discovery carrier carries |
| `src/discovery.ts` | pluggable carriers (Nostr/public-relay now; mDNS/DHT/QR are the same interface) |
| `src/connection.ts` | lifecycle: verify invite → rendezvous → authenticate → direct (serverless) |
| `src/seed-directory.ts` | the "living seed list" (§5.6): capped ~2k, consent-based, deficit load-balanced bootstrap directory |
| `scripts/gen-registry.ts` | prints layer counts (`npm run registry`) |

## Run

```sh
npm install
npm test          # 11 tests: invite sign/verify/expire/tamper/pin + registry + seed directory
npm run registry  # layer breakdown of all 242 technologies
```

## Design in one paragraph

Discovery is **untrusted** — an invite token is shared by QR / mDNS / DHT / **open public relay**
(Nostr), never identity-bearing centralised platforms (they deanonymise the poster). The token is a
*waiting room*, not a secret and not the data path. Peers meet at a temporary rendezvous, then
**mutually authenticate** (invite signature + pinned long-term keys), and only then use the direct
WebRTC channel — the relay is already out of the loop. Content is content-addressed (IPFS/boxo CDC)
with store-and-forward as the always-works Tier-A fallback.

## Status

Phase 0/1 scaffold. `discovery.ts` ships the Nostr strategy; mDNS/DHT/QR strategies implement the
same two-method interface. `connection.ts` is transport-agnostic over `DiscoveryStrategy`.