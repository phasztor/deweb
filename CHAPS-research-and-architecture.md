# CHAPS — Research & Architecture (v0.1)

Goal (from the brief): a **WebRTC-and-many-other-technologies** decentralised P2P network,
**serverless discovery as far as possible**, and **universal plug-and-play connectivity with no
manual network/router configuration**.

This document does three things:
1. Triages `resources.txt` against the three hard requirements.
2. Fills gaps with the 2025–2026 state of the art (with the numbers that matter).
3. Proposes a concrete, buildable architecture + a phased MVP.

---

## 0. Serverless, taken seriously

### 0.1 Four meanings — only one is impossible

"Serverless" is not one thing. Separate them before judging feasibility:

| Meaning | Feasible? | Why |
|---------|-----------|-----|
| (1) No **operator-run** central infrastructure | ✅ | Roles can be peer-played; commons (DHT/Nostr) is not *yours* |
| (2) No **central control / privileged node** | ✅ | Every node is interchangeable; roles are stateless |
| (3) No **always-on server you must provision** | ✅ | The user's own router/Pi is always-on and is *not a server* |
| (4) No **third-party node ever** participates | ❌ | NAT traversal + bootstrap are physics, not engineering |

My first draft optimised for (4) and declared defeat. That was the wrong target. (1)–(3) are the
real goal and are reachable. The whole design below is "serverless in sense (1)–(3)."

### 0.2 The reframe: every "server" is a stateless *role*

| "Server" | Reframe | Played by |
|----------|---------|-----------|
| Bootstrap node | "first friend" — a phone number | any peer; spread via DNS/QR/mDNS |
| Signaling server | "phone book" — SDP exchange | mDNS · DHT · Nostr · **the address itself** |
| Relay / TURN | "courier" — carries packets for the NAT'd | any public peer (circuit-relay-v2) |
| Tracker | "notice board" — who has what | DHT · gossip |
| Always-on presence | "the house's own device" | user's OpenWrt router / Pi |

A role is not a server. The question is no longer "how do we remove servers" but **"can the
network run on roles alone, with zero dedicated infrastructure?"** — and the answer is yes, with
one honest caveat about *latency* (§0.5).

### 0.3 The primitive: two people on the same WiFi = a complete serverless network

This is the purest true statement and the atom everything scales from:

> Two devices on the same LAN, running CHAPS, find each other over **mDNS** with **zero servers,
> zero accounts, zero config, zero internet**, and sync content directly. That is a complete,
> working, serverless CHAPS network — today.

Everything else is *scaling that primitive* across the internet, and every scaling mechanism is
either **a commons** (DHT, Nostr — not your server) or **an encounter** (store-and-forward,
sneakernet). Nothing reintroduces an operator server.

### 0.4 Content distribution is the *most* serverless workload — lean in

CHAPS is content distribution, not (only) real-time. That matters enormously, because
**content-addressing + store-and-forward removes the need for real-time reachability entirely.**
This is how BitTorrent and IPFS already run at planetary scale with no operator server:

- Content is addressed by hash (CID / infohash), not by location.
- Peers are *moving caches*; content spreads like an epidemic (gossip).
- You do **not** need a live relay to deliver a file — if a direct path fails *now*, another peer
  carries it *later*. The relay becomes a **latency optimisation, not a correctness requirement.**

So for the content layer, "serverless" is not a compromise — it is the *native* mode. The relay
only re-enters for **real-time** features (chat/calls) across symmetric NAT, where you genuinely
need a courier *right now*. Even then the courier is a peer role, not infrastructure.

### 0.5 Signaling-free WebRTC: the address *is* the introduction

WebRTC "needs signaling" is usually stated as a law. It isn't — it needs *an introduction*, and
the introduction can be the address itself:

- **WebRTC-Direct `certhash` multiaddr** (`/ip4/…/udp/…/webrtc-direct/certhash/…`): a browser
  dials a native node with **no signaling server at all** — the cert hash in the address *is* the
  handshake. Distribute that address by QR, link, mDNS, or DHT. Signaling-free.
- **Browser↔browser** still needs SDP exchange, but that can be mDNS (LAN), a DHT record (WAN),
  Nostr (commons), or manual copy-paste. All serverless in sense (1)–(3).
- **Ground truth — out-of-band (Tier −1):** [`svarunan/serverless-webrtc`](https://github.com/svarunan/serverless-webrtc)
  proves the floor case: two peers connect with **no server, no discovery, no internet** by a
  human copy-pasting the SDP offer/answer. It is a *learning demo* (not production, doesn't scale,
  still needs ICE/TURN for NAT), but it establishes the axiom the rest of this section rests on:
  **the signaling channel can be a person with a QR code.** Everything above (mDNS/DHT/Nostr) is
  just that same string-channel, automated. This is also the **air-gap fallback** and the
  **universal-plug-and-play UX**: encode the offer as a QR (fromsmash "shazam button", L152) →
  scan → answer as QR → scan back → connected, zero config, works with no network at all.

### 0.6 The two-tier degradation rule (never depend on the commons)

| Tier | Contains | Infrastructure | Always works? |
|------|----------|----------------|---------------|
| **A — infrastructure-free** | mDNS/BLE/WiFi-NAN + direct + store-and-forward | none | ✅ always (even offline) |
| **B — commons-assisted** | DHT · Nostr relays · community relays | third-party commons | ⚠ opportunistic |

**Rule: Tier A is a strict subset that must always function; Tier B is pure acceleration.** The
network degrades to Tier A (local, store-and-forward) and never *stops working* when the commons
is down, blocked, or absent. This is what makes it "serverless as possible" rather than
"serverless until the relays die."

### 0.7 The always-on problem, solved without a server

Pure P2P dies when every laptop sleeps. Serverless answers:

- **Store-and-forward + CRDT** ⇒ eventual consistency, no always-on node required for *correctness*.
- **The user's own router** (OpenWrt CHAPS package) is always-on, provides mDNS + UPnP port-map +
  relay + DHT bootstrap — and is *the user's device*, not operator infrastructure. This single
  move gives the home always-on capacity and zero-config for every device in it.
- **Persistence contract:** "seed or it dies" (BitTorrent). You pin what you care about; the
  swarm keeps it. No operator controls your data's survival — which is a *feature*.

### 0.8 What is genuinely impossible, and why (the honest residue)

- **The first-ever connection** needs *someone* reachable — but that someone is a **peer**, not a
  server you run. A "well-known peer" is just a phone number in DNS/QR/mDNS.
- **Real-time across symmetric NAT with zero third party** — physically impossible; you need
  *someone* to relay packets *now*. That someone can be a peer (courier role), never must be infra.
- **Instant reachability when literally no device is on** — needs *some* always-on device, but it
  can be the user's own router.

None of these require an *operator server*. They require *a peer to exist* — which is the
definition of a P2P network, not a violation of serverless.

### 0.9 Net

Serverless in sense (1)–(3) is **fully achievable**, and for content distribution it is the
*native* mode (store-and-forward, no relay needed for correctness). The only thing that can never
be removed is *"a peer must exist"* — which is not a server. Design target: **roles, not
servers; Tier-A-always-works; commons as optional acceleration; the router as the serverless
always-on.**

---

## 1. Requirements decomposition

| # | Requirement | What it really means | Hard sub-problems |
|---|-------------|----------------------|-------------------|
| R1 | WebRTC-based | Browser↔browser, browser↔native, native↔native, one identity | WebRTC only runs in browsers natively; needs pion/webrtc-rs for native; needs signaling |
| R2 | Serverless discovery | No central directory; peers find each other | Bootstrap problem; NAT'd peers can't be dialed; browser can't mDNS/multicast |
| R3 | Zero-config connectivity | No router/login/port-forward by the user | UPnP/NAT-PMP/PCP optional; STUN + hole punch; TURN fallback; CGNAT |
| R4 (implied) | "many other technologies" | Storage, live state, naming, mesh, anonymity | Content layer, CRDT layer, naming layer, optional L1/L2 mesh |
| R5 (implied) | Universal plug-and-play | Any device/OS/browser joins with an invite | Capability tiers: full (native) vs limited (browser) |

---

## 2. Resource triage (what in `resources.txt` actually matters)

### 2.1 Directly load-bearing (build on these)

| Resource | Role in CHAPS |
|----------|---------------|
| libp2p (L9), js-ipfs/Helia (L160), boxo chunker (L286) | **Substrate**: multi-transport, PeerID/multiaddr, DHT, AutoNAT, hole punch, relay, content chunking |
| WebRTC source (L17), simple-peer (L194), Trystero (L148), chitchatter (L149), [serverless-webrtc](https://github.com/svarunan/serverless-webrtc) | **Browser transport + serverless signaling patterns** (serverless-webrtc = the zero-infra out-of-band floor case) |
| signalhub (L136/206), webcat (L135) | Signalling-server pattern (fallback) |
| Mainline DHT (L51), Kademlia (L48/52), kad (L158), bittorrent-dht (L167), dht-rpc (L173) | **Serverless WAN discovery** |
| mDNS/bonjour (L171/177/178), multicast-dns (L178), polo (L180), dns-discovery (L174), airs swarm (L166) | **Zero-config LAN discovery** |
| STUN/TURN/ICE/UPnP/NAT-PMP/PCP/ALG (L261–265) | **NAT traversal toolkit** |
| dumbpipe (L116 ⚠ "IMPORTANT") | Reference for "hole punching + NAT handled for you" |
| iroh / n0-computer (referenced via dumbpipe) | **Best-in-class hole punching (~90%) + open relays + DHT/DNS discovery** |
| IPFS/boxo CDC (L286–304) | **Content-addressed chunking, dedup, Merkle DAG** |
| WebTorrent (L15), bittorrent-protocol (L168), tracker (L170) | **WebRTC swarm interop + Web Seed fallback** |
| Nostr (L127) + Trystero nostr strategy | **Serverless browser signaling** (open relays, no account) |
| CRDT: m-ld (L138), hypercore (L53), gun (L11), orbitdb (L10), yjs (via rxdb) | **Live replicated state** |
| IPNS (L8), Handshake (L118), URI (L65) | **Naming** |
| Syncthing (L13), Resilio (L4) | File-sync UX reference; "sync by importance" idea |
| OverSim (L55) | **Simulation harness** to test resilience before building |

### 2.2 Important but deferred (phase 2+)

- **Native WebRTC**: pion (Go), webrtc-rs (Rust) — needed the moment you want non-browser peers.
- **Mesh / L1-L2**: Reticulum (L16), meshtastic (L22), meshcore (L25), disaster-radio (L24),
  CellSol (L23), BATMAN/OLSR (L96/97), n2n (L94), dn42 (L93), Netsukuku (L95).
- **Anonymity**: I2P (L49/76), Tor (L73), GNUnet (L64), Freenet/Hyphanet (L61/62), riffle (L74),
  hidden-lake / post-quantum (L120).
- **Storage / self-healing FS**: Tahoe-LAFS (L26), Ceph (L41), IPFS cluster, Storj (L6), Sia (L5),
  Perkeep (L46), hyperdrive (L213).
- **Router-side**: OpenWrt (L31), dd-wrt (L106), FirmAE (L284), DeviWiki/TechInfoDepot (L32/33)
  — for the "run a CHAPS node on the router" play.
- **Compression research** (L309–362): neural aggregate compression. **Research track, NOT MVP.**

### 2.3 Skip / low priority (with reason)

- Polkadot (L12), most "awesome-*" list links (L230–252) — keep as reading, not deps.
- Coda (L35), XAM (L47), Gnutella (L27) — historical; mine for ideas only.
- Waste (L70), ZeroNet (L30), twister (L78) — superseded by modern stacks.

---

## 3. State of the art that changes the design (2025–2026)

1. **libp2p WebRTC-Direct is stable (go-libp2p, 2025).** Browsers connect to native libp2p nodes
   **with no signaling server and no CA cert**, via a `certhash` embedded in the multiaddr
   (`/ip4/…/udp/…/webrtc-direct/certhash/…`). This is the single biggest unlock for R1+R2.
2. **AutoTLS (libp2p 2025→2026)** — Let's Encrypt wildcard certs for libp2p nodes, enabling
   secure browser↔browser WebSockets without self-signed warnings. Rolling out 2026.
3. **WebTransport (HTTP/3 over QUIC)** is now in js-libp2p and rust-libp2p — an alternative
   browser transport with lower latency than WebSockets.
4. **AutoNAT v2** gives per-address reachability (IPv4/IPv6/browser), so relay selection is accurate.
5. **Circuit Relay v2** is the standard relay fallback; *every* public dialable peer can be a
   limited relay — relay capacity is a network property, not a company.
6. **Nostr as signaling** is production-viable (Trystero default, RxDB, GenosDB). Open relays,
   no API key, encrypted SDPs. Caveat: relays are third-party operated (see §7 risks).
7. **iroh** = QUIC + multipath + relays + DHT/DNS discovery, ~90% hole punch, "connect by endpoint
   ID, no router config." Excellent native fast-path; browser story weaker than libp2p.
8. **QUIC hole punching** (IETF draft) is ~0.5 RTT faster than TCP hole punching — relevant if you
   build native.

**Takeaway:** the *substrate* should be **libp2p** (widest browser+native coverage, all the
primitives), with **iroh-style QUIC hole punching** as inspiration / optional native fast-path.

---

## 4. Proposed architecture (layered)

```
┌─────────────────────────────────────────────────────────────┐
│ L5 Apps: chat · files · social (ActivityPub) · search        │
├─────────────────────────────────────────────────────────────┤
│ L4 State: CRDT (yjs / m-ld / hypercore) · OrbitDB · Gun      │
├─────────────────────────────────────────────────────────────┤
│ L3 Content: IPFS/Helia (CDC chunker, CIDs, Bitswap, DAG)     │
│             + WebTorrent dual-manifest (SHA-1 infohash bridge)│
├─────────────────────────────────────────────────────────────┤
│ L2 Naming: IPNS · DNSLink · Handshake · urn:chaps:…          │
├─────────────────────────────────────────────────────────────┤
│ L1 Transport: libp2p (QUIC · WebTransport · WebSocket ·      │
│               WebRTC-Direct · TCP) + Noise + yamux           │
│      hole punch: DCUtR · AutoNAT v2 · circuit-relay-v2       │
├─────────────────────────────────────────────────────────────┤
│ L0 Discovery: mDNS/LAN · Mainline DHT · Nostr relays ·       │
│               bootstrap list · invite/QR                     │
└─────────────────────────────────────────────────────────────┘
```

Native nodes (Go/Rust/Node) run the **full** stack. Browsers run L1–L5 over
WebRTC-Direct/WebTransport/WebSocket + Nostr signaling. A **bridge node** (native, e.g. on a Pi
or OpenWrt router) is simultaneously a full libp2p node *and* a Nostr-signaling participant, so
browser and native worlds share one swarm.

---

## 5. Serverless discovery design (tiered, degrade gracefully)

| Tier | Mechanism | Zero-config? | Reaches | Notes |
|------|-----------|--------------|---------|-------|
| **−1** | **Out-of-band / QR / NFC / manual SDP** (serverless-webrtc L148) | ✅ (needs a human) | Any, **even air-gapped** | The floor case: a string channel is all signaling needs. Universal "shazam" UX (L152). Doesn't scale; 1:1 pairing. |
| 0 | **mDNS / DNS-SD** (L171–180) | ✅ | LAN only | Native only (browsers can't multicast). Instant local find. |
| 1 | **Mainline DHT / libp2p Kademlia** (L48–52) | ✅ (needs bootstrap) | WAN | No central server. Needs a few hardcoded bootstrap peers + DNS bootstrap. |
| 2 | **Nostr relays** (L127, Trystero) | ✅ (public relays) | WAN, browser-friendly | SDP exchange only; data stays P2P. Third-party operated. |
| 3 | **Invite / QR / manual multiaddr** | ⚠ (out-of-band) | Any | Private groups; the escape hatch when all else fails. |

**Bootstrap is the irreducible minimum.** You always need *one* reachable node to start. Mitigate:
- Ship a small, diverse, **swappable** bootstrap list (multiaddr + Nostr relay set).
- **DNS-based bootstrap** (a `bootstrap.chaps…` TXT record) so you can rotate without a release.
- Let any peer that successfully connects become a **vouch/relay** for others (gossip).

Design rule: **discovery is a set of pluggable strategies, not one protocol.** Copy Trystero's
model — same API, swap the strategy (nostr / torrent / mqtt / mDNS / DHT) by config.

**Two-tier rule (from §0.6):** Tier 0–1 above are the *commons* (Tier B, opportunistic). The
infrastructure-free Tier A is: **mDNS on LAN + store-and-forward when no live path exists.** For
content this is sufficient — a chunk that can't be fetched now is fetched from another peer later;
no relay is required for correctness. Tier B only reduces latency. The network must keep working
with Tier B entirely absent.

**The shared artifact is the invite token (§6.5), not a raw address.** Every tier above is just a
*carrier* of the same token `{ rendezvous, ephemeral pubkey, expiry, nonce }`. Discovery channel =
pluggable (**QR · mDNS · DHT · open public relay**); **identity-bearing centralised platforms are
excluded** (they leak who posted). Security is established *after* the temporary connection.

### 5.6 Bootstrap directory — the "living seed list" (your idea, formalised)

A fresh node still needs *one* reachable peer. Your idea — a capped, consent-based, load-balanced,
continuously-updated list — is the right answer, and it is a synthesis of four mature patterns:

| System | Mechanism | What CHAPS takes |
|--------|-----------|------------------|
| **Freenet** (opennet) | prepackaged `seednodes.fref`; seednode "announces" the newcomer to nearby nodes; continuous **path-folding** churn; **darknet** = manual F2F cert exchange | volunteer seednodes; "we need more **to distribute load**"; consent + churn + LRU eviction |
| **Bitcoin** (Satoshi) | **DNS seeds** + hardcoded fallback + **addr PEX** (getaddr/addr, **2500 cap**, random selection, timestamps) + 24h self-broadcast | the **~2k cap**, random subset sampling, timestamps/staleness |
| **EIP-1459 / BOLT 10** | node list as a **signed Merkle tree in DNS TXT**; root signature, sequence number (anti-rollback), cacheable, incremental | **authenticated, tamper-evident list** that no single party can corrupt; DNS as carrier |
| **Tor** | directory **authorities** sign a **consensus** of reliable relays; clients fetch & verify | **signed consensus** + real-time reliability; Sybil resistance via authorities |
| **edgevpn** | libp2p **token** = the whole network definition; DHT + mDNS + hole punch, no central server | token-as-network; libp2p discovery under the list |

**Design (maps to `src/seed-directory.ts`):**
- **Consent** — a node opts in ("be a seed", Freenet-style); only consented + reachable + port-forwarded nodes are listed.
- **Cap ~2k** — matches Bitcoin's 2500; small enough to embed in the binary and gossip cheaply. Clients **sample a random subset** (16–64), never the whole list.
- **Deficit load-balancing** — weight = `1/(served+1)`; a seed that has bootstrapped fewer peers is picked more, so contribution is spread (your "distribute the amount of times each peer helps"). Seeds report `served`; directory evicts stale (LRU + grace, Freenet-style).
- **Authenticated list** — the directory is a **signed Merkle root** (EIP-1459) with a sequence number; anyone can verify, no one can silently corrupt, rollback is detectable. This is the "communicate back" — nodes submit signed uptime/contribution reports; an authority (or a permissionless log) merges them into the next signed root.
- **Don't re-centralise on the download host** — the GitHub download only *mirrors* the signed root (a fallback copy). The live root is anchored on **multiple carriers** (DNS TXT + IPNS/Nostr + DHT) so no single party can **eclipse** (Bitcoin's explicit warning: DNS seeds are unauthenticated → don't rely on one).
- **Sybil resistance** — Tor-style authorities/consensus, or rate-limited + proof-of-work/stake submissions; combine carriers so a flood on one is outvoted by the others.

**Answers to the specific questions:**
- **Freenet vs the rest:** Freenet's seednodes *only bootstrap* (never route); the newcomer is *announced* into the ring and then **path-folds** to maintain a small-world topology. Darknet is pure F2F (cert exchange, identity revealed only to trusted peers). CHAPS uses Freenet's consent+churn but Bitcoin's cap+random-sampling and EIP-1459's signed tree.
- **DNS seeding — yes, very useful:** it's always available, cacheable, needs no custom server, deploys to any DNS provider, and (EIP-1459) can be **signed** so it's tamper-evident. Use it as *one* carrier of the signed root, never the only one (eclipse risk).
- **Blockchains as a discovery substrate:** possible (store signed roots on-chain / use as an immutable anchor) but slow + costly → use as a **fallback anchor**, not the real-time path. edgevpn shows the token/ledger pattern.
- **BLE / local — the Tier-0 floor:** BLE advertise (no name in the advertisement → privacy) + announce packet (Noise key + neighbor list) + connection budget + RSSI-weighted, two-way-confirmed edges (bitchat); **Wi-Fi Aware/NAN** = router-less, ~30 m, publish/subscribe (hardware-dependent); **Knit** = dual-radio (Aware + BLE) + store-and-forward. These are the infrastructure-free carriers that always work.

---

## 6. Zero-config connectivity design (NAT/router)

Ordered ladder — try cheapest/most-direct first, fall back only as needed:

1. **Same LAN?** → mDNS + direct (native) / WebRTC host candidates (browser).
2. **Public IP / one side dialable?** → direct QUIC / WebRTC-Direct (certhash).
3. **Both NAT'd, normal cone NAT** → **STUN** for address + **UDP hole punch** (DCUtR / ICE).
4. **Port mapping available** → **UPnP IGD → NAT-PMP → PCP** auto-open (no user action).
   (Many routers ship these; a single "UPnP" toggle often covers all three.)
5. **Symmetric NAT / CGNAT / hole punch failed** → **relay**: circuit-relay-v2 (libp2p) or
   iroh relay or TURN. This is the ~10–30% tail. Budget for it; make relays open & cheap.
6. **Browser↔native, no signaling server** → WebRTC-Direct `certhash` multiaddr.

Router-side play (the "universal" cherry): ship a **CHAPS node as an OpenWrt package** that
uses UPnP/NAT-PMP to open its own port and acts as a local mDNS + relay + DHT bootstrap for the
home. Then *every* device in the house (including browsers) gets instant local discovery and a
reliable relay, with zero per-device config. (OpenWrt L31, dd-wrt L106, FirmAE L284 for the
device zoo.)

**Browser limits to respect:** browsers cannot do mDNS, UPnP, raw UDP, or open ports. So "universal
plug-and-play" is *tiered by capability*, not identical everywhere. Native = full; browser =
WebRTC/WebTransport + Nostr + TURN. The bridge node hides this difference.

### 6.5 Connection lifecycle: untrusted rendezvous → mutual auth → serverless direct

The discovery channel is **untrusted by design** — share the invite by **QR / mDNS / DHT / open
public relay (Nostr)**. Anyone who reads it can reach the temporary connection. That is fine,
because the invite is **not a secret and not the data path** — it is a *waiting room*. Security is
established in a separate step, and only then is the link upgraded to a direct serverless
connection. Three concerns, kept strictly separate:

> **Do NOT use identity-bearing centralised platforms** (Twitter/Discord/Telegram/gists) as
> carriers — they expose *who* posted, deanonymising peers. Use **open public relays** (Nostr) at
> worst case; they see only ephemeral endpoints, never identities or data.

```
 ① DISCOVERY (untrusted, any channel — incl. centralised platforms)
    post an INVITE TOKEN:  { rendezvous addr, ephemeral pubkey, expiry, nonce }
    └─ anyone can read it → anyone may knock. No data, no trust yet.
                    │
                    ▼
 ② TEMPORARY CONNECTION (encrypted, NOT yet authenticated)
    both peers meet at the rendezvous/relay (circuit-relay-v2 · Nostr · TURN)
    └─ confidential (Noise/DTLS) but identity UNVERIFIED — a switchboard, not a vouch.
                    │
                    ▼
 ③ MUTUAL AUTHENTICATION (now trusted)
    PAKE (SPAKE2/OPAQUE) over a shared room code  +  long-term key signatures
    └─ both prove identity; keys pinned for continuity. Relay learns nothing but endpoints.
                    │
                    ▼
 ④ UPGRADE TO SERVERLESS DIRECT
    DCUtR / iroh-style hole punch → drop the relay, keep the authenticated session
    └─ direct P2P, relay & platform out of the loop. "proper serverless connection."
```

**What a public relay ever sees:** only the invite token (public anyway) and two ephemeral
endpoints. **Never** the data, never a stable identity. It cannot deanonymise the poster the way an
identity-bearing centralised platform would. To reduce even that metadata, post a *pointer* to a
DHT/Nostr record instead of the rendezvous itself.

**Mutual-auth options (pick one; ③ is the only real design choice):**
| Option | Authenticates | Trust basis | Best for |
|--------|---------------|-------------|----------|
| **PAKE (SPAKE2/OPAQUE)** *(recommended default)* | both directions | a shared low-entropy code | invite-only rooms; a code is enough |
| Pre-shared fingerprint in the invite | the *inviter* only | scanned QR / out-of-band | 1:1, you met first |
| Long-term key pinning (TOFU) | continuity, not identity | first contact | repeat peers |
| Social / web-of-trust | both | mutual follows / a signer | social apps |

Recommended: **PAKE for the handshake + long-term key pinning for continuity** — a shared code
authenticates *both* sides with zero prior setup, and pinning stops a relay from swapping keys later.

**Why this ordering matters (security):**
- **DoS/Sybil:** the rendezvous is open, so keep ② cheap and run the **PAKE first**; only open the
  expensive data channel *after* ③ succeeds. Rate-limit per invite; make invites short-lived + nonce'd.
- **Replay:** bind the auth transcript to the invite nonce + expiry; a captured invite can't be reused later.
- **Metadata:** platform sees a post, relay sees two endpoints, neither sees data. End-to-end
  encryption (Noise/DTLS) is on from ②, so even the relay can't read or MITM the auth.
- **Key continuity:** pin the long-term key at ③; a later different key on the same invite = reject.

**This is already implemented — don't invent it:**
- **Trystero** does ①–④ for WebRTC: Nostr signaling (①) → DTLS + **PBKDF2 room password** (③) →
  ECDSA P-256 identity verified against the DTLS fingerprint → direct WebRTC.
- **libp2p** does it natively: bootstrap/relay (①) → **Noise static key = identity** (③) →
  **DCUtR** upgrade (④).
- **iroh** does it: relay rendezvous (①) → endpoint ID = pubkey (③) → hole punch → direct (④).

So CHAPS's job is to **bind these together behind one invite-token format** and let the discovery
channel be pluggable (**QR · mDNS · DHT · open public relay** — all just carriers of the same
token; identity-bearing centralised platforms are excluded to avoid deanonymisation).

---

## 7. Risks & honest trade-offs

| Risk | Impact | Mitigation |
|------|--------|-----------|
| **Relay dependency for 10–30%** | Latency (not correctness) for content; real-time still needs a courier | Store-and-forward makes relay optional for content; courier is a peer role (circuit-relay-v2); Tier-A store-and-forward always works |
| **Nostr relays are third-party** | Censorship/availability of signaling | Multi-relay redundancy (Trystero default 5); self-host fallback; encrypted SDPs so relays can't read/join |
| **Browser can't mDNS/UPnP** | Asymmetric capability | Bridge node on LAN/router; WebRTC host candidates still work on LAN |
| **Bootstrap list is a soft central point** | Startup failure / eclipse if all die | §5.6 seed directory: signed Merkle root on **multiple carriers** (DNS+IPNS/Nostr+DHT) + hardcoded fallback + gossip; no single party can eclipse |
| **WebRTC-Direct needs a native peer to dial** | Browser↔browser still needs relay/signaling | Nostr signaling + circuit relay for browser↔browser |
| **IPFS/WebTorrent manifest mismatch** | Two swarms that don't talk | Dual-manifest bridge seeder (raw HTTP Web Seed + IPFS blockstore) |
| **Neural aggregate compression** | Huge complexity, non-determinism across GPUs | Research track only; frozen versioned priors + integer inference if ever built |
| **Sybil / eclipse on DHT** | Discovery poisoning | I2P-style mitigations, peer scoring, diversity of discovery tiers |

---

## 8. Phased build plan (smallest thing that works first)

**Phase 0 — Simulate (no network code).** Reuse **OverSim** (L55) to model churn, NAT types,
relay load. Decide relay budget from data, not hope.

**Phase 1 — Native MVP (Go, go-libp2p).** Two native nodes: mDNS on LAN → direct QUIC;
DHT + bootstrap for WAN; DCUtR hole punch; circuit-relay-v2 fallback. Prove R2+R3 natively.
Add a tiny CRDT (yjs or m-ld) for shared state. *This is the whole "serverless + zero-config"
core — build it before any browser or storage work.*

**Phase 2 — Browser join.** js-libp2p in browser: WebRTC-Direct + WebTransport + WebSocket,
Nostr signaling (Trystero nostr), circuit-relay-v2. Verify browser↔native and browser↔browser.

**Phase 3 — Content layer.** Helia/IPFS with boxo CDC chunker (64–256 KB chunks), CIDs, Bitswap;
WebTorrent dual-manifest bridge for interop; HTTP/Trustless-Gateway fallback for 100% delivery.

**Phase 4 — Universal play.** OpenWrt CHAPS package (UPnP/NAT-PMP self-config + local mDNS/relay/
bootstrap). Now any device on the LAN is zero-config.

**Phase 5 — Deferred.** Mesh (Reticulum/meshtastic) for L1/L2; anonymity (I2P/GNUnet); neural
compression research; ActivityPub social (L86) + POSSE (L85) bridging.

**Minimal stack to start Phase 1:**
`go-libp2p` (QUIC, mDNS, DHT, DCUtR, circuit-relay-v2, identify, AutoNAT) + `yjs` (state) +
`OverSim` (sim). No new deps beyond these.

---

## 9. Open questions for you (answer to unblock Phase 1)

1. **Runtime**: Go (fastest to working native libp2p) vs Rust (iroh/webrtc-rs) vs Node-first?
2. **Browser is required on day one**, or is native-first acceptable for Phase 1?
3. **Relay budget**: are you OK running/ sponsoring a few relay nodes, or must it be 100% community?
4. **Scope of "universal"**: phones + laptops + browsers, or also routers/IoT/LoRa mesh?

---

## 10. Full resource inventory (every link in `resources.txt`)

Coverage: **242 unique URLs** extracted (after de-duplication; the file has ~200 line
references, some repeated). **215 fetched HTTP 200**, titles captured. **27 errors**:
- Wikipedia **429 rate-limit** (topics known, listed from knowledge): Application-level gateway,
  B.A.T.M.A.N., Chord, Content-addressable network, Content-addressable storage, Gnutella,
  Guifi.net, Kad network, Kademlia, Koorde, NAT-PMP, Netsukuku, NYC Mesh, OLSR, OverSim, P2PRIV,
  Pastry, Paxos, TURN, UPnP, XAM.
- **Dead / moved (404 / DNS / refused)**: `kadtools/kad` (404), `croqaz/awesome-decentr` (404),
  `deviwiki.org` (DNS fail), `techinfodepot.shoutwiki.com` (conn refused), `git.whamcloud.com`
  (403), `sourceforge.net/projects/waste` (403).
- **Bot-walled but alive**: `dd-wrt.com`, `openwrt.org`, `git.jami.net` ("checking your browser").

Legend: **[S]** serverless-critical · **[o]** optional / deferred · **[—]** tangential / reading.

### A. Transport · WebRTC · libp2p · QUIC · protocols
| Resource | What it is | Role |
|---|---|---|
| libp2p.io | modular network stack | **[S]** substrate (R1/R2/R3) |
| libp2p.io/docs/quic | QUIC transport | **[S]** native transport |
| libp2p.io/docs/webtransport | WebTransport (HTTP/3) | **[S]** browser transport |
| webrtc.googlesource.com/src | WebRTC source | **[S]** browser transport |
| feross/simple-peer | WebRTC wrapper | **[S]** minimal WebRTC |
| feross/simple-websocket | WS EventEmitter | [o] |
| dmotz/trystero | serverless WebRTC (Nostr/torrent/mqtt/mDNS) | **[S]** serverless signaling |
| jeremyckahn/chitchatter | serverless P2P chat | **[S]** reference app |
| mafintosh/signalhub | signaling server | [o] fallback signaling |
| mafintosh/webcat | WebRTC pipe + GitHub-key auth | [o] auth pattern |
| webtorrent/webtorrent | WebRTC torrent client | **[S]** swarm + Web Seed fallback |
| webtorrent/bittorrent-protocol | wire protocol | [S] |
| webtorrent/bittorrent-tracker | tracker client/server | [o] |
| webtorrent/bittorrent-dht | BitTorrent DHT (JS) | **[S]** serverless discovery |
| webtorrent/torrent-discovery | tracker+dht+lsd bundle | [S] |
| webtorrent/instant.io | streaming transfer | [o] UX |
| webtorrent/magnet-uri | magnet parser | [o] |
| bittorrent/libutp | uTorrent transport | [o] |
| mafintosh/utp-native | libutp bindings | [o] |
| holepunchto/dht-rpc | RPC over Kademlia DHT | **[S]** serverless RPC |
| n0-computer/dumbpipe | hole-punched pipes between devices | **[S]** NAT reference |
| schollz/croc | serverless transfer w/ code phrase | **[S]** UX reference |
| kern/filepizza | P2P browser transfer | [S] UX |
| mafintosh/peervision / peervisionary | live P2P streaming | [o] |
| mafintosh/hyperpipe / hypervision | distributed pipe / P2P TV | [o] |
| watson/rtsp-server / rtsp-stream | RTSP | [—] |
| mafintosh/torrent-stream / peerflix / torrent-mount | torrent stream / mount | [o] |
| perlin-network/noise | Go P2P stack | [o] alt substrate |
| telehash | decentralized protocol | [o] |
| number571/go-peer | Go decentralized/quantum-resistant | [o] |
| secushare.org | "new internet stack" | [o] |
| openlibernet.org | "take back the internet" | [—] |
| cpl/cryptor | overlay P2P network | [—] |

### B. Serverless discovery (the core of R2)
| Resource | What it is | Role |
|---|---|---|
| mafintosh/airpaste | 1-1 pipe, **auto-discovers via mDNS** | **[S]** Tier-0 primitive |
| mafintosh/airswarm | mDNS swarm discovery | **[S]** |
| mafintosh/polo | **zero-config** service discovery | **[S]** |
| mafintosh/dns-discovery | regular DNS **+** mDNS discovery | **[S]** hybrid |
| mafintosh/multicast-dns | low-level mDNS (pure JS) | **[S]** |
| agnat/node_mdns | mDNS/bonjour/zeroconf | [S] |
| watson/bonjour | Bonjour/Zeroconf (JS) | [S] |
| mafintosh/discovery-swarm | discovery-channel swarm | [S] |
| dat-ecosystem-archive/discovery-channel | **search a key across multiple discovery networks** | **[S]** pluggable-strategy model |
| webtorrent/bittorrent-dht · holepunchto/dht-rpc · tristanls/k-bucket · mafintosh/k-rpc · max-mapper/dhtkv | DHT family | **[S]** WAN serverless |
| nostr-protocol/nostr | censorship-resistant relays | **[S]** browser signaling |
| mafintosh/hash-to-port | hash value → valid port | **[S]** deterministic NAT port |
| mafintosh/network-address | get local network address | [S] router/UPnP helper |
| (kadtools/kad — 404, dead) | Kademlia JS lib | [—] dead |

### C. NAT traversal · router · port mapping (R3)
| Resource | What it is | Role |
|---|---|---|
| Wikipedia UPnP / NAT-PMP / STUN / TURN / ALG | NAT toolkit | **[S]** (429 but known) |
| openwrt.org · dd-wrt.com | router OS | **[S]** router-node play |
| pr0v3rbs/FirmAE | IoT firmware emulation | [o] device zoo |
| deviwiki.org (DNS) · techinfodepot (refused) | router spec DBs | [o] |
| mafintosh/hash-to-port · network-address | port/addr helpers | [S] |

### D. Content-addressed storage · chunking · IPFS · hypercore · dat
| Resource | What it is | Role |
|---|---|---|
| github.com/ipfs (org) · ipfs/boxo/chunker · ipfs/js-ipfs · ipfs/awesome-ipfs | IPFS + CDC chunker | **[S]** content layer |
| ipld/ipld · multiformats | IPLD / multiformats | [S] interop |
| dat-ecosystem/dat · dat-js · dat-now · multidat · multidrive · hyperdrive-http · hyperdiscovery · hypercloud | Dat/hyperdrive | [S] content |
| hypercore-protocol (site) · holepunchto/hyperdb · mafintosh/hypercore-archiver · joehand/hypertweet · hyperirc | Hypercore stack | [S] append-only log / DB |
| bittorrent/go-btfs | BTFS storage | [o] |
| tahoe-lafs | self-healing FS | **[o]** resilience ref |
| ceph · glusterfs · lizardfs · moosefs · beegfs · xtreemfs · elliptics · coda | distributed FS | [o] self-healing refs |
| perkeep/perkeep | personal storage set | [o] |
| storj.io · sia.tech · resilio · filebase · polybase | storage networks / firebase-like | [o] |
| HelloZeroNet/ZeroNet | decentr. sites via BitTorrent+Bitcoin | [o] |
| arvados | biomedical big data | [—] |
| BrendanBenshoof/sneakernet | **local→global best-effort store-and-forward** | **[S]** Tier-A store-and-forward |

### E. Live state · CRDT · databases
| Resource | What it is | Role |
|---|---|---|
| m-ld/m-ld-spec | CRDT live info sharing | **[S]** live state |
| gun.eco | graph DB for decentralized | [S] |
| orbitdb.org | decentralized DB | [S] |
| holepunchto/hyperdb | P2P DB + local index | [S] |
| attic-labs/noms | versioned/forkable/syncable DB | [o] |
| zerotier/lf | fully replicated KV store | [o] |
| etcd-io/etcd · mafintosh/etcdjs | reliable KV | [—] |
| genderev/assassin | threaded JS DB | [—] |
| estebanrfp/gdb (GenosDB) | P2P graph DB + Nostr signaling | [o] |
| samchon/mutex | mutex over WS | [—] |
| recallnet/awesome-decentralized-database | list | [—] |

### F. Naming · identity · auth
| Resource | What it is | Role |
|---|---|---|
| docs.ipfs.tech IPNS | InterPlanetary Name System | **[S]** naming |
| handshake.org | decentralized naming + CA | [o] |
| Wikipedia Uniform Resource Identifier | URI RFC | [o] |
| web.mit.edu/kerberos | auth protocol | [—] |
| indieauth.net | universal sign-in | [o] |
| IBM/ipfs-social-proof | decentralized identity | [o] |
| webmention.io | webmention | [—] |
| bitpay/bitcore · bitcore-lib | JS Bitcoin | [—] |
| indutny/elliptic | EC crypto | [—] |
| libsodium | crypto | [—] |
| openssh/openssh-portable | secure shell | [—] |

### G. File sync · transfer UX (R5 plug-and-play)
| Resource | What it is | Role |
|---|---|---|
| syncthing/syncthing | continuous file sync | **[S]** UX ref ("sync by importance") |
| resilio | fast sync | [o] |
| fromsmash.com | "shazam for files" UX | **[S]** QR/1-tap UX |
| 9001/copyparty | portable file server, zeroconf | [o] interop |
| onionshare | Tor file share | [o] |
| schollz/croc · kern/filepizza · tom-james-watson/dat-cp | P2P transfer | [S] |
| mafintosh/airpaste · blecat | 1-1 pipe (mDNS / BLE) | **[S]** |
| steveseguin/vdo.ninja | P2P video | [o] |
| slskd/slskd | Soulseek client | [—] |
| RetroShare | F2F sharing | [—] |
| aethereans/aether-app | P2P app | [—] |

### H. Mesh · L1/L2 · physical (universal reach)
| Resource | What it is | Role |
|---|---|---|
| markqvist/reticulum | crypto networking over LoRa/packet/WiFi | **[o]** L1/L2 |
| meshtastic · meshcore · disaster-radio · CellSol · qaul.net | mesh / packet radio | [o] |
| ntop/n2n | P2P VPN | [o] |
| dn42 | non-NAT P2P VPN | [o] |
| freifunk · Guifi.net · NYC_Mesh | community mesh | [o] |
| Netsukuku · BATMAN · OLSR | P2P routing | [o] |
| permissionlesstech/bitchat · mafintosh/blecat | BLE mesh / pipe | [o] |
| meshbird/meshbird | distributed private networking | [—] |
| watson/geocode-wifi · wifi-triangulate | WiFi positioning | [—] |

### I. Anonymity · privacy networks
| Resource | What it is | Role |
|---|---|---|
| i2p/i2p.i2p · i2p.syndie | anonymizing net + forums | [o] Sybil-resistant DHT ref |
| hyphanet/fred · freenet/web | Freenet | [o] |
| torproject.org | Tor | [o] |
| kwonalbert/riffle | Tor complement | [—] |
| urbit/urbit | P2P identity | [—] |
| number571/hidden-lake | PQ anonymous F2F | [—] |
| Tribler | anonymous BitTorrent | [o] |
| cpl/cryptor · RetroShare · WASTE (403) | F2F/darknet | [—] |
| miguelfreitas/twister-core · tomoko-dev9/nntpchan | decentr. microblog / imageboard | [—] |
| secushare.org | new stack | [—] |

### J. Social · federated · IndieWeb
| Resource | What it is | Role |
|---|---|---|
| indieweb.org · indiewebify.me · microformats.org · webmention.io · indieauth.net | IndieWeb | [o] identity/POSSE |
| indieweb.org/ActivityPub · OStatus · WebSub · Micropub · POSSE · projects | W3C specs | **[o]** ActivityPub = social interop |
| snarfed/bridgy | site↔social bridge | [o] POSSE |
| friendica · pleroma · jaywink/socialhome | fediverse | [o] |
| scuttlebutt.nz · ssbc/ssb-db | SSB protocol | [o] gossip |
| nostr-protocol/nostr | relays | [S] |
| solid · radicle.dev | Solid / decentr git | [—] |
| balzack/databag · berty/berty | messenger | [—] |

### K. Distributed FS · big data (self-healing) — see also D
| Resource | What it is | Role |
|---|---|---|
| ceph | self-healing storage | [o] |
| gluster/lizardfs/moosefs/beegfs/xtreemfs/elliptics/coda | distributed FS | [o] |
| git.whamcloud.com (Lustre, 403) | parallel FS | [—] |
| arvados | big data | [—] |

### L. Simulation / testing
| Resource | What it is | Role |
|---|---|---|
| Wikipedia OverSim (429) | P2P simulation | **[S]** Phase-0 harness |

### M. Awesome lists · reading · archives
holybao/awesome-decentralized-storage · kgryte/awesome-peer-to-peer ·
croqaz/awesome-decentr (404) · retrohacker/awesome-p2p · Kikobeats/awesome-network-js ·
steve-vincent/awesome-decentralized · gdamdam/awesome-decentralized-web ·
redecentralize/alternative-internet · openblockchains/awesome-blockchains · clkao/awesome-dat ·
ipfs/awesome-ipfs · DiegoRBaquero/awesome-webtorrent-clones ·
brandonhimpfen/awesome-decentralized-systems · recallnet/awesome-decentralized-database ·
gist.marciol · web.archive decentralizedweb.net · web.archive protocol.ai (×2) ·
SAFT whitepaper · maidsafe-archive · gitlab.com/autonomi — **[—]** reading only.

### N. Tangential / misc
developers.polkadot.com/apps · github.com/solid · MVP-Labs/data-token · samchon/mutex ·
watson/ipp-printer · node-castv2 · airplay-server · elifesciences/lens · sciencefair ·
jondashkyle/soundcloud-archiver · cs.cornell sosp05 (Byzantine) · openssh · libsodium ·
elliptic · bitcore — **[—]**.

### 10.1 What the full pass changed (new, not in the first triage)
1. **A complete zero-config LAN toolkit already exists in pure JS** — `airpaste` + `airswarm` +
   `polo` + `dns-discovery` + `multicast-dns` + `bonjour` + `discovery-swarm` + `hash-to-port` +
   `network-address` + `discovery-channel`. This is Tier-0/Tier-−1 **implemented**, not theoretical.
   `discovery-channel`'s "search one key across *multiple* discovery networks" is exactly the
   pluggable-strategy model — adopt it as the discovery abstraction.
2. **Store-and-forward is a first-class reference, not a fallback**: `sneakernet` ("local to global
   scale best-effort communication") + `dumbpipe` + `croc` + `airpaste` prove the Tier-A
   serverless path end-to-end.
3. **The "router as serverless always-on" has concrete substrate**: `openwrt`/`dd-wrt` +
   `hash-to-port` (deterministic port) + `network-address` + `FirmAE` (test on real firmware).
4. **Anonymity/mesh is a parallel stack, not a dependency**: `reticulum` (LoRa/packet) + `i2p`
   (Sybil-resistant DHT) + `meshtastic`/`meshcore` cover L1/L2 and can be added without touching
   the WebRTC/libp2p core.
5. **Dead weight to drop from the build path**: `kadtools/kad` (404), `croqaz/awesome-decentr`
   (404), `deviwiki`/`techinfodepot` (offline), `git.whamcloud` (403), `sourceforge/waste` (403).
   Keep as historical reading only.