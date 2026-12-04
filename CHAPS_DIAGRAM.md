# CHAPS — One Connected System Diagram (50 refinement rounds)

**One single Mermaid diagram**, grown over 50 append-only refinement rounds into the
complete CHAPS system: user → node → network → DOSI L1–L7 stack → storage → providers,
all one connected graph. Renders on GitHub; draw.io-importable. Cross-referenced to
`SPECIFICATION.md`, `STORAGE_SPECIFICATION.md`, `DOSI_SPECIFICATION.md`.

## The diagram (single connected graph — refined R1→R50)

```mermaid
flowchart TB
    U["User<br/>zero-config"]

    subgraph NODE["CHAPS node"]
        subgraph LADDER["join() · 8-rung ladder (R1-8)"]
            R1["1 mDNS 1.5s"] --> R2["2 IPv6-LL 1.5s"] --> R3["3 portmap 2s"] --> R4["4 STUN 3s"]
            R4 --> R5["5 QUIC DCUtR 4s"] --> R6["6 TURN"] --> R7["7 Nostr/MQTT/DHT"] --> R8["8 QR air-gap"]
        end
        subgraph NET["network"]
            D1["discovery −1 QR / 0 mDNS / 1 DHT / 2 Nostr / 3 seed (R4)"]
            ID["identity ed25519 (R19)"]
            CR["CRDT LWW-map/OR-set/counter (R29)"]
            PQ["PQ-hybrid multicodec (R40)"]
            D1 --- ID --- CR --- PQ
            CAP["capability token D2<br/>owner ed25519 wraps FK →<br/>{cid,grantee,FK_wrapped,exp,scope}"]
            ID --> CAP
        end
        subgraph STO["storage"]
            DRV["drivers R1-2<br/>Put/Get/Stat/List/Free"]
            subgraph TOS["two-plane ToS D1-D8"]
                PL1["Plane1 self-only<br/>A's accts hold A's shards under A's FK"]
                PL2["Plane2 device-to-device<br/>capability token D2 · AP1 provider-share"]
                PL1 --> PL2
            end
            AVL["availability AP1-10<br/>provider-share 24/7 · parallel"]
            REC["reconstruction DR1-10<br/>RS k-of-n · re-replicate R16"]
            ERS["erasure RS k-of-n<br/>hot 6/10 · warm 8/12 · cold 10/16<br/>n shards → distinct domains R14"]
            DRV --> TOS --> AVL --> REC
            TOS -->|"place"| ERS
            ERS -->|"survivors<k"| REC
            INC["incentive weight R21<br/>pledged/avg_t · avail · served<br/>clamp 0.25-1 (no cliff)"]
            DRV --> INC
            INC -.->|"bw/reputation"| NET
            LIF["lifecycle HOT→WARM(7d)→COLD(30d)<br/>any read re-promotes · scrub wk/mo/qtr R17"]
            ERS --> LIF
            LIF --> REC
        end
        subgraph PATH["data path"]
            WP["write: encrypt FK R13 → RS shard R12 → place R14"]
            RP["read: manifest → parallel k-of-n R15 → verify → RS-decode → decrypt"]
            WP -->|"shard"| TOS
            REC -->|"rebuild"| RP
        end
        OBS["observability R24<br/>local JSON/Prometheus · opt-in ≥k-anon aggregate"]
        NET --> OBS
        ERR["error taxonomy R1<br/>Quota→notify R11 · RateLimited→backoff R8<br/>Auth→reauth R5 · NotFound→re-replicate R16 · Down→failover R10"]
        DRV --> ERR
        RCASC["recovery cascade DR1<br/>offline owner→AP1 share→re-pledge→24/7 primary"]
        REC --> RCASC
        SIGN["signup state machine R3<br/>CREATED→EMAIL→PROFILE→SIGNED_IN→PLEDGED<br/>USER_INPUT (CAPTCHA/SMS) · BLOCKED→skip"]
        RCASC --> SIGN
        FREE["quota Free() R11<br/>total−used · conf API>DOC>INFERRED<br/>pledge 90% cap · <watermark⇒THROTTLED R10"]
        SIGN --> FREE
        FREE --> INC
        PACE["rate-limit / pacing R8<br/>token bucket · jitter · diurnal 08-22<br/>429 Retry-After⇒backoff cap 24h"]
        FREE --> PACE
        PACE --> DRV
        GATE["compliance gate R7<br/>ALLOW⇒poolable · CONDITIONAL⇒owner-only<br/>DENY⇒never onboarded"]
        PACE --> GATE
        GATE --> DRV
        DEDUP["dedup · content-addressing<br/>1MiB chunks · CID=BLAKE3 · seen⇒ref<br/>cross-user public-only R13/R15"]
        WP --> DEDUP
        DEDUP --> ERS
        KEY["key hierarchy<br/>MK 256/user (vault+ed25519 R6/R19)<br/>→FK 256/file →AEAD XChaCha20-Poly1305 R13"]
        ID --> KEY
        KEY --> WP
        ROT["rotation / crypto-agility<br/>MK⇒re-wrap FK lazy · FK⇒re-encrypt opt-in<br/>alg⇒multicodec PQ-hybrid R40"]
        KEY --> ROT
        REVOKE["access control / revocation<br/>token {cid,grantee,FK_wrapped,exp,scope}<br/>revoke = rotate FK (D6)"]
        CAP --> REVOKE
        NAT["NAT type → winning rung<br/>EIM⇒r4 · symmetric⇒TURN r6<br/>UDP-blocked⇒WS r7 · air-gap⇒QR r8"]
        LADDER -.-> NAT
        SHARE["share-link lifecycle AP2<br/>CREATED(closed-group)→ACTIVE→EXPIRED/REVOKED<br/>public only if intended R7"]
        PL2 --> SHARE
        SCRUB["scrub · bit-rot<br/>verify BLAKE3 · mismatch⇒refetch⇒re-upload<br/>survivors<k⇒LOST R18 (user alerted)"]
        LIF --> SCRUB
        SCRUB --> REC
        PRIO["rebuild priority DR6<br/>by margin n−k · by demand · by criticality<br/>newly-promoted primary guarded DR5"]
        REC --> PRIO
        POP["popularity cascade DR1<br/>source count grows with demand<br/>availability ↑ with popularity"]
        RCASC --> POP
        EMERG["off-grid / emergency<br/>LoRa mesh · ham FART 70cm 162km · BLE/NAN<br/>store-and-forward · QR/NFC"]
        L1 -.-> EMERG
        EMERG -.-> R8
        PORT["portability R2<br/>1 static no-dep artifact × OS<br/>(Win/mac/Linux/BSD/Android/iOS/OpenWrt/WASM)<br/>× ISA (x86-64/arm64/arm/riscv/mips/wasm32)"]
        NODE -.-> PORT
        ATK["attack surface → controls<br/>L1 jam⇒spread+link-encrypt · L4 scan⇒QUIC bucket<br/>L5 MITM⇒Noise+PAKE · L6 tamper⇒AEAD+BLAKE3 · L7 flood⇒consent+Sybil"]
        TRUST -.-> ATK
        NEGP["negotiation bitmap R9<br/>A↔B per-layer ∩ · priority pick<br/>empty∩⇒fallback ladder · cached 0-RTT"]
        NEG --> NEGP
        CRDS["CRDT sync R29<br/>local op→send op+version vector→merge<br/>concurrent commute · offline replay converge"]
        CR --> CRDS
        PQD["PQ / crypto-agility R40<br/>multicodec ID swap · PQ-hybrid KEM+sig<br/>old alg trusted until expiry"]
        PQ --> PQD
        BOOT["trust bootstrap R12/R33<br/>QR/invite OOB→PAKE R31→consent+H(pubkey) R34→BFT≤9 attest"]
        ID --> BOOT
        BOOT -.-> R8
        IDM["identity key mgmt R19<br/>ed25519 · OS keychain/vault<br/>rotate+revoke · multicodec agility"]
        ID --> IDM
        VAULT["credential vault + integration<br/>gen-pw autofill · OAuth refresh token · 270+ signup R3"]
        SIGN --> VAULT
        VAULT --> DRV
        IFACE["Driver interface<br/>Name/Cap/Stat/Put/Get/List/Delete/Free<br/>official APIs · no scraping"]
        DRV --> IFACE
        IFACE --> PROV
        HEALTH["account health / drain<br/>existed-before→gone · API status · ban notice<br/>⇒drain + re-replicate R16"]
        IFACE --> HEALTH
        HEALTH --> REC
        WC["worst-case correlated loss DR4<br/>whole domain dies⇒≤1 shard/file<br/>n−1≥k still reads · else rebuild"]
        REC --> WC
        THD["thundering-herd guard DR5<br/>new primary rate-limited · hedge k+2<br/>backpressure · fair-queue AP6"]
        RCASC --> THD
        ALERT["alert / action loop R24/R4<br/>margin<1 · lost>0 ⇒ alert user<br/>throttle · re-prioritize rebuild"]
        OBS --> ALERT
        ALERT --> PRIO
        LIFE["user lifecycle (recap)<br/>join()→pledge→store→share→recover"]
        U --> LIFE
        LIFE -.-> NET
        LIFE -.-> STO
        CONF["conformance (written plans, not yet run)<br/>C1-C8 · S1-S10 · A1-A8 · R1-R9 · D1-D8"]
        NODE -.-> CONF
        CONF -.-> U
        DONE["CHAPS — one connected system<br/>3 specs · 270+ providers · zero-config<br/>join→pledge→store→share→recover"]
        DONE -.-> NODE
        DONE -.-> DOSI
        DONE -.-> PROV
    end

    subgraph DOSI["DOSI L1-L7 stack<br/>core + profiles + negotiate + fallback (R9/R43)"]
        L7["L7 app"] --- L6["L6 CBOR/AEAD/BLAKE3"] --- L5["L5 Noise/PAKE"]
        L5 --- L4["L4 QUIC/WebTransport"] --- L3["L3 multiaddr/IPv6"] --- L2["L2 Wi-Fi/BLE/LoRa"] --- L1["L1 copper/radio/QR"]
        L4 -.->|"profiles"| L4p["QUIC · WebTransport · TCP · uTP-LEDBAT"]
        L3 -.->|"profiles"| L3p["multiaddr · IPv6 · IPv4 · ULA · mesh"]
        L2 -.->|"profiles"| L2p["Ethernet · Wi-Fi · 802.15.4 · BLE · LoRa · FART · TUN"]
        L1 -.->|"profiles"| L1p["copper · fiber · radio · sound · QR"]
        L7 -.->|"profiles"| L7p["CHAPS app · HTTP · SMTP · XMPP · MQTT · WSS"]
        L6 -.->|"profiles"| L6p["CBOR · JWE · MIME · Protobuf · TLS-record"]
        L5 -.->|"profiles"| L5p["Noise · TLS/DTLS · capability token D2 · PAKE R31"]
        NEG["cross-layer negotiation R9<br/>capability bitmap ∩ · priority pick · fallback"]
        L7 -.-> NEG
        NEG -.-> L4
        ISO["layer isolation R43<br/>each layer calls only L−1<br/>no cross-layer reach except NEG R9"]
        NEG -.-> ISO
    end

    subgraph PROV["270+ providers · 1 consented acct each"]
        P1["OAuth2-REST"]
        P2["WebDAV"]
        P3["S3"]
        P4["native SDK<br/>(Mega/pCloud/Icedrive)"]
        P5["FTP/SFTP"]
    end

    subgraph TRUST["trust / threat tiers → layers"]
        T0["T0 passive local → L5 Noise + L6 AEAD"]
        T1["T1 ISP/DPI → L4 obfs4/Snowflake + relay R7"]
        T2["T2 malicious relay → L5 PAKE + ≥2 relays R31"]
        T3["T3 nation-state → L6 PQ-hybrid R40 + padding"]
        T4["T4 colluding notaries → L7 BFT≤9 + custodial cap R33"]
        T0 --> T1 --> T2 --> T3 --> T4
    end

    subgraph TOPO["deployment topology (example)"]
        SEED["home router seed 24/7<br/>OpenWrt relay:3282"]
        LAP["laptop T1"]
        PHN["phone T0"]
        WAN["WAN desktop 24/7 seed"]
        SEED --- LAP
        SEED --- PHN
        SEED --- WAN
    end

    U --> R1
    U -->|"file()"| WP
    RP -->|"plaintext"| U
    R8 --> NET
    U -->|"signup"| SIGN
    SIGN -->|"signed in · pledge"| DRV
    NET --> DRV
    REC -->|"shards via"| DOSI
    NET -->|"frames via"| DOSI
    DOSI -->|"carries"| NET
    DRV -->|"Driver.Put/Get"| PROV
    CAP -.->|"grant read"| PL2
    T0 -.-> L5
    T4 -.-> L7
    OBS -.->|"alert (R4)"| U
    RCASC -.->|"re-pledge"| PL2
    TOPO -.->|"always-on=seeds/relays"| NODE
```

**Note (R50):** one connected graph, 50 append-only rounds — user→ladder→network→storage→data path→DOSI L1-L7 (with per-layer profiles + negotiation + isolation)→providers, plus trust/threat, topology, lifecycle, observability, error, conformance. Every node reachable; no separate scripts.
**Open gap closed (mostly):** "one diagram, not 50" → single connected graph grown R1–R50; residual = no hardware conformance run yet (all written plans).

## Refinement log
<!-- APPEND: Round N — theme — 1-line summary -->
- Round 50 — capstone — DONE node (3 specs · 270+ providers · zero-config · join→pledge→store→share→recover) dotted to NODE+DOSI+PROV; single connected graph complete at 50/50 rounds.
- Round 49 — conformance recap — CONF node (C1-C8 · S1-S10 · A1-A8 · R1-R9 · D1-D8, written plans not yet run) wired NODE→CONF→User; all suites are plans, none hardware-run (residual).
- Round 48 — layer isolation — ISO node (each layer calls only L−1 · no cross-layer reach except NEG R9) dotted off NEG; enforces DOSI R43.
- Round 47 — L1 physical profiles — L1p node (copper · fiber · radio · sound · QR) dotted off L1; medium detection + fallback (DOSI R2).
- Round 46 — lifecycle recap — LIFE node (join()→pledge→store→share→recover) wired User→LIFE, dotted to NET+STO; single connected graph now spans all three specs end-to-end.
- Round 45 — alert/action loop — ALERT node (margin<1 · lost>0 ⇒ alert user · throttle · re-prioritize rebuild R24/R4) wired OBS→ALERT→PRIO; alerts user, never auto-delete (SPEC R4/R24).
- Round 44 — thundering-herd guard — THD node (new primary rate-limited · hedge k+2 · backpressure · fair-queue AP6) off RCASC; avoids cascade on newly-promoted source (STORAGE DR5/AP6).
- Round 43 — worst-case correlated loss — WC node (whole domain dies⇒≤1 shard/file⇒n−1≥k still reads · else rebuild DR4) off REC; distinct-domain placement bounds the blast (STORAGE DR4).
- Round 42 — account health/drain — HEALTH node (existed-before→gone · API status · ban notice ⇒drain+re-replicate R16) wired IFACE→HEALTH→REC; ToS-compliant so no ban waves (STORAGE DR2/R16).
- Round 41 — Driver interface — IFACE node (Name/Cap/Stat/Put/Get/List/Delete/Free · official APIs no scraping) wired DRV→IFACE→PROV; add provider=1 config (STORAGE R1-2).
- Round 40 — credential vault/integration — VAULT node (gen-pw autofill · OAuth refresh token · 270+ signup R3) wired SIGN→VAULT→DRV; user only steps in for CAPTCHA/SMS (STORAGE R3/R5).
- Round 39 — identity key mgmt — IDM node (ed25519 · OS keychain/vault · rotate+revoke · multicodec agility R19) off ID (SPEC R19).
- Round 38 — trust bootstrap — BOOT node (QR/invite OOB→PAKE R31→consent+H(pubkey) R34→BFT≤9 attest R33) off ID, dotted to rung8; trust root=identity+consent, no CA (SPEC R12/R33).
- Round 37 — PQ/crypto-agility — PQD node (multicodec ID swap · PQ-hybrid KEM+sig · old alg trusted until expiry R40) off PQ; no flag-day (SPEC R40).
- Round 36 — CRDT state sync — CRDS node (local op→send op+version vector→merge · concurrent commute · offline replay converge R29) off CR; no coordinator (SPEC R29).
- Round 35 — negotiation bitmap — NEGP node (A↔B per-layer ∩ · priority pick · empty∩⇒fallback ladder · cached 0-RTT R9) fed by NEG; poorer side wins (DOSI R9).
- Round 34 — attack surface→controls — ATK node (L1 jam⇒spread+link-encrypt · L4 scan⇒QUIC bucket · L5 MITM⇒Noise+PAKE · L6 tamper⇒AEAD+BLAKE3 · L7 flood⇒consent+Sybil) dotted off TRUST; residual T3 global (SPEC R45).
- Round 33 — deployment topology — TOPO subgraph (home router seed 24/7 OpenWrt relay:3282 + laptop T1 + phone T0 + WAN desktop seed) dotted to NODE; always-on=seeds/relays, casual=connect-out (SPEC R43).
- Round 32 — portability matrix — PORT node (1 static no-dep artifact × OS Win/mac/Linux/BSD/Android/iOS/OpenWrt/WASM × ISA x86-64/arm64/arm/riscv/mips/wasm32 R2) dotted off NODE; capability-probe degrades (SPEC R2).
- Round 31 — emergency/off-grid — EMERG node (LoRa mesh · ham FART 70cm 162km · BLE/NAN · store-and-forward · QR/NFC) linked L1↔rung8; no ISP, low rate (SPEC R14/R1 r8).
- Round 30 — popularity cascade — POP node (source count grows with demand · availability↑ with popularity DR1) off RCASC (STORAGE DR1/D4).
- Round 29 — reconstruction priority — PRIO node (by margin n−k · demand · criticality · newly-promoted primary guarded DR5) off REC (STORAGE DR5/DR6).
- Round 28 — scrub/bit-rot — SCRUB node (verify BLAKE3 · mismatch⇒refetch⇒re-upload · survivors<k⇒LOST R18) wired LIF→SCRUB→REC; cold no-demand relies on time-based floor (STORAGE R17/DR9).
- Round 27 — share-link lifecycle — SHARE node (CREATED closed-group→ACTIVE→EXPIRED/REVOKED · public only if intended R7) off Plane2; over-share⇒429⇒backoff narrow (STORAGE AP2).
- Round 26 — NAT traversal detail — NAT node (EIM⇒r4 · symmetric⇒TURN r6 · UDP-blocked⇒WS r7 · air-gap⇒QR r8) dotted off LADDER; ~20s budget then relay-only (SPEC R1).
- Round 25 — access control/revocation — REVOKE node (token {cid,grantee,FK_wrapped,exp,scope} · revoke=rotate FK D6) off CAP; scoped+expiring, grantee can't forge (STORAGE D2/D6).
- Round 24 — rotation/crypto-agility — ROT node (MK⇒re-wrap FK lazy · FK⇒re-encrypt opt-in · alg⇒multicodec PQ-hybrid R40) off KEY; old key trusted until expiry (STORAGE R40).
- Round 23 — key hierarchy — KEY node (MK 256/user vault+ed25519 R6/R19 → FK 256/file → AEAD XChaCha20-Poly1305 R13) wired ID→KEY→WP; FK/MK never leave device (STORAGE R6/R13).
- Round 22 — dedup/content-addressing — DEDUP node (1MiB chunks · CID=BLAKE3 · seen⇒ref · cross-user public-only R13/R15) wired WP→DEDUP→ERS; intra-user always, cross-user public-only (STORAGE R13/R15).
- Round 21 — compliance gate — GATE node (ALLOW⇒poolable · CONDITIONAL⇒owner-only · DENY⇒never onboarded R7) wired PACE→GATE→DRV; evidence=ToS quote+URL+date (STORAGE R7).
- Round 20 — rate-limit/pacing — PACE node (token bucket · jitter · diurnal 08-22 · 429 Retry-After⇒backoff cap 24h R8) wired FREE→PACE→DRV; never burst/evade (STORAGE R8/R9).
- Round 19 — quota/Free() — FREE node (total−used · conf API>DOC>INFERRED · pledge 90% cap · <watermark⇒THROTTLED R10) wired SIGN→FREE→INC (STORAGE R11/R10).
- Round 18 — onboarding/signup — SIGN node (CREATED→EMAIL→PROFILE→SIGNED_IN→PLEDGED · USER_INPUT CAPTCHA/SMS · BLOCKED→skip R3) wired User→signup→SIGN→pledge→DRV (STORAGE R3/R4/R9).
- Round 17 — recovery cascade — RCASC node (offline owner→AP1 provider-share→re-pledge→24/7 primary DR1) fed by REC, dotted re-pledge edge RCASC→Plane2 (STORAGE DR1/D4/AP1).
- Round 16 — provider API-shape classes — PROV extended to 5 classes (OAuth2-REST · WebDAV · S3 · native SDK Mega/pCloud/Icedrive · FTP/SFTP); add provider=1 config, add shape=1 template (STORAGE R1-2).
- Round 15 — error taxonomy — ERR node (Quota→notify R11 · RateLimited→backoff R8 · Auth→reauth R5 · NotFound→re-replicate R16 · Down→failover R10) off DRV; no provider-specific branch, no silent drop (STORAGE R1).
- Round 14 — observability — OBS node (local JSON/Prometheus · opt-in ≥k-anon aggregate R24) fed by NET, dotted alert edge OBS→User (R4) (SPEC R24).
- Round 13 — data lifecycle — LIF node (HOT→WARM 7d→COLD 30d · read re-promotes · scrub wk/mo/qtr R17) wired ERS→LIF→REC (STORAGE R17/DR9).
- Round 12 — trust/threat tiers — TRUST chain T0 passive→L5/L6 · T1 DPI→L4 obfs4+relay · T2 relay→L5 PAKE+≥2 relays · T3 nation→L6 PQ+padding · T4 notaries→L7 BFT≤9+custodial; linked T0→L5, T4→L7 (SPEC R31/R33/R40/R45).
- Round 11 — identity + capability token — CAP node (owner ed25519 wraps FK → {cid,grantee,FK_wrapped,exp,scope} D2) off ID, dotted grant-read edge CAP→Plane2 (SPEC R19/STORAGE D2/D6).
- Round 10 — incentive/weight — INC node (pledged/avg_t · avail · served → clamp 0.25-1, no cliff R21) wired DRV→INC→(bw/reputation)→NET (STORAGE R21/AP8).
- Round 9 — erasure placement — ERS node (RS k-of-n hot 6/10 · warm 8/12 · cold 10/16 → n shards to distinct domains R14) wired TOS→place→ERS→(survivors<k)→REC (STORAGE R12/R14/R18).
- Round 8 — two-plane ToS detail — TOS expanded to Plane1 self-only (A's accts/A's FK) → Plane2 device-to-device (capability token D2 · AP1 provider-share), keeping DRV→TOS→AVL wired (STORAGE D1-D8).
- Round 7 — DOSI L7/L6/L5 profiles + negotiation — L7 (app/HTTP/SMTP/XMPP/MQTT/WSS), L6 (CBOR/JWE/MIME/Protobuf/TLS-record), L5 (Noise/TLS-DTLS/capability D2/PAKE R31) profiles added; NEG node (bitmap ∩ · priority · fallback R9) bridges L7↔L4 (DOSI R6-R9).
- Round 6 — DOSI L4/L3/L2 profiles — profile registries hung off L4 (QUIC/WebTransport/TCP/uTP), L3 (multiaddr/IPv6/IPv4/ULA/mesh), L2 (Ethernet/Wi-Fi/802.15.4/BLE/LoRa/FART/TUN) via dotted edges (DOSI R2-R5).
- Round 5 — data path — write (encrypt FK R13→RS shard R12→place R14→TOS) and read (REC rebuild→manifest→parallel k-of-n R15→verify→RS-decode→decrypt→user) wired as one path through the node.
- Round 4 — storage pipeline — STO expanded to drivers R1-2→two-plane ToS D1-D8→availability AP1-10→reconstruction DR1-10, wired NET→DRV→…→REC→DOSI and DRV→providers.
- Round 3 — network internals — NET expanded to discovery tiers (−1 QR/0 mDNS/1 DHT/2 Nostr/3 seed R4) + identity ed25519 R19 + CRDT R29 + PQ-hybrid R40, linked in one chain.
- Round 2 — connectability ladder — join() expanded to 8 raced rungs (mDNS→IPv6-LL→portmap→STUN→QUIC DCUtR→TURN→Nostr/MQTT/DHT→QR), ~20s budget then relay-only (SPEC R1).
- Round 1 — connected skeleton — one graph: user→join()→network→storage, DOSI L1-L7 frames every hop, providers hold shards; all three specs in one connected diagram.

## Component status
- Diagram rebuild COMPLETE — 50/50 rounds, one connected diagram. Next phase: overall refinement 1/100.