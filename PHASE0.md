# Phase 0 — the connectability ladder (prove it on two real devices)

Goal: `connect(peer) → { rung, transport }` that races the 8-rung ICE-style ladder
(SPEC R1–8) and returns the first that connects, within a ~20s budget. **This is the one
thing that can kill the project; nothing else is built until it passes on two real devices
on two different networks.**

## The 8 rungs (SPEC R1)
1. mDNS / same-LAN (1.5s)
2. IPv6 link-local (1.5s)
3. UPnP/NAT-PMP/PCP port-map (2s)
4. STUN/ICE host+server-reflexive (3s)
5. QUIC/WebTransport hole-punch (DCUtR/iroh) (4s)
6. TURN relay
7. Nostr/MQTT/DHT rendezvous (broker)
8. QR / NFC out-of-band (air-gap floor)

Rungs 1–5 race concurrently; 6–8 are fallbacks. Total ~20s then "relay-only".

## What "done" means for Phase 0
- `ladder.connect(invite, {expectedPeerFp})` returns `{ rung, transport }` on the first success.
- `rung_reached` metric emitted per attempt (local only, R24).
- Proven on: same LAN (rung 1), a phone on cellular (rung 4/6), and a QR exchange (rung 8).
- **Kill criterion:** a brand-new device on a hostile network cannot reach a peer with zero
  config ⇒ the design is wrong; fix here before any storage code.

## Build order (smallest first)
1. `src/ladder.ts` — rung registry + race/timeouts + `rung_reached`. Real transports: the
   ones Trystero gives (local + Nostr = rungs 1/7) and QR (rung 8, via invite). Others are
   stubs that report "unavailable" (shortcut: real mDNS/STUN/TURN/QUIC transports land in
   Phase 1 when the native node is built; the ladder logic is complete and tested now).
2. `test/ladder.test.ts` — 3 cases: first-rung wins, all-unavailable→relay, timeout escalates.
3. Two-device manual run (this is the real Phase 0 gate; the unit test is necessary but not sufficient).

## Status
- [x] ladder.ts skeleton + race + rung_reported
- [x] unit test (3/3 pass: first-rung, all-unavailable→null, rung_reported)
- [x] Termux run path: `./run.sh <selftest|serve|join|test>` + `src/cli.ts`
- [ ] two-device run on LAN
- [ ] two-device run across CGNAT/cellular
- [ ] QR (rung 8) exchange

## Run in Termux
```
pkg install nodejs
git clone <repo>
cd project-from-resource
./run.sh selftest      # ladder self-check
./run.sh serve 8080    # local server → http://localhost:8080 (health /invite /)
./run.sh join <token>  # race the ladder against an invite
./run.sh test          # full unit suite
```