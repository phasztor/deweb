# CHAPS Specification (living document)

> Built by a 300-round research loop. Each round: pick the next uncovered URL(s) from
> `data/technologies.tsv`, research it (repo/docs/blogs/Q&A/papers), append cited findings under
> the relevant component, and mark it covered in `data/covered.txt`. One file, append-only log.

## Components
1. **Discovery** — best possible, most vivid mechanism (invite token, QR/SDP, mDNS, DHT, Nostr,
   DNS seeds, seed directory, BLE, Wi-Fi Aware; per-URL findings).
2. **Connectability** — every way to reach another device: internet protocols (RFC + links),
   WebRTC/QUIC/WebTransport/WebSocket/TCP/uTP, BLE, LoRa via Reticulum, mesh, VPN overlays.
3. **Interoperability** — adapters/plugins to other networks (BitTorrent, IPFS, Nostr,
   ActivityPub, SSB, Freenet, I2P, Tor, …).
4. **Stability** — consent, trust models (all machines untrusted), Byzantine conflict resolution,
   storage pledging, scalability.

## Progress
- Rounds completed: see ROUND LOG below.
- URLs covered: `wc -l data/covered.txt` (target 242).
- Component status: 1 synthesis (+refine) · 2 synthesis (+refine) · 3 synthesis (+refine) · 4 synthesis (+refine) + Cross-cutting Zero-Config Connectability (refinement loop_pcica COMPLETE — 50/50 rounds, run 50/50).

---

## Component 1 — Discovery

### 1.0 Design core (from prior turns)
- Invite token `chaps:<payload>.<ed25519 sig>` = waiting room, not secret, not data path.
- Carriers: QR · mDNS · DHT · open public relay (Nostr). Identity-bearing platforms excluded.
- Lifecycle: untrusted rendezvous → mutual auth (PAKE + key pinning) → direct (DCUtR).
- Seed directory: capped ~2k, consent-based, deficit load-balanced (`src/seed-directory.ts`).

### 1.1 Per-URL findings
<!-- APPEND BELOW THIS LINE -->

**Round 1 — mDNS / DNS / multi-carrier discovery family**
- **airpaste** (mDNS 1-1 pipe): namespace = pipe name; auto-discovers via mDNS; **unencrypted** ("trusted networks only"). Takeaway: mDNS + namespace = zero-config 1-1 rendezvous; CHAPS must wrap it in Noise + invite token (adds the auth/confidentiality airpaste lacks).
- **polo** (pure-JS zeroconf): no Bonjour SDK needed; UDP multicast; service = `{name, host, port}`; **random selection among duplicate names = primitive load balancer**; heartbeat (default 2 min) = liveness; `up`/`down` events. Takeaway: the mDNS service record + heartbeat + random-pick is the Tier-0 discovery atom.
- **dns-discovery** (DNS + mDNS simultaneously): `announce(name, port, {publicPort, impliedPort})`; can run a discovery **server** on port 53/5300; **SRV records**; `ttl`; `limit` (10000); **multiple server array** = redundancy; internal secrets rotated (session tokens). Takeaway: concrete **DNS-seeding adapter** — dual-carrier (unicast DNS + multicast), `publicPort` handles NAT, multi-server avoids single point.
- **discovery-channel** (DHT + DNS + mDNS at once): `channel.join(id, port)` → `peer` events with `type ∈ {dht,dns}`; re-announce ~10 min (DHT) / 1 min (DNS); custom hash. **DEPRECATED → hyperswarm/dht.** Takeaway: *the* pluggable multi-network discovery interface CHAPS copies — one `join(id)` fans out across every carrier and yields peers.
- **nostr** (relay signaling): relays are plain servers anyone runs; every note **signed by pubkey**, clients verify → relays can lie but can't forge; "does not rely on P2P techniques"; hardest part = *which relay* (outbox heuristic). Takeaway: ideal **open public-relay carrier** for invite tokens — signed, permissionless, tamper-evident; use outbox-style discovery to find the right relay.

### Round 5 — Discovery (DHT / Kademlia family)
- **k-rpc** (BEP-5/BEP-44): minimal Mainline-DHT RPC over UDP; `rpc.closest(target,{q:'get_peers',a:{info_hash}},onreply,done)` iterative walk; `rpc.populate(id,{q:'find_node'})` fills the k-bucket routing table; defaults concurrency 16, k=20, 2 s/peer, token auto-attached. Takeaway: the *smallest* embeddable WAN-discovery client for CHAPS. https://github.com/mafintosh/k-rpc
- **k-bucket**: Kademlia routing table as a binary tree; **XOR distance**; splits along the first differing bit; the "near" bucket keeps splitting, "far" is marked *don't-split*; a full far bucket emits `ping` → LRU eviction; **`arbiter(incumbent,candidate)`** = pluggable conflict resolution (default vectorClock, can be a CRDT G-Set). Takeaway: the data structure + the exact hook where CRDT/conflict-resolution plugs in. https://github.com/tristanls/k-bucket
- **Mainline DHT (BEP-5)**: each peer *is* a tracker; 160-bit random node ID; K=8 buckets; good/questionable/bad (15 min); 4 queries `ping`/`find_node`/`get_peers`/`announce_peer`; **token** = SHA1(IP+rotating secret, 5-min, valid 10 min) blocks announce-spoofing; **`implied_port`** uses the UDP source port (NAT); iterative lookup converges ~log N hops; returns ~20 peers/node → PEX fills the rest; bootstrap via torrent `nodes` or `PORT` msg. Takeaway: the canonical serverless WAN discovery + anti-Sybil token + NAT trick. https://en.wikipedia.org/wiki/Mainline_DHT
- **I2P**: anonymizing, distributed, **no trusted parties**, layered encryption; its netDb is a **Sybil-resistant** Kademlia variant (crypto identity + ranking/peerselect). Takeaway: hardening reference for CHAPS discovery against Sybil/eclipse; anonymity overlay option. https://github.com/i2p/i2p.i2p

### Round 9 — Discovery (foundational DHT algorithms)
- **dhtkv**: CLI for **BEP-44** get/put (immutable + mutable ≤1 KB values) and standard announce/lookup on Mainline DHT. Takeaway: BEP-44 = the serverless KV primitive *on* the DHT (value addressed by hash, signed for mutable). https://github.com/max-mapper/dhtkv
- **Chord**: consistent hashing on a ring (m-bit SHA-1 IDs); key → **successor** node; **finger table** (i-th = successor(n+2^(i-1))); lookup **O(log N)** hops, each ≥ halves the distance; **successor list** (r=Ω(log N)) for churn; periodic **stabilize/fix-fingers**. Takeaway: the foundational DHT; O(log N) degree & hops; successor list = fault tolerance. https://people.csail.mit.edu/dln/papers/chord/chord.pdf
- **Koorde**: Chord + **de Bruijn graph**; **constant degree (2)** → O(log n) hops, or **O(log n) degree → O(log n/log log n)** hops (degree-optimal); base-k de Bruijn tunes degree↔hops; reuses Chord join/stabilize. Takeaway: fewer neighbors for the same hops — tunable degree/hop tradeoff. https://www.cs.cornell.edu/people/egs/714-spring05/koorde.pdf
- **Pastry**: 128-bit nodeId (hash of pubkey/IP); **routing table** (log_{2^b}N rows × 2^b−1) + **leaf set** (|L|=2^b closest ±) + **neighborhood set** (locality); **prefix routing** + **proximity neighbor selection**; O(log_{2^b}N) hops; delivery unless |L|/2 adjacent fail. Takeaway: prefix + leaf set + proximity = good locality (used by PAST). https://www.freepastry.org/PAST/pastry.pdf
- **Kademlia**: **XOR metric** (symmetric, unidirectional); **k-buckets** (k=20); **iterative lookup with α parallelism** (α≈3); O(log N) hops; parallel async = latency-minimizing + delay-free fault recovery. Takeaway: the most-deployed DHT (BitTorrent/IPFS/Ethereum); XOR + α-parallel lookup. https://www.scs.stanford.edu/~dm/home/papers/kpos.pdf

### Round 13 — Discovery (content-addressing / CAN)
- **Perkeep (Camlistore)**: personal storage system — store/sync/share/model/backup; content-addressed. Takeaway: a content-addressed personal-storage set; model for the CHAPS content layer. https://github.com/perkeep/perkeep
- **CAN (Content-Addressable Network)**: d-dim coordinate torus; each node owns a **zone**; key hashed (SHA-1) → coordinate → zone owner; **greedy straight-line routing** through Cartesian space; join = random point → route → **zone split**; leave = zone merge. Takeaway: coordinate routing O(d·n^(1/d)) — the "CAN" the brief wants a major role for (resources L43). https://www.cs.cornell.edu/people/francis/p13-ratnasamy.pdf
- **CAS (Content-Addressable Storage)**: address = **hash of content** (SHA-256); **dedup at ingestion**; **immutability**; integrity by re-hash; Merkle DAG (IPFS) enables partial fetch. Takeaway: the content-addressing primitive = dedup + integrity + immutability; foundation of IPFS/BitTorrent. https://en.wikipedia.org/wiki/Content-addressable_storage
- **Kad network**: Kademlia variant; k-buckets **k=10**; **no replication/caching** — provider periodically refreshes (FIND_NODE/STORE); XOR; iterative; O(log N), avg path ~2.7. Takeaway: Kad = the BitTorrent-DHT variant; provider-refresh instead of replica. https://en.wikipedia.org/wiki/Kad_network
- **cl.snix.dev** (CAN code search): thin/empty at fetch time — noted as a CAN-component code index, no extractable facts. https://cl.snix.dev/q/status:open+-is:wip

### Round 17 — Discovery (mDNS / DHT-RPC libraries)
- **dht-rpc** (holepunch): Kademlia DHT RPC; **remote IP/firewall detection** (auto-detects `firewalled` + `randomized` NAT); **routing id = hash(publicIp+publicPort)** (Sybil-resistant, like twister); **roundtrip token** proves from-address ownership → gates writes; `commit` to 20 closest; ephemeral→adaptive→persistent. Takeaway: production-grade serverless DHT RPC — NAT detection + token-gated writes + hash(IP:port) id. https://github.com/holepunchto/dht-rpc
- **airswarm**: mDNS auto-discovery swarm; `airswarm(name)` → a TCP stream to every peer on the LAN; `limit` caps peers. Takeaway: the minimal mDNS swarm (name → full mesh of streams). https://github.com/mafintosh/airswarm
- **multicast-dns**: low-level pure-JS mDNS; `query`/`respond` for SRV/A/PTR/TXT/AAAA; 224.0.0.251:5353. Takeaway: the primitive mDNS packet layer to build custom discovery on. https://github.com/mafintosh/multicast-dns
- **node_mdns**: mDNS/zeroconf/bonjour for Node; `createAdvertisement`/`createBrowser`; `serviceUp`/`serviceDown`; needs avahi/Bonjour. Takeaway: native mDNS advertise+browse binding. https://github.com/agnat/node_mdns
- **bonjour** (watson): pure-JS Bonjour; `publish({name,type,port,txt})` / `find({type})`; up/down events; TXT = metadata. Takeaway: simplest mDNS advertise/browse API. https://github.com/watson/bonjour

### Round 21 — Discovery (swarm / helpers / libp2p taxonomy)
- **discovery-swarm**: connection layer over discovery-channel; `sw.join(key)` → discover+connect to all peers; TCP default, experimental uTP; `maxConnections`/`whitelist`/`keepExistingConnections`; events peer→handshaking→connection. Takeaway: the discovery→connection bridge (join(key) → full mesh). https://github.com/mafintosh/discovery-swarm
- **hash-to-port**: deterministic `toPort(value, from=1024, to=65535)` — same value always → same port. Takeaway: deterministic port assignment for NAT/UPnP zero-config. https://github.com/mafintosh/hash-to-port
- **network-address**: `address()` / `address.ipv6()` → local LAN IP. Takeaway: local-addr discovery for UPnP/router config & LAN advertise. https://github.com/mafintosh/network-address
- **hyperdiscovery** (→ hyperswarm/replicator): join the swarm for a hypercore/hyperdrive `ARCHIVE_KEY`; uses discovery-swarm + `dat-swarm-defaults` (dns.server/domain, dht.bootstrap); browser via discovery-swarm-web. Takeaway: content-hash → swarm ("join by content"). https://github.com/dat-ecosystem-archive/hyperdiscovery
- **libp2p discovery taxonomy**: **rendezvous** (federated REGISTER under namespace, 2 h lifetime / 72 h cap, `/rendezvous/1.0.0`), **mDNS** (LAN 5353), **Kademlia DHT** (WAN, needs bootstrap; can run server-mode). Takeaway: the canonical pluggable set CHAPS copies. https://libp2p.io/docs/discovery-routing-overview

### Round 25 — Discovery (CRDT / sim / archiver)
- **m-ld**: decentralised live info sharing; JSON API; **CRDT**; RDF/graph; platform-independent spec + compliance tests. Takeaway: CRDT live-info component = a CHAPS state layer. https://github.com/m-ld/m-ld-spec
- **GunDB**: decentralized graph DB; real-time, self-healing, CRDT-based; browser/Node; graph. (fetch 406, from resources L11). Takeaway: graph DB for decentralized state. https://github.com/gun.eco
- **hyperpipe**: distributed I/O pipe; `hyperpipe <db> <key>` pipes stdin→swarm→stdout; hypercore-backed; live tail. Takeaway: the pipe abstraction over a hypercore swarm = a CHAPS streaming primitive. https://github.com/mafintosh/hyperpipe
- **hypercore-archiver**: archive multiple hypercores/hyperdrives to disk; `ar.add(key)`; `replicate()`; swarm on 3282 tcp+udp; sparse mode. Takeaway: multi-feed archiver + swarm = a CHAPS backup/persistence node. https://github.com/mafintosh/hypercore-archiver
- **OverSim**: overlay/P2P simulation framework for OMNeT++; models Chord/Kademlia/Pastry/GIA; connects real apps via sockets; real-time scheduler. Takeaway: the Phase-0 resilience simulation harness. https://omnetpp.org/download/models-and-tools.html

### Round 14 — Discovery (multi-feed / unified discovery / magnet)
- **multidat**: manage multiple dat instances across locations; state layer over dat-node; per-dir error objects. Takeaway: multi-archive manager = a CHAPS multi-feed state/discovery layer. https://github.com/dat-ecosystem-archive/multidat
- **multidrive**: manage multiple hyperdrive archives anywhere; createArchive/closeArchive + list. Takeaway: multi-drive manager for CHAPS content. https://github.com/dat-ecosystem-archive/multidrive
- **torrent-discovery**: bundles **bittorrent-tracker + bittorrent-dht + bittorrent-lsd** behind one API; auto-announces; `peer` event with source `'tracker'|'dht'|'lsd'`; works in browser (WebRTC peers). Takeaway: THE unified multi-source discovery — CHAPS's pluggable discovery exactly. https://github.com/webtorrent/torrent-discovery
- **magnet-uri**: parse/encode magnet URI (`xt`/`dn`/`tr`/`as`/`xs`) → infoHash. Takeaway: the URI addressing format = a CHAPS naming scheme. https://github.com/webtorrent/magnet-uri
- **peerflix**: streaming torrent client; magnet/torrent → local HTTP → vlc; programmatic via torrent-stream. Takeaway: magnet → stream UX. https://github.com/mafintosh/peerflix

### Round 17 — Discovery (serverless WebRTC / signaling / announce-lookup / anonymity)
- **trystero**: serverless WebRTC; **decentralized public relays for signaling only** (Nostr/MQTT/BitTorrent/Supabase/Firebase), app data never touches relay; room = `appId`+`roomName`; **`password` encrypts discovery**; `maxUsers` seat cap; **cryptographic `userId`**; `roles()` = self-certifying rooms/admins; `scale()` = multi-hop gossip; headless Node/Bun/Deno via werift `RTCPeerConnection`; `passive` state-backup peers. Takeaway: THE serverless WebRTC discovery lib = CHAPS tier-2 (Nostr) exactly. https://github.com/dmotz/trystero
- **signalhub**: minimal signaling server; **array of hub URLs for redundancy**; `appName` namespaces channels; `subscribe`/`broadcast` streams; free public hubs; deploy now.sh/Heroku. Takeaway: redundant relay rendezvous = CHAPS discovery fallback. https://github.com/mafintosh/signalhub
- **replicator**: replicate hyper* structures via hyperswarm; **`discoveryKey` announce/lookup**; noise keypair; **`onauthenticate` hook verifies remote pubkeys**; live/upload/download/encrypt flags. Takeaway: discoveryKey announce/lookup + auth hook = CHAPS discovery→connection bridge. https://github.com/hyperswarm/replicator
- **peervision**: live p2p streaming; **flat merkle tree** (flat-tree) each node verifies entire previous tree; **signs latest node with ECC**; producer `id`; `get(index)`. Takeaway: append-only verifiable stream = a CHAPS live-feed primitive. https://github.com/mafintosh/peervision
- **riffle**: anonymous comm (PETS2016); **mix servers** (handful) + **private shuffle + batch**; file-sharing (1-1 per round) + microblogging; Kyber/NaCl SecretBox/sha3. Takeaway: mixnet anonymity = a CHAPS anonymity carrier option. https://github.com/kwonalbert/riffle

### Round 21 — Discovery (unstructured / DHT family / simulators)
- **Gnutella**: unstructured overlay; **query flooding with TTL (default 7 hops)**; 5 packet types (ping/pong/query/query hit/push); **v0.6 two-tier ultrapeer↔leaf** (ultrapeer connects >32 ultrapeers, hop limit →4); **Query Routing Table** = 64 Ki-slots + up to 2 Mi-slots of hashed keywords; results returned over UDP direct. Takeaway: flooding + ultrapeer hierarchy + QRT = the unstructured baseline CHAPS replaces with DHT. https://en.wikipedia.org/wiki/Gnutella
- **OverSim**: OMNeT++ overlay/P2P sim; models **Chord/Kademlia/Pastry/Koorde/Brose/GIA**; **Common API** (RPC + generic lookup + key-based routing); 10k nodes real-time, up to 100k; churn studies rank **Kademlia best under high churn**. Takeaway: the Phase-0 resilience/churn simulation harness. https://en.wikipedia.org/wiki/OverSim
- **Chord**: consistent-hash ring; **finger table** (m=160 entries); **O(log N)** lookup; successor list for correctness; SOTIS/Chord-as-KV. Takeaway: the DHT ring primitive underlying CHAPS key routing. https://en.wikipedia.org/wiki/Chord_(peer-to-peer
- **Kademlia**: **XOR distance metric**; **k-buckets** (k=20); **O(log N)** parallel α-lookup; node ID = hash(pubkey/IP); used by BitTorrent Mainline + IPFS. Takeaway: CHAPS WAN discovery core. https://en.wikipedia.org/wiki/Kademlia
- **Pastry**: **prefix routing** (routing table + leaf set + neighborhood set); **O(log N)**; **proximity node selection (PNS)** for locality; freePastry. Takeaway: prefix DHT with network locality = a CHAPS low-latency discovery option. https://en.wikipedia.org/wiki/Pastry_(DHT

### Round 23 — Discovery (degree-optimal DHT / Mainline / CAN / P2P-CDN)
- **Koorde**: DHT = Chord + **De Bruijn graph**; **O(log n) hops with only 2 neighbors** (degree-optimal); base-k de Bruijn → O(log_k n) hops, k=Θ(log n) gives **Θ(log n/loglog n)** optimal; key at successor on ID ring; emulates de Bruijn path via predecessor of 2n. Takeaway: degree-optimal DHT = CHAPS low-maintenance routing. https://en.wikipedia.org/wiki/Koorde
- **Kad_network (Mainline DHT)**: Kademlia over BitTorrent (**BEP-5**); node ID = random 160-bit; **bootstrap `router.bittorrent.com:6881`**; find_node/get_peers/announce_peer; token-gated announce; no auth (Sybil-prone). Takeaway: the largest deployed DHT = CHAPS WAN discovery baseline. https://en.wikipedia.org/wiki/Kad_network
- **Content-addressable network (CAN)**: **d-dimensional torus**; **O(d·n^(1/d))** lookup; O(d) neighbors; uniform (d,n). Takeaway: the mesh DHT alternative to the ring = a CHAPS routing option. https://en.wikipedia.org/wiki/Content-addressable_network
- **peervisionary**: CLI combining **airswarm (mDNS swarm) + peervision**; prints a stream id; LAN p2p streaming; append files live. Takeaway: mDNS swarm + verifiable stream = CHAPS LAN discovery+stream. https://github.com/mafintosh/peervisionary
- **newnode**: decentralized CDN SDK (C; Android/iOS/macOS); **DHT + libutp (LEDBAT) + merkle_tree + lsd + d2d + dns_prefetch + stall_detector**; HTTP proxy interception; libsodium. Takeaway: production hybrid P2P-CDN (DHT discovery + uTP + merkle) = a CHAPS reference stack. https://github.com/clostra/newnode

### Round 27 — Discovery (modular stack / QUIC / WebTransport / relays / hypercore)
- **libp2p**: modular p2p stack; **transports TCP/QUIC/WebSocket/WebRTC/WebTransport**; native roaming; **protocol muxing** (yamux/mplex); **encrypted (Noise/TLS1.3)**; **NAT traversal (AutoNAT, hole punching, DCUtR, circuit relay)**; **discovery: Kademlia DHT, mDNS, Rendezvous**; impls go/rust/js/nim/py. Takeaway: the reference modular stack = CHAPS substrate. https://libp2p.io/
- **libp2p QUIC**: always-encrypted, stream-multiplexed over UDP (RFC 9000/9001/9002); **1-RTT handshake, 0-RTT resumption**; **no HoL blocking**; avoids middlebox ossification; multiaddr `/ip4/…/udp/…/quic-v1/`; peer ID in self-signed cert. Takeaway: QUIC = CHAPS fast encrypted transport. https://libp2p.io/docs/quic/
- **libp2p WebTransport**: **WebSocket-over-QUIC**; **`serverCertificateHashes`** trusts self-signed certs by SHA-256; multiaddr `…/quic/webtransport/certhash/<hash>`; endpoint `/.well-known/libp2p-webtransport?type=noise`; **3 RTT vs WebSocket's 6**. Takeaway: browser QUIC transport with cert-hash trust = CHAPS browser tier. https://libp2p.io/docs/webtransport/
- **Nostr**: **relays** (simple servers) store **ed25519-signed notes**; follow a **pubkey**; no P2P; **outbox model** (publish to many relays, followers query); NIP-01. Takeaway: relay-based signed messaging = CHAPS tier-2 discovery/messaging. https://github.com/nostr-protocol/nostr
- **Hypercore Protocol**: **Hypercore = signed append-only logs** (blockchain without consensus); **Hyperdrive** (POSIX FS) + **Hyperbee** (B-tree KV); **Hyperswarm DHT** key-addressed + hole punching; E2E encrypted; modular. Takeaway: signed append-only logs + DHT = CHAPS data+discovery model. https://hypercore-protocol.github.io/new-website/

### Synthesis — Component 1 (Discovery)
CHAPS discovery is **tiered, pluggable, and serverless-first**: (−1) out-of-band QR/invite → (0) mDNS/zeroconf (libp2p-mdns, airswarm, peervisionary, torrent-discovery LSD) → (1) **Kademlia DHT** (Mainline BEP-5, libp2p kad-dht, mDNS+Bootstrap) as the WAN backbone → (2) **Nostr relays** (signed notes, outbox) + **SignalHub/WebTorrent trackers** as zero-config rendezvous → (3) invite. Addressing is **self-describing** (multihash/multiaddr/CID, magnet `xt`, `.dot`, IPNS). Unstructured flooding (Gnutella) and degree-optimal rings (Chord/Koorde/Pastry/CAN) are the theory base; OverSim/Hyperswarm model churn. **Open gap:** no single carrier survives total relay/DHT failure — the invite tier (−1) is the floor.

### Round 33 — Discovery (P2P search / WiFi geolocation / Dat / CDC chunking)
- **YaCy**: free **decentralized P2P web search**; **shared index** across peers; no central provider, no request storage; local/intranet/portal modes; no phoning-home. Takeaway: P2P search index = a CHAPS discovery-by-content model. https://yacy.net/
- **geocode-wifi**: **WiFi AP array → lat/lng** via Google triangulation; `{mac,ssid,signal}` → `{lat,lng,accuracy}`; node-wifiscanner support. Takeaway: WiFi geolocation = a CHAPS proximity/location signal. https://github.com/watson/geocode-wifi
- **wifi-triangulate**: CLI/lib; scans nearby APs → Google → `{lat,lng,accuracy}`. Takeaway: zero-config location (same signal). https://github.com/watson/wifi-triangulate
- **dat-ecosystem.org**: Dat community hub; **Dat = versioned, content-addressed, P2P data** (hypercore-based). Takeaway: the Dat ecosystem = a CHAPS data layer. https://dat-ecosystem.org/
- **boxo/chunker**: IPFS **chunking**; **buzhash + rabin content-defined chunking (CDC)** + fixed-size; registry. Takeaway: CDC chunking = CHAPS dedup/content-addressing. https://github.com/ipfs/boxo/tree/main/chunker

### Round 36 — Discovery (ecosystem reading lists)
- **awesome-dat (clkao)**: curated dat data-ecosystem list (deprecated → datproject/awesome-dat). Takeaway: the Dat ecosystem index = a CHAPS data-layer survey. https://github.com/clkao/awesome-dat
- **awesome-ipfs**: community IPFS list (implementations/apps/browsers/tools/pinning/services). Takeaway: the IPFS ecosystem index = a CHAPS content-routing survey. https://github.com/ipfs/awesome-ipfs
- **awesome-webtorrent-clones**: product clones using WebTorrent/WebRTC (AirDrop/WeTransfer, browsers, screenshot, speedtest, torrent, video). Takeaway: the WebRTC-app pattern catalog = CHAPS app patterns. https://github.com/DiegoRBaquero/awesome-webtorrent-clones
- **awesome-decentralized-web (gdamdam)**: curated P2P/federated/local-first protocols+apps; **taxonomy: federated vs P2P vs distributed vs local-first**; excludes crypto; has a Graveyard. Takeaway: the cleanest taxonomy + dead-project map = a CHAPS design map. https://github.com/gdamdam/awesome-decentralized-web
- **awesome-decentralized-systems (awelist)**: resources/tools/frameworks (storage/P2P/protocols/compute/dev). Takeaway: another survey index = CHAPS mining. https://github.com/brandonhimpfen/awesome-decentralized-systems?ref=brandonhimpfen.com

### Refinement Round 4 — Discovery fallback cascade + bootstrap + invite floor
Closes Component 1's open gap ("no single carrier survives total relay/DHT failure") with a **deterministic bootstrap cascade** that always terminates in the OOB invite floor:

**Bootstrap order (each step seeds the next; stop at first that yields ≥1 peer):**
1. **Static/compiled-in seed list** (a few hundred well-known long-lived node multiaddrs shipped in the binary — no DNS, no relay). Always available offline.
2. **DNS seeds / DNSLink** (`_chaps._dnsaddr.<seed-domain>`, RFC 6763 DNS-SD + DNSAddr) → A/AAAA; if DNS blocked, skip to 3.
3. **Hardcoded relay-discovery** (Nostr relays with a known public key, public MQTT brokers on 1883/8883, BitTorrent DHT bootstrap `router.bittorrent.com:6881`) — these are *rendezvous only*, carry no data.
4. **mDNS/SSDP/WS-Discovery** on the local link (zero internet needed).
5. **QR / NFC / typed invite** (`chaps:<payload>.<ed25519 sig>`) — the **floor**; works air-gapped.

**Gossip/subscription mesh:** once *any* peer is reached, the node joins a **gossip overlay** (libp2p gossipsub / SSB-style) that propagates peer multiaddrs transitively — so a single seed contact yields the whole reachable graph (no direct link to every peer needed). **Rendezvous** = "start when you know nobody": publish a signed *presence* note to the seed/relay; peers polling that key find you.

**Anti-Sybil / anti-spam for discovery:** node ID = **H(pubkey)** (Sybil-costly), invite tokens are **signed + expiring**, and the seed directory is **capped + consent-based** (deficit load-balanced `weight=1/(served+1)`). A fresh node with no invite can still *read* public relays but must **mutual-auth (PAKE + key pinning)** before direct connect.

**Decision procedure:** try 1→5 with a **3 s** budget each (concurrent where possible); first success ⇒ gossip to fill the rest; total failure ⇒ **surface QR/invite** to the user (the only "manual" step, and it's just showing a code). This makes discovery **zero-config in all cases except total network isolation**, where the OOB floor is the defined behavior.

**Open gap closed:** "no carrier survives total failure" → now a **5-step bootstrap cascade + gossip + OOB floor**, with Sybil resistance (H(pubkey) IDs, signed expiring invites, capped consent directory). Residual: a node that is *simultaneously* offline, DNS-less, relay-less, and has no local peer can only use the OOB invite — by design.

### Refinement Round 22 — Discovery data structures (DHT / mDNS / relay index)
The discovery tiers need concrete **data structures** to be fast and bounded. This specifies them so a lookup is O(log N) with small state, and a fresh node converges quickly.

**DHT (Kademlia, tier 1):** **XOR distance** `d(a,b)=a⊕b`; **k-buckets** (k=20) per bit-prefix; **node ID = H(pubkey)** (160-bit); **lookup** = α=3 parallel `FIND_NODE` → O(log N) hops; **store** = `PUT` to the k closest; **re-publish** every **24 h**, **bucket refresh** on expiry; **tokens** for Sybil-resistant writes (BEP-44). **Provider records** (infoHash→peers) with **announce/refresh**.

**mDNS/zeroconf (tier 0):** **service cache** (`_chaps._tcp` PTR/SRV/TXT/A); **TTL 120 s**, **cache-flush** bit; **known-answer suppression**; **probe/announce** on startup; **NSEC** for negative caching. Bounded by **per-service record cap**.

**Nostr relay index (tier 2):** **outbox model** — a user's **NIP-65 relay list** (`kind:10002`, signed) says *where* their notes live; **client** subscribes to those relays; **index** = `pubkey → relays[]`; **gossip** propagates the list. **No global index** — each user's list is the index.

**Gossip overlay (post-discovery):** once a peer is found, **gossipsub** (libp2p) / **SSB gossip** propagates **peer multiaddrs transitively** (no direct link needed); **mixin/degree D** (e.g. 6–12) bounds fan-out; **anti-entropy** via **Merkle-tree diff** repairs.

**Sybil & privacy:** **H(pubkey)** IDs (costly), **invite signed+expiring**, **consent** directory; **no source addr** (initiator anonymity); **k-bucket** only stores **verified** contacts (Secret Handshake, SSB).

**Decision:** a lookup **walks the DHT** (tier 1) or **queries the relay list** (tier 2) or **reads the mDNS cache** (tier 0); **all bounded** (k-buckets, TTL, per-service cap). **Adding a discovery source** = register a **lookup module**; the resolver picks the cheapest tier first.

**Open gap closed (mostly):** "discovery is unbounded/slow" → **k-buckets + XOR O(log N) + 24 h re-publish + mDNS TTL/cache-flush + NIP-65 outbox index + bounded gossip (D=6–12)**; residual = a **cold** DHT with no live peers ⇒ bootstrap cascade (Round 4) / OOB.

### Refinement Round 23 — Connection lifecycle state machine (rendezvous → data → teardown)
A connection is not instant; it is a **state machine** with explicit transitions, timeouts, and failure handling — so a slow/failed rung never hangs the app.

**States & transitions:**
1. **IDLE** → **RENDEZVOUS**: on join, start the ladder (Rounds 1–7); gather candidates.
2. **RENDEZVOUS** → **AUTH**: on a candidate pair, exchange **Noise/PAKE**; **pin** the peer key (Rounds 8/19). Timeout **~8 s** ⇒ next candidate.
3. **AUTH** → **DIRECT**: on success, **promote** (DCUtR, Round 5); if relay-only, **stay RELAYED** (still authenticated).
4. **DIRECT/RELAYED** → **DATA**: open **chunk streams** (Round 21); **rekey** on long links (FS).
5. **DATA** → **TEARDOWN**: on close/idle-timeout (**~30 s**), send **FIN**, drop keys (FS), free the relay allocation.
6. **Any** → **RECONNECT**: on network change (roaming, Round 10), **re-gather** + **migrate** (QUIC conn-migration) **without** dropping the session; if the path is gone, **re-run** the ladder.

**Key derivation:** **Noise** handshake → channel keys; **per-link** ephemeral X25519; **HKDF** sub-keys; **rekey** every **N bytes / T minutes**. **Teardown** zeroes keys (forward secrecy).

**Failure handling:** **fail to next candidate/rung**, not to the user; **only** after **all** rungs exhausted ⇒ **DTN queue** (Round 14) or **QR** (Round 8). **No** "connection failed, configure X".

**Roaming & migration:** QUIC **connection migration** (RFC 9000 §9) on IP change; **path validation** (PATH_CHALLENGE/RESPONSE); **keepalive** (Tr 15 s); **reconnect** on a new candidate if migration fails.

**Observability:** expose **state + rung + RTT** via a **local API** (no telemetry); **counters** per rung to tune timeouts.

**Decision:** the state machine **drives** the ladder; **timeouts** bound each transition; **failover** is internal. **Adding a rung** = a new transition target; the machine is unchanged.

**Open gap closed (mostly):** "connection setup is fragile/hangs" → an **explicit 6-state machine** (IDLE→RENDEZVOUS→AUTH→DIRECT/RELAYED→DATA→TEARDOWN + RECONNECT) with **per-transition timeouts, HKDF rekey, FS teardown, QUIC migration**; residual = a transition that **never** completes on any rung ⇒ DTN/QR (never a hang).

### Refinement Round 24 — Router port-mapping deep dive (UPnP IGD / NAT-PMP / PCP / SSDP / WS-Discovery)
Rung 3 (router port-map) is the difference between "direct" and "relay" for many homes. This specifies the **discovery + control** protocols, in order, with exact ports/verbs.

**Discovery (which router, which protocol):**
- **SSDP** (UPnP): **M-SEARCH** `"ssdp:discover"` to **239.255.255.250:1900** (UDP multicast); `NOTIFY ssdp:alive`; `USN`/`ST` (`upnp:rootdevice`, `urn:schemas-upnp-org:device:InternetGatewayDevice:1`); response gives the **device description URL**.
- **WS-Discovery**: **Hello/Probe/Resolve** to **239.255.255.250:3702** (UDP); `Types` `dn:NetworkService`/`Device`; response gives the **endpoint**.
- **mDNS/DNS-SD**: `_chaps._tcp` local (rung 1) for the LAN peer.

**Control (open a mapping), simplest first:**
1. **NAT-PMP (RFC 6886)**: client → **gateway UDP 5351**; **12-byte** `{ver=0, op=0 map, reserved, internal port, suggested external port, lifetime}`; reply gives **external port + lifetime**; **renew** at ½ lifetime; **announce** multicast `224.0.0.1:5351` (older 5350). **No auth** (LAN-only).
2. **PCP (RFC 6887)**: **gateway UDP 5351** (**ver=2**); **opcode 1 MAP** / **2 PEER**; **options** (third-party, filters, lifetime); **IPv4+IPv6**, **CGNAT-aware**. Successor to NAT-PMP.
3. **UPnP IGD (v1/v2)**: **SOAP over HTTP** `WANIPConnection`/`WANPPPConnection` `AddPortMapping` (XML) — `NewInternalPort/NewExternalPort/LeaseDuration/RemoteHost`; **eventing** (SUBSCRIBE/NOTIFY). Heaviest; no auth.
4. **Fallback**: none ⇒ skip to STUN/TURN (rungs 4–6), no user prompt.

**Decision:** **race** SSDP+WS-Discovery+mDNS (2 s); on a hit try **NAT-PMP → PCP → UPnP** (2 s each); on **success** the mapping is a **host candidate** (rung 5 punch); on **failure** **release** (lifetime 0 / `DeletePortMapping`) and **escalate** to STUN/TURN. **Renew** before lease expiry; **detect CGNAT** (no mapping / 100.64/10) ⇒ skip to TURN.

**Security:** mapping is **per-source-IP**, **no auth** ⇒ trusted LAN only; **rate-limit**; **validate** the replied external port. **ALG** (SIP/FTP) may mangle — CHAPS uses **port-map + Noise** (no ALG dependence).

**Open gap closed (mostly):** "router config is manual" → **SSDP/WS-Discovery/mDNS discovery + NAT-PMP→PCP→UPnP control (5351/1900/3702) + renew/release + CGNAT detect**; residual = a router with **all** disabled (rare) ⇒ STUN/TURN/OOB (still zero config).

### Refinement Round 25 — STUN/ICE candidate gathering + TURN allocation deep dive
Rungs 4–6 (STUN/ICE/TURN) are the workhorse for the hard NAT cases. This specifies the exact mechanics so gathering is fast and the relay allocation is robust.

**STUN (RFC 8489, UDP/TCP 3478):** **Binding Request** → **Binding Success** with **XOR-MAPPED-ADDRESS** (the **server-reflexive** candidate = public IP:port); ICE uses STUN for **connectivity checks** + **consent freshness** (RFC 7675, Binding ~5 s).

**ICE (RFC 8445) candidates:** **host** (local iface), **server-reflexive** (STUN), **relay** (TURN), **peer-reflexive** (learned). **Gathering** = host (all ifaces incl. IPv6) + STUN srflx + TURN relay; **priority** (Round 10); **checklist** (pairs sorted); **nomination** (controlling sets `USE-CANDIDATE`).

**TURN (RFC 8656, UDP/TCP/TLS 3478):** **Allocate** → **relayed addr** + **lifetime** (600 s); **Refresh** at ½; **CreatePermission** (peer IP) + **ChannelBind** (peer ↔ channel 0x4000–0x7FFF) for **efficient** relaying (ChannelData 4-byte header); **TLS** (5349) for DPI; **TURN REST** (RFC 8553) time-limited HMAC creds.

**Robustness:** retry Allocate on **437 (Allocation Mismatch)** / **438 (Stale Nonce)** with a new nonce; re-Allocate on expiry; **fallback UDP→TCP→TLS**; keepalive (ChannelData/Refresh); re-add permission on peer-IP change.

**Decision:** gather host+srflx+relay **concurrently**; race checks; on **relay-only** success keep the allocation and **attempt DCUtR** promotion (Round 5); **release** on teardown. **Detect** symmetric (srflx port differs per server) ⇒ relay; **UDP-blocked** (Binding timeout) ⇒ TURN/TCP.

**Open gap closed (mostly):** "STUN/TURN is fragile" → **Binding + XOR-MAPPED-ADDRESS + ICE checklist/nomination + consent + TURN Allocate/Refresh/Permission/ChannelBind + 437/438 retry + UDP→TCP→TLS**; residual = a **TURN-less** network with symmetric NAT both ends ⇒ OOB/DTN.

---

## Component 2 — Connectability
<!-- APPEND -->

### Round 1 — Connectability (transports / VPN / mesh / offline)
- **libutp** (BEP-29): TCP-like *reliable ordered* delivery over **UDP** with **LEDBAT** congestion control (minimises added delay); C89 API, single-threaded async callbacks. Takeaway: UDP gives NAT hole-punchability + QUIC-like multiplexing while staying congestion-aware — a CHAPS transport option where TCP is shaped/throttled. https://github.com/bittorrent/libutp
- **dn42**: volunteer-run overlay **VPN** using real Internet tech — **BGP** routing, whois registry, DNS, tunnels (GRE/OpenVPN/**WireGuard**/Tinc/IPsec); `172.20.0.0/14` + IPv6 ULA `fd00::/8`, private ASNs; peering with ChaosVPN/Freifunk. Takeaway: a *serverless global overlay* via BGP + auto-peering; addressing removes NAT — model for CHAPS overlay addressing. https://dn42.dev/Home
- **berty** (Wesh Protocol): offline-first E2E messaging on **libp2p + OrbitDB/IPFS**; **BLE + mDNS** for no-internet; a minimal **Rendez-Vous Point (rdvp)** server for signaling; zero-trust, no phone/email. Takeaway: reference stack for offline + BLE/mDNS + libp2p CRDT groups; rdvp = the *minimal* signaling role. https://github.com/berty/berty
- **aether**: P2P network of **self-moderated** communities, Go + Electron, 100k+ LOC (pre-alpha). Takeaway: self-moderation = a *social* trust model (community-scoped); Go backend proves native P2P at app scale. https://github.com/aethereans/aether-app
- **freifunk**: community **mesh** — each member shares their WiFi router; decentralized, Gluon/**OpenWrt** firmware, B.A.T.M.A.N. routing; a **Freifunk API** publishes community metadata (map/directory). Takeaway: the *router-as-always-on-node* play + a community directory = discovery of local meshes. https://freifunk.net

### Round 6 — Connectability (VPN overlays / P2P stacks / pluggable transports)
- **n2n**: light P2P VPN; a **supernode** (public port) lets **edge** nodes announce/discover + relays; a **community** = virtual net (shared name + optional key); tries **direct UDP** P2P, falls back to supernode relay on NAT; AES payload (supernode can't decrypt, sees only A↔B). Takeaway: supernode = rendezvous+relay *role*; community = shared-secret net; direct-with-relay-fallback = CHAPS pattern. https://github.com/ntop/n2n
- **meshbird**: cloud-native multi-region/multi-cloud private networking (Go); `--seedaddrs` bootstrap, `--publicaddrs`/`--bindaddrs` split, `--key`, `--ip`; ~1.5 Gbit/s. Takeaway: seed-based bootstrap + public/bind address split = NAT/relay-aware overlay. https://github.com/meshbird/meshbird
- **go-peer**: Go lib for secure/anonymous/**quantum-resistant** nets; `crypto` (asym/sym/sign/hash/puzzle/PRNG), `network` (random appearance via network key), `anonymity/qb` (QB-problem, PQ), `queue` (store-and-forward); uses cloudflare/circl + bbolt. Takeaway: post-quantum + store-and-forward + traffic obfuscation — a modern crypto stack. https://github.com/number571/go-peer
- **perlin/noise**: opinionated Go P2P stack; **Kademlia overlay** for routing/discovery/identity/handshake; **Curve25519 ECDH** + **AES-256-GCM** AEAD; Ed25519; 128 in/out, 4 MB msg, 10 s idle, 3 retries. Takeaway: minimal batteries-included native core (Kademlia + AEAD) — closest drop-in for CHAPS. https://github.com/perlin-network/noise
- **GNUnet**: pluggable **TRANSPORT** (TCP/UDP/HTTP/HTTPS/WLAN/Bluetooth, auto-select) + **CORE** (link enc/auth) + **CADET** (E2E: ECDHE Curve25519, AES-256+Twofish, Ed25519, multi-path, reliability/congestion) + **R5N DHT** (BFT Kademlia: recursive routing, O(√n) replication, O(log n) random hops, works over arbitrary mesh) + **GNS** (pubkey-as-address, no DHCP/RARP). Takeaway: the most complete "universal connectability" reference — pluggable transports + key-based routing removes address config. https://en.wikipedia.org/wiki/GNUnet

### Round 10 — Connectability (mesh routing protocols)
- **telehash**: encrypted private mesh protocol; **e3x** (end-to-end encrypted exchange); impls in JS/C/Go; **blockname** = blockchain+DHT DNS cache; **TMesh** PHY/MAC. Takeaway: compact encrypted-mesh + a blockchain/DHT naming side — reference for CHAPS L1/L2 + naming. https://github.com/telehash
- **B.A.T.M.A.N.**: mesh routing; each node broadcasts **OGM** (originator msg: originator addr + seq + TTL); neighbors rebroadcast (flood); node counts OGMs per link-local neighbor → **best next-hop** (statistical, no global map); **TQ** transmit-quality metric; v2 splits OGMv2 + ELP. Takeaway: *proactive, map-less* routing — "who delivers most reliably"; ~675 B/s vs OLSR ~6375 B/s. https://datatracker.ietf.org/doc/html/draft-openmesh-b-a-t-m-a-n-00
- **OLSR**: link-state for MANET; **MPRs (multipoint relays)** chosen to cover the 2-hop neighborhood; **only MPRs flood** TC (topology-control) msgs; partial link-state; optimal-hop routes; proactive. Takeaway: MPR flooding = efficient broadcast; source-dependent forwarding paths. https://datatracker.ietf.org/doc/html/rfc3626
- **Netsukuku**: fractal hierarchical routing; **QSPN** (Quantum Shortest Path) via Tracer Packets gaining a "quantum" of info per hop; groups of 256 (gnode→ggnode→…); replaces OSI L3; **ANDNA** decentralized DNS; targets 2^128 nodes, no servers/ISPs. Takeaway: fractal hierarchy + KB-sized compressed map = ultra-scalable serverless routing; ANDNA = serverless naming. https://en.wikipedia.org/wiki/Netsukuku
- **P2PRIV**: anonymous P2P overlay; **parallel** content exchange (not serial cascades); **cloning cascades** (mix-net + Crowds random walk) hide the initiator; separates anonymization from transport; symmetric peers, no supernodes. Takeaway: parallel + cloning-cascade anonymity = high-speed anonymous transfer without privileged nodes. https://en.wikipedia.org/wiki/P2PRIV

### Round 14 — Connectability (mesh / LoRa / BLE carriers)
- **Reticulum**: crypto networking stack; **coordination-less globally unique addressing** (no source addresses → initiator anonymity); **self-configuring multi-hop over heterogeneous carriers** (LoRa, packet radio, serial, TCP/UDP, WiFi, Ethernet, optical); X25519+Ed25519+AES-256-CBC+HMAC-SHA256; **3-packet/297-byte link setup**, 0.44 bit/s keepalive; pluggable interfaces; community dirs (directory.rns.recipes, rmap.world). Takeaway: strongest universal-connectability L1/L2 — heterogeneous carriers + key addressing + anonymity. https://github.com/markqvist/Reticulum
- **Meshtastic**: LoRa mesh (ESP32/NRF52), flood routing, GPS, phone/MQTT. Takeaway: off-grid LoRa carrier for CHAPS. https://github.com/meshtastic/meshtastic
- **MeshCore**: lightweight C++ multi-hop for LoRa; fixed roles (**Companion/Repeater/Room Server**); no dynamic alloc; configurable hops; BLE/USB/WiFi companion. Takeaway: embedded multi-hop; repeater/room-server = always-on relay roles. https://github.com/meshcore-dev/MeshCore
- **disaster-radio** (paused): ESP32 LoRa + solar; logical server/clients; datagrams = {dest addr, type, msg}; SD history; own AP 192.168.4.1. Takeaway: disaster mesh + store-and-forward history reference. https://github.com/sudomesh/disaster-radio
- **bitchat**: dual transport — **BLE mesh** (offline, ≤7 hops, Noise E2E, announce = pubkey + neighbor list) + **Nostr** (global, 440+ relays, geohash location channels, NIP-17/44/59 E2E); no accounts/phones/servers. Takeaway: the reference hybrid = Tier-A (BLE) + Tier-B (Nostr) in one app. https://github.com/permissionlesstech/bitchat

### Round 18 — Connectability (secure transports / RFC)
- **OpenSSH**: SSH-2 (secure login, exec, file transfer); `ssh`/`sshd`/`scp`/`sftp`/`ssh-keygen`/`ssh-agent`; pubkey auth; FIDO/U2F; chacha20-poly1305; port 22. Takeaway: reference secure remote-access transport — a CHAPS "secure shell into a peer" role. https://github.com/openssh/openssh-portable
- **c-toxcore**: serverless P2P messenger; **libsodium (NaCl)** crypto; **DHT** peer discovery (bootstrap nodes); add friends by pubkey; callback + `tox_iterate` loop; A/V via libvpx/opus. Takeaway: DHT-based serverless messaging; pubkey-as-friend. https://github.com/TokTok/c-toxcore
- **QUIC (RFC 9000)**: UDP multiplexed secure transport; **1-RTT handshake, 0-RTT resumption**; TLS 1.3 inside; **connection migration** via connection IDs (survives NAT rebinding); per-stream flow control; no HOL blocking. Takeaway: the modern transport — 0-RTT + migration + multiplexing. https://www.rfc-editor.org/rfc/rfc9000.pdf
- **SCTP/DTLS (RFC 8831)**: WebRTC data channel = **SCTP over DTLS over ICE/UDP**; reliable-or-lossy, ordered-or-unordered per stream; up to 65,534 streams; always DTLS-encrypted; avoids HOL blocking. Takeaway: the WebRTC data-channel stack = ICE (NAT) + DTLS (confidential) + SCTP (multiplex). https://www.rfc-editor.org/rfc/rfc8831.xml
- **Jami**: **OpenDHT (Kademlia)** stores **encrypted ICE candidates** keyed by contact → **authenticated TLS P2P** (DTLS/SRTP); username↔pubkey on **Ethereum**; **DHT proxy** for always-on mobile; UPnP; TURN (coturn) fallback. Takeaway: serverless signaling = DHT-stored ICE candidates; blockchain naming; DHT-proxy = always-on role. https://jami.net/jami-and-proxys

### Round 22 — Connectability (transfer / PAKE / sync)
- **libutp**: uTP = TCP-like reliable ordered over **UDP** with **LEDBAT** congestion control (BEP-29); C89, single-threaded async; primary uTorrent transport. Takeaway: UDP reliable transport + congestion awareness = NAT-friendly. https://github.com/bittorrent/libutp
- **Syncthing**: continuous file sync; goals safe-from-data-loss → secure → easy → automatic → universally available; P2P + global discovery + relay + local. Takeaway: the sync UX + "sync by importance" ordering + discovery/relay fallback. https://github.com/syncthing/syncthing/
- **croc**: serverless-ish transfer; **PAKE** (code phrase → shared key); **relay fallback** (public relays or self-host `croc relay`); E2E; no port-forward; IPv6-first; QR; `--confirm` SAS words (ZRTP-style); encrypted store-and-forward. Takeaway: the gold standard for "share a code → PAKE → direct/relay" = CHAPS invite→auth→connect. https://github.com/schollz/croc
- **filepizza**: browser P2P file transfer via WebRTC (PeerJS signaling); uploader stays online; optional password; TURN for NAT; service-worker streaming. Takeaway: browser WebRTC transfer UX + TURN tail. https://github.com/kern/filepizza
- **Dat**: P2P file share + live sync (Hypercore Protocol); `share`/`clone`; version history; `.dat` metadata; HTTP server; DHT/mDNS discovery. Takeaway: content-addressed live sync (Dat/Hypercore model). https://github.com/dat-ecosystem/dat

### Round 26 — Connectability (WebSocket / BitTorrent transports)
- **simple-websocket**: EventEmitter WebSocket API; text+binary; Node **duplex stream**; client+server; used by WebTorrent. Takeaway: minimal WebSocket transport = a CHAPS browser transport. https://github.com/feross/simple-websocket
- **bittorrent-dht**: Node BitTorrent DHT (BEP-5) + **BEP-44** (immutable+mutable KV, ed25519); recursive lookup; bootstrap `router.bittorrent.com:6881`; concurrency 16, k=20; token mgmt; `toJSON` persists routing table. Takeaway: reference Mainline DHT in JS = CHAPS WAN discovery. https://github.com/webtorrent/bittorrent-dht
- **bittorrent-protocol**: peer wire protocol as duplex stream; handshake (infoHash+peerId), choke/unchoke, bitfield, request/cancel, `port` (DHT), keep-alive, RC4, BEP-6 fast, **BEP-10 ext** (ut_metadata/ut_pex). Takeaway: the wire protocol + pluggable extension API = CHAPS torrent interop. https://github.com/webtorrent/bittorrent-protocol
- **bittorrent-tracker**: tracker client+server; **HTTP / UDP (BEP-15) / WebTorrent(WS)**; scrape; stats; filter (whitelist by infoHash/peerId). Takeaway: the tracker "notice board" role = CHAPS rendezvous. https://github.com/webtorrent/bittorrent-tracker
- **hyperdrive-http**: serve a hyperdrive archive over HTTP; `web_root`/`fallback_page`; `Hyperdrive-Key/Version` headers; live reload. Takeaway: HTTP bridge to hyperdrive = CHAPS web interop. https://github.com/dat-ecosystem-archive/hyperdrive-http

### Round 15 — Connectability (uTP / RTSP / AirPlay / Cast)
- **utp-native**: native libutp bindings; net-like API + **socket API (reuse one UDP socket for client+server → NAT hole punching)**; setInteractive/setContentSize perf. Takeaway: uTP in Node with a hole-punch-friendly socket API. https://github.com/mafintosh/utp-native
- **rtsp-server**: low-level RTSP server (RFC 2326); req/res; TCP only; no mDNS. Takeaway: RTSP server primitive = a CHAPS streaming role. https://github.com/watson/rtsp-server
- **rtsp-stream**: transport-agnostic RTSP serial mux (encode/decode); pipelining; connectionless. Takeaway: RTSP mux/demux building block. https://github.com/watson/rtsp-stream
- **airplay-server**: thin AirPlay server; exposes on network; `request` event; RAOP for audio. Takeaway: AirPlay/RAOP = a CHAPS media adapter. https://github.com/watson/airplay-server
- **node-castv2**: Chromecast **CASTV2 over TLS (8009)**; length-prefixed protobuf; namespaces (connection/heartbeat/receiver/deviceauth); CONNECT/PING/LAUNCH; **mDNS `googlecast` discovery**. Takeaway: mDNS discovery + TLS-protobuf control = a CHAPS device-control adapter. https://github.com/thibauts/node-castv2

### Round 18 — Connectability (QUIC hole punch / WebRTC / mesh)
- **dumbpipe**: iroh-based **QUIC** pipe between machines; **iroh does hole punching + NAT traversal, falls back to relay**; **256-bit endpoint IDs** (location-transparent, like netcat but encrypted TLS); ticket = out-of-band addr; `listen-tcp`/`connect-tcp`/`listen-unix`; custom **ALPN** (`/iroh-bytes/2`). Takeaway: the zero-config QUIC hole-punch + relay-fallback pipe = CHAPS connect core. https://github.com/n0-computer/dumbpipe
- **vdo.ninja**: serverless WebRTC video; **signaling server only exchanges connection details, never carries stream**; STUN for addr, **TURN relays encrypted packets without decoding**; optional SFU (Meshcast) for 1→many; WHIP/WHEP; `&wss=`/`&wss2=` signaling; offline deployment. Takeaway: signaling-vs-media split + TURN-without-decode + SFU tail = CHAPS media connectability. https://github.com/steveseguin/vdo.ninja
- **chitchatter**: serverless E2E WebRTC chat; **no API server** — public WebTorrent trackers + TURN only; ephemeral (never persisted); room = client-side UUID / 4-word passphrase; **auto peer verification via public-key crypto**; `src/core` is platform-agnostic (adapters injected). Takeaway: tracker-as-signaling + ephemeral + key-verify = CHAPS serverless messenger. https://github.com/jeremyckahn/chitchatter
- **simple-peer**: Node-style WebRTC; **duplex stream API**; always-on data channel + optional media; **trickle ICE toggle**; manual `signal()` exchange (app owns signaling); full-mesh for >2 peers; `wrtc` for Node; STUN→TURN fallback. Takeaway: the minimal WebRTC primitive CHAPS builds on; app-supplied signaling = carrier-agnostic. https://github.com/feross/simple-peer
- **webtorrent**: BitTorrent over **WebRTC data channels** (browser) / TCP+UDP (Node); **same package both runtimes**; magnet via ut_metadata; discovery via **dht+tracker+lsd+ut_pex**; on-demand piece fetch (seek before complete); no silos (cross-domain peers). Takeaway: the reference hybrid WebRTC+BitTorrent stack = CHAPS discovery+transport model. https://github.com/webtorrent/webtorrent

### Round 22 — Connectability (NAT traversal / port mapping / STUN / TURN)
- **NAT-PMP**: Apple; **UDP 5351** unicast to default gateway; ~12-byte binary request; client maps internal→public port with a **lease** (renews before expiry); **no authentication**; address-change announce via multicast `224.0.0.1:5351` (older 5350); delete = lifetime 0; IPv4-only, no CGNAT. Successor **PCP (RFC 6887)** same port. Takeaway: zero-config port mapping = a CHAPS router-traversal tier. https://en.wikipedia.org/wiki/NAT_Port_Mapping_Protocol
- **UPnP IGD**: UPnP Forum; **SSDP discovery (UDP 1900 multicast) + SOAP over HTTP**; XML messages; IGDv1 2001 / v2 2010; high complexity. Takeaway: the universal-but-heavy router-control fallback CHAPS tries after NAT-PMP/PCP. https://en.wikipedia.org/wiki/UPnP
- **STUN**: RFC 8489; client↔STUN server (UDP/TCP 3478) learns its **server-reflexive candidate** (public IP:port); ICE gathers direct candidates; no relay. Takeaway: NAT address discovery = CHAPS ICE candidate gathering. https://en.wikipedia.org/wiki/STUN
- **TURN**: RFC 8656; relay when direct fails; **UDP/TCP/TLS 3478**; server allocates a public port and forwards; credentials (TURN REST / LT-cred). Takeaway: the encrypted relay fallback (no decode) = CHAPS last-resort connect. https://en.wikipedia.org/wiki/Traversal_Using_Relays_around_NAT
- **Application-level gateway (ALG)**: NAT ALG rewrites payloads (FTP PORT, SIP, H.323) to fix embedded IPs; **breaks E2E/encrypted protocols**; stateful. Takeaway: why NAT is hostile to P2P — ALGs mangle addresses; CHAPS must avoid ALG dependence. https://en.wikipedia.org/wiki/Application-level_gateway

### Round 24 — Connectability (mesh routing / community mesh / anon VPN)
- **B.A.T.M.A.N**: **layer-2 mesh** (no IP routing); **Originator Messages (OGM) flooded** periodically; each node keeps only a **best-next-hop** table; BATMAN-IV OGM + ETX metric; loop-free by construction; `batadv` Linux kernel module. Takeaway: L2 next-hop flooding = zero-config mesh (a CHAPS LAN/mesh carrier). https://en.wikipedia.org/wiki/B.A.T.M.A.N
- **OLSR**: RFC 3626; **proactive link-state**; **Multipoint Relays (MPR)** cut flooding; HELLO + TC + MID messages; **Dijkstra** shortest path; mobile-ad-hoc optimized. Takeaway: MPR-flooding link-state = a CHAPS mesh routing option. https://en.wikipedia.org/wiki/Optimized_Link_State_Routing_Protocol
- **Guifi.net**: community mesh (Catalonia, ~30k nodes); **LibreMesh / qMp firmware**; **BGP + OSPF + WireGuard/VPN**; hybrid wired/wireless; self-managed. Takeaway: a real-world zero-config community mesh = CHAPS router-carrier proof. https://en.wikipedia.org/wiki/Guifi.net
- **NYC Mesh**: community wireless mesh; **802.11 + omni/sector antennas**; **OSPF** routing; Raspberry Pi nodes; no central authority. Takeaway: low-cost OSPF+Pi node = a CHAPS mesh-node blueprint. https://en.wikipedia.org/wiki/NYC_Mesh
- **P2PRIV**: P2P anonymous VPN; **multi-hop encrypted relay tunnels** (Tor-like but P2P); each node is both client and relay; no central directory. Takeaway: P2P onion routing = a CHAPS anonymity carrier. https://en.wikipedia.org/wiki/P2PRIV

### Round 28 — Connectability (anonymity / mesh / key-auth pipes / P2P streaming)
- **go-peer**: Go lib for **secure, decentralized, anonymous, quantum-resistant** networks; **crypto** (asymmetric/symmetric/sign/hash/keybuild), **network** (random appearance via network key), **anonymity/qb** (fifth-stage), **queue** (encrypted msg gen/store/issue per period); **post-quantum (circl)**; F2F. Takeaway: PQ-anon F2F lib = CHAPS crypto/anonymity layer. https://github.com/number571/go-peer
- **telehash**: **encrypted private mesh protocol**; **e3x** (end-to-end encrypted exchange) AKE; **blockname** (blockchain+DHT DNS cache); **lob-enc** (Length-Object-Binary); **TMesh** (thing-mesh PHY/MAC); impls js/c/go. Takeaway: e3x + mesh = a CHAPS encrypted-mesh substrate. https://github.com/telehash
- **webcat**: p2p WebRTC pipe; **GitHub key auth** (fetch `github.com/{user}.keys`); **signalhub discovery**; sign connect msg → post to `/{user}` channel → verify pubkey → signed WebRTC signal → DTLS. Takeaway: key-host identity + signalhub rendezvous = CHAPS auth+discovery pattern. https://github.com/mafintosh/webcat
- **hyperirc**: bot mirrors IRC → **hypercore append-only log**; every reader co-hosts; `--webrtc` seeds to a browser swarm. Takeaway: append-only log + P2P mirroring = CHAPS content distribution. https://github.com/mafintosh/hyperirc
- **hypervision**: P2P live TV; viewers **redistribute received data** (no central server); built on **hypercore + hyperdiscovery**. Takeaway: viewer-mesh streaming = CHAPS live broadcast. https://github.com/mafintosh/hypervision

### Round 30 — Connectability (anon forum / HTTP bridge / BLE / torrent FS)
- **i2p.syndie**: anonymity-aware **distributed forum** over I2P; one interface to anon + non-anon content networks; archive + client; signed posts. Takeaway: anon forum over I2P = a CHAPS anonymity+forum adapter. https://github.com/i2p/i2p.syndie
- **dat-now**: deploy a dat to now.sh; **P2P sync** to a cloud host; serves files over **HTTP** with **versioned** access (`?version=N`). Takeaway: dat→HTTP versioned hosting = a CHAPS web bridge. https://github.com/joehand/dat-now
- **blecat**: **1-1 pipe over Bluetooth Low Energy**; stdin/stdout; file transfer. Takeaway: BLE pipe = a CHAPS proximity carrier. https://github.com/mafintosh/blecat
- **torrent-mount**: **mount a torrent/magnet as a filesystem** via torrent-stream + **FUSE**; `--lazy` download-on-access; double-click to stream. Takeaway: magnet→filesystem = CHAPS content UX. https://github.com/mafintosh/torrent-mount
- **torrent-stream**: low-level streaming torrent engine; **on-demand piece fetch** driven by created streams; **DHT + tracker** swarm init; `start`/`end` byte slicing; select/deselect priority; 100 conns / 10 uploads; port 6881. Takeaway: the on-demand streaming engine = CHAPS content delivery. https://github.com/mafintosh/torrent-stream

### Round 32 — Connectability (crypto mesh / LoRa / SSH / router firmware)
- **Reticulum**: cryptography-based networking stack; **no IP dependency** (tunnels over IP); **coordination-less globally unique addressing**; **self-configuring multi-hop over heterogeneous carriers** (LoRa/packet radio/WiFi/serial/TCP/UDP); **initiator anonymity** (no source addresses); **X25519 + Ed25519** 512-bit identity; **Fernet token** (AES-256-CBC + HMAC-SHA256, ECDH ephemeral); **3-packet/297-byte link setup**, 0.44 bps keepalive; 150 bps–1 Gbps. Takeaway: the zero-config crypto mesh = a CHAPS carrier. https://github.com/markqvist/reticulum
- **MeshCore**: lightweight C++ **multi-hop packet routing** for LoRa; **hybrid routing**; fixed roles (Companion non-repeating); up to N hops; BLE/USB/WiFi clients; self-healing, no internet. Takeaway: embedded LoRa mesh = a CHAPS off-grid carrier. https://github.com/meshcore-dev/meshcore
- **OpenSSH (portable)**: SSHv2; **ssh/sshd/scp/sftp/ssh-keygen/ssh-agent**; **public-key auth**; **port 22**; **privsep sandboxing**; PAM/Kerberos/GSSAPI; FIDO2 (libfido2); chacha20-poly1305/aes-ctr. Takeaway: battle-tested secure remote access = CHAPS admin/tunnel. https://github.com/openssh/openssh-portable/
- **OpenWrt**: Linux-based **router firmware**; **opkg** packages; **netifd** config; **nftables/iptables** firewall; **dnsmasq/DHCP**; **LuCI** web UI; WireGuard/VPN. Takeaway: the zero-config router platform CHAPS targets. https://openwrt.org
- **DD-WRT**: Linux-based **router firmware**; web UI; WPA2/WPA3; VPN (OpenVPN/WireGuard); **UPnP/NAT-PMP**; QoS; repeater/bridge modes. Takeaway: another router-firmware target for CHAPS auto-config. https://dd-wrt.com

### Round 37 — Connectability (onion services / Soulseek / P2P onion routing / WebTorrent / Dat copy)
- **OnionShare**: **Tor onion service** for file share / website host / chat; anonymous, cross-platform Python; no server config. Takeaway: onion-service file share = a CHAPS anonymity carrier. https://github.com/onionshare/onionshare
- **slskd**: modern **Soulseek** client-server; daemon/Docker; **ports 5030 HTTP / 5031 HTTPS / 50300 listen**; token auth; web UI; search/downloads/chat. Takeaway: a self-hosted P2P file-sharing server = a CHAPS rendezvous role. https://github.com/slskd/slskd
- **Tribler anonymity spec**: **Tor-like onion routing over UDP** (NAT traversal); **CREATE/CREATED/EXTEND/EXTENDED/DATA/PING/PONG**; **Curve25519 ECDH** per hop; **AES-GCM-128** (header = circuit id, unencrypted); **everyone who downloads becomes a relay** (tit-for-tat); Socks5; weakness: decentralization weakens anonymity (Sybil). Takeaway: P2P onion routing with relay-incentive = CHAPS anonymity. https://github.com/Tribler/tribler/wiki/Anonymous-Downloading-and-Streaming-specifications
- **instant.io**: **streaming file transfer over WebTorrent** (BitTorrent over WebRTC); browser; shareable `#INFO_HASH`/`#MAGNET`; optional TURN. Takeaway: browser WebTorrent transfer UX = CHAPS. https://github.com/webtorrent/instant.io
- **dat-cp (dcp)**: **remote file copy over Dat**; scp-like; **zero-config**, **no SSH**, works behind NAT; archive pubkey = encryption/access; in-memory metadata. Takeaway: zero-config Dat copy = a CHAPS transfer. https://github.com/tom-james-watson/dat-cp

### Synthesis — Component 2 (Connectability)
CHAPS connectability is **zero-config, multi-transport, NAT-hostile-aware**: **QUIC (1-RTT, 0-RTT, no HoL)** + **WebTransport (cert-hash trust)** + **WebRTC (ICE/STUN/TURN, DCUtR)** + **uTP(LEDBAT)** + **TCP/TLS/Noise**; **hole punching** (iroh dumbpipe, libp2p DCUtR) with **relay fallback** (TURN, circuit-relay, iroh relay). Router traversal via **NAT-PMP/PCP (UDP 5351)** → **UPnP IGD (SSDP 1900/SOAP)**; ALGs are the enemy (payload mangling). Mesh carriers (B.A.T.M.A.N L2, OLSR MPR, Netsukuku QSPN, Guifi/NYC Mesh, Reticulum, MeshCore, CellSol, BLE) extend reach off-grid; anonymity carriers (Tor, I2P, Freenet, Tribler Tor-over-UDP, P2PRIV, Bitmessage). **Open gap:** no carrier works behind *all* CGNAT/firewall combos without a relay; relay is the universal tail.

---

## Component 3 — Interoperability
<!-- APPEND -->

### Round 3 — Interoperability (multi-protocol / federation / naming / CDN)
- **copyparty**: one server speaks **http(s)/WebDAV/SFTP/FTP/TFTP/SMB** + **zeroconf/mDNS/SSDP/UPnP** announce + **QR** + dedup + resumable up2k; runs on Python 2/3, every OS/arch. Takeaway: the *interop king* — CHAPS adapter model = expose the same content over many protocols at once and announce via every zeroconf variant. https://github.com/9001/copyparty
- **databag**: federated messenger; **public/private-key identity not bound to any blockchain or domain**; E2E (admin can't read sealed topics); WebRTC A/V via **STUN/TURN** (coturn/cloudflare); runs on Pi Zero / **OpenWrt**; UnifiedPush/FCM/APN. Takeaway: *federation* = cross-node account interop; host-independent identity; TURN relay for NAT; router deploy. https://github.com/balzack/databag
- **BiglyBT**: mature BitTorrent client (Azureus fork) with **I2P** support. Takeaway: a bridge to the BitTorrent swarm *and* the I2P anonymity network — CHAPS torrent adapter can lean on it. https://github.com/BiglySoftware/BiglyBT
- **IPNS**: mutable pointers to CIDs; **self-certifying** (name = multihash of pubkey, record carries sig); **transport-agnostic** (DHT = consistency, PubSub = availability; CAP tradeoff); `sequence` + `validity`/`ttl`; **DNSLink** bridges to DNS. Takeaway: CHAPS naming interop — self-certifying names resolve over any carrier; DNSLink is the bridge to the normal web. https://docs.ipfs.tech/concepts/ipns/
- **PeerCDN**: Go P2P CDN; 512 KB chunks + SHA-256; **tracker (WebSocket) does discovery only, never sees data**; rarest-first + 4 parallel workers; **origin HTTP fallback** = 100% delivery; seed-after-download; manifest = content address, shared out-of-band. Takeaway: clean *tracker-vs-data* split + origin fallback is the interop pattern for "works with the normal web, degrades to P2P." https://github.com/AnantSingh1510/PeerCDN

### Round 7 — Interoperability (federation / bridges / canonical protocols)
- **Friendica**: federated social hub; links to **Mastodon/Lemmy/Diaspora/Misskey/PeerTube/Pixelfed/Pleroma** via ActivityPub (+ ingests Tumblr/WordPress/RSS); import/mirror via addons; per-post privacy scope. Takeaway: the *interop hub* — one server speaks many protocols; model for a CHAPS social adapter. https://github.com/friendica/friendica
- **Bridgy**: bridges a website to social media (**POSSE/backfeed/webmention**); per-silo modules (twitter/mastodon/bluesky/github/reddit/tumblr/wordpress/flickr); **granary** converts each silo API → **ActivityStreams**; IndieAuth login. Takeaway: the *bridge* pattern — per-silo adapters + one canonical activity format. https://github.com/snarfed/bridgy
- **Pleroma**: ActivityPub microblog; actor has **inbox/outbox**; C2S + S2S; WebFinger (`acct:`), NodeInfo; extensions (EmojiReact, ChatMessage, quoteUrl). Takeaway: the ActivityPub **actor inbox/outbox** model = the canonical social interop API. https://docs.pleroma.social/
- **NNTPChan**: decentralized imageboard over **NNTP**; MIME multipart (text + base64 images); **Message-ID dedup**; **Ed25519-signed** posts (`X-pubkey-ed25519`/`X-signature-ed25519-sha512`); push/pull peering; **TLS certs pinned (no CA)**; signed control messages for moderation; full-mesh. Takeaway: reuse a battle-tested store-and-forward protocol as interop substrate; signed posts + cert pinning. https://github.com/tomoko-dev9/nntpchan
- **twister**: P2P microblog = **3 overlays**: Bitcoin-like blockchain (registration/auth, PoW), **Kademlia DHT** (KV post/profile storage), **BitTorrent swarms** (real-time follower notify); user ID = H(username); **node ID = H(IP+port)** (Sybil-resistant + privacy); signed posts; ECIES DMs. Takeaway: proven *combine* of blockchain(identity)+DHT(storage)+torrent(notify); H(IP+port) node ID resists Sybil. https://github.com/miguelfreitas/twister-core

### Round 11 — Interoperability (identity / data-ownership / code)
- **Urbit**: personal server stack — identity layer (**Azimuth**), VM (Vere), OS (Arvo); each "ship" runs P2P; a general-purpose P2P computer. Takeaway: identity+OS+network in one; every user runs their own always-on node (serverless from operator view); Azimuth = decentralized identity registry. https://github.com/urbit/urbit
- **Solid**: **Pod** (personal online datastore) + **WebID** (identity URL) + **linked data/RDF** + **Solid-OIDC** (scoped time-limited tokens) + per-resource **ACL** (read/write/append/control, inheritable). Takeaway: data decoupled from apps; WebID = universal identity; ACL = the interop authorization model. https://github.com/solid
- **Radicle**: P2P code forge on Git; repos replicated across peers; **gossip** protocol for metadata; **NoiseXK** node transport; **COBs** (collaborative objects as Git objects); local-first; signed artifacts. Takeaway: gossip discovery + Noise + Git-as-storage = proven P2P app stack; COB = social-primitive pattern. https://radicle.dev/
- **Socialhome**: federated personal profile; **ActivityPub + Diaspora** dual federation; Django. Takeaway: personal-profile federation model; dual-protocol interop. https://github.com/jaywink/socialhome

### Round 15 — Interoperability (F2F / anonymity / overlay stacks)
- **RetroShare**: F2F network; add friends by exchanging **GPG certificates** → **PGP web of trust**; TLS+ PFS; transports TCP/UDP/**Tor/I2P**; **UPnP/NAT-PMP**; optional **BitTorrent DHT** as a *proxy* to locate friends' IPs; **turtle-hopping** anonymous multi-hop transfer; chat/forums/channels/mail; JSON API + plugins. Takeaway: reference F2F + web-of-trust + multi-transport + DHT-assisted; turtle = anonymous multi-hop. https://github.com/RetroShare
- **qaul**: internet-independent wireless mesh (Rust + Flutter); **BLE + WiFi**; p2p chat; ships a **topology-sim** tool. Takeaway: BLE/WiFi mesh carrier + a built-in simulator for CHAPS testing. https://github.com/qaul/qaul.net
- **secushare**: new Internet stack on **GNUnet** (E2E + anonymizing mesh routing) + **PSYC** pubsub (claims better than XMPP); distributed social graph; **rendezvous** ("start when you know nobody"); scalability to billions; "post-blockchain"; box.secushare.org = IoT admin over GNUnet with **no IP/NAT dependence**. Takeaway: GNUnet+PSYC anonymity+social stack; rendezvous + IP-less admin = zero-config patterns. https://secushare.org/
- **cryptor**: overlay P2P; privacy-first; principles **obscurity≠security**, **silence** (ignore invalid → hide from scanners), **less-is-more**, **deceive** (decoy/random packets), **0-pattern** (random packet sizes + encrypted payloads to defeat ML/ISP detection); HKDF/BLAKE2/PKCS; refs WireGuard/Noise/Tor/Freenet. Takeaway: decoy + random-size traffic = traffic-analysis resistance. https://github.com/cpl/cryptor

### Round 19 — Interoperability (SSB / identity / ActivityPub)
- **SSB (ssb-db)**: **unforgeable append-only feeds** (per-feed blockchain via `previous` hash); identity = ed25519 keypair; msg = {sig, pubkey, prev, seq, ts, content}; **gossip** replication (transitive — no direct link needed); **LAN mDNS/UDP** discovery; **Pub** = always-on mail-bot; **Secret Handshake** (AKE) + **Private Box** (metadata-free enc). Takeaway: append-only signed feeds + gossip + mDNS + pubs = serverless social. https://ssbc.github.io/ssb-db/
- **ipfs-social-proof**: decentralized **identity + social proof** serverlessly via IPFS; create P2P identity, generate proofs peers validate; no walled garden; js-ipfs browser. Takeaway: IPFS-backed identity + web-of-trust proof — a CHAPS identity adapter. https://github.com/IBM/ipfs-social-proof
- **SSB protocol**: append-only immutable feeds, each msg signs the adjacent one; **Secret Handshake** AKE; SHA256+Ed25519; **invite-only** (you download only from followed feeds) → anti-spam; works over Internet/LAN/sneakernet. Takeaway: follow-graph gating = the anti-spam model. https://en.wikipedia.org/wiki/Secure_Scuttlebutt
- **Cwtch**: metadata-resistant messenger over **Tor v3 onion services**; each user = an onion service; 1-1 = direct onion-to-onion; groups via **untrusted relay servers** (see only encrypted blobs, can't read content/membership); no central directory; add contact by exchanging onion addr **out-of-band** (QR/paper/voice); Ricochet descendant. Takeaway: untrusted-relay groups + OOB identity exchange = metadata resistance. https://cwtch.im/cwtch.pdf
- **ActivityPub**: **actors** (JSON at URL with inbox/outbox/pubkey); **WebFinger** (RFC 7033) handle→actor; **HTTP Signatures** (signed POST); **S2S** (universal) + **C2S** (rare); `sharedInbox` fan-out optimization; ActivityStreams 2.0 vocab. Takeaway: the canonical federation protocol — inbox/outbox + WebFinger + HTTP Signatures = CHAPS social adapter target. https://www.w3.org/TR/activitypub/

### Round 23 — Interoperability (IndieWeb building blocks)
- **IndieWeb**: people-focused alternative to corporate web; **own domain as identity**, publish on own site first (**POSSE**), own content; **backfeed**; principles over monoculture; plurality of protocols. Takeaway: the *principles* layer — domain-as-identity, POSSE, backfeed. https://indieweb.org/
- **microformats**: simple open data formats on HTML (h-card/h-entry/h-event/h-review, rel-tag, XFN, XOXO); mf2 canonical JSON; parsers in many langs; authorship + representative-h-card algorithms. Takeaway: the *structured-data* layer — machine-readable HTML metadata. https://microformats.org/
- **Webmention.io**: hosted receiver for webmentions; `<link rel=webmention>`; render mentions in 3 lines; JSON API. Takeaway: the *notification* layer — cross-site mentions. https://webmention.io/
- **IndieAuth**: decentralized identity on **OAuth 2.0**; any site becomes its own identity provider; users + apps identified by **URLs**; sign in with a URL; obtain OAuth token. Takeaway: *universal sign-in* — URL-as-identity auth adapter. https://indieauth.net/
- **WebSub (PubSubHubbub)**: W3C Rec; **notification-based pub/sub** for feeds/streams; **hub** relays; push instead of poll; sequence/TTL. Takeaway: the *push notification* layer — real-time content-update notify. https://www.w3.org/TR/websub/

### Round 12 — Interoperability (federated / key-identity / naming)
- **Databag**: federated self-hosted messenger; **public-private key identity** (not bound to blockchain/domain); E2E (sealed topics); WebRTC A/V via **STUN/TURN**; topic threads; Pi Zero / **OpenWrt** deploy; UnifiedPush/FCM/APN; TOTP MFA. Takeaway: federation + key-identity + TURN + router deploy = a CHAPS messenger adapter. https://github.com/balzack/databag
- **ZeroNet**: decentralized websites; site address = **Bitcoin address (pubkey)**; **content.json** = sha512 of all files + signature; **BitTorrent DHT** for peer discovery (no central tracker); visitors serve; Namecoin `.bit`; BIP32 auth; Tor; uPnP. Takeaway: DHT discovery + signed content manifest + pubkey addressing = serverless web. https://github.com/HelloZeroNet/ZeroNet
- **Freenet (Ghost Keys)**: freenet.org site (Hugo + Rust); **Ghost Key** = anonymous identity usable across Freenet apps. Takeaway: Ghost Key = an anonymous identity primitive. https://github.com/freenet/web
- **okTurtles**: **dnschain** (blockchain DNS + HTTP server fixing HTTPS), **blockchainid** (decentralized alt to Facebook Login/OpenID), Chelonia E2E framework, SBP. Takeaway: blockchain DNS + decentralized login = naming/auth interop. https://github.com/okturtles

### Round 16 — Interoperability (overlay stacks / reading lists / transports)
- **twister-core**: P2P microblog = **blockchain (name registration/auth) + Kademlia DHT (KV posts) + BitTorrent (real-time follower notify)**; node ID = **H(IP+port)** (Sybil-resistant + privacy); user = H(username); signed posts; ECIES DMs. Takeaway: proven 3-overlay combine; H(IP+port) node ID resists Sybil. https://github.com/miguelfreitas/twister-core
- **nntpchan**: imageboard over **NNTP**; MIME multipart (text+base64 images); **Message-ID dedup**; **Ed25519-signed** posts (`X-pubkey-ed25519`/`X-signature-ed25519-sha512`); push/pull peering; **TLS certs pinned (no CA)**; signed control msgs for moderation; full-mesh. Takeaway: battle-tested store-and-forward as interop substrate; signed posts + cert pinning. https://github.com/tomoko-dev9/nntpchan
- **awesome-peer-to-peer**: curated P2P software list (libp2p, IPFS, I2P, Freenet, ZeroNet, SSB, GNUnet, Yjs, Gun, Hypercore, Dat, BitTorrent, Nostr). Takeaway: cross-survey of production P2P stacks to mine for CHAPS carriers. https://github.com/kgryte/awesome-peer-to-peer
- **awesome-p2p**: P2P + distributed-systems reading list (DHTs, Gossip, CRDTs, consensus, NAT traversal, Kademlia papers, Chord/Pastry/CAN). Takeaway: the theory index for CHAPS discovery/consensus design. https://github.com/retrohacker/awesome-p2p
- **awesome-network-js**: JS networking modules (net, dgram, tls, WebRTC, WebSocket, DNS, uTP, torrent, mdns, holepunch). Takeaway: the Node networking toolbox CHAPS is built from. https://github.com/Kikobeats/awesome-network-js

### Round 19 — Interoperability (IPFS / content-addressing / CRDT / Dat hosting)
- **js-ipfs**: JS IPFS impl (deprecated → Helia); modular: `ipfs-core`, `ipfs-http-client`/`server` (Kubo RPC), `ipfs-http-gateway`, **bitswap** (block exchange), **unixfs** (files), **ipns**; libp2p (kad-dht, mdns, bootstrap, noise, tcp, webrtc-star, websockets, mplex, gossipsub). Takeaway: the reference modular IPFS+libp2p stack = CHAPS content-routing + transport model. https://github.com/ipfs/js-ipfs
- **IPLD**: InterPlanetary Linked Data; **content-addressing-emphatic** data formats + specs; goal = decentralized, interoperable apps via robust formats + clear content-addressing. Takeaway: content-addressed data model = a CHAPS canonical data format. https://github.com/ipld/ipld
- **multiformats**: self-describing values for future-proofing — **multihash** (self-describing hashes), **multiaddr** (composable future-proof network addrs), **multicodec** (compact self-describing codecs), **multibase** (self-identifying base encodings), **CID**. Takeaway: self-describing addrs/hashes = CHAPS future-proof identity/addressing. https://github.com/multiformats
- **OrbitDB**: serverless P2P DB; **IPFS for storage + IPFS Pubsub for sync**; **eventually consistent + CRDTs for conflict-free merges**; offline-first dApps. Takeaway: CRDT+IPFS = CHAPS eventually-consistent state. https://orbitdb.org/
- **hashbase**: multi-user Dat hosting; HTTP account/upload; **JWT sessions**; **dat-dns shortnames**; per-user disk/bandwidth limits; per-archive HTTP sites. Takeaway: a hosted Dat seed/rendezvous node = a CHAPS seed-directory role. https://github.com/beakerbrowser/hashbase

### Round 25 — Interoperability (IPFS suite / CRDT graph / IndieWeb write+syndication)
- **IPFS (org)**: modular suite for **addressing, routing, transferring** data; content addressing + P2P; impls **Kubo (Go daemon), Helia (TS), Boxo (Go SDK), Rainbow (gateway), Someguy (router), IPFS Cluster**; specs at specs.ipfs.tech. Takeaway: the reference content-addressed web = CHAPS data layer. https://github.com/ipfs
- **GunDB (gun.eco)**: **graph synchronization engine**; CRDT eventual consistency; browser+Node; P2P relay; offline-first; DAG/HGraph; SEA crypto. Takeaway: CRDT graph DB = CHAPS realtime shared state. https://gun.eco/
- **Micropub**: W3C Rec; **HTTP POST/GET CRUD API** (create/update/delete); form-encoded/multipart/JSON; **IndieAuth (OAuth2) Bearer token**; endpoint discovery via `<link rel=micropub>`/Link header; **h-entry/h-event/h-cite**; media endpoint. Takeaway: a standard write API = CHAPS content-write interop. https://indieweb.org/Micropub
- **OStatus**: pre-ActivityPub suite = **Atom + ActivityStreams + PubSubHubbub + Salmon + WebFinger**; → pump.io → ActivityPub; ostatus.org died 2012. Takeaway: the historical federation stack (superseded). https://indieweb.org/OStatus
- **POSSE**: **Publish (on your) Own Site, Syndicate Elsewhere**; own canonical URL; copies link back (rel-canonical/permashortlink); backfeed; variants PESOS/PESETAS/COPE. Takeaway: publish-first ownership = a CHAPS content-provenance principle. https://indieweb.org/POSSE

### Round 29 — Interoperability (hyper hosting / doc formats / federation / push)
- **homebase**: self-deployable **hyper:// hosting**; manages **hyperdrives** + optional **HTTP mirroring** (hyper→http://); **Let's Encrypt** TLS; **proxies/redirects**; **Prometheus** metrics; ports 80/443/3282. Takeaway: hyper→HTTP bridge + self-host = CHAPS web interop. https://github.com/beakerbrowser/homebase
- **dat-js**: pure-JS browser dat API; **WebRTC swarm** (browser-only — can't reach UTP/UDP nodes); hyperdrive archive; `add(key)` joins swarm. Takeaway: browser dat access (historical) = a CHAPS browser content layer. https://github.com/joehand/dat-js
- **Lens**: eLife article viewer; **JATS/NLM XML → JSON** client-side converter; **substance** doc model; **panels/extensions**; pure client-side JS. Takeaway: structured-document rendering = CHAPS content-view interop. https://github.com/elifesciences/lens
- **ActivityPub**: W3C Rec; **actors** (JSON inbox/outbox), **WebFinger**, **HTTP Signatures**, **ActivityStreams 2.0**, `sharedInbox`; **Bridgy Fed** bridges to IndieWeb; JSON-LD. Takeaway: the canonical federation protocol = CHAPS social adapter target. https://indieweb.org/ActivityPub
- **WebSub**: W3C Rec (ex-PubSubHubbub); **hub** relays **pub/sub**; publisher advertises `rel=hub`+`rel=self` Link headers; subscriber verifies challenge; push not poll; v0.4 arbitrary content. Takeaway: the push-notification layer = CHAPS realtime update notify. https://indieweb.org/WebSub

### Round 31 — Interoperability (crypto primitives / naming / chains)
- **elliptic**: pure-JS **ECC**; **ECDSA/EdDSA/ECDH**; curves secp256k1/ed25519/curve25519/p256…; **RFC6979 deterministic k**; non-affine coords + windowing; bn.js/hash.js. Takeaway: the JS ECC lib = a CHAPS crypto primitive. https://github.com/indutny/elliptic
- **libsodium**: NaCl fork; portable cross-platform; **X25519 / CryptoBox / Ed25519 / XChaCha20-Poly1305 / Argon2**; JS+WASM; bindings all langs; ISC. Takeaway: the audited crypto baseline = CHAPS crypto. https://libsodium.gitbook.io/doc
- **bitcore**: full-stack Bitcoin; **bitcore-node** (standardized multi-chain API), **wallet-service** (multisig), **bitcore-lib**, **bitcore-p2p** (Bitcoin P2P protocol), **mnemonic** (BIP39), **insight** explorer. Takeaway: a reference P2P protocol + wallet stack = CHAPS crypto/wallet interop. https://github.com/bitpay/bitcore
- **bitcore-lib**: pure-JS Bitcoin lib (archived → monorepo); keys/tx/address/script. Takeaway: Bitcoin primitives (historical). https://github.com/bitpay/bitcore-lib
- **Handshake**: **decentralized naming + certificate authority**; **P2P root DNS zone**; **name auctions (HNS)** for sybil resistance; **merkelized proofs + PoW light clients**; alternative to CAs. Takeaway: decentralized root naming = a CHAPS naming/identity layer. https://handshake.org/

### Round 34 — Interoperability (IndieAuth / IndieWeb / microformats / webmention / URI)
- **IndieAuth**: **decentralized identity on OAuth 2.0**; any site (WordPress/Mastodon/Gitea) becomes its own IdP; **users + apps identified by URLs**; sign in with a URL; obtain an OAuth2 access token; endpoint discovery or delegation. Takeaway: URL-as-identity auth = a CHAPS login adapter. https://indieauth.net
- **IndieWeb**: people-focused alternative to the corporate web; **own domain as primary identity**, publish on own site first (POSSE), own content; **backfeed**; principles over monoculture; plurality of protocols. Takeaway: the principles layer (domain-as-identity, POSSE, backfeed). https://indieweb.org
- **microformats**: simple open data formats on HTML (h-card/h-entry/h-event/h-review, rel-tag, XFN, XOXO); **mf2 canonical JSON**; parsers in many langs; **authorship + representative-h-card** algorithms. Takeaway: the structured-data layer (machine-readable HTML). https://microformats.org
- **Webmention.io**: hosted receiver; `<link rel=webmention>`; render mentions in 3 lines; JSON API. Takeaway: the notification layer (cross-site mentions). https://webmention.io
- **URI (RFC 3986)**: `scheme ":" ["//" authority] path ["?" query] ["#" fragment]`; **URN (name, location-independent) vs URL (locator)**; percent-encoding; resolution against a base. Takeaway: the universal addressing syntax = a CHAPS naming scheme. https://en.wikipedia.org/wiki/Uniform_Resource_Identifier

### Round 38 — Interoperability (IndieWeb protocols / onboarding / catalogs / Kerberos)
- **ActivityPub (IndieWeb)**: W3C Rec; **actors (JSON inbox/outbox)**, **WebFinger**, **HTTP Signatures**, **ActivityStreams 2.0**, `sharedInbox`; **Bridgy Fed** bridges; AP-notification→webmention shortcut. Takeaway: the canonical federation protocol = a CHAPS social adapter target. https://indieweb.org/ActivityPub
- **WebSub (IndieWeb)**: W3C Rec (ex-PubSubHubbub); **hub** relays pub/sub; `rel=hub`+`rel=self` Link headers; push not poll; v0.4 arbitrary content. Takeaway: the push-notification layer = CHAPS realtime notify. https://indieweb.org/WebSub
- **IndieWebify.Me**: getting-started guide; levels: **domain → rel=me web sign-in → microformats2 → webmention → reply contexts**. Takeaway: the onboarding path = a CHAPS setup UX. https://indiewebify.me
- **IndieWeb projects**: catalog (WordPress/micro.blog/Jekyll/Drupal/Hugo/Known/p3k…); **"use what you make"** + human-names quality heuristics. Takeaway: the project catalog + quality heuristics = a CHAPS ecosystem map. https://indieweb.org/projects
- **MIT Kerberos**: **network auth protocol**; **secret-key crypto**; **KDC (AS + TGS)**; **tickets (TGT + service ticket) + authenticators**; AES; realm. Takeaway: the reference centralized auth (contrast to CHAPS decentralized identity). https://web.mit.edu/kerberos/

### Round 40 — Interoperability (AP servers / SSB / naming+auth / metadata-hiding mail)
- **Pleroma**: **ActivityPub** microblog; **actor inbox/outbox**; C2S + S2S; **WebFinger (`acct:`)** + NodeInfo; multiple FEs (Pleroma FE/Soapbox/Glitch-lily); Elixir/OTP. Takeaway: another AP server = a CHAPS social adapter. https://pleroma.social/
- **Secure Scuttlebutt**: **append-only signed feeds** (gossip); **ed25519**; **mDNS/UDP LAN discovery**; **Secret Handshake** AKE; pub/room servers; offline-first. Takeaway: SSB = CHAPS serverless social. https://scuttlebutt.nz
- **okTurtles**: **Chelonia** E2E framework; **Group Income**; **DNSChain** (blockchain DNS); **DPKI** (CONIKS vs Key/Cert Transparency); **Shelter Protocol** (E2E federated web apps). Takeaway: blockchain DNS + decentralized login + E2E = CHAPS naming/auth. https://okturtles.org/
- **Bitmessage**: **P2P encrypted messaging**; **decentralized + trustless**; **strong auth (no spoofing)**; **hides non-content metadata** (sender/receiver) from passive eavesdroppers; **proof-of-work**; no CA. Takeaway: metadata-hiding P2P mail = CHAPS anonymity. https://wiki.bitmessage.org/
- **redecentralize alternative-internet**: curated decentralized-project list (cjdns, GNUnet, I2P, Freenet, IPFS, MaidSafe, Storj, Namecoin, dn42, Freifunk…). Takeaway: another survey index = CHAPS mining. https://redecentralize.github.io/alternative-internet

### Round 41 — Interoperability (transfer UX / P2P lists / DHT comms / bundling / feed ingest)
- **fromsmash**: **large-file transfer**; upload → **link** (not attachment); **password + expiry**; **in-transit + at-rest encryption**; **ephemeral links (1-30 days)**; API; 9 regions. Takeaway: link-based ephemeral transfer = a CHAPS file-share UX (centralized contrast). https://fromsmash.com
- **marciol p2p-list**: curated P2P list (ZeroNet/I2P/Aether/twister/Freenet/YaCy/Retroshare/Bitmessage/Tox/WebRTC/telehash/GNUnet/Bitcoin/OpenBazaar/PeerCDN/Tribler/BitTorrent/WebTorrent/IPFS/Storj/Tahoe/Sia/Syncthing/MaidSafe). Takeaway: another survey index = CHAPS mining. https://gist.github.com/marciol/6c381b45c469108ad079
- **Jami (Savoirfaire Linux)**: **distributed P2P comms**; **OpenDHT** for peer discovery; **no central server**; **SIP + ICE/TURN**; **E2E (SRTP/ZRTP)**; account = keypair. Takeaway: DHT-based serverless VoIP/chat = a CHAPS adapter. https://git.jami.net/savoirfairelinux
- **browserify**: **browser-side `require()`**; recursively walks the require() graph → single bundle; **CommonJS**; node builtins shimmed; transforms/plugins. Takeaway: the bundler that makes Node-style P2P libs run in-browser = a CHAPS build tool. https://github.com/browserify/browserify#usage
- **hypertweet**: **Twitter feed → hypercore**; **discovery-swarm** auto-joins; stream via hyperpipe. Takeaway: signed append-only feed from a silo = a CHAPS data-ingest pattern. https://github.com/joehand/hypertweet

### Round 42 — Interoperability (mesh incentives / Tor / WebRTC / .dot apps / archive)
- **OpenLibernet**: **decentralized global mesh**; **zeroconf** (anyone joins, no IT expertise); **layer-3 packet encryption + cryptographically generated peer addresses** (anti-impersonation); **Bitcoin-inspired payment** rewards expansion, punishes abusers. Takeaway: zeroconf + crypto-address + incentive mesh = a CHAPS carrier. https://openlibernet.org/
- **Tor**: **onion routing**; **3-layer encryption** across volunteer relays (guard/middle/exit); **v3 onion services**; **pluggable transports** (obfs4/Snowflake) for censorship circumvention; fingerprint resistance. Takeaway: the reference anonymity network = a CHAPS anonymity carrier. https://www.torproject.org
- **WebRTC (source)**: **reference implementation**; **ICE/STUN/TURN**, **DTLS-SRTP**, **data channels (SCTP)**, **RTP/RTCP**; native C++ + JS API. Takeaway: the browser P2P media/data stack = CHAPS. https://webrtc.googlesource.com/src
- **Polkadot Apps**: **Products = sandboxed SPAs** addressed by **`.dot` names** (decentralized name service, on-chain); **host apps (Desktop/App/Web)**; **per-product derived accounts**; **Proof of Personhood**; **decentralized storage**; **Statement Store** (signed pub/sub); **pallet-revive** contracts. Takeaway: `.dot` naming + sandbox + derived identity = a CHAPS app model. https://developers.polkadot.com/apps/
- **soundcloud-archiver**: **SoundCloud → `dat://` archive**; youtube-dl download; metadata JSON; choo index; rehost on hashbase. Takeaway: silo → content-addressed archive = a CHAPS data-preservation pattern. https://github.com/jondashkyle/soundcloud-archiver

### Round 43 — Interoperability (movement / content-addressing rationale / storage proofs)
- **Decentralized Web Summit (2018, archived)**: Internet Archive summit — "a web that **remembers, forgets, is safe, cares about people, has many winners, is locked open**"; tracks tech/law/creative/science-fair; the site itself served over **Dat + IPFS + ZeroNet**. Takeaway: the movement's mission statement = CHAPS principles. https://web.archive.org/web/20181228005033/http://decentralizedweb.net/
- **protocol.ai — why decentralized is critical**: **content-addressing (what, not where)**; **49% of SCOTUS-cited hyperlinks are dead** (link rot); **IPFS + Filecoin**; **proofs-of-storage + collaterals + algorithmic markets + payment channels**; **self-healing, rebalance, recover from miners offline**; **E2E encryption, only user holds keys**; **Market Protocols** (token = network stake). Takeaway: the canonical rationale for content-addressed storage = CHAPS. https://web.archive.org/web/20190716181156/http://protocol.ai/blog/why-is-decentralized-critical/
- **protocol.ai — Proof-of-Replication / Power-Fault-Tolerance**: **Proof-of-Replication** (each physical copy unique → prevents fake multi-copy claims); **Power Fault Tolerance** (generalizes BFT to **continuous/unequal influence**, models PoW/PoS); research roadmap. Takeaway: verifiable replication + weighted BFT = CHAPS storage proofs. https://web.archive.org/web/20190716181502/http://protocol.ai/blog/filecoin-proof-of-replication-power-fault-tolerance-research-roadmap/

### Synthesis — Component 3 (Interoperability)
CHAPS interoperability rests on **content-addressing + open standards + bridges**: data is **addressed by what it is** (CID/multihash/IPLD/UnixFS/CDC chunking; Hypercore signed logs; Dat/hyperdrive; OrbitDB/Gun CRDTs), named by **self-certifying keys** (IPNS, `.dot`, Handshake, WebIDs) and resolved over any carrier. Federation uses **ActivityPub** (actor inbox/outbox + WebFinger + HTTP Signatures) with **WebSub** push, **Micropub** write, **Webmention** notify, **IndieAuth/IndieWeb** identity; **IPFS/Helia/Kubo/Boxo**, **libp2p**, ** IPLD/multiformats** are the canonical stack. Bridges (Bridgy, DNSLink, dat-dns, hyper→HTTP, Polkadot `.dot`) connect to the legacy web. **Open gap:** no universal schema — each app maps to content-addressed/CRDT form itself; identity is portable but not globally unique.

### Refinement Round 12 — Interop adapter model (canonical form + per-network adapters)
Closes Component 3's gap ("no universal schema; identity not globally unique") with a **hub-and-spoke adapter architecture**: one **canonical form** in the center, **per-network adapters** on the spokes, and an **identity-mapping** layer.

**Canonical form (the hub):** CHAPS fixes **one** internal representation — **content-addressed blocks** (CID = multihash(codec(data))) + **signed append-only logs** (Hypercore) + **CRDT** for mutable state (OrbitDB/Yjs). Every external network is translated *to/from* this form; apps only ever speak the canonical form. This is the "universal schema" — not a global ontology, but a **single content-addressed substrate** everything maps onto.

**Per-network adapters (the spokes):** each adapter = `{ name, inbound(tx)→canonical, outbound(canonical)→tx, identityMap }`. Examples: **BitTorrent** (BEP-3/44 ↔ blocks), **IPFS** (bitswap ↔ blocks), **Nostr** (signed notes ↔ log entries), **ActivityPub** (ActivityStreams ↔ CRDT ops), **SSB** (feeds ↔ log), **Freenet/I2P/Tor** (key-addressed fetch ↔ blocks), **Matrix** (room events ↔ CRDT). Adding a network = **drop in one adapter** (like a copyparty protocol module); no core change.

**Identity mapping (portable, not globally unique):** CHAPS identity = **ed25519 pubkey** (self-certifying). Each adapter **binds** that pubkey to the network's native identity via a **signed mapping record** (e.g. `chaps:pubkey ↔ nostr:npub`, `↔ mastodon:acct`, `↔ ipfs:peerID`). Lookups resolve **through the canonical log** (the mapping is just another signed entry), so identity is **portable across adapters** without a central registry. **Uniqueness** is *per-network* (a pubkey is globally unique; a *name* is only unique within its adapter) — acceptable, because the pubkey is the real anchor.

**Schema translation:** each adapter **validates + normalizes** on ingress (reject malformed, canonicalize), and **signs** on egress; **CRDT merge** resolves concurrent edits from different networks (no lost updates). **Provenance** (who wrote what, via which adapter) is preserved as signed metadata.

**Decision:** an app **only** implements the canonical form; interop with any network = **enable its adapter**. A message arriving via Nostr, ActivityPub, and IPFS for the same logical object **converges** to the same canonical CRDT state (idempotent, conflict-free).

**Open gap closed (mostly):** "no universal schema / identity not globally unique" → **one content-addressed canonical form + drop-in adapters + signed identity-mapping**; residual = two networks with *incompatible* identity models (e.g. no pubkey) need a **custodial bridge** (a trusted adapter that holds keys) — flagged as a trust trade-off, not hidden.

### Refinement Round 26 — Naming / DNS resolution layer (DoH/DoT / DNSAddr / DNSLink / DHT names)
Names must resolve **over any carrier** and **without a central DNS**. This specifies the resolution stack CHAPS uses, in order, so a name resolves even when DNS is blocked or the network is hostile.

**Resolution ladder (cheapest first):**
1. **Local cache / mDNS** (rung 1): `.local` / `_chaps._tcp` — instant, no internet.
2. **DHT name resolution** (tier 1): **Kademlia** `GET_VALUE`/`FIND_NODE` for a **name → record** mapping; **self-certifying** (IPNS-style: name = H(pubkey), record signed); **no DNS**.
3. **DoH/DoT** (rung 7): **DNS-over-HTTPS (RFC 8484, 443)** / **DNS-over-TLS (RFC 7858, 853)** to a public resolver — **bypasses DNS-blocked/poisoned** networks; **DNSCrypt** (encrypted UDP 443/8443) as an alternative.
4. **DNSAddr / DNS-SD (RFC 6763)**: `_chaps._tcp` **SRV/PTR/TXT** + **DNSAddr** (`_dnsaddr.<domain>`) for **peer multiaddrs**; **DNSSEC (RFC 4033)** validates.
5. **DNSLink** (IPFS): `_dnslink.<domain>` **TXT** = `dnslink=/ipfs/<cid>` — bridges **DNS names to content**.
6. **Alt roots**: **Handshake** (root DNS+CA, Round 31), **Namecoin** `.bit`, **okTurtles DNSChain** — **decentralized root** with **blockchain-anchored** names.

**Security:** **DNSSEC** (chain of trust) or **self-certifying** (DHT/IPNS) ⇒ **no spoofing**; **DoH/DoT** prevents **on-path DNS injection**; **QNAME minimization** for privacy. **No central resolver** required (DHT/alt-root).

**Decision:** try **cache → mDNS → DHT → DoH/DoT → DNSAddr → DNSLink → alt-root**; **first hit wins**; **DNS blocked** ⇒ DHT/DoH; **DNSSEC fail** ⇒ treat as **NXDOMAIN** (don't trust). **Adding a name source** = register a **resolver module**.

**Open gap closed (mostly):** "names need central DNS" → **cache/mDNS → DHT(self-certifying) → DoH/DoT/DNSCrypt → DNSAddr/DNSSEC → DNSLink → alt-root(Handshake/Namecoin)**; residual = a name whose **only** record is on a **partitioned** DHT ⇒ cached/OOB (Round 4).

### Refinement Round 28 — Identity & key management (generation / storage / rotation / recovery)
Identity is the root of trust; this specifies how keys are **created, stored, rotated, and recovered** across devices, so a user is **portable** and **recoverable** without a central account.

**Key generation:** **ed25519** identity keypair (sign) + **X25519** (ECDH); **512-bit** (two 256-bit keys, à la Reticulum); **CSPRNG**; **optional post-quantum** (Kyber-1024 KEM + Dilithium-3 sig, hybrid) for **harvest-now-decrypt-later** resistance.

**Storage:** **keystore** (OS keychain / `~/.chaps/keys`, **0600**, **encrypted at rest** with a **passphrase-derived** key (Argon2id)); **never** in plaintext; **hardware** (TPM/Secure Enclave/YubiKey FIDO2) where available.

**Rotation & pinning:** **key rotation** (new key, **signed** rotation record in the log, old key **revoked**); **key pinning** (TOFU, Round 8); **revocation** (signed, propagated via gossip); **forward secrecy** (ephemeral per-session keys, Round 23).

**Recovery (no central account):** **M-of-N social recovery** (Shamir **SSS** shares held by N contacts; any M reconstruct); **seed phrase** (BIP-39, 12/24 words) for **HD** (BIP-32) key derivation; **multi-device** (each device a **derived** key; **sync** via the log; **revoke** a lost device). **No** email/phone recovery (deanonymization).

**Multi-device & portability:** the **identity** is the **same** across devices (derived sub-keys); **state** syncs via the **append-only log** (Round 19); a **new device** joins by **invite** (Round 8) + **recovery** (SSS/seed) — **no signup**.

**Decision:** **generate** (ed25519+X25519, PQ-hybrid) → **store** (encrypted keystore) → **pin** (TOFU) → **rotate** (signed) → **recover** (SSS/seed) → **sync** (log). **Adding a key type** (PQ) = register a **crypto module**.

**Open gap closed (mostly):** "identity needs a central account / lost keys" → **self-generated ed25519+X25519 (PQ-hybrid) + encrypted keystore + rotation/pinning/revocation + M-of-N SSS/seed recovery + multi-device derived keys**; residual = a user who **loses all M shares AND the seed** ⇒ identity unrecoverable (inherent, by design — no backdoor).

### Refinement Round 29 — Sync / CRDT layer deep dive (conflict-free state)
Shared mutable state must converge **without a coordinator** and **survive partitions**. This specifies the CRDT/sync layer so replicas merge cleanly.

**CRDT types (join-semilattice):** **G-Counter** (grow-only), **PN-Counter** (inc/dec), **LWW-Register** (last-writer-wins, **HLC**-ordered), **OR-Set** (add/remove with **unique tags**), **RGA** (sequence, **causal** insert), **Yjs/Automerge** (tree/text). **Merge = join** (commutative, idempotent, associative) ⇒ **strong eventual consistency**.

**Ordering:** **HLC** (hybrid logical clock, **causality** + physical time) for LWW; **version vectors** (per-replica counters) for **causal** delivery; **Merkle-DAG** (content-addressed, `previous`-hash) for **verifiable** history (SSB/Hypercore).

**Anti-entropy & repair:** **Merkle-tree diff** (compare roots → only missing branches) + **gossip** (push-pull) + **pub/room servers** (always-on mailboxes); **invite-only** follow-graph (anti-spam). **Partitions** ⇒ each side **continues** (AP), **merges** on heal (CRDT join).

**Offline & latency:** **local-first** (write locally, sync when possible); **delta** sync (only changes); **compaction** (tombstone GC for removed elements); **causal broadcast** (deliver in causal order).

**Decision:** a write **applies locally** → **broadcast** (gossip) → **merge** (join) → **converge**; **conflict** ⇒ CRDT **join** (no manual resolution). **Adding a CRDT type** = register a **merge function**.

**Open gap closed (mostly):** "state conflicts / partitions" → **CRDT join-semilattice (G/PN-Counter, LWW, OR-Set, RGA, Yjs) + HLC + version vectors + Merkle-DAG + Merkle-diff anti-entropy + local-first**; residual = **non-CRDT** state (e.g. money) needs **consensus** (Round 13, small set) — not the open swarm.

### Refinement Round 32 — Legacy-web bridge (HTTP / gateway / DNSLink / service worker)
CHAPS must **interoperate with the normal web** (browsers, HTTP clients, search engines) without those clients running CHAPS. This specifies the bridge so a CHAPS object is reachable via plain HTTPS.

**HTTP(S) gateway:** a **gateway** (Kubo/Rainbow, `ipfs-http-gateway`, `hyperdrive-http`) serves **CID → HTTP** at `https://<gateway>/ipfs/<cid>` (or `/ipns/<name>`); **path** = content, **headers** (`Hyperdrive-Key/Version`, `Etag`, `Cache-Control`) for **cache** + **version**; **range** requests for **seek**; **CORS** for browser `fetch`. **No CHAPS client** needed to read.

**DNSLink / DNSAddr:** `_dnslink.<domain>` **TXT** = `dnslink=/ipfs/<cid>` (or `/ipns/<name>`) ⇒ a **normal domain** resolves to content; **DNSAddr** (`_dnsaddr`) for **peer multiaddrs**. **Bridges** CHAPS names to **DNS**.

**Reverse proxy / vhost:** a **reverse proxy** (nginx/Caddy) maps `*.chaps.example` → the gateway; **Let's Encrypt** TLS; **WebSocket** upgrade for live. **Static-host** (GitHub Pages) + **service worker** for **offline** + **gateway** fallback.

**Service worker / browser:** a **service worker** intercepts `fetch` for `ipfs://`/`ipns://`/CID, **rewrites** to the gateway, **caches** (OPFS/Cache API), **streams** (Range). **WebTorrent/WebRTC** for **browser-to-browser** (no gateway).

**Decision:** an HTTP client **asks** the gateway (DNSLink/CID); a CHAPS peer **connects** directly (WebRTC/QUIC); **both** serve the **same** content (CID). **Adding a bridge** = a **gateway/protocol** module.

**Open gap closed (mostly):** "CHAPS is walled off from the web" → **HTTP gateway (CID→HTTPS, Range/CORS) + DNSLink/DNSAddr + reverse proxy/Let's Encrypt + service worker + WebTorrent**; residual = a client that **blocks** the gateway (rare) ⇒ direct CHAPS only.

---

## Component 4 — Stability
<!-- APPEND -->

### Round 4 — Stability (self-healing / consensus / trust models)
- **Ceph**: object/block/file store; **CRUSH** = deterministic data placement (no central lookup table) → scales; **replication (3×)** + **erasure-coded pools**; **self-healing** via OSD recovery/backfill; placement groups; monitors run **Paxos** for cluster-map consensus. Takeaway: self-healing = replication/erasure-coding + deterministic placement; Paxos for the small coordinating set. https://github.com/ceph/ceph
- **Tahoe-LAFS**: "least-authority"; client **encrypts** (unique key) then **erasure-encodes** into shares (configurable K-of-N, e.g. 3-of-7) spread across servers; **corrupt shares detected & ignored**; a malicious server can't read data and isn't trusted for integrity — only for (usually) returning shares. Takeaway: the gold standard for "assume every machine is untrusted" — confidentiality+integrity+availability without trusting storage nodes. https://github.com/tahoe-lafs/tahoe-lafs
- **etcd**: reliable KV via **Raft** replicated log; 10k writes/s; ports 2379/2380; TLS; CP (consistency over availability). Takeaway: Raft = the consensus primitive for a *small* coordinating set (e.g. directory authorities / seed-directory signers), not for the open swarm. https://github.com/etcd-io/etcd
- **ZeroTier LF**: fully decentralized fully replicated KV; **DAG** model (≈ giant CRDT); **PoW "weight"** rate-limits writes + breaks ties; **local reputation** (first-arrival wins, colliders flagged); **oracle nodes** = elective trust for hard guarantees; **pulses** = S/KEY hash-chain liveness (525,600 = minutes/yr); CAP=**AP** (eventually consistent); keys encrypted. Takeaway: a complete "all machines untrusted" stack — PoW weight + reputation + elective trust + CRDT; pulses give cheap liveness. https://github.com/zerotier/lf
- **BAR model (Aiyer/Alvisi/Clement/Dahlin/Martin/Porth, SOSP 2005)**: **Byzantine-Altruistic-Rational** — nodes are faulty *or* selfish, not just correct/faulty; BART protocols tolerate rational + Byzantine deviation; assumes ≤ **(n−2)/3** Byzantine, rest rational; IC-BFT (incentive-compatible ⊂ BART); 3-level arch (TRB/RSM → work assignment → app); "penance" for untimely nodes; assumes no collusion + expensive identity (anti-Sybil). Takeaway: the *correct* model for a real P2P net — design for rational nodes via incentives, bound Byzantine at (n−2)/3. https://www.cs.cornell.edu/lorenzo/papers/sosp05.pdf

### Round 8 — Stability (versioned state / consensus primitives)
- **Noms**: versioned/forkable/syncable DB (Git-like); **content-addressed** (dedup, only diffs written); **prolly-trees** (probabilistic B-trees) for efficient indexes + diff; atomic txns; CP single-instance, "effectively CA" on S3; offline-first (disconnect then reconcile). Takeaway: content-addressed versioned store + prolly-tree diff = efficient structured-data sync. https://github.com/attic-labs/noms
- **hyperdb**: P2P-first DB; schema/collections/indexes via builder; engines **Hyperbee2 (P2P)** or RocksDB (local); **batches** (head/tail/inserts), **diff** (left/right per doc), **exclusive transactions**, snapshots, watch. Takeaway: local indexing + P2P replication + versioned diffs — a concrete DB for CHAPS state. https://github.com/holepunchto/hyperdb
- **Hidden Lake**: anonymous F2F; **QB-problem** = cover traffic (each msg encrypted to recipient, broadcast to *all* every period T, dummy msg if none) → hides *fact of communication*; **post-quantum** (ML-KEM/ML-DSA); micro-services (HLK core + HLS messenger/filesharer/pinger + HLA tcp/http/https/**meshtastic** adapters). Takeaway: constant-rate cover-traffic anonymity + PQ + adapter arch. https://github.com/number571/hidden-lake
- **Paxos (Lamport)**: consensus; roles **proposer/acceptor/learner**; 2 phases (prepare→promise, accept→accepted); **majority quorums**; safety always (only proposed chosen, single value, learners learn truth), **liveness not guaranteed (FLP)**; needs **2f+1** acceptors for f failures; distinguished proposer for liveness. Takeaway: foundational consensus — safety over liveness; for a small coordinating set. https://www.lamport.org/pubs/paxos-simple.pdf
- **Raft**: leader-based replicated log; 3 subproblems **leader election / log replication / safety**; **terms** = logical clock; `RequestVote` + `AppendEntries` RPCs; **randomized election timeouts (150–300 ms)**; majority commit; log-matching + leader-completeness; not Byzantine (trusts leader; variants add signatures). Takeaway: understandable CP consensus for the coordinating set; leader = single writer. https://raft.github.io/raft.pdf

### Round 12 — Stability (BFT / CRDT / Sybil)
- **GenosDB**: browser-only P2P graph DB; **Security Manager** signs every op (WebAuthn + RBAC + ACLs); local **OPFS** storage; **WebRTC sync via Nostr signaling** (GenosRTC); **Cellular Mesh** overlay cuts O(N²)→O(N); LWW + hybrid logical clocks; optional fallback superpeer. Takeaway: a concrete browser-native serverless stack — Nostr discovery + WebRTC + signed ops + ACL + HLC. https://github.com/estebanrfp/gdb
- **Assassin**: decentralized DB using **web workers** (multi-threaded JS); DAT/hyperdrive persistence; distributed-trie metadata; works in private browsing (no IndexedDB). Takeaway: worker-offload for browser DB; DAT-backed. https://github.com/genderev/assassin
- **PBFT**: **3f+1** replicas tolerate f Byzantine; 3 phases (**pre-prepare/prepare/commit**); **views** with primary = view mod N; **view-change** on faulty primary; **overlapping quorums** (any two intersect in ≥1 honest); client accepts after f+1 matching replies. Takeaway: BFT for a *permissioned* small set; 3f+1 bound; view-change is the hard part. https://www.comp.nus.edu.sg/~rahul/allfiles/cs6234-16-pbft.pdf
- **CRDT**: **join-semilattice** merge (commutative/associative/idempotent); **state-based (CvRDT)** ships full/delta state, needs only eventual delivery; **op-based (CmRDT)** ships ops, needs exactly-once causal broadcast; δ-CRDTs combine; strong eventual consistency. Takeaway: state-based tolerates lossy/reordered nets — ideal for P2P. https://en.wikipedia.org/wiki/Conflict-free_replicated_data_type
- **Sybil resistance**: bind identity to a **costly-to-fake resource** — PoW (energy), PoS (stake+slashing), proof-of-personhood, KYC, reputation (with decay), ZK rate-limit; no single defense is complete → layer them. Takeaway: CHAPS uses resource/reputation + peer diversity; the invite+PAKE already gates the expensive layer. https://chainscorelabs.com/en/glossary/intent-based-architecture-and-solver-networks/solver-incentive-mechanisms/sybil-resistance

### Round 16 — Stability (pledging / quorum / critical sections)
- **mutex-server**: network-level **mutex/semaphore** over WebSocket; RemoteMutex/Semaphore/ConditionVariable/Barrier/Latch (STL-style); **auto-unlock on client disconnect**. Takeaway: distributed critical-section primitive; auto-release on failure = fault-tolerance for shared state. https://github.com/samchon/mutex
- **DataToken**: decentralized **access-control middleware** + off-chain trusted compute; smart contracts + **Compute-to-Data** (owners run code on-premise, monetize compute rights without exposing data); data unions; tracer audit. Takeaway: consent-based access control + compute-to-data = privacy-preserving storage. https://github.com/MVP-Labs/data-token
- **Proof-of-Storage (Filecoin)**: **PDP/PoR** (probabilistic proofs, verify by sampling not download); **PoRep** (physically-independent replication); **PoSt** (spacetime, chained proofs every 24 h, WindowPoSt); **pledge collateral + slashing**. Takeaway: storage pledging = collateral + repeated cheap proofs; a hash verifies the payload without re-running the encoder. https://filecoin.io/filecoin.pdf
- **Byzantine quorum system**: **quorum intersection** (any two quorums overlap in ≥1 honest → safety) + **quorum availability** (→ liveness); FBAS / Stellar SCP; outlived quorums; subsumption. Takeaway: the general "all machines untrusted" model — intersection=safety, availability=liveness. https://link.springer.com/article/10.1007/s00446-022-00430-0
- **SAFT**: sell a *security* now, deliver *utility* tokens later (Reg D accredited); "a delivered token need not be a security". Takeaway: an incentive/funding model for seed/relay rewards — not core consensus. https://saft-project.org/

### Round 20 — Stability (storage-pledging / DB catalog)
- **awesome-decentralized-storage**: taxonomy of **proof-of-storage** — PDP, PoSE, PoRet, PoDR, PoSpace, **PoRep**, **PoSt**; platforms Sia/Storj/IPFS/Filecoin/Swarm. Takeaway: the map of pledging primitives — pick PoRep+PoSt for CHAPS. https://github.com/holybao/awesome-decentralized-storage
- **awesome-decentralized-database**: DB catalog — blockchain (AergoLite/Catena/Tableland), IPFS blockstore, **P2P (CR-SQLite, Fireproof prolly-trees, Redwood, OrbitDB, db3, WeaveDB)**, Raft (ChiselStore/ha-sqlite/tqlite). Takeaway: CR-SQLite + Fireproof = CRDT+SQLite for CHAPS state. https://github.com/recallnet/awesome-decentralized-database
- **Sia**: **encrypt-in-app → Reed-Solomon erasure-encode (10-of-30) → distribute to independent providers → recover**; **indexer tracks objects/contracts but never relays data**; verifiable storage contracts + proofs; S3 gateway (s3d). Takeaway: client-side encryption + RS coding + provider contracts = serverless storage; indexer = metadata-only. https://sia.tech/
- **Storj**: distributed cloud; S3-compatible object storage + object mount; providers hold encrypted shards; ~80% lower cost. Takeaway: S3-compatible P2P storage = interop with existing cloud tooling. https://www.storj.io/
- **Resilio**: file sync/replication without VPN; LAN-speed 200 Gbps; per-user identity via Entra/Okta/AD; edge/server/hybrid sync. Takeaway: fast-replication UX + identity bridging (sync-by-importance). https://www.resilio.com/index.html

### Round 24 — Stability (self-healing distributed FS)
- **GlusterFS**: software-defined distributed storage to petabytes; object/block/file; **replication + erasure coding**; **self-heal** (heal xlator); translator (xlator) stack; geo-replication; snapshots; POSIX. Takeaway: self-healing via replication/EC + translator stack. https://github.com/gluster/glusterfs
- **LizardFS**: distributed FS; **erasure coding** + **replicas** + **geo-replication** + **HSM** + QoS; POSIX; hierarchical storage. Takeaway: EC + replicas + tiering. https://github.com/lizardfs/lizardfs
- **BeeGFS**: parallel cluster FS; **metadata + storage services + client kernel module**; Rust/Go/C++ split; POSIX; HPC. Takeaway: metadata/storage separation = scale; parallel I/O. https://github.com/ThinkParQ/beegfs
- **MooseFS**: master (metadata) + **metalogger** (metadata HA) + chunkservers (64 MiB chunks) + FUSE clients; **replication (N per file)** + **erasure coding (4+1/8+1, Pro 4+n/8+n)**; **auto-heal** (re-replicate from survivors, ~1 TB/15 min); snapshots; trash. Takeaway: self-healing via replication/EC + metalogger metadata HA. https://moosefs.com/architecture
- **XtreemFS**: object-based WAN FS; **full fault tolerance** via **Paxos-based lease negotiation** for replica consistency; read/write replication + auto-failover; SSL/X.509; RAID0; partial replicas; POSIX. Takeaway: Paxos leases = strongest replica consistency; WAN fault tolerance. https://en.wikipedia.org/wiki/XtreemFS

### Round 13 — Stability (storage / DB / provenance)
- **Filebase**: S3-compatible object storage, free egress; backed by decentralized storage (Sia/IPFS/Filecoin); SDK. Takeaway: S3-compatible = interop with existing cloud tooling; a CHAPS storage backend. https://github.com/filebase
- **Polybase**: decentralized Firebase-like DB on web3; Rust/TS; DB3. Takeaway: Firebase-like decentralized DB = a CHAPS state option. https://github.com/polybase
- **Coda**: advanced networked FS (CMU 1987); **recoverable virtual memory (RVM)** persistent state; client(venus)+server; realm discovery; disconnected op + reintegration. Takeaway: the original disconnected-operation/self-healing FS; RVM = state across restarts. https://github.com/cmusatyalab/coda
- **Arvados**: biomedical big-data platform; **Keep** (content-addressed distributed storage, verifiable on retrieval, collections without copy) + **Crunch** (CWL provenance) + Workbench; REST/SDKs. Takeaway: content-addressed Keep = dedup + verifiable retrieval; provenance = a CHAPS big-data pattern. https://github.com/arvados/arvados
- **Elliptics**: distributed storage for medium/large objects with streaming; consistent hashing; replication; async. Takeaway: consistent-hash + replication = a CHAPS object-store option. https://github.com/reverbrain/elliptics

### Round 20 — Stability (self-healing networks / darknet datastore / signed feeds)
- **maidsafe-archive (SAFE)**: archived SAFE Network; **crust** = reliable p2p in Rust with **NAT traversal**; **MaidSafe-RUDP** = reliable UDP; **MaidSafe-Routing** = XOR-based routing; **sn_gossip** = push-pull gossip; secure_serialisation (NaCl box). Takeaway: XOR routing + reliable-UDP + NAT traversal + gossip = a self-healing serverless stack. https://github.com/maidsafe-archive
- **Autonomi**: decentralized storage/anon network (SAFE successor); XOR address space, **close groups** reach consensus, data chains, self-authentication, token. Takeaway: XOR close-group consensus = a CHAPS self-healing/consistency model. https://gitlab.com/autonomi
- **hyphanet/fred (Freenet)**: censorship-resistant **distributed encrypted datastore**; darknet/small-world routing; **content keys (CHK/SSK/KSK)**; plugins (forums/chat) on top. Takeaway: key-addressed darknet datastore = CHAPS anonymity + storage substrate. https://github.com/hyphanet/fred
- **hypercloud**: Dat-based multi-tenant cloud; registration + **Dat ownership proof**; **Triggers** (watch paths → queue jobs), **Jobs**, **Locks** (single-entry async regions); LevelDB; access scopes. Takeaway: ownership-proof + trigger/job/lock = a CHAPS storage daemon design. https://github.com/dat-ecosystem-archive/hypercloud
- **sciencefair**: P2P science library (Electron+dat); **datasources = append-only feeds of JATS XML, public-key signed, distributed P2P via dat**; nearest/fastest source; only creator appends; **can't be taken offline**; private unless shared. Takeaway: signed append-only feeds + P2P = CHAPS verifiable content distribution. https://github.com/sciencefair-land/sciencefair

### Round 26 — Stability (erasure storage / object stores / retention)
- **Sia**: decentralized storage; **renter/host/miner** roles; **Reed-Solomon erasure coding** (e.g. 10-of-30); **file contracts** = blockchain-enforced storage agreements; Siacoin payments. Takeaway: erasure-coded contracts = CHAPS storage with economic enforcement. https://github.com/sia
- **Storj**: S3-compatible decentralized object storage; **client-side encryption**; **Reed-Solomon erasure coding** (file → ~80 pieces, 29 to rebuild); **nodes** (storage) + **satellites** (metadata/coordination) + **uplink** (client); drpc (gRPC alt); node reputation. Takeaway: S3 + erasure + satellite coordination = a CHAPS object store. https://github.com/storj
- **MooseFS**: petabyte distributed FS; **master (metadata) + chunkservers (data) + metalogger (metadata backup)**; **multi-copy** (configurable per file) + erasure coding; POSIX + ACL + distributed locks; **atomic snapshots**; **trash bin**; data tiering; FUSE/Dokany. Takeaway: master/chunkserver + multi-copy + snapshots = CHAPS self-healing FS. https://github.com/moosefs/moosefs
- **XtreemFS**: distributed replicated fault-tolerant FS for federated IT; **replication + auto-failover**; erasure coding; POSIX; WAN. Takeaway: WAN replication + failover = CHAPS fault tolerance. https://github.com/xtreemfs/xtreemfs
- **XAM**: SNIA **eXtensible Access Method** (ANSI 2011); API between Consumers (apps) and Providers (storage); **XSet** = data + metadata; fixed-content/ILM; VIM vendor modules; immutability + long-term retention + security. Takeaway: XSet (data+metadata) + standard API = CHAPS archival/retention interop. https://en.wikipedia.org/wiki/XAM

### Round 35 — Stability (verifiable storage / mirrors / coordination / data structures)
- **Sia (live network)**: **10-of-30 Reed-Solomon** erasure; **client-side encryption** (key never leaves app); **indexer tracks objects/contracts but never relays data**; **storage contracts + cryptographic proofs** verify providers; **repair** keeps data available; 122 providers/32 countries; S3 gateway (s3d). Takeaway: the reference verifiable decentralized storage = a CHAPS storage backend. https://sia.tech/#live-network
- **CacheP2P**: **WebTorrent-based browser cache**; every user becomes a **mirror** of the URL they opened and serves others; "more users = more capacity"; survives server crash (error-page script). Takeaway: browser-mirror cache = CHAPS content availability. https://github.com/guerrerocarlos/CacheP2P
- **etcdjs**: low-level **etcd v2/v3 JS client with failover**; host array or discovery token; **auto-refresh host list every 30s**; `compareAndSwap`/`compareAndDelete`/`push` (in-order key); `wait` (watch). Takeaway: etcd client with failover = a CHAPS coordination primitive. https://github.com/mafintosh/etcdjs
- **awesome-blockchains**: **block = H(timestamp+prevhash+data)** linked list; **Merkle tree** (leaf=data, non-leaf=H(children)); **Merkle DAG** (Git); **PoW** (nonce → leading-zero hash); "every git branch is a blockchain". Takeaway: the canonical content-structure primer = CHAPS data structures. https://github.com/openblockchains/awesome-blockchains
- **awesome-decentralized**: curated list (Bitcoin/IPFS/SSB/Tahoe/WebTorrent/ZeroNet/I2P/Freenet/Tor/MaidSafe/Sia/Storj/Namecoin). Takeaway: cross-survey of decentralized apps = CHAPS carrier mining. https://github.com/steve-vincent/awesome-decentralized

### Round 39 — Stability (consensus / DePIN storage / device services / firmware)
- **Paxos**: **proposers / acceptors / learners**; **Phase 1 Prepare(n)→Promise**, **Phase 2 Accept(n,v)→Accepted**; **majority quorum (n/2+1)** → safety via quorum intersection; value chosen when a majority accepts; leader election for liveness; 2 round-trips. Takeaway: the consensus primitive for a *small* coordinating set (CHAPS directory authorities/seed signers). https://en.wikipedia.org/wiki/Paxos_(computer_science
- **go-btfs (BTFS 4.0)**: **DePIN** storage; **Storage Providers = BTTC validators**; **smart-contract metadata on BTTC**; **libp2p (DHT + PubSub)**; **merkle-dag + S3 gateway**; TRON/BTTC keys; symmetric encryption; 30000 BTT gas. Takeaway: blockchain-anchored decentralized storage = CHAPS storage with on-chain metadata. https://github.com/bittorrent/go-btfs
- **ipp-printer**: **IPP 1.1** printer in Node; **Bonjour/Zeroconf (mDNS)** advertise; **port 631**; ops print-job/validate-job/cancel-job/get-job-attributes/get-jobs/get-printer-attributes; job = readable stream (PostScript). Takeaway: mDNS-advertised service = a CHAPS device adapter. https://github.com/watson/ipp-printer
- **CellSol**: **long-range solar-powered mesh**; **ESP32 WiFi pylon + Arduino Nano repeater**; **915 MHz** LoRa; BLE/serial; off-grid. Takeaway: solar LoRa mesh = a CHAPS off-grid carrier. https://github.com/RbtsEvrwhr-Riley/CellSol
- **FirmAE**: **IoT firmware emulation**; **5 arbitration techniques** (boot/network/NVRAM/kernel/etc) raise success **16%→79%**; QEMU; dynamic analysis infers web-service info from FS/kernel logs; found 12 0-days. Takeaway: firmware emulation harness = CHAPS router-target testing. https://github.com/pr0v3rbs/FirmAE

### Synthesis — Component 4 (Stability)
CHAPS stability = **assume every node is untrusted, make data self-healing and verifiable**: **erasure coding** (Reed-Solomon 10-of-30 in Sia/Storj; Tahoe K-of-N) + **replication + failover** (Ceph CRUSH, MooseFS master/chunkserver, XtreemFS, Gluster/LizardFS/BeeGFS) + **self-healing** (repair, backfill, gossip). Coordination uses **Paxos/Raft** for a *small* set (etcd, Ceph monitors, seed-directory signers) and **weighted BFT / Power-Fault-Tolerance** (Filecoin) for open sets; CRDTs (OrbitDB, Gun, Yjs) give conflict-free merges. **Verifiable storage** (Sia contracts, Filecoin PoRep, Tahoe least-authority, XAM XSet data+metadata) proves integrity without trusting storage nodes. **Open gap:** global consensus over the open swarm is infeasible — CHAPS confines consensus to a capped, consent-based seed directory and uses CRDTs/merkle logs elsewhere.

### Refinement Round 13 — Trust & consensus model (all nodes untrusted, no global consensus)
Closes Component 4's gap ("global consensus infeasible") with a **layered trust model** that needs *no* global agreement: verify locally, agree only in small sets, merge conflict-free everywhere else.

**Layer 0 — per-object verification (no consensus):** every block/entry is **content-addressed** (CID) + **signed** (ed25519); a receiver **verifies the hash and sig locally** — no node is trusted for integrity. Corrupt/forged data is **detected and rejected** (Tahoe least-authority model). This is the *primary* safety mechanism; it scales to the whole swarm because it needs no coordination.

**Layer 1 — small-set consensus (the only place BFT lives):** the **seed directory authorities** (5–9 nodes) run **Raft/Paxos** for a consistent *directory* view; **directory signers** may run **weighted BFT / Power-Fault-Tolerance** (Filecoin) for *admission* decisions. **Quorum = ⌈(n+1)/2⌉** (crash-fault) or **⌈(2f+1)/3⌉** (Byzantine, n≥3f+1). This is bounded, consent-based, and **not** the data path.

**Layer 2 — CRDT merge (no consensus, eventual consistency):** mutable state (OrbitDB/Yjs/Gun) uses **CRDTs** (join-semilattice: **LWW-register, OR-set, G-Counter, RGA**) so concurrent edits from different peers **converge** with **no coordinator** and **no lost updates**. **HLC** (hybrid logical clocks) order events causally. **Anti-entropy gossip** (Merkle-tree diff, MooseFS-style) repairs divergence.

**Layer 3 — Sybil & spam resistance (no global identity):** node ID = **H(pubkey)** (costly to forge); **invite tokens signed + expiring**; **consent-based admission**; **proof-of-storage / pledge** (Sia contracts, Filecoin PoRep) makes **resource exhaustion costly**. No global registry ⇒ no single Sybil target.

**Layer 4 — self-healing (no operator):** **erasure coding + replication** (10-of-30 RS, 3× replicas) + **deterministic placement** (Ceph CRUSH) + **repair/backfill** + **gossip** ⇒ data survives node loss **without** central coordination. **Failover** via replica promotion (XtreemFS Paxos-lease, MooseFS metalogger).

**Decision rule:** *verify locally always; run BFT only in the ≤9-node directory; merge via CRDT everywhere else; never require global agreement.* A partition ⇒ each side **continues** (AP for the swarm, CP for the directory) and **reconciles** on heal (CRDT merge / Merkle sync).

**Open gap closed (mostly):** "global consensus infeasible" → **4-layer model (local verify → small-set BFT → CRDT merge → Sybil-cost)** with **no global consensus**; residual = an object whose *only* copies are on a partitioned minority ⇒ unavailable until heal (AP trade-off, by design).

### Refinement Round 14 — Extreme low-bandwidth / off-grid carriers (LoRa / packet / DTN)
"Any network" includes **no broadband at all** — a CHAPS node on a LoRa radio, a packet-radio TNC, an HF link, or a sneakernet must still sync (slowly). This specifies the **delay-tolerant** carriers that extend connectability to the most constrained links.

**LoRa (868/915 MHz, SX126x/SX127x):** **CSS modulation**, **spreading factor SF7–SF12** (SF12 ≈ 300 bps, ~10 km LOS; SF7 ≈ 5.5 kbps), **BW 125/250/500 kHz**, **coding rate 4/5–4/8**; **duty-cycle** limits (1% in EU868). CHAPS uses **MeshCore/Reticulum** framing (Rounds 14/28) over LoRa; **fragmentation + DTN** for multi-packet objects. **Meshtastic** is the off-the-shelf HW.

**Packet radio / AX.25 (1200/9600 bps, VHF/UHF):** **KISS** TNC framing, **AX.25** addressing (callsign SSID), **digipeaters**; **KadNode/go-peer** (Rounds 23/28) resolve `.p2p` names over the **Mainline DHT** on packet nets. **APRS** for position/telemetry.

**HF / NVIS (3–30 MHz):** **ARDOP / VARA / Winlink** (HF email, 300–2400 bps, **NVIS** near-vertical for regional no-infrastructure); **JS8Call** (weak-signal keyboard chat, ~1–4 W). Use: **hundreds of km** with no internet, low rate.

**Acoustic / ultrasonic:** **quietnet** (near-ultrasonic audio chat, no Wi-Fi/BLE); **underwater acoustic modems**; **very low** rate, **no RF**.

**Delay-Tolerant Networking (DTN, RFC 9171 Bundle Protocol):** **store-carry-forward** — a node **stores** bundles when disconnected, a **carrier** (USB, LoRa, a phone) **carries** them, and they are **forwarded** when a link appears. **Bundle** = `{primary, payload, optional}` with **custody transfer** + **expiry**. CHAPS maps a **content-addressed object** to a bundle; **sneakernet** = a USB "carrier". This is the **universal fallback** for total isolation.

**Decision:** if no WAN/LAN/proximity carrier exists (rungs 1–7 failed), switch to **DTN mode**: **store** outgoing objects, **advertise** via any low-rate carrier (LoRa/AX.25/HF/acoustic), **sync opportunistically** when any link/carrier appears. **Rate adaptation**: chunk to carrier MTU (LoRa ~200 B, AX.25 ~256 B), **erasure-code** so partial delivery suffices, **compress** (zstd/LZW).

**Open gap closed (mostly):** "no broadband" now has **LoRa / AX.25 / HF-NVIS / acoustic + DTN store-carry-forward**; residual = a node with **no radio and no carrier** ⇒ purely sneakernet (physical), the defined floor.

### Refinement Round 15 — Browser / WASM tier deep dive (no raw sockets)
A browser (or a WASM build in a sandbox) **cannot** open raw UDP/TCP, do mDNS, or listen on a port — so rungs 1–3 are *unavailable* and CHAPS must use the **browser-legal** subset. This specifies that tier so a browser-only device still joins with zero config.

**Available transports (browser/WASM):**
- **WebTransport** (QUIC, `https://` + cert-hash via `serverCertificateHashes`) — **unreliable/unordered datagrams + reliable streams**, **0-RTT**, **no HoL**; the *best* browser rung (rung 5). Multiaddr `…/quic/webtransport/certhash/<hash>`.
- **WebRTC data channels** (SCTP over DTLS) — **reliable + unreliable** modes, **P2P**; needs a **signaling** channel (Nostr/MQTT/WS relay) — rungs 4/7. The CHAPS browser **data path**.
- **WebSocket `wss://`** (TCP/TLS) — **reliable, ordered**; the **signaling** transport and a **fallback data** path (rung 7); passes proxies.
- **Nostr / MQTT over `wss`** — **relay-discovery** (rung 7) with **no server deploy**; public relays/brokers.
- **HTTP/2 or HTTP/3** — for **fetch** of content-addressed blocks (gateway), not a session.

**Unavailable in browser (must be provided by a gateway/peer):** raw UDP/TCP, **mDNS/SSDP**, **UPnP/NAT-PMP**, **port listening**, **BLE/NAN** (except limited Web Bluetooth). ⇒ a browser node is **never a seed/relay**; it **connects out** to a **gateway** (a native peer or public relay) that *does* have those rungs.

**Signaling for WebRTC (the hard part):** the browser **cannot** listen, so **both** peers **poll/subscribe** a **public relay** (Nostr `wss`, MQTT `wss`, or a `signalhub`-style WS) for **offer/answer/ICE**; **trickle ICE** as candidates arrive; **TURN** (rung 6) for NAT. **No manual SDP exchange** — the relay does it (Trystero/signalhub model).

**Storage & state:** **OPFS** (Origin Private File System) for blocks, **IndexedDB** for the CRDT/log, **service worker** as a **local gateway** (intercept `fetch` for `chaps://`/CID). **No persistence guarantee** (eviction) ⇒ treat as **cache**, re-fetch from peers.

**Decision:** a browser/WASM node **skips rungs 1–3**, runs **rung 5 (WebTransport) + rung 7 (WebRTC via relay) + rung 6 (TURN)**, and **connects out** to a **gateway** for anything else. **Zero-config** holds: the relay list is **compiled-in/public**, the appId is the **room**, and the **invite** (Round 8) bootstraps relay+room.

**Open gap closed (mostly):** "browser can't do raw networking" → a **browser-legal ladder (WebTransport→WebRTC(over relay)→TURN→wss)** + **gateway-connects-out** + **OPFS/IDB cache**; residual = a browser with **no reachable public relay** ⇒ needs a self-hosted wss relay or OOB invite to a gateway (still zero *router* config).

### Refinement Round 16 — Mobile (Android / iOS) tier deep dive (battery / background / perms)
Phones are the most common "new device" but have **aggressive power/background limits** and **permission gates**. This specifies the mobile tier so a phone joins with zero config and doesn't get killed.

**Android:**
- **Transport:** full rungs 1–7 available (raw UDP/TCP, mDNS via NsdManager, **Wi-Fi Aware (NAN)**, **BLE**, **Wi-Fi P2P**, QUIC/WebTransport). **VpnService** can create a **tun** for a full mesh overlay (no root).
- **Perms:** `INTERNET`, `ACCESS_FINE_LOCATION` (BLE/Wi-Fi scan, ≤11), `NEARBY_WIFI_DEVICES` (13+), `FOREGROUND_SERVICE` + `FOREGROUND_SERVICE_CONNECTED_DEVICE` for a persistent node, `POST_NOTIFICATIONS` (13+).
- **Background:** **Doze** + **App Standby** defer sockets; a **foreground service** (persistent notification) keeps the node alive; **WorkManager** for deferred sync; **battery-optimization exemption** optional. mDNS works in FGS.
- **Push/wake:** **UnifiedPush** (self-hostable, no FCM) or **FCM** to wake for incoming.

**iOS:**
- **Transport:** **no raw sockets**; **Network Extension (NEPacketTunnelProvider)** for a tun; **NEHotspotConfiguration** for Wi-Fi; **CoreBluetooth** (BLE, background scan only); **Multipeer Connectivity** (AWDL/peer-to-peer Wi-Fi + BLE, no internet); **QUIC** via `Network.framework`; **WebTransport** in WebKit.
- **Limits:** **local-network** privacy prompt (14+); **background** tightly limited — **BGTaskScheduler** + **silent push (content-available)** to wake; **no always-on socket**.
- **Push:** **APNs** silent push; VoIP push for calls; no FCM.

**Strategy (both):** the phone is **not** a reliable always-on seed; it **connects out**, keeps a **FGS / BGTask** alive, uses **push** to wake for incoming, and **syncs opportunistically**. **Zero-config** = no router touch; **battery-safe** = FGS/BGTask + push, not a raw always-on socket. **QR/invite** (Round 8) is the primary bootstrap (camera).

**Open gap closed (mostly):** "mobile kills background sockets" → **FGS / Network Extension / BGTask + push-wake + opportunistic sync**; residual = iOS **always-on** impossible (OS-enforced) ⇒ a phone is a **sometimes-on** node (a desktop/router is the always-on seed).

### Refinement Round 17 — Router / OpenWrt always-on tier (the persistent seed)
The router is the **always-on, low-power, zero-config** node the phone can't be — the natural CHAPS **seed/relay** in a home. This specifies the OpenWrt tier (copyparty-style single static binary, ~1–5 MB, no deps).

**Build/deploy:** a **static musl** binary (mips/mipsel/arm/arm64/x86) copied to `/usr/bin`, started via **procd** init (`/etc/init.d/chaps`). **No opkg deps**; fits 8 MB flash. Config in `/etc/config/chaps` (UCI). **USB** storage for the data dir when present.

**Networking (netifd/ubus):** hook **netifd** events (iface up/down, address change) via **ubus** to **re-gather candidates** (Round 10) and **migrate** on WAN change. **Interfaces:** LAN (br-lan), WAN, guest, and a **mesh** interface (802.11s / LibreMesh / qMp) for wireless backhaul; **BGP/OLSR/OSPF** optional for multi-router mesh.

**Firewall (nftables/iptables):** open **inbound** for the chosen port(s) (QUIC UDP, TURN 3478, WS 443) **only on trusted interfaces**; **UPnP/NAT-PMP/PCP** auto-map (rung 3); **rate-limit** + **conntrack** for DoS. **DNS**: **dnsmasq** + **DoH/DoT** proxy (rung 7); **mDNS** via **Avahi** (rung 1).

**Always-on services:** **rnsd-style daemon** 24/7; **relay** on 3282 (circuit-relay v1); **seed-directory** authority (if elected, Round 9); **NTP** for cert validity. **Power** ~2–5 W; UPS optional.

**Zero-config:** the router **auto-discovers** WAN (DHCP/PPPoE), **auto-maps** ports (UPnP/NAT-PMP/PCP), **auto-announces** (mDNS/SSDP/WS-Discovery), **auto-joins** the mesh — **no user touch**. It's the **always-on anchor** giving phones/browsers a **gateway** (Rounds 15/16) and the swarm a **persistent seed**.

**Open gap closed (mostly):** "needs an always-on seed" → a **static OpenWrt binary + netifd/ubus + nftables + dnsmasq/Avahi + procd**, truly zero-config at ~2–5 W; residual = a home with **no always-on device** ⇒ a desktop/Pi or public relay fills the role.

### Refinement Round 18 — Zero-config first-run UX (one-tap join)
All the ladder machinery is invisible if the **first-run experience** is one tap. This specifies what a brand-new user sees, so "zero config" is *felt*, not just architected.

**First-run flow (no settings screen):**
1. **Launch** → the app **immediately** starts the ladder (Rounds 1–7) in the background; **no** "configure network" step.
2. **Auto-detect** environment (Rounds 3/10): UDP-blocked? DNS-blocked? captive portal? IPv6-only? — silently, via probes; **no** user prompt.
3. **Identity** auto-generated (ed25519, persisted); **userId** shown (no signup).
4. **Join** two ways, both one tap: **(a)** scan a **QR** (Round 8) → instant; **(b)** appear in the **local/discovery** list (mDNS/NAN) → tap a name. **No** typing addresses.
5. **Progress** is a single spinner with **escalating status text** ("finding peers… trying relay… almost…"), not a settings panel; on success → connected.
6. **Failure** (all rungs) → **show QR** ("share this code") + "will connect when a network is available" (DTN, Round 14) — **never** "configure your router".

**Zero-config guarantees (what the user never does):** touch the router, open a port, install a runtime, pick a transport, type an IP, configure DNS, or create an account. The **compiled-in relay/seed list** + **appId=room** + **invite** do it all.

**Accessibility & trust:** the QR has a **human-readable fallback** (4-word + suffix, Round 8); **SAS word confirmation** on connect (anti-MITM); **clear "who you're talking to"** (key fingerprint); **no dark patterns** (no telemetry, no upsell). **Offline**: the app still **shows the QR** and queues (DTN) — useful with no internet.

**Decision:** the UX **binds** the ladder: launch ⇒ auto-join ⇒ (QR | discovery | relay) ⇒ connected, with the **relay/OOB tail** guaranteeing *some* path and the **DTN queue** guaranteeing eventual sync. Adding a transport/carrier = **no UX change**.

**Open gap closed (mostly):** "zero-config is only theoretical" → a **one-tap first-run** (auto-detect, auto-identity, QR-or-discovery, escalating status, QR-on-failure, DTN queue) with **no settings/router/account**; residual = a user who refuses to scan a QR *and* has no local peer ⇒ relay-only (still zero config).

### Refinement Round 19 — Connectability threat model & security invariants
Maximal connectability must not mean maximal attack surface. This pins the **threat model** and the **invariants** every rung must uphold so "connect from anywhere" stays *safe*.

**Assets & adversaries:** assets = **confidentiality, integrity, availability, metadata privacy**. Adversaries: **passive network** (ISP/observer), **active MITM** (rogue AP/relay), **malicious relay** (sees ciphertext), **Sybil** (fake nodes), **deanonymizer** (traffic analysis), **replay/downgrade**.

**Invariants (every rung):**
1. **End-to-end encryption always** — **Noise** (or TLS 1.3) inside; the **relay/TURN sees only ciphertext** (IP+size+timing), never content. **No plaintext** on any carrier (incl. BLE/LoRa/DTN).
2. **Mutual auth + key pinning** — PAKE (Round 8) over the first link; **pin** the peer's ed25519 key (TOFU); **reject** on mismatch (MITM fails even if the QR/relay is compromised).
3. **Transcript binding** — the handshake **binds** transport + candidate + appId + invite sig, so a **downgrade** (force wss vs QUIC) or **replay** (old offer) is detected (sequence/nonce + expiry).
4. **Metadata minimization** — **no source addr** in packets (initiator anonymity, à la Reticulum); **padding** to fixed sizes + **cover traffic** (cryptor 0-pattern) on hostile paths; **separate** **signaling** (relay) from **data** (direct/DTLS) so the relay learns **nothing** about who talks to whom.
5. **Sybil cost** — node ID = **H(pubkey)**; **invite signed+expiring**; **consent** for the directory; **proof-of-storage/pledge** for resource-heavy roles ⇒ fake nodes are **costly** and **detectable**.
6. **Replay/expiry** — every message has **nonce + timestamp + expiry**; receivers **drop** stale/duplicates (MooseFS/SSB `previous`-hash pattern).
7. **Forward secrecy** — **ephemeral ECDH (X25519)** per session/link; **rekey** long-lived links; long-term key compromise doesn't decrypt past traffic.

**Per-rung notes:** relay (rung 6) is **untrusted** (ciphertext only); TURN **without decode**; WebTransport **cert-hash** pins the server; BLE/LoRa **link-encrypted** (AES-CCM/Noise); DTN **bundle** encrypted end-to-end (carrier untrusted). **ALG/DPI** can't read (ciphertext) ⇒ no mangling.

**Decision:** a rung is **allowed** only if it upholds 1–7; a transport that can't (e.g. plaintext proxy) is **rejected** or wrapped in Noise. **Fail closed**: on auth/pin mismatch, **drop** (don't fall back to a weaker rung) — downgrade resistance > connectivity.

**Open gap closed (mostly):** "connectability weakens security" → **7 invariants** (E2E, mutual-auth+pin, transcript-bind, metadata-min, Sybil-cost, replay-expiry, FS) enforced **per rung** with **fail-closed**; residual = a **global passive** observer correlating **timing/size** across hops (mitigated by padding/cover-traffic, not eliminated).

### Refinement Round 20 — Public relay discovery, funding & availability (the "vast" in vast availability)
The ladder's relay tail (rungs 6–7) is only as good as the **relay pool's availability**. This specifies how relays are **discovered, funded, balanced, and kept honest** so there is *always* one reachable — the core of "vast availability".

**Discovery (no central directory):**
- **Compiled-in seed relays** (a few dozen well-known public TURN/wss/Nostr relays in the binary) — always available offline.
- **Nostr relay list** (NIP-65 `kind:10002` "Relay List Metadata") + **NIP-51 lists**; **discovery via existing relays** (gossip).
- **DNSAddr / DNS-SD** (`_chaps-relay._tcp`) + **DoH/DoT** for the relay's current addr.
- **DHT** (Mainline / libp2p) `find_node` for relay peer IDs; **mDNS** for LAN relays.
- Community directories (rns.recipes / rmap.world-style, community-run, not authoritative).

**Funding & incentives (so relays exist):** relays are **not free**; CHAPS supports (a) **community/donated**, (b) **token/credit** (Filecoin/DePIN, Sia contracts, HNS), (c) **self-hosted** (router tier, Round 17), (d) **tiered QoS** (free best-effort + paid priority). **Incentive compatibility**: a relay that drops/steals is **reputationally/economically** penalized (bond+slash, or loss of users). **Permissionless** — no identity-bearing central platform.

**Balancing & availability:** **GeoDNS/anycast** to nearest; **deficit weight `1/(served+1)`** across relays (Round 9); **health-check 30 s + evict on 3 fails** (Round 6); **≥2 independent** (failure domains); **TCP/443 fallback** when UDP blocked. **Abuse control**: rate-limit, PoW challenge, consent, Sybil-cost.

**Decision:** a node keeps a **pool** (compiled + discovered + self-hosted) and **races** it; if all public relays are down ⇒ **self-hosted / OOB invite / DTN** (Rounds 8/14/17) — graceful degradation, never zero. **Adding a relay** = advertise a signed record; no core change.

**Open gap closed (mostly):** "relay availability is the bottleneck" → **multi-source discovery + funded/permissionless relays + deficit-balancing + ≥2 + TCP/443 + self-host/OOB/DTN tail**; residual = a **total** public-relay outage with no self-host and no OOB ⇒ DTN/sneakernet (the floor).

### Refinement Round 21 — Data-plane / object-transfer layer (how bytes actually move)
Once connected, CHAPS must move **objects** efficiently over **any** link (QUIC, WebRTC, BLE, LoRa, DTN). This specifies the transfer layer so a file syncs fast on broadband and still completes on a 300-bps radio.

**Object = content-addressed chunks:** split into **fixed/CDC chunks** (buzhash/rabin, Round 19), each **CID-addressed**; a **Merkle root** (flat-tree, Hypercore) commits the whole; **verify-on-receipt** (hash check) ⇒ **corrupt chunks detected + re-requested** (Tahoe model). **Resumable**: the receiver tracks **which chunks** it has (bitfield) and re-requests only missing ⇒ **resume after disconnect** (croc/dat UX).

**Transport-agnostic streams:** a chunk is a **duplex stream** (WebRTC data channel / QUIC stream / WS / BLE GATT / DTN bundle); **chunking + metadata headers + backpressure** handled once (Trystero/torrent-stream model). **Parallelism**: **N** concurrent chunk requests (rarest-first + sequential for streaming) to saturate the link.

**Congestion & fairness:** **LEDBAT (BEP-29)** for uTP-style **background** transfers (yield to foreground); **BBR** for QUIC (model-based, high-BDP); **AQM** (PIE/CoDel) at the router; **ECN** where available. **Fair-share** across peers (tit-for-tat) so a leecher doesn't starve seeders.

**Rate adaptation to the carrier:** **chunk size = f(link MTU/rate)** (LoRa ~200 B, AX.25 ~256 B, QUIC ~1 MB); **erasure coding** (RS) so **partial** delivery suffices on lossy radios; **compress** (zstd) before send; **store-and-forward** (DTN) when no live path.

**Integrity & provenance:** every chunk **signed** by the producer (ed25519); the **Merkle root** + sig = **verifiable** object; **provenance** (who/when) preserved as signed metadata (Arvados Keep/Crunch). **Dedup**: identical chunks (same CID) stored once.

**Decision:** the transfer layer **adapts** chunk size + parallelism + congestion to the **detected** link (Rounds 3/10); **no user config**. **Adding a carrier** = implement a duplex chunk stream; the object layer is unchanged.

**Open gap closed (mostly):** "bytes don't move well on constrained links" → **content-addressed chunks + Merkle + bitfield-resume + parallel rarest-first + LEDBAT/BBR + chunk-size=f(link) + EC + compress + DTN**; residual = a link **below** the object's chunk size with no EC ⇒ wait for a better carrier (or sneakernet).

### Refinement Round 27 — Storage / persistence layer (blockstore / index / GC / snapshot)
Blocks must be **stored, indexed, and reclaimed** efficiently on any device (router flash, phone, desktop). This specifies the persistence layer so state survives restarts and doesn't grow unbounded.

**Blockstore:** content-addressed **blocks** (CID → bytes) in a **key-value store** (LevelDB/RocksDB, or a flat file + index); **immutable** (same CID = same bytes) ⇒ **dedup** by construction; **verify-on-read** (hash check) ⇒ **corrupt blocks detected** (Tahoe). **Metadata** (MFS/DAG links) stored separately from **content**.

**Index:** **Merkle/flat-tree** (Hypercore) + **bitfield** (which blocks present) + **key→offset** map; **snapshots** (MooseFS-style atomic) for **consistent** reads while writing; **TTL/GC** (delete unreferenced blocks after grace, MooseFS trash).

**Tiering & limits:** **storage classes** (hot/cold, RAM/disk) + **per-user quota** (disk/bandwidth caps, Hashbase-style); **LRU** cache for hot blocks; **prefetch** for streaming.

**Durability & repair:** **replication** (multi-copy) + **erasure coding** (RS) + **repair/backfill** (Ceph, MooseFS) + **scrub** (periodic verify) ⇒ **self-healing**; **WAL** (write-ahead log) for **crash consistency**; **fsync** on commit.

**Decision:** a block is **written** (CID) → **indexed** (Merkle+bitfield) → **replicated/EC'd** → **cached**; **read** verifies + serves; **GC** reclaims unreferenced after grace. **Snapshots** give **atomic** reads. **Adding a storage backend** = implement the KV interface.

**Open gap closed (mostly):** "state grows/corrupts/lost" → **content-addressed blockstore + Merkle/bitfield index + snapshots + TTL/GC + replication/EC + WAL + scrub**; residual = a device with **no persistent storage** (RAM-only) ⇒ cache-only, re-fetch from peers (by design).

### Refinement Round 30 — NAT-traversal escalation decision tree (when to give up on direct)
The ladder's value is in **when** it escalates. This pins the decision tree so CHAPS never wastes the budget on a doomed direct attempt and never gives up too early.

**Per-rung success test (what counts as "connected"):** a **bidirectional** encrypted stream (Noise/TLS) that **survives** a **ping** (round-trip) **and** a **consent** check. **Failure** = timeout, RST, or **auth/pin mismatch** (fail-closed).

**Escalation tree (with the observed signal → next rung):**
- **No LAN peer (mDNS/SSDP timeout 1.5 s)** → **IPv6 link-local (1.5 s)** → **port-map (NAT-PMP/PCP/UPnP, 2 s)**.
- **Port-map fails / no mapping / CGNAT (100.64/10)** → **STUN srflx (3 s)**.
- **srflx port differs per STUN server (symmetric)** → **skip hole-punch** → **TURN (rung 6)**.
- **UDP blocked (STUN/QUIC timeout, TCP works)** → **TURN/TCP 443** → **wss** → **Nostr**.
- **DPI RST on SNI / QUIC blocked** → **obfs4 / Snowflake / Shadowsocks** (Round 7).
- **DNS blocked/poisoned** → **raw-IP multiaddrs + DoH/DoT + DHT**.
- **Captive portal (302 on probe)** → **prompt sign-in**, **pause**, **retry on 204**.
- **All rungs fail** → **DTN queue (Round 14)** + **QR (Round 8)**.

**Caching & state:** **cache** the **NAT type** (cone/symmetric/CGNAT) + **working rung** per **network fingerprint** (SSID + gateway + IP prefix); **skip** doomed rungs next time (fast reconnect). **Negative cache** with **TTL** (network changes ⇒ re-probe).

**Race conditions:** **happy-eyeballs** (RFC 8305) — start rungs **staggered** (e.g. 250 ms), **cancel** losers; **no** thundering herd (jitter). **Tie-break** by **priority** (Round 10).

**Budget:** **total ~15 s** to first connect; **per-rung** as above; **background** promotion (DCUtR) continues **after** connect. **Never** block the UI.

**Decision:** **run** rungs concurrently/staggered; **escalate** on the **signal** (not just timeout); **cache** the outcome; **fail** to DTN/QR only after **all** exhausted. **Adding a rung** = a **signal→next** edge.

**Open gap closed (mostly):** "when to escalate is ad-hoc" → an **explicit signal→next-rung tree** (CGNAT/symmetric/UDP-blocked/DPI/DNS/captive) + **NAT-type cache** + **happy-eyeballs** + **15 s budget** + **DTN/QR floor**; residual = a **new** failure mode not in the tree ⇒ falls through to DTN/QR (safe default).

### Refinement Round 31 — Trust bootstrap (TOFU / key transparency / CT / PAKE)
First contact must be **secure without a central authority**. This specifies how CHAPS bootstraps trust so a MITM can't insert a key on first use.

**TOFU + pinning:** **trust-on-first-use** (pin the peer's ed25519 key on first connect, Round 8); **reject** on change (MITM fails); **out-of-band** verification (QR/voice, Round 8) for high-value peers.

**Key transparency (no central CA):** **Merkle-tree** of **all** published keys (CONIKS/Trillian-style); **gossip** + **consistency proofs** (append-only, no split view); **anyone** can audit; **no** single authority. **Certificate Transparency (RFC 6962)** for TLS certs (Merkle log + SCTs).

**PAKE (first-contact secret):** **SPAKE2 / CPace** (password-authenticated key exchange) — a **shared code** (invite) → **mutual** key, **no** password on the wire; **MITM-resistant** (attacker needs the code). **SAS** (short auth string) word confirmation (ZRTP-style) for the human check.

**Multiple independent notaries:** **M-of-N** independent **notaries** (different operators/jurisdictions) **countersign** the identity→key mapping; **no** single point of trust (à la Certificate Transparency + multiple bft notaries).

**Decision:** first connect ⇒ **TOFU pin** + **PAKE** (invite) + **SAS**; **verify** the key via **transparency log** (Merkle proof) + **M-of-N notaries**; **mismatch** ⇒ **fail-closed** (reject). **Adding a trust source** = register a **notary/log**.

**Open gap closed (mostly):** "first contact is insecure" → **TOFU+pin + PAKE(SPAKE2/CPace) + SAS + key-transparency Merkle log + M-of-N notaries**; residual = **all** notaries collude AND the transparency log is compromised AND the invite leaks ⇒ MITM (bounded, by design — no absolute).

### Refinement Round 33 — Consensus / BFT layer deep dive (small-set agreement)
For the **small coordinating set** (directory authorities, seed signers, admission), CHAPS needs **Byzantine agreement**. This specifies the consensus layer so a minority can't corrupt the set.

**PBFT (Castro-Liskov):** **n ≥ 3f+1**; **3 phases** (pre-prepare → prepare → commit); **primary** proposes, **replicas** vote; **commit** at **2f+1**; **view-change** on primary failure; **quorum intersection** (two quorums share ≥ f+1 honest).

**Raft (crash-fault):** **leader** via **RequestVote** (term, log-completeness); **replicated log** (AppendEntries); **majority** (n/2+1) commit; **CP**; no Byzantine. **etcd/Consul** pattern.

**Tendermint / HotStuff:** **round-robin leader**, **2f+1** votes; Tendermint **propose→prevote→precommit**; HotStuff **linear** view-change, **pipelined**; **quorum certificate** = **2f+1** sigs.

**Quorum & thresholds:** **intersection** (⇒ consistency); **availability**; **BLS threshold** aggregates **2f+1** into one; **weighted** (stake/reputation) ⇒ **Power-Fault-Tolerance** (Filecoin).

**Decision:** the **≤9-node** set runs **PBFT/HotStuff** (Byzantine) or **Raft** (crash); the **open swarm** uses **CRDTs** (Round 29) — **never** global BFT.

**Open gap closed (mostly):** "small-set agreement" → **PBFT(3f+1,3-phase)/Raft(majority)/Tendermint-HotStuff(2f+1 QC) + quorum intersection + BLS threshold + weighted PFT**; residual = **> f Byzantine** in the small set ⇒ safety loss (cap the set, weight by stake).

### Refinement Round 34 — DoS / Sybil / eclipse mitigation (resource exhaustion)
Open networks are **attacked** (spam, Sybil, eclipse, resource exhaustion). This specifies the defenses so a few nodes can't degrade the swarm.

**Rate-limiting & quotas:** **per-peer** token-bucket (bytes/s, conns, msgs); **per-key** quota (storage/bandwidth, Hashbase-style); **global** caps (max peers, max conns); **backpressure** (drop/queue); **priority** (foreground > background, LEDBAT).

**Sybil resistance:** **H(pubkey)** IDs (costly to forge many); **invite signed+expiring**; **consent** directory (capped); **proof-of-work / proof-of-storage / stake** for resource-heavy roles; **reputation** (first-arrival wins, colliders flagged, ZeroTier-LF model).

**Eclipse & partition:** **bucket diversity** (k-buckets from **disjoint** subnets / ASNs); **anchor** connections (a few **fixed** trusted peers); **random** walk; **quarantine** (don't route via unverified); **detect** (many addrs from one /24 ⇒ suspect).

**Spam & amplification:** **rate-limit** new msgs; **proof-of-work** for posting (optional); **signature** verify (drop invalid **silently**, cryptor "silence"); **no amplification** (request ≤ response); **fragment** limits.

**Decision:** **every** inbound is **rate-limited + verified**; **resource-heavy** actions need **cost** (PoW/stake/consent); **eclipse** resisted by **diverse buckets + anchors**. **Fail closed** (drop unverified) — availability via **replication**, not trust.

**Open gap closed (mostly):** "open swarm is DoS/Sybil-prone" → **token-bucket + quotas + H(pubkey)+invite+consent+PoW/stake+reputation + bucket-diversity/anchors + silent-drop**; residual = a **well-resourced** adversary (many ASNs, real stake) ⇒ degrade, not stop (replication + reputation).

### Refinement Round 36 — Developer API / SDK surface (minimal app contract)
All the machinery is exposed through a **tiny API** so an app is ~10 lines (Trystero/torrent-stream model). This pins the surface so any app (browser/Node/MCU) builds the same way.

**Core surface (async):**
- `const room = join({ appId, room, invite?, use? })` — join a room; **auto-discovers** peers (ladder, Rounds 1–7); returns `room`.
- `room.state(key, init)` / `room.userState(key, init)` — **shared** / **per-user** CRDT state (Round 29); `.set(fn)` / `.get()` / `.onChange()`.
- `room.action(name)` — **event/RPC** channel; `.send()` / `.onMessage()` / `.request()` (Round 21 chunking).
- `room.stream(meta?)` — **media** (audio/video); `room.file(meta?)` — **chunked file** transfer.
- `room.on('peer:join'|'peer:leave'|'error')` — presence; `room.id` — the **invite** (Round 8).

**Design rules:** **no DOM** (core is platform-agnostic, Chitchatter-style); **capabilities injected** (storage/clock/net via adapters); **one** API for **all** transports (the ladder is internal); **offline-first** (local write, sync later). **Adding a feature** = a **plugin** (`use:[...]`), not a core change.

**Decision:** an app **only** calls the surface; **transport/discovery/NAT** are **internal** (the ladder). **Zero-config** = `join({appId, room})` and it **just works** (or shows a QR). **Adding a transport** = register a **candidate module**; the API is unchanged.

**Open gap closed (mostly):** "apps must reimplement P2P" → a **10-line API** (join/state/action/stream/file + presence) over the **internal ladder**, platform-agnostic, offline-first, plugin-extensible; residual = a **new** capability (e.g. mesh routing) needs a **plugin** (by design, not core).

### Refinement Round 37 — Testing / simulation / observability (proving it works)
A P2P stack is only trustworthy if **tested at scale** and **observable**. This specifies the test/sim/metrics layer so CHAPS is validated before/while deployed.

**Unit & property tests:** per-module **unit** tests (Vitest/Go test); **property** tests (random inputs, CRDT **convergence** — `fast-check`); **deterministic** (seeded RNG); **CI** matrix (OS/arch, browser/Node/MCU).

**Simulation (scale + churn):** **OverSim/PeerSim** (OMNeT++/Java) for **structured/unstructured** overlays (Chord/Kademlia/Pastry/GIA) under **churn**; **qaul/topology-sim**, **PeerNet** (randomized gossip); **local N-node** harness (3–10 real nodes, `dumbpipe`/Docker); **fault injection** (kill/partition/latency).

**Chaos & load:** **chaos** (random node kill, message drop, reorder, **Byzantine** node); **load** (N peers, M msgs/s); **soak** (24 h+); **network** emulation (`tc netem` latency/loss, `toxiproxy`).

**Observability (no telemetry):** **Prometheus** metrics (per-rung attempts/failures, RTT, **bucket fill**, **quorum** latency); **OpenTelemetry** traces (local); **debug** (`DEBUG=*`, `rnprobe`/`rnstatus`-style); **Grafana** dashboards; **no** phoning-home (privacy).

**Decision:** **every** PR runs **unit + property + 3-node**; **release** runs **sim (100k churn) + chaos + soak**; **prod** exposes **local metrics** (opt-in). **Adding a feature** = tests + a **sim** scenario.

**Open gap closed (mostly):** "P2P is untested at scale" → **unit/property + OverSim/PeerSim churn sim + local N-node + chaos/load + Prometheus/OTel (no telemetry)**; residual = **real-world** network conditions can't be fully simulated ⇒ staged rollout + metrics.

### Refinement Round 38 — Deployment / packaging / distribution (shipping everywhere)
"Zero-config" includes **zero install friction**. This specifies how CHAPS ships so a user runs it on any OS with **one** artifact and no deps.

**Channels (one per ecosystem):**
- **npm** (`npx chaps`, `npm i -g`) — Node/Bun/Deno; **browser** via `<script>`/esm.sh.
- **pipx / pip** (`pipx install chaps`) — Python (Reticulum-style).
- **brew** (`brew install chaps`) — macOS/Linux.
- **apt/dnf/pacman** — distro packages (`.deb`/`.rpm`/`.pkg.tar.zst`).
- **F-Droid / Play / App Store** — Android/iOS.
- **GitHub Releases** — **static binaries** (musl, all arches) + `.zip`/`.tar.gz`.
- **Docker** (`docker run chaps`) — container.
- **OpenWrt** — `.ipk` (opkg) for routers.

**Techniques:** **static linking** (no libc/deps); **cross-compile matrix** (Go/Rust `cross`/`zig cc`); **code-signing + notarization** (Apple/Windows); **reproducible builds** (bit-for-bit, `SOURCE_DATE_EPOCH`); **SBOM** + **SLSA** provenance; **sigstore** signatures; **auto-update** (signed manifest, `tuf`/`updater`).

**Zero-install fallback:** **WASM** (browser, no install); **single-script** (Python/Node, `curl | sh`); **USB** (portable, no install).

**Decision:** a user **picks** their ecosystem's channel; **all** ship the **same** static artifact; **no** runtime deps. **Adding a platform** = add a **CI target**; **no** core change.

**Open gap closed (mostly):** "install friction" → **npm/pipx/brew/apt/F-Droid/releases/Docker/OpenWrt + static + signed + reproducible + SBOM/SLSA + WASM/single-script/USB**; residual = a platform with **no** package manager ⇒ WASM or single-script (still zero *manual* config).

### Refinement Round 39 — Cross-carrier simultaneous presence (one identity, many carriers)
A CHAPS node should be reachable via **many carriers at once** under **one identity** — so any peer finds it however they connect. This specifies the multi-carrier binding.

**One identity, many addresses:** the node has **one** ed25519 identity; it **publishes** a **multiaddr set** (QUIC/WT/TURN/obfs4/Onion/I2P/LoRa) **signed** in the directory/log (Round 9). A peer picks **any** address; **all** resolve to the **same** key (verified).

**Simultaneous carriers (bind once, serve all):**
- **WAN**: QUIC (UDP) + WebTransport + WebSocket + TURN (rungs 4–6) — **parallel** listeners.
- **Anon**: Tor onion + I2P + Freenet — **same** identity, **separate** address.
- **Mesh**: LoRa/AX.25/BLE — **store-and-forward** (DTN), same key.
- **LAN**: mDNS/NAN — same key.

**Binding & routing:** a **switch** (libp2p-style) **multiplexes** protocols on each connection; the **same** `peerId` is used **across** carriers; **connection migration** (Round 23) moves a session **between** carriers **without** dropping (e.g. Wi-Fi → LoRa).

**Decision:** a peer **races** the multiaddr set (Round 30); **first** working carrier wins; **others** stay as **fallback**; **all** authenticated to the **same** key. **Adding a carrier** = add an **address** + a **listener**; identity unchanged.

**Open gap closed (mostly):** "one identity per carrier" → **one ed25519 identity + signed multiaddr set + simultaneous listeners + switch/mux + cross-carrier migration**; residual = a carrier that **blocks** the others (e.g. no WAN + no mesh radio) ⇒ only the **available** subset (still one identity).

### Refinement Round 40 — Quantum-resistance & crypto-agility (future-proofing)
"Harvest now, decrypt later" threatens today's ECC. This specifies the **PQ migration** and **crypto-agility** so CHAPS survives the quantum transition without a flag-day.

**PQ primitives (NIST):** **KEM** = **Kyber-1024** (ML-KEM); **sig** = **Dilithium-3** (ML-DSA) or **SPHINCS+** (hash-based, conservative); **hash** = SHA-3/SHAKE. **Hybrid** (X25519+Kyber, ed25519+Dilithium) so a **break of one** doesn't break the whole.

**Crypto-agility:** **algorithm registry** (multicodec-style **IDs**); **versioned** keys/certs; **negotiation** (offer both, pick strongest); **rotation** (signed, Round 28); **no hard-coded** primitives (inject via **crypto module**). **Adding** a PQ scheme = register an **ID + module**; **no** core change.

**Migration path:** **hybrid** now (both), **PQ-only** later (when trusted); **long-term** data **re-encrypted** on read (lazy); **signatures** re-issued; **backward-compatible** (old peers verify with the **classical** sig, new with **PQ**).

**Decision:** **default hybrid** (classical+PQ); **negotiate** the strongest; **rotate** on schedule; **crypto-agile** (no lock-in). **Adding** a scheme = a **module**. **Zero-config** = the **strongest** is chosen automatically.

**Open gap closed (mostly):** "ECC breaks under quantum" → **hybrid Kyber+Dilithium/SPHINCS + multicodec IDs + negotiation + rotation + lazy re-encrypt + crypto-agility**; residual = a **break of the PQ** scheme too (⇒ migrate again — agility makes it a **module** swap, not a rewrite).

### Refinement Round 41 — Interoperability matrix (CHAPS ↔ existing P2P ecosystems)
A CHAPS node should **speak** the major P2P ecosystems via **adapters** (Round 12), so it can find/serve peers on **any** of them. This pins the **mapping table** (canonical ↔ each).

| Ecosystem | Discovery | Data | Identity | CHAPS mapping |
|---|---|---|---|---|
| **BitTorrent** | DHT (BEP-5) + tracker | pieces (SHA-1) | peerId | infoHash → **CID**; peer → **multiaddr**; tracker → **rendezvous** |
| **IPFS** | DHT + PubSub | CID (UnixFS) | PeerId (Ed25519) | **native** (CID=canonical); Bitswap → **chunk fetch** |
| **Nostr** | relays (outbox) | signed notes | npub (Ed25519) | note → **log entry**; relay → **rendezvous**; npub → **pubkey** |
| **SSB** | gossip + mDNS | append-only feeds | Ed25519 feed | feed → **Hypercore log**; msg → **entry** |
| **I2P / Tor** | netDb / onion | garlic / onion | dest / onion addr | **anonymity carrier** (rung 6/7); dest → **address** |
| **Freenet** | darknet/small-world | CHK/SSK/KSK | Ghost Key | key → **CID**; Ghost Key → **identity** |
| **Matrix** | homeserver sync | room events | MXID | room → **CRDT**; event → **op** |
| **ActivityPub** | WebFinger | ActivityStreams | actor URL | actor → **identity**; inbox → **inbox** |

**Rules:** **one** canonical form (CID/log/CRDT, Round 12); each adapter **translates** both ways; **identity** is the **same** ed25519 key (mapped, Round 39); **discovery** on any ecosystem **yields** a CHAPS **multiaddr**. **Adding** an ecosystem = a **row + adapter**.

**Decision:** a peer on **any** ecosystem is **reachable**; the adapter **normalizes** to canonical; **no** data leaves the **signed log**. **Zero-config** = the **adapter** is **auto-enabled** (or **opt-in**).

**Open gap closed (mostly):** "CHAPS is isolated from P2P" → an **8-row mapping** (BitTorrent/IPFS/Nostr/SSB/I2P-Tor/Freenet/Matrix/AP) + **adapters** + **one identity**; residual = an ecosystem with **incompatible** identity (⇒ **custodial bridge**, Round 12).

### Refinement Round 42 — Open questions & research agenda (what's still unknown)
A living spec must name its **unknowns** so they get resolved, not hidden. This lists the **open research questions** and the **experiments** that would close them.

**Open questions (by component):**
- **Discovery**: (Q1) **DHT vs relay** cost under **10k+ churn** — which tier wins on **lookup latency × bandwidth**? (Q2) **Sybil** in an **open** DHT — is **H(pubkey)+consent** enough, or is **stake** required? (Q3) **NAT-type** detection **accuracy** across **CGNAT** (no PCP) — how often does **rung 3** mislead?
- **Connectability**: (Q4) **DCUtR** success rate vs **TURN** cost on **symmetric** NAT — the **break-even** point? (Q5) **DPI** arms race — how long until **obfs4/Snowflake** are **fingerprinted**? (Q6) **LoRa** duty-cycle vs **mesh diameter** — the **scale** limit?
- **Interoperability**: (Q7) **CRDT** merge **complexity** for **rich** (non-JSON) data — the **schema** cost? (Q8) **Identity** mapping **trust** for **non-pubkey** ecosystems — **custodial** risk bound?
- **Stability**: (Q9) **BFT** in a **≤9-node** set under **network partition** — **view-change** latency? (Q10) **Erasure** vs **replication** **cost** at **petabyte** scale?

**Experiments to close them:** **OverSim/PeerSim** churn sweeps (Q1–Q3); **TURN/DCUtR** measurement (Q4–Q5); **CRDT** fuzzing (Q7); **BFT** partition tests (Q9); **erasure** benchmarks (Q10).

**Decision:** each **Q** gets an **experiment**; results **update** the spec (append-only). **Unknowns** are **explicit**, not hand-waved.

**Open gap closed (mostly):** "the spec hides its unknowns" → **10 named questions + the experiments** that close them; residual = **new** unknowns appear as the network grows (⇒ the loop continues).

### Refinement Round 43 — Reference architecture (how the layers fit)
The 4 components + cross-cutting refinements form **one layered stack**. This pins the **data flow** so the pieces compose.

```
┌─────────────────────────────────────────────────────────────┐
│ App (any OS: browser/Node/MCU)                               │
│   uses the tiny API: join/state/action/stream/file  (R36)    │
├─────────────────────────────────────────────────────────────┤
│ CHAPS core (platform-agnostic, adapters injected)            │
│  ┌───────────────┐  ┌───────────────┐  ┌────────────────┐  │
│  │ Discovery     │  │ Connectability│  │ Interop        │  │
│  │ tiers −1..3   │→ │ ICE ladder    │→ │ adapters       │  │
│  │ (DHT/mDNS/    │  │ (rungs 1–8)   │  │ (BT/IPFS/Nostr/│  │
│  │  Nostr/QR)    │  │ + NAT/relay   │  │  SSB/AP/…)     │  │
│  └───────────────┘  └───────────────┘  └────────────────┘  │
│  ┌───────────────────────────────────────────────────────┐  │
│  │ Stability: blockstore + CRDT + BFT(≤9) + erasure      │  │
│  └───────────────────────────────────────────────────────┘  │
├─────────────────────────────────────────────────────────────┤
│ Carriers: QUIC/WT/WebRTC/WS/TCP/uTP/BLE/LoRa/… (pluggable) │
│ Crypto: Noise/TLS + ed25519/X25519 + PQ-hybrid  (R19/28/40)│
└─────────────────────────────────────────────────────────────┘
```

**Data flow (one message):** app → core → **sign** (ed25519) → **chunk/CDC** (R21) → **address** (CID, R19) → **store** (R27) → **discover** (R4/22) → **connect** (R1/10/30) → **transfer** (R21) → **verify+merge** (CRDT, R29) → app.

**Cross-cutting (all layers):** zero-config (R1/18), portable (R2/17/38), secure (R19/31/40), tested (R37), observable (R37), PQ (R40).

**Decision:** each layer **only** calls the one below; **no** layer reaches across. **Adding** a feature = the **right layer** + a **module**. **Zero-config** = the **whole stack** runs from `join()`.

**Open gap closed (mostly):** "the pieces don't compose" → a **layered reference architecture** + **one-message data flow** + **layer rules**; residual = **new** layers (e.g. mesh routing) slot in as **modules** (by design).

### Refinement Round 44 — Phased rollout / cold-start (bootstrapping a network from zero)
A P2P network has a **cold-start** problem (no peers ⇒ no discovery). This specifies the **phases** so CHAPS is useful from **day 0** and grows.

**Phases (each independently useful):**
- **P0 — Local/offline**: mDNS/NAN/BLE + **QR** (Rounds 1/8/11). **Two devices** connect with **no internet**. Useful immediately (file/chat).
- **P1 — Invite mesh**: **signed invites** (R8) + **F2F** (consent). Grows **person-to-person**; no infrastructure.
- **P2 — Relay-assisted**: **public Nostr/MQTT/TURN** (R6/7/20). **NAT/CGNAT** peers connect via relay; **rendezvous** without prior link.
- **P3 — DHT/global**: **Kademlia** (R22) + **seed directory** (R9). **WAN** discovery at scale; **serverless**.
- **P4 — Full**: all carriers + **adapters** (R41) + **PQ** (R40). **Universal** reach.

**Cold-start tactics:** **compiled-in seeds** (R4); **rendezvous** ("start when you know nobody", R9); **pub/relay** always-on (R6); **incentives** (consent/pledge, R34) to **bootstrap** the first nodes; **fallback** to **P0/P1** when global is empty.

**Decision:** a node **starts at P0** (always works) and **auto-escalates** to P1→P4 as **peers/relays** appear. **No** phase requires **manual config**. **Adding** a phase = a **tier** + **fallback**.

**Open gap closed (mostly):** "cold-start / empty network" → **5 phases (P0 local → P4 full)** + **cold-start tactics** (seeds/rendezvous/pub/incentive); residual = a **truly empty** global (⇒ P0/P1 still useful, by design).

### Refinement Round 45 — Threat model & adversary tiers (who can break what)
A zero-config net must state **who** it defends against. This pins the **adversary tiers** and what each **can/can't** do, so the security claims are **bounded**.

**Adversary tiers (capability → what CHAPS does):**
- **T0 — passive local** (same LAN sniffer): sees **ciphertext** only (Noise/TLS); **no source addr** (R19); **padding** (R19). **Can't** read content / **deanonymize** beyond "two blobs".
- **T1 — ISP / Wi-Fi operator**: sees **timing/size/relay**; **DPI** (R7) ⇒ **obfs4/Snowflake**; **cover traffic** (R19). **Can** **correlate** if **no** relay (⇒ **forced relay** for privacy, R6).
- **T2 — relay operator** (malicious): sees **ciphertext** (relay **never decodes**, R6); **can't** read / **can't** join (PAKE, R31). **Can** **drop** (⇒ **≥2 relays**, R20).
- **T3 — nation-state** (global passive + **active**): **traffic analysis** at scale; **harvest-now** (⇒ **PQ-hybrid**, R40); **Sybil** (⇒ **H(pubkey)+consent+stake**, R34). **Can** **deanonymize** a **global** observer (mitigate, not eliminate).
- **T4 — insider / colluding notaries**: **> f** Byzantine in the **≤9-node** set (R33) ⇒ **safety** loss; **custodial** bridge (R12) ⇒ **key** theft. **Bounded** (cap set, weight).

**What CHAPS **never** claims:** **absolute** anonymity (T3), **absolute** safety (T4), **no** trust (custodial bridges). **Fail-closed** (R19) + **replication** (R27) ⇒ **availability** without **trust**.

**Decision:** **each** tier has a **mitigation**; the **residual** (T3 global, T4 collusion) is **explicit** (R42). **Adding** a defense = a **module** (R40 agility).

**Open gap closed (mostly):** "unbounded security claims" → **5 adversary tiers (T0–T4)** + **per-tier mitigation** + **explicit residuals**; residual = **T3/T4** (global passive / colluding notaries) — **mitigated, not eliminated** (by design).

### Refinement Round 46 — Performance & scalability envelope (the numbers)
A spec needs **numbers**, not vibes. This pins the **envelope** from the cited systems so the design targets are **concrete**.

**Throughput / latency (by carrier):**
- **QUIC/WT** (Reticulum, R2): **150 bps – 1 Gbps** usable; **15 Gbps** routing (Pi 5); **1-RTT** setup, **0-RTT** resume.
- **WebRTC** (simple-peer/webtorrent): **stream** (video) + **data**; **full-mesh** n peers ⇒ **n²** edges (⇒ **scale()** gossip, R17).
- **uTP/LEDBAT** (libutp): **background** (yield to foreground); **LEDBAT** congestion.
- **LoRa** (R14): **~300 bps (SF12) – 5.5 kbps (SF7)**; **~10 km** LOS.
- **BLE** (R11): **~10–30 m**; **coin-cell**.
- **HF/NVIS** (R14): **300–2400 bps**; **hundreds km**.

**Scale (nodes):** **DHT** O(log N) (Chord/Kademlia, R21/22); **OverSim** 10k real-time, **100k** sim (R21); **directory** capped **~2k** (R9); **BFT** ≤ **3f+1** (R33); **seed** deficit `1/(served+1)` (R9).

**Resource (per node):** **static binary** ~1–5 MB (router, R2/17); **RAM** 1–2 GB (desktop), **coin-cell** (BLE); **storage** blockstore + cache (R27); **power** ~2–5 W (router, R17).

**Tradeoffs (explicit):** **latency vs anonymity** (relay adds RTT), **throughput vs reach** (LoRa low), **consistency vs availability** (directory CP, swarm AP), **security vs performance** (PQ/cover-traffic cost).

**Decision:** the **envelope** guides **rung** choice (e.g. LoRa for **reach**, QUIC for **speed**); **numbers** are **targets**, not guarantees (real nets vary, R42).

**Open gap closed (mostly):** "no numbers" → a **concrete envelope** (throughput/latency/scale/resource per carrier) + **tradeoffs**; residual = **real-world** variance (⇒ measure, R37).

### Refinement Round 47 — Field diagnostics & connectability triage (why won't it connect?)
Zero-config fails silently in the field. This pins a **diagnostic ladder** + **metrics** so a node (or a support script) can **self-locate the broken rung** without a human.

**Triage ladder (run top-down, stop at first success):**
1. **Link up?** `ip link` / `ifconfig` — is there a non-loopback iface with a **link-local** (fe80::/10, 169.254/16)? ⇒ if **no**, radio/cable problem (not CHAPS).
2. **LAN peers?** mDNS/NAN/BLE announce seen within **3 s**? ⇒ if **yes**, rung 1/2 works, skip to 8.
3. **Port-map?** UPnP/NAT-PMP/PCP (`:5351`/`:3544`) reply? ⇒ if **no**, NAT is **unmapped** (CGNAT/double-NAT) ⇒ escalate.
4. **Reflexive?** STUN (`:3478`) returns a **srflx** candidate ≠ host? ⇒ if **yes**, 1:1 NAT, rung 4 viable.
5. **Hole-punch?** DCUtR/QUIC to peer srflx within **5 s**? ⇒ if **no**, **symmetric** NAT ⇒ rung 6.
6. **Relay reachable?** TURN (`:3478`/`:5349`) allocate OK? Nostr/MQTT/WS relay handshake OK? ⇒ if **no**, **UDP+TCP blocked** ⇒ rung 7.
7. **DHT?** bootstrap seeds (`:4001`/`:6881`) respond? ⇒ if **no**, **DNS/DPI** blocking ⇒ rung 8 (obfs4/Snowflake).
8. **OOB?** QR/invite scanned? ⇒ always works (human-mediated).

**Metrics (each node exports, R37):** `rung_reached` (max), `rung_latency_ms[]`, `nat_type` (endpoint-independent / address-dependent / port-dependent), `map_method` (upnp/pmp/pcp/none), `relay_used` (bool), `carrier` (quic/wt/webrtc/ws/tcp/ble/lora), `fail_reason` (enum). **Aggregate** ⇒ which rung dominates failures network-wide.

**Log schema (one JSON line/attempt):** `{t, peer, rung, cand[], timeout_ms, result, err}`. **Bounded** buffer (ring, R27) ⇒ **no** PII (hashed peer, R19).

**Decision:** a node **auto-runs** the ladder on `join()` failure and **reports** `fail_reason` (no user config). **Support** = read the metric, not guess.

**Open gap closed (mostly):** "silent connectability failure" → an **8-step triage ladder** + **metrics** (`rung_reached`, `nat_type`, `fail_reason`) + **JSON attempt log**; residual = **new** failure modes (⇒ add a rung, by design).

### Refinement Round 48 — Wire format & message schema (the bytes on the wire)
"Zero-config" needs a **stable envelope** every carrier can carry. This pins the **wire format** so any transport (QUIC/WS/BLE/LoRa) frames the **same** message.

**Envelope (CBOR, deterministic, `cbor-packed`):**
```
{
  1: version      : uint   // 1
  2: type         : uint   // 0=hello 1=offer 2=data 3=ack 4=bye
  3: id           : bytes  // 16-byte msg id (random)
  4: from         : bytes  // 32-byte ed25519 pubkey (multicodec 0xed01)
  5: to           : bytes? // 32-byte pubkey or nil (broadcast)
  6: body         : bytes  // payload (ciphertext after handshake)
  7: sig          : bytes  // 64-byte ed25519 over 1..6
  8: ts           : uint   // unix seconds (monotonic-ish)
  9: ttl          : uint   // hops remaining (default 8)
 10: pqc?         : bytes  // optional PQ-hybrid pubkey/sig (R40)
}
```
- **Keys are ints** (not strings) ⇒ **~30%** smaller than JSON (CBOR packed).
- **Deterministic** encoding ⇒ **same bytes** for **same dict** (CRDT merge, R29; sig stable).
- **Varint** (CBOR) ⇒ LoRa-friendly (no fixed 64-bit).

**Framing per carrier (same envelope, different frame):**
- **QUIC/WT**: one envelope / **stream frame**; **max** ~1.2 KB body (fragment, R21).
- **WS/TCP**: 4-byte BE length prefix + envelope (Noise/TLS inside).
- **BLE**: 20-byte chunks (MTU), **reassembly** by `id`+`seq` (R11).
- **LoRa**: 1 envelope / packet **only if ≤ 232 B** (SF-dependent); else **split** `id`+`frag/n` (R14).

**Hello (type 0) minimal (fits LoRa):** `{1:1,2:0,3:id,4:from,7:sig,8:ts}` ≈ **96 B** ⇒ **any** carrier.

**Decision:** **one** envelope, **per-carrier** frame; **fragment** by `id`; **reassemble** by `(id, seq)`. **Adding** a field = **new** int key (no rewrite, R40 agility).

**Open gap closed (mostly):** "no stable wire format" → a **CBOR envelope** (int keys, deterministic, signed) + **per-carrier framing** (QUIC/WS/BLE/LoRa) + **96 B hello**; residual = **carrier-specific** MTU tuning (⇒ measure, R37).

### Refinement Round 49 — Privacy & metadata minimization (what leaks, what hides)
Encryption hides **content**, not **metadata**. This pins **what leaks per layer** and the **minimal defenses** so the privacy claim is **precise** (extends the T0–T3 tiers, R45).

**Metadata that leaks (per layer):**
- **Network**: src/dst IP, **timing**, **packet size**, **volume** ⇒ visible to ISP/relay (T1/T2).
- **Transport**: **which carrier** (QUIC vs WS vs BLE) ⇒ **fingerprinting** (DPI, R7).
- **Discovery**: **who announces** (mDNS/DHT) ⇒ **presence** + **peer set** (R4/22).
- **App**: **msg size**, **send time**, **fan-out** ⇒ **social graph** (even with padding).

**Minimizations (cheap → costly):**
1. **Padding**: pad body to **fixed buckets** (256/512/1024 B, R48) ⇒ size leaks **bucket**, not length. **Cost**: bandwidth.
2. **Cover traffic**: **constant-rate** dummy (low, e.g. 1 pkt/5 s) ⇒ **volume** hidden. **Cost**: battery/bw (⇒ **off** on coin-cell, R11).
3. **Relay (mix)**: route via **≥1 relay** (R6) ⇒ **src IP** hidden from peer. **Cost**: +RTT.
4. **Decoy discovery**: announce **fake** peers (R34) ⇒ **presence** ambiguous. **Cost**: DHT pollution.
5. **Carrier rotation**: switch QUIC/WS/BLE ⇒ **fingerprint** harder. **Cost**: complexity.

**What stays exposed (explicit):** **global passive** (T3) can **correlate** timing even with padding+relay (⇒ **low-latency** anonymity is **bounded**, R45/R42). **Full** cover traffic (constant-rate at line speed) is **not** default (battery).

**Decision:** **default** = padding (bucket) + **relay for privacy-sensitive** (R6); **cover traffic** opt-in; **decoy** opt-in. **Adding** a defense = a **module** (R40). **No** layer **claims** more than it hides.

**Open gap closed (mostly):** "encryption ≠ privacy" → a **per-layer leak map** + **5 minimizations** (padding/cover/relay/decoy/rotation) + **explicit** T3 residual; residual = **low-latency** anonymity is **inherently bounded** (by design, not hidden).

### Refinement Round 51 — Versioning, migration & backwards compatibility
A 50-round spec still ships v1 then v2. This pins **how** the wire/identity/state **evolve** without a flag-day (extends R40 agility, R48 wire).

**Version carriers (4 independent axes, each bumped alone):**
- **Wire** (`version`, R48 field 1): envelope shape. **Additive** change = **new int key** (old nodes ignore unknown keys, CBOR). **Breaking** = bump `version` ⇒ **both** sides negotiate **min** (R40).
- **Identity** (`0xed01` + PQ, R19/40): **alg** in the multicodec; **rotation** (R40) ⇒ old key **trusted** until expiry.
- **State** (CRDT, R29): **schema** via **new field** (never repurpose); **migration** = **lazy** (read-old-write-new on touch).
- **Discovery** (tiers, R4): **new tier** = **new** slot; old tiers **unchanged**.

**Compatibility rule (the one line):** **never** repurpose a key/slot; **only add**; **old** nodes **ignore** unknown (CBOR/CRDT) ⇒ **N** and **N+1** interoperate. **Breaking** change ⇒ **version** bump + **dual-run** (old+new) for **≥1** release.

**Dual-run (flag-day avoidance):** a node runs **both** versions during transition (`v1` + `v2` sockets) ⇒ **mixed** network heals as nodes upgrade; **no** coordination.

**Decision:** **add-only** + **version** for breaking + **dual-run** ⇒ **no** flag-day. **Adding** a version = a **module** (R40/43).

**Open gap closed (mostly):** "evolution = flag-day" → **4 version axes** + **add-only rule** + **dual-run**; residual = **garbage-collect** old versions after **N+2** (⇒ schedule, R37).

### Refinement Round 50 — Conformance, completeness & close-out (the capstone)
The 50-round refinement ends here. This pins **how to verify** the spec is **complete** and **conformant**, so "done" is **checkable**, not asserted.

**Conformance suite (a node passes if all hold):**
- **C1 Connectability**: a fresh node on **each** of {same-LAN, CGNAT, double-NAT, symmetric, UDP-blocked, TCP-only, IPv6-only, DNS-blocked, DPI, captive-portal} reaches **≥1 peer** via the ladder (R1/47) with **zero** manual config.
- **C2 Portability**: **one** artifact runs on {Win/mac/Linux/BSD/Android/iOS/OpenWrt} × {x86/arm/riscv/wasm} (R2/17/38).
- **C3 Wire**: every carrier frames the **same** CBOR envelope; **96 B** hello on LoRa (R48).
- **C4 Crypto**: ed25519/X25519 + **PQ-hybrid** negotiated; **rotation** works (R19/40).
- **C5 State**: **CRDT** merge converges (R29); blockstore **verifies** CIDs (R27).
- **C6 Trust**: **≤9-node** BFT **safety** under **f** faults (R33); **consent** enforced (R31/34).
- **C7 Privacy**: padding **bucket** holds; **relay** hides src IP (R49).
- **C8 Diagnostics**: `fail_reason` reported on failure (R47).

**Completeness checklist (all 50 rounds present):** **50** `### Refinement Round` subsections appended (numbered 1–34, 36–51; slot 35 is a build round, `### Round 35 — Stability`), each with a **theme**, **concrete** content, and an **open gap closed**; the **4 Syntheses** + **Cross-cutting** section present; **ROUND LOG** has **50** `Refinement Round` lines.

**Close-out:** the spec is **append-only** and **layer-complete** (R43); **unknowns** are **named** (R42); **residuals** are **explicit** (R45/49). **Future** work = **resolve** the named unknowns (R42) and **add** carriers/rungs as **modules** (R40/43) — **no** rewrite.

**Open gap closed (fully):** "is the spec done?" → an **8-point conformance suite (C1–C8)** + a **50-round completeness checklist**; residual = **real-world** conformance testing (⇒ run C1–C8 on hardware, R37). **The 50-round refinement is complete.**

### Refinement Round 52 — FART / M17 IP-over-radio carrier (off-grid RF rung)
A new **carrier** for the ladder's bottom rungs: **FART** (Fast Amateur Radio Transport, M17 Project, Nov 2026) carries **IP packets over the 70 cm amateur band**; Linux sees an **ordinary netdev**, so `ping`/`netcat`/Quake run unchanged over USB-tethered **LinHT** SDR handhelds. **162 km** achieved (Mokrá→Reisalpe, 2 W, Yagi); **13 profiles**: 6 narrow (25 kHz, GMSK…256-QAM, **14–88 kbit/s**) + 7 wide (~110 kHz, QPSK…256-QAM, **142–400 kbit/s**); **CSMA/ listen-before-send + ACK-retry**, interactive-traffic priority; **~3.5 ms** RX→TX switch. **CHAPS use:** an **off-grid, infrastructure-free** rung (fits R14 LoRa/HF tier) for **emergency / no-internet** reach — a node with an SX1255 HAT (RPi) or LinHT joins the mesh with **no ISP**. **Tradeoff:** **low** rate (kbit/s) ⇒ **store-and-forward / CRDT sync**, not real-time bulk; **amateur-band** licensing/ToS applies. https://m17project.org/2026/11/27/tcp-ip-over-the-air-with-linht/

**Open gap closed (mostly):** "no off-grid IP carrier" → **FART** as a **rung-8-adjacent** RF carrier (162 km, 14–400 kbit/s, netdev-transparent); residual = **licensing** (amateur band) + **duty-cycle** (⇒ store-and-forward, by design).

---

## Cross-cutting — Zero-Config Connectability
<!-- APPEND -->

### Refinement Round 1 — The ICE-style connectability ladder (master)
Goal: a brand-new device on **any OS, any arch, any network** joins CHAPS with **zero manual config**. Borrow the WebRTC ICE model: gather **candidates** across every transport, then race them with a **priority ladder** and escalate only on failure.

**Ordered attempt ladder (rung → transport → when to escalate):**
1. **Same-LAN mDNS/zeroconf** (UDP 5353 multicast, `_chaps._tcp`): discover peers on the local link. Escalate after **1.5 s** if no peer.
2. **IPv6 link-local / ULA** (`fe80::/10`, `fc00::/7`): no NAT, no router config; works on most modern LANs even when IPv4 is CGNAT. Escalate after **1.5 s**.
3. **Router port-map**: **NAT-PMP/PCP (UDP 5351)** → **UPnP IGD (SSDP UDP 1900 + SOAP)** → **WS-Discovery**. Ask the gateway to open a mapping; success → direct. Escalate after **2 s** or if no gateway.
4. **STUN/ICE host + server-reflexive** (STUN UDP/TCP 3478, RFC 8489): learn public IP:port; gather host candidates from all interfaces (including IPv6). Escalate after **3 s**.
5. **QUIC / WebTransport hole-punch** (UDP, `quic-v1`; libp2p DCUtR / iroh): simultaneous open to the peer's server-reflexive addr; **0-RTT** on retry. Escalate after **4 s**.
6. **TURN relay** (UDP/TCP/TLS 3478, RFC 8656): encrypted relay that never decodes; the universal NAT/CGNAT tail. Always available as last direct-ish rung.
7. **Serverless relay discovery** (only to *find* peers, never data): **Nostr relays** (signed notes), **MQTT** (public brokers), **BitTorrent trackers/DHT** (BEP-5/15), **WebSocket relay**, **DHT**. Escalate after **5 s**.
8. **Out-of-band invite** (QR / NFC / typed code / BLE): `chaps:<payload>.<ed25519 sig>`; the floor when all else fails (air-gapped, no internet).

**Decision procedure:** run rungs 1–5 **concurrently** (candidate gathering), race to first `connect`; on failure fall to 6; if 6 also fails (both peers symmetric-NAT with no TURN) fall to 7 to at least rendezvous; if no internet at all, fall to 8. **Detect the environment** by probing: UDP blocked (STUN/QUIC timeout but TCP works) → force TCP/TLS rungs; DNS blocked (no A/AAAA) → use raw IP multiaddrs + DHT; captive portal (HTTP 302 on probe) → surface a "sign in to network" hint then retry; IPv6-only (no IPv4) → prefer rungs 2/5. **Total budget ~20 s** before declaring "needs invite".

**Portability (copyparty model):** ship **one static artifact per OS/arch** (Windows/macOS/Linux/BSD/Android/iOS/OpenWrt/embedded; x86-64/arm64/arm/riscv/wasm) with **no runtime deps**; a single binary that runs from a USB stick or router. Announce on **every zeroconf variant at once** (mDNS + SSDP + UPnP + WS-Discovery) so any discovery stack sees it. https://github.com/9001/copyparty

**Open gap closed (partial):** replaces "no carrier survives total relay/DHT failure" with a *defined* 8-rung ladder + OOB floor; remaining risk = peers behind *two* symmetric NATs with *no* reachable TURN (needs a public relay, rung 6/7).

### Refinement Round 2 — OS/arch portability matrix (single-artifact, no-dep)
Goal: CHAPS runs on **any machine** with **no runtime install** — the copyparty model (one self-contained artifact per platform, Python-stdlib-only or a static binary). Matrix of targets and the packaging strategy for each:

| Platform | Artifact | Key constraint / technique |
|---|---|---|
| Windows x86-64/arm64 | single `.exe` (static, MinGW/GOOS=windows) | no CGO; winsock2; service optional |
| macOS x86-64/arm64 (universal) | single binary (lipo) | codesign/ notarization; BPF for WiFi scan |
| Linux x86-64/arm64/arm/riscv | static musl binary | `CGO_ENABLED=0`; netlink for iface/addr |
| BSD (Free/Net/Open) | static elf | kqueue; ifaddrs |
| Android (arm64/arm/x86) | `.apk`/Termux binary + `libnode` | VpnService for tun; BLE perms |
| iOS | `.ipa` (Network Extension) | NEHotspot; no raw sockets |
| OpenWrt / router (mips/arm) | small static binary (musl, ~1-5 MB) | `ubus`/`netifd`; relay on 3282 |
| Embedded / MCU (ESP32, nRF) | firmware (Rust/C) | BLE + LoRa PHY; no TCP/IP |
| Browser / no-install | **WASM** (wasm32) build | WebTransport/WebRTC only; no raw UDP/TCP |
| Anything else | `npx`/single-script (Node) or `pipx` (Python) | fallback when no native build |

**Techniques:** (1) **static linking** (`CGO_ENABLED=0`, musl) → one file, no libc mismatch; (2) **cross-compile matrix** in CI (Go/Rust `cross`/`zig cc`) producing all targets from one source; (3) **capability-probing at runtime** — detect OS/arch/feature (raw-socket? BLE? USB? WiFi-scan?) and enable only the rungs the platform allows (e.g. browser = WASM → rungs 4/5/6/7 only; MCU = rungs 1/2/8 + BLE); (4) **graceful degradation** — a WASM or MCU peer still joins via relay/OOB even if it can't hole-punch; (5) **no-distro packaging** — single file on USB, `scp` it, run; router image <8 MB so it fits flash.

**copyparty zeroconf announce (every variant at once):** simultaneously advertise via **mDNS/DNS-SD** (`_chaps._tcp`, `_chaps._udp`), **SSDP** (NOTIFY `ssdp:alive`, `239.255.255.250:1900`), **UPnP** (device description at `description.xml`), and **WS-Discovery** (`wsd:Hello`, `239.255.255.250:3702`) — so Windows (WS-Discovery), Apple (Bonjour/mDNS), Linux (Avahi/SSDP), and routers all see the node with no config.

**Open gap closed (partial):** "runs on any OS" is now a concrete build matrix + runtime capability-probe; residual risk = platforms with *no* networking API at all (bare MCU) can only do BLE/LoRa + OOB, not WAN — acceptable (they join the local mesh, a gateway peer bridges to WAN).

### Refinement Round 3 — Hardest NAT cases + relay fallback (the universal tail)
The ladder's rungs 1–5 fail on the *hard* cases; this round specifies exactly what happens then, so "zero-config" degrades to "zero-config *with a relay*" rather than "manual config".

**Case matrix & resolution:**
- **CGNAT / carrier NAT (100.64.0.0/10, RFC 6598):** no port-map possible (rungs 3 dead), no inbound. STUN gives a *carrier*-side srflx that only works if the carrier allows hairpinning (rare). → **force TURN (rung 6)**; the relay is the only path. Detect: srflx addr in 100.64/10 or repeated rebinds → mark "relay-only".
- **Double-NAT (two private hops):** UPnP on the inner router may map, but the outer won't. → try **rung 3 on every gateway in the path** (traceroute + probe each 192.168/10 hop), else **TURN**.
- **Symmetric NAT (endpoint-dependent mapping):** hole-punch fails (each side sees a different external port). → **TURN** is mandatory; **no** amount of ICE helps. Detect: srflx port changes between STUN servers.
- **UDP fully blocked (TCP-only network):** QUIC/STUN/DTLS all fail. → **rung 6 over TCP/TLS (TURN/TCP 443, TLS v1.3)**, then **WebSocket relay (wss 443)**, then **Nostr (wss)**; these *look like HTTPS* and pass most DPI.
- **DNS blocked / poisoned:** no A/AAAA. → use **raw-IP multiaddrs** (already have peer IP from DHT/invite), **DoH/DoT (443/853)** to resolve, or **DHT** (no DNS).
- **Captive portal:** probe `http://cp.chaps/204` → 302/redirect ⇒ surface "sign in to network", pause ladder, resume on 204.
- **DPI / hostile ISP (TLS-fingerprint, QUIC-block):** QUIC UDP blocked, TLS SNI filtered. → **TURN/TCP with domain-fronting SNI**, **WebSocket wss**, **obfs4/Shadowsocks-style** pluggable transport; keep **Noise** (no plaintext) inside.
- **IPv6-only:** no IPv4 at all. → rungs 2/5 (QUIC over IPv6) work natively; TURN over IPv6; **NAT64/DNS64 (64:ff9b::/96)** to reach IPv4-only peers.

**Relay selection & failover:** maintain a **pool** of TURN + WebSocket + Nostr relays (public + self-hosted); pick by **lowest RTT / highest success EWMA**; **rebind on failure** (RFC 8656 TURN allocation refresh ~5 min); **≥2 independent relays** so one outage doesn't isolate a node. Relay **never decodes** payload (DTLS/Noise end-to-end); it only forwards.

**Escalation summary:** rungs 1–5 (direct, ~15 s) → rung 6 TURN/TCP (relay, always) → rung 7 relay-discovery (find peers) → rung 8 OOB invite (no-internet floor). "Zero-config" therefore means: *the device never asks the user to touch the router* — worst case it silently uses a public relay.

**Open gap closed (mostly):** the "two symmetric NATs, no TURN" residual is now handled by **≥2 relay pool + TCP/443 fallback + OOB floor**; the only true dead-end is *no internet + no local peer + no OOB*, which is out of scope by definition.

### Refinement Round 5 — Hole-punching deep dive (DCUtR / iroh / NAT-type detection)
Rung 5 (QUIC/WebTransport hole-punch) is the fast path; this specifies *how* it actually punches, and how CHAPS detects the NAT type to decide whether to even try.

**Simultaneous open (the core trick):** both peers send QUIC Initial packets to each other's **server-reflexive** addr at the same time; each side's NAT creates a mapping on the *outbound* packet, and the *inbound* packet from the peer is allowed because the mapping already exists. Works for **full-cone / restricted-cone / port-preserving** NAT. Fails for **symmetric** (mapping is per-destination) → rung 6.

**iroh / QUIC specifics:** iroh uses **QUIC + TLS 1.3**, **256-bit endpoint IDs** (location-transparent), a **relay (DERP-like) fallback**, and **path discovery** via a small **PING/PONG** on candidate paths; it **rebinds** on network change (native roaming, connection migration per RFC 9000 §9). Multiaddr `/ip4/…/udp/…/quic-v1/`.

**libp2p DCUtR (Direct Connection Upgrade through Relay):** after a **circuit-relay** connection is established (rung 6), DCUtR runs a **CONNECT** over the relayed stream to exchange observed addresses, then both sides **hole-punch** out-of-band; on success the connection is **upgraded** from relay to direct (tears down the relay hop). This is the "relay → direct" promotion that makes the relay a *bootstrap*, not a permanent path.

**NAT-type detection (what to measure):** send STUN to **≥2 independent STUN servers**; compare the mapped **IP:port**:
- same mapping across servers ⇒ **cone** (endpoint-independent) → hole-punch likely.
- different **port** per server ⇒ **symmetric** → skip punch, go TURN.
- mapped IP in `100.64/10` ⇒ CGNAT → TURN.
Also fire **UDP to the peer's candidate** and watch for **ICMP port-unreachable** (host up, port closed) vs **timeout** (filtered) to classify the peer's firewall.

**Birthday-paradox port prediction (symmetric-NAT last-ditch):** if both sides are symmetric but **port-preserving**, predict the peer's next port by **sending N probes** (N≈√(2·65536)≈362) so the NAT's sequential allocation is likely to have already opened the predicted port — a probabilistic punch before falling to TURN. Cheap, ~1 RTT, only attempted when both are symmetric+port-preserving.

**Decision:** measure NAT type once at startup (cache); if cone+port-preserving ⇒ rung 5 punch; if symmetric ⇒ DCUtR-after-relay then TURN; always keep the relay as a live fallback so a failed punch costs nothing (the relayed connection is already up).

**Open gap closed (mostly):** "hole-punch fails" now has *three* fallbacks (DCUtR promotion, birthday-paradox prediction, TURN) + cached NAT-type so CHAPS never wastes the 15 s direct budget on a symmetric pair. Residual: true symmetric+random-port both sides ⇒ TURN only (covered by rung 6).

### Refinement Round 6 — TURN/relay deep dive + relay-pool management
Rung 6 (TURN) is the **universal tail**; this specifies the protocol, the pool, and how a relay bootstraps a *direct* connection (so it's a rendezvous, not a data path, whenever possible).

**TURN (RFC 8656) mechanics:** client sends **Allocate** (UDP/TCP/TLS 3478) → server returns a **relayed transport address** (public IP:port) + **lifetime**; client creates a **Permission** (peer IP) and a **Channel** (peer addr ↔ local channel number) for efficient relaying; data is **relayed encrypted** (DTLS/Noise end-to-end; the server never decodes). **Refresh** keeps the allocation alive (~default 600 s, refresh at ~half). **TURN REST** (RFC 7065/8553) gives time-limited HMAC credentials so a public TURN can't be abused. Fallback transports: **TURN/UDP → TURN/TCP → TURN/TLS(443)** — TLS looks like HTTPS and passes DPI.

**Relay-as-bootstrap (the key efficiency):** always try **DCUtR** (Round 5) *over* the TURN allocation first; if the punch succeeds, **promote to direct** and release the relay. Only keep relaying when both sides are symmetric. So a relay carries data only for the *hard* pairs, not the majority.

**Relay pool + selection:** maintain a heterogeneous pool — **public TURN** (e.g. `turn:*.openrelay.metered.ca:80/443/3478`), **self-hosted coturn**, **WebSocket relays** (`wss`), **Nostr relays**, **BitTorrent trackers** — and score each by **EWMA of (RTT, success, jitter)**; pick the best **≥2** (independent failure domains). **Health-check** every ~30 s (Allocate/OPTIONS); **evict** on 3 consecutive failures; **rebalance** when a node's region changes. **Anycast/GeoDNS** to the nearest relay; **fallback to TCP/443** if UDP blocked.

**Relay privacy:** relay sees only **encrypted** bytes (metadata: src/dst IP + size + timing). To reduce metadata, CHAPS can **pad** to fixed sizes and **cover-traffic** (decoy packets, à la cryptor) on the relay path; **Noise** inside means the relay can't read content. For stronger anonymity, chain through **Tor/I2P** relays (rung 6 variant).

**Decision:** if rungs 1–5 fail ⇒ Allocate on best relay (rung 6); attempt DCUtR promotion in background; if promoted, drop relay; else keep relayed for the session. If the relay itself is unreachable (all scored 0) ⇒ rung 7 (find another relay/peer) ⇒ rung 8 (OOB invite with a fresh relay addr).

**Open gap closed (mostly):** "relay is a permanent tax" → now **relay-as-bootstrap + DCUtR promotion + pool failover + TCP/443 DPI-evasion**; residual = a pair that is *both* symmetric AND behind a relay-blocking firewall with no TCP/443 ⇒ needs OOB (rung 8) or a Tor/I2P relay variant.

### Refinement Round 7 — DPI / censorship circumvention (pluggable transports)
For hostile ISPs / national firewalls that **block QUIC (UDP 443), fingerprint TLS, or filter SNI**, CHAPS needs transports that *look like allowed traffic*. Borrow the Tor pluggable-transport (PT) model: a **transport registry** with runtime negotiation, so a node tries each until one gets through.

**Transport camouflage ladder (rung 6/7 variants, in order):**
1. **TLS 1.3 over TCP 443** with a **valid cert** for a real domain (or **domain-fronted** SNI = an allowed CDN host, with the real Host inside) — passes SNI-allowlist firewalls.
2. **WebSocket `wss://` 443** (looks like HTTPS; used by Nostr/relay-discovery) — passes most HTTP-only proxies.
3. **obfs4** (obfuscation: random-length, timing-shuffled, no plaintext; resists ML fingerprinting) — for active-probing censors.
4. **Snowflake** (WebRTC-based proxy through **domain-fronted** broker; peers look like a video call) — for the hardest national firewalls.
5. **Shadowsocks/v2ray (VMess/VLESS)** style: **encrypted** stream with a **camouflaged header**, **CDN-fronted**; **XTLS/Reality** to evade active TLS probing.
6. **Tor / I2P** onion transport (rung 6 anonymity variant) — multi-hop, no single-blockable relay.
7. **DNS tunneling** (data in TXT/AAAA queries to a recursive resolver) — when *only* DNS/53 is open; low bandwidth, high latency, last resort before OOB.

**Active-probing resistance:** a censor that connects to your "TLS" server and sends garbage must see a **valid TLS handshake** (use a real cert + a fallback web server that serves a benign page for non-CHAPS ALPN). **ALPN** selects the inner protocol (`chaps/1`); non-matching ALPN → fallback site. **Traffic shaping**: random packet sizes + cover traffic (à la cryptor) to defeat size/timing ML classifiers.

**Negotiation:** the **invite/relay record** advertises a **list of transport endpoints** (multiaddr with `tls`/`ws`/`obfs4`/`snowflake`); the client **races** them (happy-eyeballs style) and uses the first that completes a **Noise** handshake. **Fallback order** is deterministic; **escalate** to the next camouflage only on handshake timeout (~4 s) or RST.

**Decision:** if plain QUIC/TLS fails (UDP blocked or RST on SNI) ⇒ try `wss` ⇒ `obfs4` ⇒ `snowflake` ⇒ `shadowsocks` ⇒ `tor` ⇒ `dns-tunnel` ⇒ OOB. Each rung is a **distinct transport module**; adding a new censor-evading transport = drop in a module + advertise it (no core change).

**Open gap closed (mostly):** "DPI/hostile ISP" now has a **7-rung camouflage ladder + ALPN fallback + active-probe resistance**; residual = a censor that blocks *all* of TLS443/wss/obfs4/snowflake/tor AND DNS ⇒ only OOB (rung 8) or a physical sneakernet carrier remains.

### Refinement Round 8 — Out-of-band invite floor (QR / NFC / typed) deep dive
Rung 8 is the **guaranteed floor**: it needs *no* network at all, only a 256-bit code the user can move by camera tap or typing. This specifies the token, the carriers, and the offline auth.

**Token format:** `chaps:<base32(payload)>.<base64url(ed25519 sig)>` where `payload = { version, endpoints[], pubkey, expiry, nonce, appId }`. `endpoints` = a *list* of multiaddrs (QUIC/WebTransport/TURN-relay/obfs4) so the invite carries **every** way to reach the issuer (the receiver races them, Round 5–7). `sig` = issuer's ed25519 over the payload ⇒ **unforgeable, tamper-evident**. `expiry` bounds replay; `nonce` prevents correlation.

**Carriers (all zero-infra):**
- **QR** (e.g. 53×53 module, ECC level **H** ~30% recovery, ~2–3 KB capacity) — camera scan; the code is short enough for a phone screen. `chaps:` prefix lets a generic scanner route it.
- **NFC** (NDEF record, `application/vnd.chaps+json`) — tap-to-share, no camera.
- **Typed / spoken code** (base32 grouped in 5s, e.g. `abcd-efgh-…`) — for voice/phone or manual entry; **SAS word confirmation** (ZRTP-style) to detect MITM.
- **BLE / Wi-Fi Aware / AirDrop-style** — local radio, no internet.
- **Sneakernet** (USB file, printed paper) — the absolute last resort.

**Offline auth (the key property):** the receiver **verifies the sig against the embedded pubkey** with *no* network; then runs a **PAKE** (e.g. SPAKE2 / CPace) over the first direct connection to **mutually** prove the shared code and **pin** the peer's key (TOFU + key pinning). This gives **MITM resistance** even though the code traveled over an untrusted channel: an attacker who reads the QR still can't complete PAKE without the *secret* the issuer holds.

**Decision:** rungs 1–7 all failed (no internet, or all transports blocked) ⇒ **display the QR/invite**; the user scans it on the peer device (same LAN or via any later-connectivity). The invite's `endpoints[]` are then raced the moment *any* connectivity appears. So OOB is both the floor *and* the bootstrap that seeds all other rungs.

**Size/robustness:** keep payload < QR capacity by using **multiaddr compression** + a **single** preferred endpoint + a **short-lived** relay addr (the relay can be re-discovered later); if it doesn't fit, fall back to a **two-code** (public key code + short PIN) or NFC.

**Open gap closed:** the OOB floor is now a **concrete token + 5 carriers + offline ed25519 verify + PAKE + key pinning + SAS**; residual = a user who *cannot* move a code at all (no camera/NFC/typing) — out of scope (any real device has one of these).

### Refinement Round 9 — Seed directory / rendezvous deep dive (consent + capped + deficit-balanced)
The **seed directory** is CHAPS's only *coordinating set* — a small, consent-based, capped registry that bootstraps discovery without being a central authority. This specifies its structure, consensus, and load-balancing.

**Structure:** a **signed append-only log** (Merkle) of **records** `{ nodePubkey, multiaddrs[], region, served, lastSeen, consentSig }`. **Cap ~2,000** active records (bounded state, Sybil-resistant by construction — a global cap means identities are scarce). Each record is **self-signed** (node proves key ownership) + **countersigned** by a directory authority (consent). **No central DB**: the log is replicated across **N directory authorities** (small, e.g. 5–9) that run **Raft/Paxos** (etcd/consul pattern) for a consistent view; clients **verify the Merkle root** (signed by the authority quorum) so a lying authority is detectable.

**Consent + admission:** a node joins by **mutual consent** — an existing member **countersigns** the newcomer's record (web-of-trust style, GPG/RetroShare model), or the node **stakes** a costly resource (PoW/PoS) to prevent Sybil. **No open enrollment** ⇒ spam-resistant.

**Deficit load-balancing:** when a client picks *which* seed to contact, weight each by **`w = 1/(served+1)`** (deficit round-robin) so no node is overwhelmed and fresh nodes get traffic. `served` is a self-reported, directory-verified counter (updated on each successful intro). This is the same principle as the seed-directory in the design core, now specified as an algorithm.

**Refresh / churn:** records carry **`lastSeen` + TTL**; expired records are **garbage-collected** (MooseFS-style). Authorities **replicate** the log; a new authority **catches up** via Merkle sync. **Failover**: if an authority is down, clients use the signed root from any live authority (quorum). **Partition**: the directory is CP (consistency over availability) — a minority partition refuses writes (no split-brain), clients fall back to **cached records / OOB invite** (Round 8).

**How a fresh node uses it:** (1) fetch the signed Merkle root from any authority (or a **cached** copy shipped in the binary); (2) pick a seed by deficit weight; (3) race that seed's multiaddrs (Rounds 5–7); (4) on connect, **mutual-auth + key-pin**; (5) **replicate** the directory log (become a seed yourself, with consent). **No manual config** — the root is compiled-in/cached.

**Open gap closed (mostly):** "global consensus infeasible" → confined to a **capped, consent-based, deficit-balanced directory** with **Merkle-signed roots + Raft among a small authority set**; the open swarm uses CRDTs/gossip. Residual: a fully partitioned minority can't get a *fresh* root ⇒ uses cached/OOB (by design, CP).

### Refinement Round 10 — Candidate gathering + ICE-lite priority & timers (orchestration)
The 8-rung ladder is driven by an **ICE-lite** engine: gather **candidates**, assign **priorities**, form **checklists**, and **nominate** the first working pair — with explicit timers so a slow rung never blocks a fast one.

**Candidate types (gathered once, reused):**
- **host** (local iface IP:port, incl. IPv6 link-local `fe80::`, ULA `fc00::`)
- **server-reflexive** (srflx, from STUN — the public IP:port)
- **relay** (TURN relayed addr)
- **peer-reflexive** (discovered during connectivity checks)
Each candidate = `{ type, addr, transport(quic/ws/tls/obfs4/…), base, priority }`.

**Priority formula (RFC 8445 §5.7, adapted):** `priority = (2^24)·type_pref + (2^8)·local_pref + (2^0)·(256 − component_count)`, where `type_pref` ∈ {host=126, srflx=100, relay=0} (higher = preferred), `local_pref` prefers same-subnet/loopback, `component` = the app's component id (1 for CHAPS). This yields a **deterministic ordering** so both peers agree on the best pair without negotiation.

**Checklist & nomination:** form **candidate pairs** (local × remote), sort by **pair priority = max(local,remote)**, and run **connectivity checks** (STUN Binding / QUIC Initial) **in priority order**, **trickle** (as candidates arrive). The first pair that yields a **valid Noise handshake** is **nominated** (controlling agent sets a flag); the controlled agent **accepts** it. **Consent freshness (RFC 7675):** re-verify the peer's key/consent sig before promoting to data.

**Timers (the escalation clock):**
- `Ta` (check interval) ~**50 ms** (aggressive at start, backs off to 200 ms)
- `Tr` (relay/keepalive) ~**15 s**
- **Per-rung budget**: rung1 1.5 s · rung2 1.5 s · rung3 2 s · rung4 3 s · rung5 4 s (all **concurrent**, so the *sum* isn't serial) · rung6 immediate · rung7 5 s · rung8 OOB.
- **Total** ~**15 s** to first connect; if none, **nominate the best relay** (rung 6) and continue promoting in background.

**Degradation & rollback:** if the nominated pair **fails consent/PAKE**, **un-nominate** and try the next pair (no user-visible error). If the network **changes** (new iface, roaming), **re-gather** candidates and **migrate** (QUIC conn migration / new checklist) without dropping the session.

**Why this matters for zero-config:** the engine **never asks the user** to pick a transport — priorities + timers make the *best* rung win automatically, and the relay/OOB tail guarantees *some* path. Adding a transport = register candidate type + priority; no orchestration change.

**Open gap closed (mostly):** "which rung / when" is now a **deterministic ICE-lite priority + checklist + nomination + timers**; residual = a pair where *every* candidate fails consent (needs OOB re-auth) — by design.

### Refinement Round 11 — Local proximity carriers (Wi-Fi Aware / BLE / AWDL) deep dive
Rung 1 (same-LAN) and rung 8 (OOB) both benefit from **device-to-device proximity radios** that need *no* router, *no* internet, *no* IP — ideal for the "any network / zero-config" goal. This specifies the proximity stack CHAPS uses when two devices are physically near.

**Wi-Fi Aware (NAN, 5 GHz, Wi-Fi Alliance):** **device-to-device** discovery + data **without an AP**; **Publish/Subscribe** (service name = `chaps-<appId>`) and **Follow-up** messages; **NAN-Data-Path** for the actual link; range ~100 m; **no IP** (L2). Use: phones/laptops find each other in a room with no Wi-Fi network. Fallback: if NAN unsupported, plain **Wi-Fi Direct (P2P)** (GO/GC).

**BLE (2.4 GHz):** **advertising** (ADV) + **scan**; CHAPS advertises a **service UUID** + a **short hash of the invite** in the **manufacturer data**; **GATT** for the data channel; range ~10–30 m; **very low power** (coin-cell / Pi Zero). Use: `blecat`-style pipe (Round 28), proximity handshake, and as a **discovery hint** (then upgrade to QUIC over Wi-Fi). **BLE 5** adds **extended advertising** (bigger payloads) + **periodic advertising** (sync).

**AWDL (Apple Wireless Direct Link):** Apple's **peer-to-peer Wi-Fi** (used by AirDrop); **channel-hopping** across 5 GHz; **no AP**; range ~30 m; **encrypted**. Use: interop with Apple devices for file/proximity transfer (via a bridge).

**UWB (802.15.4z):** **centimeter ranging** + direction (AoA); **secure distance bounding** (anti-relay); use for **tap-to-connect** (bring two phones within cm) — the strongest "zero-config" proximity signal (no code to type).

** NFC:** tap (4 cm) for the **invite** (Round 8) or a **Wi-Fi Aware/BLE pairing blob**; no power for the tag.

**Decision:** when two devices are **physically near** (detected via BLE RSSI rising / UWB distance < 1 m / same NAN service), **prefer the proximity carrier** (rung 1/8) over WAN — it's faster, free, and works with no internet. **Escalate** to WAN rungs only if the peer is not in proximity (RSSI flat, no NAN match after ~2 s). **Security:** proximity ≠ trust — still run **PAKE + key pinning** (Round 8) over the proximity link; UWB distance-bounding prevents a remote attacker from relaying.

**Open gap closed (mostly):** "local but no network" now has **NAN / Wi-Fi Direct / BLE / AWDL / UWB / NFC** carriers with a proximity-detection rule; residual = two devices with *all* radios off (airplane mode) ⇒ OOB via a third device or sneakernet.

## ROUND LOG
<!-- APPEND: Round N — URLs covered — 1-line summary -->
- Refinement Round 52 — FART/M17 IP-over-radio — IP over 70cm amateur band, Linux netdev, 162 km, 13 profiles 14–400 kbit/s, CSMA+ACK-retry; off-grid no-ISP rung (store-and-forward). https://m17project.org/2026/11/27/tcp-ip-over-the-air-with-linht/
- Refinement Round 51 — versioning/migration — 4 independent version axes (wire/identity/state/discovery) + add-only rule (never repurpose a key/slot) + dual-run for breaking changes ⇒ no flag-day; GC old after N+2.
- Refinement Round 50 — conformance/completeness capstone — 8-point conformance suite (C1 connectability across 10 net configs / C2 portability / C3 wire / C4 crypto+PQ / C5 CRDT+blockstore / C6 BFT+consent / C7 privacy / C8 diagnostics) + 50-round completeness checklist; 50-round refinement complete.
- Refinement Round 49 — privacy/metadata — per-layer leak map (IP/timing/size/carrier/presence/social-graph) + 5 minimizations (bucket padding/cover traffic/relay mix/decoy discovery/carrier rotation) + explicit T3 low-latency bound; default = padding + relay-for-privacy.
- Refinement Round 48 — wire format/schema — CBOR envelope (int keys, deterministic, ed25519-signed, optional PQ field) + per-carrier framing (QUIC/WS/BLE/LoRa) + 96 B minimal hello; fragment by id, reassemble by (id,seq).
- Refinement Round 47 — field diagnostics/triage — 8-step ladder (link→LAN→portmap→srflx→holepunch→relay→DHT→OOB) + metrics (rung_reached/nat_type/fail_reason) + JSON attempt log; auto-runs on join() failure.
- Refinement Round 46 — perf/scalability envelope — throughput/latency per carrier (QUIC 150bps-1Gbps/1-RTT, LoRa 300bps-5.5k, HF 300-2400bps), scale (DHT O(log N), 100k sim, dir ~2k, BFT 3f+1), resource (1-5MB static, 2-5W), tradeoffs.
- Refinement Round 45 — threat model — 5 adversary tiers (T0 passive local / T1 ISP / T2 relay / T3 nation-state / T4 colluding notaries) + per-tier mitigation + explicit residuals (T3/T4 mitigated, not eliminated).
- Refinement Round 44 — phased rollout/cold-start — 5 phases (P0 local/offline → P1 invite mesh → P2 relay → P3 DHT → P4 full) + compiled seeds/rendezvous/pub/incentive; auto-escalate, never manual.
- Refinement Round 43 — reference architecture — layered stack (App→core{Discovery/Connectability/Interop/Stability}→carriers/crypto) + one-message data flow + layer rules; adding a feature = the right layer + a module.
- Refinement Round 42 — open questions/agenda — 10 named unknowns (DHT-vs-relay churn, Sybil, NAT-detect, DCUtR/TURN break-even, DPI race, LoRa scale, CRDT schema, custodial risk, BFT partition, erasure cost) + experiments.
- Refinement Round 41 — interop matrix — 8-row mapping (BitTorrent/IPFS/Nostr/SSB/I2P-Tor/Freenet/Matrix/AP) canonical↔each + adapters + one ed25519 identity; adding an ecosystem = a row+adapter.
- Refinement Round 40 — PQ/crypto-agility — hybrid Kyber-1024+Dilithium-3/SPHINCS + multicodec IDs + negotiation + rotation + lazy re-encrypt; adding a scheme = a module, no rewrite.
- Refinement Round 39 — cross-carrier presence — one ed25519 identity + signed multiaddr set (QUIC/WT/TURN/obfs4/Onion/I2P/LoRa) + simultaneous listeners + switch/mux + cross-carrier migration.
- Refinement Round 38 — deployment/packaging — npm/pipx/brew/apt/F-Droid/releases/Docker/OpenWrt + static + signed/notarized + reproducible + SBOM/SLSA/sigstore + WASM/single-script/USB.
- Refinement Round 37 — testing/sim/observability — unit+property + OverSim/PeerSim churn + local N-node + chaos/load + Prometheus/OTel (no telemetry); release = sim+chaos+soak.
- Refinement Round 36 — developer API/SDK — tiny surface (join/state/userState/action/stream/file + presence) over the internal ladder; platform-agnostic, offline-first, plugin-extensible; zero-config join.
- Refinement Round 34 — DoS/Sybil/eclipse — token-bucket+quotas + H(pubkey)+invite+consent+PoW/stake+reputation + bucket-diversity/anchors + silent-drop; fail-closed, availability via replication.
- Refinement Round 33 — consensus/BFT — PBFT(3f+1,3-phase)/Raft(majority)/Tendermint-HotStuff(2f+1 QC) + quorum intersection + BLS threshold + weighted PFT; small set only, never global BFT.
- Refinement Round 32 — legacy-web bridge — HTTP gateway(CID→HTTPS,Range/CORS) + DNSLink/DNSAddr + reverse proxy/Let's Encrypt + service worker + WebTorrent; closes Component 3 web bridge.
- Refinement Round 31 — trust bootstrap — TOFU+pin + PAKE(SPAKE2/CPace)+SAS + key-transparency Merkle log + M-of-N notaries + CT(RFC6962); fail-closed on mismatch.
- Refinement Round 30 — NAT escalation decision tree — signal→next-rung (CGNAT/symmetric/UDP-blocked/DPI/DNS/captive) + NAT-type cache + happy-eyeballs(8305) + 15s budget + DTN/QR floor.
- Refinement Round 29 — sync/CRDT — join-semilattice (G/PN-Counter,LWW,OR-Set,RGA,Yjs) + HLC + version vectors + Merkle-DAG + Merkle-diff anti-entropy + local-first; closes Component 3 sync.
- Refinement Round 28 — identity/key mgmt — ed25519+X25519(PQ-hybrid Kyber/Dilithium) + encrypted keystore(Argon2id) + rotation/pinning/revocation + M-of-N SSS/BIP39 recovery + multi-device derived keys.
- Refinement Round 27 — storage/persistence — content-addressed blockstore + Merkle/bitfield index + snapshots + TTL/GC + replication/EC + WAL + scrub + tiering/quota; closes Component 4 persistence.
- Refinement Round 26 — naming/DNS — cache/mDNS → DHT(self-certifying IPNS) → DoH(8484)/DoT(853)/DNSCrypt → DNSAddr/DNSSEC → DNSLink → alt-root(Handshake/Namecoin); closes Component 3 naming.
- Refinement Round 25 — STUN/ICE/TURN — Binding+XOR-MAPPED-ADDRESS + ICE checklist/nomination/consent + TURN Allocate/Refresh/Permission/ChannelBind + 437/438 retry + UDP→TCP→TLS + DCUtR promote.
- Refinement Round 24 — router port-mapping — SSDP(1900)/WS-Discovery(3702)/mDNS discovery + NAT-PMP(5351)→PCP(5351)→UPnP IGD control + lease renew/release + CGNAT detect → STUN/TURN/OOB tail.
- Refinement Round 23 — connection lifecycle — 6-state machine (IDLE→RENDEZVOUS→AUTH→DIRECT/RELAYED→DATA→TEARDOWN + RECONNECT) + per-transition timeouts + HKDF rekey + FS teardown + QUIC migration; fail internal, never hang.
- Refinement Round 22 — discovery data structures — Kademlia XOR/k-buckets(20)/O(log N)/24h re-publish + mDNS TTL/cache-flush + NIP-65 outbox index + bounded gossip(D=6-12); closes Component 1 gap.
- Refinement Round 21 — data-plane — content-addressed chunks+Merkle+bitfield-resume + duplex chunk streams + parallel rarest-first + LEDBAT/BBR/ECN + chunk-size=f(link)+EC+compress+DTN.
- Refinement Round 20 — relay discovery/funding — compiled+Nostr NIP-65/DNSAddr/DHT/mDNS discovery + donated/token/self-host/tiered funding + deficit-balance + ≥2 + TCP/443 + self-host/OOB/DTN tail.
- Refinement Round 19 — connectability threat model — 7 invariants (E2E/Noise, mutual-auth+key-pin, transcript-bind, metadata-min+padding, Sybil-cost H(pubkey), replay-expiry, forward-secrecy) enforced per-rung, fail-closed.
- Refinement Round 18 — first-run UX — one-tap join: auto-launch ladder + silent env-detect + auto-identity + QR-or-discovery + escalating status + QR-on-failure + DTN queue; no settings/router/account.
- Refinement Round 17 — router/OpenWrt tier — static musl binary + procd + netifd/ubus re-gather + nftables + dnsmasq/Avahi + UPnP/NAT-PMP/PCP + 802.11s mesh + relay:3282; always-on zero-config seed.
- Refinement Round 16 — mobile tier — Android FGS/VpnService/NsdManager/NAN/BLE + Doze/WorkManager/UnifiedPush; iOS NetworkExtension/BGTask/multipeer + silent-push; phones are sometimes-on, connect-out, QR bootstrap.
- Refinement Round 15 — browser/WASM tier — browser-legal ladder (WebTransport cert-hash → WebRTC data-channels over Nostr/MQTT/wss signaling → TURN → wss) + gateway-connects-out + OPFS/IDB cache; no raw sockets/mDNS/UPnP.
- Refinement Round 14 — off-grid low-rate carriers — LoRa(CSS SF7-12)/AX.25 packet/HF-NVIS(ARDOP/JS8Call)/acoustic + DTN RFC9171 store-carry-forward + chunk-to-MTU+EC+compress.
- Refinement Round 13 — trust/consensus model — 4-layer (local content+sig verify → ≤9-node Raft/weighted-BFT directory → CRDT merge+HLC+gossip → H(pubkey)+signed-expiring-invite+pledge Sybil cost); no global consensus; closes Component 4 gap.
- Refinement Round 12 — interop adapter model — one content-addressed canonical form (CID+Hypercore+CRDT) + drop-in per-network adapters + signed pubkey↔native identity mapping; closes Component 3 gap.
- Refinement Round 11 — proximity carriers — Wi-Fi Aware(NAN)/Wi-Fi Direct/BLE5/AWDL/UWB(802.15.4z)/NFC with Publish-Subscribe + proximity-detection rule + PAKE over proximity link.
- Refinement Round 10 — ICE-lite orchestration — candidate types (host/srflx/relay/peer-reflexive) + RFC8445 priority formula + checklist/nomination + consent-freshness + Ta/Tr/per-rung timers + re-gather on roaming.
- Refinement Round 9 — seed directory/rendezvous — capped ~2k consent-based signed Merkle log + Raft among small authority set + deficit weight=1/(served+1) + TTL GC + CP fallback to cached/OOB.
- Refinement Round 8 — OOB invite floor — `chaps:<b32(payload)>.<ed25519 sig>` token (endpoints[]+pubkey+expiry+nonce) across QR/NFC/typed-SAS/BLE/sneakernet + offline verify + PAKE + key pinning.
- Refinement Round 7 — DPI circumvention — 7-rung camouflage ladder (TLS443/domain-front→wss→obfs4→snowflake→shadowsocks/Reality→Tor/I2P→DNS-tunnel) + ALPN fallback + active-probe resistance + Noise race.
- Refinement Round 6 — TURN/relay deep dive — Allocate/Permission/Channel + TURN-REST creds + UDP/TCP/TLS-443, relay-as-bootstrap+DCUtR promotion, EWMA pool ≥2 + health-check/evict, padding/cover-traffic.
- Refinement Round 5 — hole-punching deep dive — simultaneous-open QUIC punch, iroh endpoint IDs+roaming, libp2p DCUtR relay→direct promotion, 2-STUN NAT-type detection, birthday-paradox port prediction.
- Refinement Round 4 — discovery cascade + invite floor — 5-step bootstrap (compiled seeds→DNS seeds→relay-discovery→mDNS→QR) + gossip mesh + H(pubkey) Sybil resistance; closes Component 1 open gap.
- Refinement Round 3 — hardest NAT + relay tail — CGNAT/double/symmetric/UDP-blocked/DNS-blocked/captive/DPI/IPv6-only resolution matrix + ≥2-relay pool + TCP/443 fallback + OOB floor.
- Refinement Round 2 — OS/arch portability matrix — single-artifact no-dep build matrix (Win/mac/Linux/BSD/Android/iOS/OpenWrt/MCU/WASM) + runtime capability-probe + copyparty 4-variant zeroconf announce.
- Refinement Round 1 — ICE-style ladder — 8-rung zero-config connectability ladder (mDNS→IPv6→port-map→STUN→QUIC-punch→TURN→relay-discovery→OOB invite) + copyparty portability + env detection.
- Round 1 — airpaste, polo, dns-discovery, discovery-channel, nostr — mDNS/DNS/multi-carrier discovery atoms; discovery-channel = the pluggable interface; Nostr = signed open-relay carrier.
- Round 2 — libutp, dn42, berty, aether, freifunk (+6 dead marked) — connectability: uTP/LEDBAT, dn42 BGP overlay VPN, berty libp2p+OrbitDB+BLE/mDNS+rdvp, aether self-moderation, freifunk router-mesh.
- Round 3 — copyparty, databag, BiglyBT, IPNS, PeerCDN — interop: multi-protocol server, federated key-identity, BitTorrent+I2P, self-certifying naming (DNSLink), tracker-vs-data CDN with origin fallback.
- Round 4 — ceph, tahoe-lafs, etcd, zerotier/lf, BAR paper — stability: CRUSH/Paxos self-healing, least-authority erasure coding, Raft, PoW-weight+reputation+oracles+pulses, Byzantine-Altruistic-Rational model (≤(n−2)/3).
- Round 5 — k-rpc, k-bucket, Mainline DHT, i2p — discovery DHT: KRPC iterative walk, XOR k-bucket + arbiter hook, BEP-5 token/implied_port anti-Sybil, I2P Sybil-resistant netDb.
- Round 6 — n2n, meshbird, go-peer, perlin/noise, GNUnet — connectability: supernode/community VPN, seed-based overlay, PQ+store-forward lib, Kademlia+AEAD Go stack, pluggable-transport + R5N BFT DHT + pubkey routing.
- Round 7 — friendica, bridgy, pleroma, nntpchan, twister — interop: multi-protocol hub, per-silo bridge→ActivityStreams, actor inbox/outbox, NNTP store-and-forward signed posts, blockchain+DHT+torrent 3-overlay.
- Round 8 — noms, hyperdb, hidden-lake, Paxos, Raft — stability: content-addressed versioned store + prolly-tree diff, P2P DB batches/diff/txns, QB cover-traffic + PQ, Paxos 2f+1 safety-over-liveness, Raft leader election + log replication.
- Round 9 — dhtkv, Chord, Koorde, Pastry, Kademlia — discovery DHT algorithms: BEP-44 KV, Chord finger table O(log N), Koorde de Bruijn degree-optimal, Pastry prefix+leaf set+proximity, Kademlia XOR + α-parallel.
- Round 10 — telehash, BATMAN, OLSR, Netsukuku, P2PRIV — connectability mesh routing: e3x+blockname, OGM flooding map-less, MPR link-state, QSPN fractal+ANDNA, P2PRIV parallel cloning-cascade anonymity.
- Round 11 — urbit, solid, radicle, socialhome — interop identity/data/code: Azimuth identity+OS, Solid Pod/WebID/ACL, Radicle gossip+Noise+Git COBs, Socialhome ActivityPub+Diaspora.
- Round 12 — databag, ZeroNet, Freenet Ghost Keys, okTurtles — interop federated/naming: key-identity+TURN messenger, DHT+signed manifest+pubkey web, anonymous Ghost Key, blockchain DNS+login.
- Round 13 — Filebase, Polybase, Coda, Arvados, Elliptics — stability storage/provenance: S3-compat backend, Firebase-like DB, RVM disconnected FS, content-addressed Keep+CWL, consistent-hash object store.
- Round 14 — multidat, multidrive, torrent-discovery, magnet-uri, peerflix — discovery multi-feed/unified: multi-dat/drive managers, tracker+DHT+LSD unified discovery, magnet URI, magnet→stream.
- Round 15 — utp-native, rtsp-server, rtsp-stream, airplay-server, node-castv2 — connectability uTP/RTSP/AirPlay/Cast: hole-punch socket API, RTSP server/mux, AirPlay/RAOP, CASTV2 over TLS+mDNS.
- Round 16 — twister-core, nntpchan, awesome-peer-to-peer, awesome-p2p, awesome-network-js — interop overlays/lists: blockchain+DHT+torrent, NNTP signed store-forward, P2P/PJS reading indices.
- Round 17 — trystero, signalhub, replicator, peervision, riffle — discovery serverless/signaling: Nostr-relay WebRTC, redundant signalhub, discoveryKey announce/lookup, flat-merkle stream, mixnet.
- Round 18 — dumbpipe, vdo.ninja, chitchatter, simple-peer, webtorrent — connectability QUIC/WebRTC: iroh QUIC hole punch+relay, signaling-vs-media split, tracker-as-signaling, duplex-stream WebRTC, hybrid WebRTC+BitTorrent.
- Round 19 — js-ipfs, ipld, multiformats, orbitdb, hashbase — interop IPFS/content-addressing: modular IPFS+libp2p, IPLD, multihash/addr/codec/base, CRDT+IPFS DB, Dat seed host.
- Round 20 — maidsafe, autonomi, hyphanet/fred, hypercloud, sciencefair — stability self-healing/darknet: XOR routing+RUDP+NAT+gossip, close-group consensus, Freenet datastore, ownership-proof daemon, signed append-only feeds.
- Round 21 — Gnutella, OverSim, Chord, Kademlia, Pastry — discovery unstructured/DHT/sim: flooding+TTL+ultrapeer+QRT, OMNeT++ sim, ring/finger, XOR k-buckets, prefix+PNS.
- Round 22 — NAT-PMP, UPnP, STUN, TURN, ALG — connectability NAT traversal: UDP 5351 lease mapping, SSDP+SOAP IGD, server-reflexive candidates, encrypted relay, ALG payload mangling.
- Round 23 — Koorde, Kad_network, CAN, peervisionary, newnode — discovery DHT/CDN: degree-optimal de Bruijn, Mainline BEP-5, d-torus CAN, mDNS+stream, DHT+uTP+merkle CDN.
- Round 24 — B.A.T.M.A.N, OLSR, Guifi.net, NYC_Mesh, P2PRIV — connectability mesh: L2 OGM next-hop, MPR link-state, qMp/BGP community mesh, OSPF+Pi, P2P onion VPN.
- Round 25 — ipfs, gun.eco, Micropub, OStatus, POSSE — interop IPFS/CRDT/IndieWeb: Kubo/Helia/Boxo, Gun graph CRDT, Micropub CRUD+IndieAuth, OStatus stack, POSSE.
- Round 26 — sia, storj, moosefs, xtreemfs, XAM — stability erasure/object/retention: RS-coded contracts, S3+satellite, master/chunkserver+snapshots, WAN replication, XSet data+metadata.
- Round 27 — libp2p, QUIC, WebTransport, nostr, hypercore — discovery stack: modular transports+mux+holepunch, 1-RTT QUIC, cert-hash WebTransport, signed relays, signed append-only logs.
- Round 28 — go-peer, telehash, webcat, hyperirc, hypervision — connectability anon/mesh/pipes: PQ-anon F2F, e3x mesh, GitHub-key+signalhub pipe, hypercore IRC mirror, viewer-mesh TV.
- Round 29 — homebase, dat-js, lens, ActivityPub, WebSub — interop hosting/federation: hyper→HTTP, browser dat, JATS viewer, AP actors+inbox, hub pub/sub.
- Round 30 — i2p.syndie, dat-now, blecat, torrent-mount, torrent-stream — connectability: anon I2P forum, dat→HTTP versioned, BLE pipe, magnet→FS, on-demand torrent engine.
- Round 31 — elliptic, libsodium, bitcore, bitcore-lib, handshake — interop crypto/naming: JS ECC, NaCl fork, Bitcoin P2P+wallet, JS Bitcoin lib, decentralized root DNS+CA.
- Round 32 — reticulum, meshcore, openssh, openwrt, dd-wrt — connectability mesh/routers: crypto multi-hop (no IP), LoRa hybrid routing, SSHv2, OpenWrt/DD-WRT firmware. (6 dead links marked DEAD.)
- Round 33 — yacy, geocode-wifi, wifi-triangulate, dat-ecosystem, boxo/chunker — discovery search/geo/CDC: P2P search index, WiFi geolocation, Dat content-addressed data, buzhash/rabin CDC.
- Round 34 — indieauth, indieweb, microformats, webmention, URI — interop identity/data/addressing: OAuth2 URL-identity, domain-as-identity, mf2 JSON, cross-site mentions, RFC3986 URN/URL.
- Round 35 — sia-live, CacheP2P, etcdjs, awesome-blockchains, awesome-decentralized — stability verifiable/mirrors/coord: 10-of-30 RS+proofs, browser mirrors, etcd failover client, block/Merkle/PoW primer, dapp list.
- Round 36 — awesome-dat, awesome-ipfs, webtorrent-clones, decentralized-web, decentralized-systems — discovery reading lists: Dat/IPFS/WebRTC-app indices, federated-vs-P2P-vs-local-first taxonomy.
- Round 37 — onionshare, slskd, tribler-spec, instant.io, dat-cp — connectability: Tor onion share, Soulseek daemon (5030/5031/50300), Tor-over-UDP onion routing, WebTorrent browser transfer, zero-config Dat copy.
- Round 38 — indieweb AP, WebSub, indiewebify, projects, Kerberos — interop protocols/onboarding: AP actors+inbox, hub pub/sub, setup levels, project catalog, KDC tickets.
- Round 39 — Paxos, go-btfs, ipp-printer, CellSol, FirmAE — stability consensus/storage/firmware: Prepare/Accept majority quorum, DePIN SPs+BTTC, IPP/mDNS printer, solar LoRa mesh, firmware emulation.
- Round 40 — pleroma, scuttlebutt, okturtles, bitmessage, redecentralize — interop AP/SSB/naming/mail: AP inbox/outbox, signed feeds, DNSChain+DPKI, metadata-hiding PoW mail, project list.
- Round 41 — fromsmash, p2p-list, jami, browserify, hypertweet — interop transfer/lists/comms/build: link transfer, P2P index, OpenDHT+SIP, browser require(), hypercore ingest.
- Round 42 — openlibernet, tor, webrtc-src, polkadot-apps, soundcloud-archiver — interop mesh/Tor/WebRTC/.dot: zeroconf crypto mesh, onion routing, browser P2P, .dot sandbox apps, silo→dat archive.
- Round 43 — decentralizedweb-summit, protocol.ai×2, sneakernet DEAD, saft DEAD — interop movement/storage-proofs: content-addressing rationale, Proof-of-Replication, Power-Fault-Tolerance. ALL 242 URLs now covered or DEAD.
- Round 12 — GenosDB, assassin, PBFT, CRDT, Sybil — stability: browser P2P graph DB (Nostr+WebRTC+ACL+HLC), web-worker DB, PBFT 3f+1 3-phase, CRDT join-semilattice, Sybil costly-resource.
- Round 13 — perkeep, CAN, CAS, Kad, cl.snix — discovery content-addressing: personal CAS, CAN coordinate zones+greedy routing, CAS hash/dedup/immutability, Kad provider-refresh DHT, cl.snix thin.
- Round 14 — Reticulum, Meshtastic, MeshCore, disaster-radio, bitchat — connectability mesh: heterogeneous-carrier crypto stack, LoRa mesh, embedded multi-hop roles, solar disaster mesh, BLE+Nostr hybrid.
- Round 15 — RetroShare, qaul, secushare, cryptor — interop F2F/overlay: GPG web-of-trust + DHT proxy + turtle, BLE/WiFi mesh + sim, GNUnet+PSYC + rendezvous, decoy/0-pattern overlay.
- Round 16 — mutex, data-token, Filecoin PoS, quorum, SAFT — stability: distributed mutex auto-release, compute-to-data access control, PoRep/PoSt pledge+slashing, quorum intersection/availability, SAFT incentives.
- Round 17 — dht-rpc, airswarm, multicast-dns, node_mdns, bonjour — discovery mDNS/DHT libs: NAT-detect+token DHT RPC, mDNS swarm, low-level mDNS, native advertise/browse, pure-JS Bonjour.
- Round 18 — OpenSSH, c-toxcore, QUIC, SCTP, Jami — connectability secure transports: SSH-2, libsodium+DHT messenger, QUIC 1-RTT/0-RTT+migration, SCTP/DTLS/ICE data channel, OpenDHT+ICE-candidate signaling.
- Round 19 — ssb-db, ipfs-social-proof, SSB, Cwtch, ActivityPub — interop: append-only feeds+gossip+mDNS+pubs, IPFS identity+proof, follow-graph anti-spam, Tor onion+untrusted-relay groups, actor inbox/outbox+WebFinger+HTTP Sigs.
- Round 20 — awesome-storage, awesome-db, Sia, Storj, Resilio — stability: PoRep/PoSt taxonomy, CRDT+SQLite DB catalog, Sia RS 10-of-30 + indexer, Storj S3-compatible, Resilio sync+identity bridge.
- Round 21 — discovery-swarm, hash-to-port, network-address, hyperdiscovery, libp2p taxonomy — discovery: join(key)→mesh, deterministic port, local-addr, content-hash→swarm, rendezvous/mDNS/DHT taxonomy.
- Round 22 — libutp, Syncthing, croc, filepizza, Dat — connectability transfer: uTP/LEDBAT, sync UX+importance, PAKE+relay+QR (gold standard), WebRTC browser, Hypercore live sync.
- Round 23 — IndieWeb, microformats, Webmention, IndieAuth, WebSub — interop building blocks: domain-as-identity+POSSE, mf2 structured data, webmention notify, URL sign-in, hub pub/sub.
- Round 24 — Gluster, LizardFS, BeeGFS, MooseFS, XtreemFS — stability self-healing FS: replication+EC+heal, EC+replicas+geo, metadata/storage split, metalogger HA + auto-heal, Paxos-lease replica consistency.
- Round 25 — m-ld, GunDB, hyperpipe, hypercore-archiver, OverSim — discovery/CRDT/sim: CRDT live-info, graph DB, hypercore pipe, multi-feed archiver+swarm, OMNeT++ overlay sim.
- Round 26 — simple-websocket, bittorrent-dht, bittorrent-protocol, bittorrent-tracker, hyperdrive-http — connectability transports: WS duplex, BEP-5/44 DHT, wire protocol+BEP-10, HTTP/UDP/WS tracker, hyperdrive-over-HTTP.