# DOSI Specification — Decentralised Open Systems Interconnection

Companion to `SPECIFICATION.md` (CHAPS P2P network) and `STORAGE_SPECIFICATION.md`
(10 TB/user storage). DOSI maps the **OSI 7-layer model** onto a **decentralised**
stack, with **adapters** so as many existing OSI/network technologies as possible
interoperate on one CHAPS network. Goal: **adaptability** — any OSI tech (Ethernet,
Wi-Fi, IP, TCP/UDP, QUIC, DNS, HTTP, LoRa, BLE, AX.25, TURN, …) becomes a layer or a
profile without a rewrite.

## Objective
A **layered, adapter-driven** stack (DOSI L1–L7) where each layer has a **canonical
core** + **profiles/adapters** for existing techs, and **zero-config** negotiation
picks the best available profile per link (extends the connectability ladder, SPEC
R1–8).

## DOSI layers (OSI-mapped, decentralised)
```
L7 App      : CHAPS app / any app (mount, SDK, browser)         ↔ HTTP, SMTP, XMPP, MQTT
L6 Present  : CBOR envelope, AEAD, BLAKE3, multicodec           ↔ TLS, JWE, MIME
L5 Session  : Noise/TLS, capability tokens, PAKE, NAT rebind    ↔ TLS1.3, SSH, IKEv2
L4 Transport: QUIC, WebTransport, TCP, uTP/LEDBAT, BLE, LoRa    ↔ QUIC, TCP, UDP, SCTP
L3 Network  : multiaddr/IPv6/IPv4/ULA/link-local, mesh routing ↔ IP, IPv6, 6LoWPAN, AX.25
L2 Link     : Ethernet, Wi-Fi, 802.15.4, BLE, LoRa, FART, TUN   ↔ Ethernet, 802.11, 802.15.4
L1 Physical : copper, fiber, radio (2.4G/sub-GHz), sound, QR    ↔ 1000BASE-T, 802.11 PHY, LoRa PHY
```
Each layer: **canonical core** (what CHAPS speaks) + **profile registry** (existing
techs) + **negotiation** (pick best) + **fallback** (next profile).

## Refinement Rounds

### Round 1 — DOSI overview & the layer model (OSI → decentralised)
DOSI re-maps the **OSI 7 layers** onto a **decentralised** stack. Each layer has a
**canonical core** (what CHAPS speaks natively) + a **profile registry** (existing OSI
techs it can adapt to) + **negotiation** (pick the best available) + **fallback** (next
profile). This is the spine every later round extends.

| DOSI | OSI | Canonical core | Example profiles/adapters |
|---|---|---|---|
| **L7 App** | Application | CHAPS app / mount / SDK / browser | HTTP, SMTP, XMPP, MQTT, WSS |
| **L6 Present** | Presentation | CBOR envelope (SPEC R48), AEAD, BLAKE3, multicodec | TLS records, JWE, MIME, Protobuf |
| **L5 Session** | Session | Noise/TLS, capability tokens (D2), PAKE (R31) | TLS 1.3, SSH, IKEv2, DTLS |
| **L4 Transport** | Transport | QUIC, WebTransport, TCP, uTP/LEDBAT, BLE, LoRa | QUIC, TCP, UDP, SCTP, DTLS |
| **L3 Network** | Network | multiaddr, IPv6/IPv4/ULA/link-local, mesh routing | IP, IPv6, 6LoWPAN, AX.25, Reticulum |
| **L2 Link** | Data link | Ethernet, Wi-Fi, 802.15.4, BLE, LoRa, FART, TUN | Ethernet, 802.11, 802.15.4, FART |
| **L1 Physical** | Physical | copper, fiber, radio (2.4G/sub-GHz), sound, QR | 1000BASE-T, 802.11 PHY, LoRa PHY |

**The four per-layer rules (repeated at every layer):**
1. **Canonical core** — the one encoding CHAPS uses internally (stable, versioned).
2. **Profile registry** — a table of **existing** techs that map to this layer.
3. **Negotiation** — on connect, both sides exchange **profile sets** (capabilities)
   and pick the **highest-priority common** profile (zero-config, SPEC R1).
4. **Fallback** — if negotiation fails, drop to the **next** profile (the ladder).

**Why OSI:** OSI's **layering + service-access-point** model is exactly what a
multi-transport P2P stack needs — each layer **only** calls the one below (SPEC R43),
so **adding** a tech = **one profile**, not a rewrite.

**Decision:** **7 DOSI layers, each = canonical core + profile registry + negotiation +
fallback**; **add** a tech = a profile. **Zero-config** = profile negotiation.

**Open gap closed (mostly):** "no unifying stack model" → **OSI-mapped L1–L7 with
core+profiles+negotiation+fallback**; residual = **cross-layer** interactions (e.g. L4
NAT affecting L3) (⇒ later rounds, by design).

### Round 2 — L1 Physical (media, detection, fallback)
L1 is the **medium**: copper, fiber, radio (2.4 GHz / sub-GHz), sound, QR. DOSI L1
**detects** the available medium **zero-config** and exposes it upward as a uniform
"link exists" service (the L2 layer binds to it).

**L1 profiles (canonical core + adapters):**
| Profile | Medium | Rate | Range | Detect |
|---|---|---|---|---|
| **1000BASE-T / 2.5G/10G** | copper (Cat5e/6) | 1–10 Gbit/s | 100 m | link beat |
| **1000BASE-X / SFP** | fiber | 1–100 Gbit/s | km–10s km | LOS |
| **802.11 PHY** | 2.4/5/6 GHz | 0.3–9.6 Gbit/s | ~50 m | beacon |
| **sub-GHz (868/915/433)** | radio | 0.3–100 kbit/s | km | carrier sense |
| **LoRa PHY (SF7–12)** | 868/915/433 | 0.3–37.5 kbit/s | ~10 km | chirp |
| **FART PHY (SX1255)** | 70 cm | 14–400 kbit/s | 162 km | preamble |
| **BLE PHY (1M/2M/Coded)** | 2.4 GHz | 0.1–2 Mbit/s | ~30 m | adv |
| **sound (acoustic)** | audio | ~1–10 kbit/s | ~cm | tone |
| **QR / NFC** | optical/EM | burst | cm | scan |

**Medium detection (zero-config):** enumerate OS interfaces (`getifaddrs`/netlink) +
**probe** each: link beat (copper), LOS (fiber), beacon/adv (Wi-Fi/BLE), carrier/chirp
(radio/LoRa/FART), tone (sound), scan (QR). ⇒ a **set of live L1 profiles**.

**Fallback:** if the preferred medium is down (cable unplugged, no beacon), drop to the
**next** live profile (copper→fiber→Wi-Fi→sub-GHz→LoRa→FART→BLE→sound→QR) — the
physical analogue of the connectability ladder (SPEC R1).

**Tradeoffs:** rate vs range (fiber ≫ copper ≫ Wi-Fi ≫ sub-GHz/LoRa/FART ≫ sound/QR);
power (fiber/copper wired, coin-cell BLE/LoRa). **QR/NFC** = the **air-gapped floor**.

**Decision:** **enumerate + probe ⇒ live L1 set; bind L2 to the best; fallback down the
medium list**; **add** a medium = a profile. **Zero-config** = auto-detect.

**Open gap closed (mostly):** "no physical abstraction" → **9 L1 profiles + auto-detect
+ medium fallback**; residual = **proprietary PHYs** (⇒ a profile each, by design).

### Round 3 — L2 Data Link (framing, media access, zeroconf announce)
L2 turns the L1 medium into **frames** between neighbours, and **shares** the medium
among nodes. DOSI L2 = a **canonical frame** + **profiles** (Ethernet/Wi-Fi/802.15.4/
BLE/LoRa/FART/TUN) + **media-access** (CSMA vs TDMA) + the **copyparty "try every
zeroconf variant"** announce.

**Canonical L2 frame (the CHAPS link PDU):**
```
{ dst_link_id, src_link_id, ethertype, payload, crc }
```
- **link_id** = a **short** L2 address (6 B for Ethernet/Wi-Fi, 2 B for 802.15.4,
  8 B BLE, 1–4 B LoRa) ⇒ L2 is **address-agnostic** above.
- **ethertype** marks the L3 payload (IPv4 `0x0800`, IPv6 `0x86DD`, 6LoWPAN `0x0000`).
- **crc** = the medium's own FCS (Ethernet CRC32, 802.15.4 CRC16, LoRa CRC).

**Media access (the key L2 choice):**
- **CSMA/CA** (Ethernet, Wi-Fi, 802.15.4, FART): listen-before-send, backoff on
  collision ⇒ **simple, low-latency**, degrades under load (collisions).
- **TDMA / scheduled** (LoRa duty-cycle, BLE connection events, 802.15.4 GTS): fixed
  slots ⇒ **collision-free**, needs sync, higher latency.
- **DOSI picks per profile**: CSMA for high-rate (Ethernet/Wi-Fi/FART), TDMA/slotted
  for duty-cycled (LoRa/BLE) ⇒ the **L2 profile** encodes the access method.

**The copyparty zeroconf announce (L2→L3 glue):** on **every** live L2 profile **at
once**, broadcast a **presence** frame — mDNS (UDP 5353 `_chaps._tcp`), SSDP (UDP 1900
`NOTIFY *ssdp:alive`), UPnP, WS-Discovery (UDP 3702) — so **any** discovery stack sees
the node (SPEC R1 copyparty model). ⇒ **zero-config** neighbour discovery.

**Profiles & framing:**
| Profile | Frame | Access | MTU |
|---|---|---|---|
| Ethernet | 1518 B | CSMA/CD | 1500 |
| Wi-Fi (802.11) | 2312 B | CSMA/CA | 2304 |
| 802.15.4 | 127 B | CSMA/CA + GTS | 102 |
| BLE | 251 B (DLE) | slotted (conn events) | 244 |
| LoRa | 255 B | TDMA/duty | 232 |
| FART | 256 B | CSMA (listen-before) | ~200 |
| TUN | IP MTU | kernel (point-to-point) | 1500 |

**Tradeoffs:** CSMA (fast, lossy under load) vs TDMA (clean, slow); MTU (Ethernet 1500
≫ LoRa 232 ⇒ L3 fragments, R4). **TUN** = the **universal** L2 (any IP stack).

**Decision:** **canonical frame + per-profile access (CSMA/TDMA) + 4-variant zeroconf
announce on every profile**; **add** a link tech = a profile. **Zero-config** = announce.

**Open gap closed (mostly):** "no link abstraction" → **canonical frame + 7 profiles +
CSMA/TDMA + copyparty 4-variant announce**; residual = **duty-cycle sync** on LoRa (⇒
TDMA slots, by design).

### Round 4 — L3 Network (addressing, routing, mesh)
L3 gives **global-ish addressing** and **routing** across L2 links. DOSI L3 = a
**canonical address (multiaddr)** + **profiles** (IPv6/IPv4/ULA/link-local/6LoWPAN/
AX.25/Reticulum) + **mesh routing** + **address selection**.

**Canonical address = multiaddr (libp2p, SPEC R3):**
```
/ip4/1.2.3.4/tcp/4001  /ip6/2001:db8::1/udp/4001/quic-v1
/eth0/.../6ln/...      /onion3/...  /dns4/...  /ip4/.../ws
```
- **Self-describing** ⇒ L4+ parses without knowing the link. **Any** L2/L3 profile
  maps to a multiaddr prefix.

**L3 profiles:**
| Profile | Address | Scope | Notes |
|---|---|---|---|
| **IPv6 (global/ULA)** | 128-bit | global / `fc00::/7` | preferred, no NAT |
| **IPv6 link-local** | `fe80::/10` | link | no router, SPEC R1 rung 2 |
| **IPv4** | 32-bit | global/NAT | legacy, CGNAT |
| **6LoWPAN** | 128-bit v6 | mesh | 802.15.4, header compression |
| **AX.25** | callsign SSID | radio | ham, FART/AX.25 |
| **Reticulum** | 128-bit | overlay | crypto multi-hop, no IP |

**Address selection (zero-config):** prefer **global IPv6** → **ULA** → **link-local**
→ **IPv4** → **overlay (Reticulum/AX.25)**; the **first** that yields a route wins
(mirrors the connectability ladder, SPEC R1).

**Mesh routing (the decentralised part):** no central router ⇒ **proactive** (BATMAN-
adv, OLSR, Babel) or **reactive** (AODV, DSR) link-state routing over L2; each node
**floods** link state, computes **shortest paths**, forwards. **Reticulum/6LoWPAN**
give a **flat** routable overlay ⇒ multi-hop **without** IP.

**Profiles→multiaddr:** IPv4 `ip4`, IPv6 `ip6`, 6LoWPAN `6ln`, AX.25 `ax25`, Reticulum
`reticulum` ⇒ **one** address family above.

**Tradeoffs:** IPv6 (huge space, no NAT) vs IPv4 (universal, NAT); mesh (no infra, high
latency) vs routed (fast, needs infra). **Overlay** (Reticulum) = **infrastructure-free
global-ish** routing.

**Decision:** **multiaddr canonical + 6 L3 profiles + IPv6-first selection + mesh/overlay
routing**; **add** an addr family = a prefix. **Zero-config** = try-and-route.

**Open gap closed (mostly):** "no network abstraction" → **multiaddr + 6 profiles + IPv6-
first + mesh (BATMAN/OLSR/Babel) + overlay (Reticulum/6LoWPAN/AX.25)**; residual =
**global overlay scale** (⇒ R4 mesh tuning, by design).

### Round 5 — L4 Transport (delivery, congestion, the ladder)
L4 gives **reliable / unreliable delivery** + **congestion control** + **NAT traversal**.
DOSI L4 = a **canonical transport (QUIC)** + **profiles** (QUIC/WebTransport/TCP/uTP/
BLE/LoRa) + **congestion control** + the **connectability ladder** (SPEC R1).

**L4 profiles:**
| Profile | Reliability | CC | Setup | Use |
|---|---|---|---|---|
| **QUIC (quic-v1)** | reliable+streams | CUBIC/BBR | 1-RTT / 0-RTT | primary, SPEC R1 rung 5 |
| **WebTransport** | reliable+datagrams | (QUIC) | 0-RTT | browser, SPEC R1 |
| **TCP** | reliable | CUBIC/Reno | 1-RTT | fallback, NAT |
| **uTP (LEDBAT)** | reliable | LEDBAT (yield) | 1-RTT | background, SPEC R1 |
| **DTLS over UDP** | unreliable | none | 2-RTT | datagram, lossy links |
| **BLE (L2CAP)** | reliable | none | conn | coin-cell, SPEC R1 |
| **LoRa (raw)** | unreliable | none | none | duty, store-and-fwd |

**Congestion control:** QUIC/TCP use **CUBIC** (default) / **BBR** (model-based); uTP
uses **LEDBAT** (backs off when the path is busy ⇒ background). ⇒ the **profile** picks
CC; **BBR** for throughput, **LEDBAT** for politeness.

**The connectability ladder (SPEC R1) = L4 profile order:** QUIC host (rung 4) → QUIC
srflx (rung 4) → **QUIC hole-punch DCUtR** (rung 5) → **TURN** (rung 6, over TLS/UDP
3478) → **WebSocket relay** (rung 7, TCP 443) → **DHT/relay** (rung 7). ⇒ **L4 fallback
= the ladder**: try QUIC, fall to TCP/TLS, fall to WS relay.

**NAT traversal at L4:** STUN (srflx, 3478) + **ICE** candidate pairs + **DCUtR**
(hole-punch) + **TURN** (relay, 3478/5349) — the L4 transport **negotiates** the path.

**Decision:** **QUIC canonical + 7 profiles + CC per profile + ladder fallback (QUIC→
TCP/TLS→WS→relay)**; **add** a transport = a profile. **Zero-config** = ladder.

**Open gap closed (mostly):** "no transport abstraction" → **QUIC core + 7 profiles +
CC (CUBIC/BBR/LEDBAT) + the L4 connectability ladder**; residual = **UDP-blocked** nets
(⇒ TCP/TLS/WS fallback, by design).

### Round 6 — L5 Session (auth, key exchange, keepalive)
L5 establishes the **authenticated, encrypted session** and **keeps it alive** across
NAT. DOSI L5 = a **canonical handshake (Noise)** + **profiles** (Noise/TLS/DTLS/SSH/
IKEv2) + **capability tokens** (D2) + **PAKE** (SPEC R31) + **NAT rebind**.

**L5 profiles:**
| Profile | Handshake | Auth | Use |
|---|---|---|---|
| **Noise (XX/KK)** | 1-RTT | ed25519 static | canonical, SPEC R19 |
| **TLS 1.3** | 1-RTT / 0-RTT | X.509 / PSK | TCP/WS, SPEC R5 |
| **DTLS 1.3** | 2-RTT | PSK/cert | datagram (QUIC uses its own) |
| **SSH-2** | 1-RTT | ed25519 | TUN/admin |
| **IKEv2** | 2-RTT | PSK/cert | IPsec, VPN |

**Capability tokens (D2, the authz layer):** after the handshake, the **owner** issues
`{content_cid, grantee_pubkey, FK_wrapped, expires, scope}` signed by the owner ⇒ the
session carries **authorization**, not just encryption. ⇒ **one** session, many grants.

**PAKE (SPEC R31):** for **zero-config** pairing (QR/invite), a **PAKE** (OPAQUE /
CPace) derives a shared key from a **short code** ⇒ no prior key, **no** MITM (the code
is the auth). ⇒ the **invite** (SPEC R8) becomes an L5 session **without** a PKI.

**NAT rebind / keepalive:** QUIC/TLS over UDP ⇒ send **keepalive** (e.g. 15 s) to hold
the NAT mapping; on **rebind** (srflx changed), **re-handshake** (0-RTT resume) ⇒ the
session survives a NAT timeout / network change (Wi-Fi→cellular).

**Profiles→canonical:** Noise/TLS/DTLS/SSH/IKEv2 all ⇒ the **same** L5 service
(authenticated channel + token) above; L4 carries it.

**Decision:** **Noise canonical + 5 profiles + capability tokens + PAKE + keepalive/
rebind**; **add** a handshake = a profile. **Zero-config** = PAKE from a short code.

**Open gap closed (mostly):** "no session abstraction" → **Noise core + 5 handshakes +
capability tokens (D2) + PAKE (R31) + NAT keepalive/rebind**; residual = **NAT timeout
mid-transfer** (⇒ 0-RTT rebind, by design).

### Round 7 — L6 Presentation (syntax, encoding, crypto framing)
L6 is **syntax + data representation** — how bytes mean things, and how they're
encrypted/encoded for the peer. DOSI L6 = a **canonical envelope (CBOR)** + **profiles**
(CBOR/Protobuf/MIME/TLS-record/JWE) + **AEAD** + **BLAKE3** + **multicodec**.

**Canonical L6 = the CBOR envelope (STORAGE R48):**
```
{ 1:version, 2:type, 3:id, 4:from, 5:to, 6:body, 7:sig, 8:ts, 9:ttl, 10:pqc? }
```
- **Deterministic CBOR** (int keys) ⇒ same dict ⇒ same bytes (sig stable, CRDT merge).
- **body** = the L7 payload, **AEAD-sealed** (XChaCha20-Poly1305, R13) after L5.
- **sig** = ed25519 over 1..6; **pqc** = optional PQ-hybrid (R40).

**L6 profiles (syntax/encoding):**
| Profile | Encoding | Crypto | Use |
|---|---|---|---|
| **CBOR (canonical)** | deterministic, int keys | AEAD + ed25519 | CHAPS native |
| **Protobuf** | TLV, schema | (L5) | gRPC/interop |
| **MIME / JSON** | text | (L5) | HTTP/email bridges |
| **TLS record** | binary | TLS | when L5=TLS |
| **JWE** | compact JSON | JWE | browser/HTTP |

**Crypto framing (the L6 job):**
- **AEAD** (XChaCha20-Poly1305) wraps `body` ⇒ **confidentiality + integrity**.
- **BLAKE3** per chunk ⇒ **content hash** (manifest, R13; dedup CID, R20).
- **multicodec** prefixes (`0xed01` ed25519, `0x1024` Kyber, …) ⇒ **algorithm agility**
  (R40) ⇒ L6 **negotiates** the suite.

**Profiles→canonical:** Protobuf/MIME/JSON/TLS-record/JWE all **map to** the CBOR
envelope at the boundary (a **codec adapter**) ⇒ L7 sees **one** syntax.

**Tradeoffs:** CBOR (compact, binary) vs JSON (readable, large); Protobuf (schema, fast)
vs CBOR (schemaless, flexible). **CBOR canonical** for CHAPS; others = **adapters**.

**Decision:** **CBOR canonical + 5 syntax profiles + AEAD + BLAKE3 + multicodec
negotiation**; **add** a syntax = a codec adapter. **Zero-config** = suite negotiation.

**Open gap closed (mostly):** "no presentation abstraction" → **CBOR envelope + 5 syntax
adapters + AEAD/BLAKE3/multicodec**; residual = **legacy text-only** peers (⇒ MIME/JSON
adapter, by design).

### Round 8 — L7 Application (the tiny API, bridges)
L7 is **what the user runs**. DOSI L7 = a **canonical CHAPS app API** + **profiles**
(CHAPS mount/SDK/browser ↔ HTTP/SMTP/XMPP/MQTT/WSS) so any existing app rides the stack.

**Canonical L7 = the tiny API (SPEC R36):**
```
join() → node            // zero-config, ladder (R1)
state(node) → CRDT       // R29
action(node, op)         // mutate shared state
stream(node, cid)        // live updates
file(node, cid) → bytes  // R15/R48
```
- **5 calls** ⇒ any app (chat, files, mesh) is a **thin** layer over L1–L6.

**L7 profiles (app bindings):**
| Profile | Binding | Use |
|---|---|---|
| **CHAPS mount** | FUSE/WinFsp (a dir) | files as a folder |
| **CHAPS SDK** | libnode (C/JS/Go/Rust) | native apps |
| **Browser** | WASM + WebTransport | no-install |
| **HTTP bridge** | REST `GET/POST /chaps/...` | curl/legacy |
| **SMTP bridge** | mail ↔ CHAPS msg | email interop |
| **XMPP/MQTT** | gateway | chat/IoT interop |
| **WSS** | WebSocket | web apps |

**Bridges (the adaptability payoff):** an **HTTP/SMTP/XMPP/MQTT bridge** = an L7
**adapter** that **transcodes** L6 (R7) ⇒ legacy apps join **without** CHAPS code. ⇒
**any** OSI app is reachable.

**Profiles→canonical:** mount/SDK/browser/HTTP/SMTP/XMPP/MQTT/WSS all ⇒ the **same** 5
calls (a bridge maps them) ⇒ L7 is **one** API above.

**Tradeoffs:** native SDK (fast, full L1–L6) vs browser/WASM (no raw sockets, WebTransport
only) vs bridge (universal, +transcode). **All** reach the same network.

**Decision:** **5-call canonical API + 7 app profiles/bridges**; **add** an app = a
binding. **Zero-config** = `join()`. **Any OSI app reachable via a bridge.**

**Open gap closed (mostly):** "no app abstraction" → **5-call API + 7 bindings/bridges
(HTTP/SMTP/XMPP/MQTT/WSS)**; residual = **bridge transcode cost** (⇒ only for legacy,
by design).

### Round 9 — Cross-layer negotiation & profile selection (the zero-config brain)
Each layer (R1–R8) has a profile registry; this pins **how both peers pick** the best
**common** profile per layer, **zero-config**, with a **fallback ladder** — the DOSI
analogue of ICE candidate negotiation (SPEC R1).

**Capability exchange (once per connection):**
- Each side sends a **profile set** per layer (bitmap of profile IDs), e.g.
  `L4:{QUIC,TCP,WS}, L5:{Noise,TLS}, L6:{CBOR,JSON}` — **small** (a few bytes/layer).
- **Intersection** = common profiles; **priority order** (per registry) picks the
  **highest** ⇒ the **negotiated** profile per layer.

**Selection algorithm (per layer, top-down):**
```
for layer in L7..L1:                 // app requirements drive down
  common = A.profiles[layer] ∩ B.profiles[layer]
  if common empty: → FALLBACK (next layer down / next profile)
  else: pick max-priority(common); bind
```
- **Top-down** (L7 first): the **app** states its need (e.g. "needs reliable stream")
  ⇒ L4 must offer QUIC/TCP; if not, the app **degrades** (datagram) or aborts.
- **Zero-config**: no user input — the exchange is **automatic** on `join()` (SPEC R1).

**Fallback ladder (the whole stack):** if **no** common profile at a layer, drop to the
**next** profile **at that layer**; if the layer **fails entirely**, drop to the **next
layer's** lower profile (e.g. L4 QUIC fails → L4 TCP → L4 WS → L7 bridge). ⇒ the
**connectability ladder (SPEC R1)** is the **cross-layer** fallback.

**Caching:** the negotiated profile set is **cached per peer** ⇒ reconnect is **0-RTT**
(skip re-negotiation) until a version bump (R40).

**Conflict rule:** **highest-priority common** wins; **ties** ⇒ the **initiator's**
order (deterministic). **No** layer **reaches across** (SPEC R43) — negotiation is
**per-layer**, the **fallback** is the only cross-layer path.

**Decision:** **capability bitmap exchange → per-layer intersection → priority pick →
top-down app-driven + fallback ladder + per-peer cache**; **add** a profile = a bit.
**Zero-config** = automatic negotiation.

**Open gap closed (mostly):** "no negotiation" → **bitmap exchange + per-layer priority
+ top-down + cross-layer fallback ladder + 0-RTT cache**; residual = **asymmetric
capabilities** (⇒ the poorer side's profile wins, by design).

### Round 10 — DOSI conformance & adaptability capstone (the close)
The 10-round DOSI refinement ends here. This pins **how to verify** any OSI tech maps to a profile and layers only call the one below — so "adaptable" is checkable.

**Conformance suite (D1–D8):**
- **D1 Layer isolation**: a call at layer L **only** invokes L−1 (no cross-layer reach, SPEC R43) — verified by static check + a **layer-violation** test that fails on any skip.
- **D2 Profile mapping**: for **any** named OSI tech (Ethernet, Wi-Fi, IP, TCP, QUIC, DNS, HTTP, LoRa, BLE, AX.25, FART, Reticulum, 6LoWPAN, TUN, Protobuf, MIME, SMTP, XMPP, MQTT, WSS, …) there **exists** a profile in the right layer's registry ⇒ **adaptability** proven by a **coverage table**.
- **D3 Negotiation**: two peers with **different** profile sets converge on the **highest common** per layer (R9) ⇒ interop; a **mismatch** ⇒ fallback ladder, **never** a hang.
- **D4 Fallback**: kill the preferred profile at each layer ⇒ the node **drops** to the next (L1 medium → L4 transport → L7 bridge) and **still connects** (SPEC R1).
- **D5 Zero-config**: `join()` on a fresh node **auto-selects** all 7 layers with **0** user input (SPEC R1).
- **D6 Additivity**: **add** a tech = **one profile/config**, **no** core change (R2/40) ⇒ a **plugin** test.
- **D7 Versioning**: a **version bump** at any layer ⇒ old+new **dual-run** (SPEC R40/R51) ⇒ no flag-day.
- **D8 Cross-stack**: a message traverses **L7→L1→L7** end-to-end over the **worst** available profile set (e.g. LoRa + DTLS + CBOR) ⇒ the stack **degrades**, not breaks.

**Completeness:** **10** `### Round N` subsections (R1–R10); **ROUND LOG** has **10** lines.

**Close-out:** DOSI is **layer-isolated** (D1), **adaptable** (D2 coverage table), **negotiated** (D3/R9), **fallback-driven** (D4), **zero-config** (D5), **additive** (D6), **version-safe** (D7), and **worst-case-survivable** (D8). **Residuals explicit:** bridge transcode cost (R8), asymmetric-capability downgrade (R9), per-peer cache staleness (R9). **Future** = run D1–D8 on hardware + grow the **coverage table** (D2) toward "every OSI tech". **The 10-round DOSI refinement is complete.**

**Open gap closed (fully):** "is DOSI adaptable?" → **8-point suite (D1–D8) + 10-round completeness**; residual = **coverage-table growth** (⇒ add profiles, R2). **Complete.**

## Round log
<!-- APPEND: Round N — theme — 1-line summary -->
- R10 DOSI capstone — 8-point suite D1-D8 (layer isolation no-skip / OSI-tech→profile coverage table / negotiation highest-common / fallback never-hangs / join() 0-input / add=profile-no-core / version dual-run / worst-profile L7→L1→L7 survives) + 10-round completeness; DOSI refinement complete.
- R9 cross-layer negotiation — per-connection capability bitmap exchange per layer → intersection → max-priority pick, top-down L7→L1 app-driven, per-layer bind (no cross-layer reach R43), fallback ladder = connectability ladder (SPEC R1), per-peer cache 0-RTT reconnect; add profile = a bit; asymmetric ⇒ poorer side wins.
- R8 L7 application — 5-call canonical API (join/state/action/stream/file, SPEC R36) + 7 profiles/bindings (CHAPS mount FUSE/WinFsp, SDK libnode, browser WASM+WebTransport, HTTP REST bridge, SMTP bridge, XMPP/MQTT gateway, WSS) all transcoding L6 (R7) ⇒ any legacy OSI app reachable; add app = a binding; zero-config = join().
- R7 L6 presentation — CBOR canonical envelope (STORAGE R48: version/type/id/from/to/body/sig/ts/ttl/pqc, deterministic int keys) + 5 syntax profiles (CBOR/Protobuf/MIME-JSON/TLS-record/JWE, all codec-adapter to CBOR) + AEAD XChaCha20-Poly1305 body + BLAKE3 chunk hash + multicodec suite negotiation (0xed01/0x1024, R40 agility).
- R6 L5 session — Noise canonical (XX/KK 1-RTT ed25519) + 5 handshakes (Noise/TLS1.3 0-RTT/DTLS1.3/SSH-2/IKEv2) + capability tokens (D2 owner-signed grant in-session) + PAKE (OPAQUE/CPace, SPEC R31) zero-config pairing from short code + NAT keepalive 15s + 0-RTT rebind on srflx change (Wi-Fi→cellular).
- R5 L4 transport — QUIC canonical (1-RTT/0-RTT, CUBIC/BBR) + 7 profiles (QUIC, WebTransport, TCP, uTP-LEDBAT yield, DTLS, BLE L2CAP, LoRa raw) + CC per profile (BBR throughput / LEDBAT polite) + L4 fallback = connectability ladder (QUIC host→srflx→DCUtR holepunch→TURN 3478/5349→WS relay 443→DHT); NAT via STUN/ICE/DCUtR/TURN.
- R4 L3 network — canonical multiaddr (/ip4 /ip6 /6ln /ax25 /reticulum /dns /ws) + 6 profiles (IPv6 global/ULA fc00::7, link-local fe80::10, IPv4, 6LoWPAN, AX.25 callsign, Reticulum 128-bit overlay) + IPv6-first selection (global v6→ULA→link-local→v4→overlay) + mesh routing (BATMAN-adv/OLSR/Babel proactive, AODV/DSR reactive) + overlay (Reticulum/6LoWPAN) infra-free multi-hop.
- R3 L2 data-link — canonical frame {dst/src link_id, ethertype, payload, crc} + 7 profiles (Ethernet 1518/CSMA-CD, Wi-Fi 2312/CSMA-CA, 802.15.4 127/CSMA+GTS, BLE 251/slotted, LoRa 255/TDMA-duty, FART 256/CSMA, TUN IP/point-to-point) + CSMA(fast lossy) vs TDMA(clean slow) per profile + copyparty 4-variant zeroconf announce (mDNS 5353/SSDP 1900/UPnP/WS-Discovery 3702) on every profile.
- R2 L1 physical — 9 media profiles (1000BASE-T 1-10G/100m, SFP fiber 1-100G/km, 802.11 PHY, sub-GHz 868/915/433, LoRa SF7-12 ~10km, FART SX1255 70cm 162km, BLE, acoustic, QR/NFC) + zero-config enumerate+probe (getifaddrs/netlink, link beat/LOS/beacon/chirp/tone/scan) + medium fallback copper→fiber→WiFi→subGHz→LoRa→FART→BLE→sound→QR; QR/air-gapped floor.
- Round 1 — DOSI overview & layer model — OSI 7-layer mapped to decentralised stack (L1 physical…L7 app) with canonical core + profile registry + negotiation + fallback per layer; adaptability via adapters, zero-config profile selection.

## Component status
- DOSI layers L1–L7: COMPLETE — 10/10 rounds (loop `loop_qp3ez` 10/10; D1–D8 conformance capstone written).