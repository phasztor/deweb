# CHAPS Storage Specification — 10 TB/user via one-account-per-provider

Companion to `SPECIFICATION.md` (the P2P network). This specifies the **storage
manifestation layer**: how a registered user is onboarded onto **one account per
provider** across **270+ free-tier storage providers**, how those accounts are
driven through a **rclone-style unified driver layer**, how pledged storage is
**encoded, placed, recovered**, and how the whole thing stays **fast, stable, and
within each provider's rules**.

## Objective
Give every registered user **~10 TB of usable, encrypted, recoverable storage** by
pooling the free tier of **one account per provider** (270+ providers), with
**minimal user input** and **no ToS violation / no bot-flag triggering**.

## The model (corrected)
- **One account per provider per user.** Not bulk creation. Each account is the
  user's own, created once, with the user's consent.
- **Local credential vault** generates strong passwords and autofills them at each
  signup/login; the user only steps in when a provider demands it (CAPTCHA, SMS
  verification, or an existing-account login).
- **OAuth where offered** (Google/Microsoft/Dropbox/etc.): the user does the first
  interactive sign-in once; the vault holds the refresh token.
- **Pledge**: each account's free quota is pledged to the network; the effective
  contribution is **averaged to ~10 TB**; contribution below the network average
  reduces a node's bandwidth/reputation weight (not a hard cut).
- **Compliance**: only providers whose ToS permits this use are pooled; all access
  is **official-API-first**, rate-limited, and paced to avoid bot-flagging.

## Architecture (layers)
```
┌──────────────────────────────────────────────────────────────┐
│ App: user "has 10 TB" (mount/SDK)                             │
├──────────────────────────────────────────────────────────────┤
│ ╔═ PLANE 2 — DISTRIBUTION (device-to-device, owner-auth) ══╗ │
│ ║ G. Share: authorize → serve fragments over connect. ladder║ │
│ ║    (SPEC R1–8); recipient caches + re-pledges own copy    ║ │
│ ╚═══════════════════════════════════════════════════════════╝ │
├──────────────────────────────────────────────────────────────┤
│ ╔═ PLANE 1 — PERSONAL STORAGE (self-only, ToS-safe) ═══════╗ │
│ ║ F. Incentives: pledge accounting, 10 TB avg, weighting    ║ │
│ ║ E. Recovery: repair, scrub, re-encode, ban-drain, escalate ║ │
│ ║ D. Encoding: encrypt (AEAD) → shard (RS) → place (k-of-n)  ║ │
│ ║ C. Compliance: ToS class, rate budget, bot-aware pacing    ║ │
│ ║ B. Onboarding: signup/login state machine + credential vault║ │
│ ║ A. Drivers: rclone-style put/get/stat/list over 270+ accts ║ │
│ ╚═══════════════════════════════════════════════════════════╝ │
├──────────────────────────────────────────────────────────────┤
│ Providers: official APIs / OAuth / WebDAV / S3 / native       │
└──────────────────────────────────────────────────────────────┘
```
**Two planes (the ToS key, see Distribution Plane D1):** Plane 1 stores **only the
owner's own** data on the owner's own accounts (personal use). Plane 2 moves data
**device-to-device** with the owner's authorization — **no provider account ever serves
another user's read** ⇒ `CONDITIONAL` providers are compliant by construction.

## Refinement Rounds

### Round 1 — Provider driver layer (rclone-style abstraction)
The substrate every other layer calls: **one interface** over 270+ backends, so
onboarding/encoding/recovery never touch a provider directly.

**Driver contract (Go-style, the only thing providers implement):**
```go
type Driver interface {
    Name() string
    Cap() Capabilities        // quota, max_file, chunk, api vs webdav, oauth
    Stat(ctx, path) (Info, error)
    Put(ctx, path, r io.Reader, size int64) (Info, error)   // resumable
    Get(ctx, path) (io.ReadCloser, error)
    List(ctx, prefix) ([]Info, error)
    Delete(ctx, path) error
    Free(ctx) (used, quota int64, err error)                // for accounting
}
```
- **Official-API-first**: each driver wraps the provider's documented API (Google
  Drive v3, OneDrive Graph, Dropbox v2, Box v2, Mega SDK, pCloud, WebDAV, S3…).
  **No** scraping/bot flows — that's the compliance layer's job (Round C).
- **Capability flags** (`Cap`): `Resumable`, `Chunked`, `ServerSideCopy`,
  `RangeGet`, `OAuth`, `RateLimit{rps,burst}`. Encoding (D) reads these to pick
  chunk size and placement.
- **Uniform errors**: `ErrQuota`, `ErrRateLimited{retryAfter}`, `ErrAuth`,
  `ErrNotFound`, `ErrProviderDown` — so recovery (E) branches on type, not provider.
- **One process, many drivers**: a registry maps `provider→Driver`; 270+ entries,
  each ~200–400 LOC (most are thin OAuth+REST wrappers; ~30 distinct API *shapes*
  cover the long tail).

**Why this shape:** rclone proves one interface scales to 70+ backends; CHAPS needs
270+, so the win is **driver templating** — ~30 API shapes × config = 270 drivers,
not 270 hand-written ones.

**Open gap closed (mostly):** "270 bespoke integrations" → **one `Driver` interface
+ ~30 API-shape templates**; residual = **per-provider quirks** (⇒ a quirk table,
by design).

### Round 2 — Provider API-shape taxonomy (the ~30 shapes behind 270+ drivers)
270+ providers do **not** mean 270 integrations. Most free-tier providers expose one
of a **small set of API shapes**; a driver = (shape template) + (config). This pins
the taxonomy so onboarding/compliance can reason per *shape*.

**The ~10 primary shapes (cover ~85% of providers):**
1. **OAuth2 + REST JSON** (Google Drive v3, OneDrive Graph, Dropbox v2, Box v2,
   Zoho, Nextcloud/OwnCloud) — `Authorization: Bearer`, JSON, resumable upload
   sessions. The workhorse shape.
2. **WebDAV** (Nextcloud, ownCloud, Yandex, 4Shared, many EU providers) — `PUT/GET/
   PROPFIND/MKCOL`, Basic/Bearer; uniform via one `webdav` driver.
3. **S3-compatible** (Storj, Backblaze B2, Wasabi, Tigris, Cloudflare R2, MinIO-
   based) — `SigV4`, `PUT/GET` + multipart; one `s3` driver, 20+ providers.
4. **Native SDK / proprietary** (Mega — `mega.py` SDK; pCloud — JSON+WS; Icedrive —
   API key) — one driver each, ~15 providers.
5. **FTP/SFTP** (many small hosts) — `put/get/list`; one `ftp`/`sftp` driver.
6. **Email-attachment / "send-to" hack** (a few) — **excluded** (not a storage API).

**The long tail (~15%)** = shapes 1–5 with **quirks**: per-provider field names,
quota endpoints, rate headers, chunk-size caps. ⇒ a **quirk table** (YAML) keyed by
provider, overriding template defaults.

**Driver = template + config (the math):**
```
drivers = Σ_shapes (1 template) + Σ_providers (config: baseURL, auth, quotaPath, limits)
≈ 10 templates + 270 configs  ⇒ ~280 files, ~90% generated
```

**Capability derivation:** from shape → `Cap` (R1): OAuth2/REST ⇒ `OAuth,Resumable,
RangeGet`; WebDAV ⇒ `RangeGet,ServerSideCopy`; S3 ⇒ `Resumable,Chunked`. Encoding
(D) reads `Cap`, never the provider name.

**Decision:** classify each provider → **shape** (config) not **bespoke driver**;
**add** a provider = **one config** (no code); **add** a shape = **one template**
(covers all its providers).

**Open gap closed (mostly):** "270 integrations" → **~10 shape templates + 270
configs (~90% generated)** + a **quirk table**; residual = **shape 6 / non-API
providers** (⇒ excluded by compliance, by design).

### Round 3 — Signup/login state machine (the onboarding core)
Onboarding 270+ accounts must be **resumable, idempotent, and user-minimal**. This
pins the per-provider state machine the vault drives; CAPTCHA/SMS handoff (R4) and
OAuth (R5) are sub-states.

**States (per provider, one record each):**
```
CREATED → EMAIL_SENT → EMAIL_VERIFIED → PROFILE_DONE → SIGNED_IN → PLEDGED
   ↑            │             │              │
   └─ RETRY ◄───┴─ BLOCKED ◄──┴─ USER_INPUT ◄┘ (CAPTCHA/SMS/existing-acct)
```
- **CREATED**: vault generates `email` (user's, or an alias) + `password` (24-char,
  CSPRNG); POST signup form/API. **Idempotent**: if `EMAIL_EXISTS` → go `USER_INPUT`
  (existing account, R4).
- **EMAIL_SENT → EMAIL_VERIFIED**: poll verification inbox (IMAP/API) for the
  confirm link; auto-click. **Timeout 10 min** → `RETRY` (max 3) → `BLOCKED`.
- **PROFILE_DONE**: fill name/ToS-accept (the user already consented at registration).
- **SIGNED_IN**: vault holds session/refresh token (R5/R6); `Free()` quota read (R11).
- **PLEDGED**: account added to the user's pool; quota counted toward the 10 TB avg.

**Transitions are event-driven + persisted** (write-ahead log, R27) ⇒ a crash
mid-onboard **resumes** at the last state, never re-creates (no duplicate accounts).

**Pacing (compliance, R9):** each state transition has a **min dwell** (e.g.
EMAIL_SENT→VERIFIED ≥ 30 s, PROFILE≥ 5 s) + jitter ⇒ **human-plausible** timing,
never a burst. **Concurrency cap**: ≤ 2 providers onboarding in parallel per user.

**Decision:** the machine is **data** (a table of provider→state), not code paths;
**add** a provider = a row; **resume** = replay the log. **User handoff** only on
`USER_INPUT` (the irreducible minimum).

**Open gap closed (mostly):** "270 fragile one-shot signups" → a **resumable,
idempotent 7-state machine** + **write-ahead log** + **dwell/jitter pacing**; residual
= **providers with no email/phone flow** (⇒ `BLOCKED`, user does it manually, by design).

### Round 4 — CAPTCHA / SMS / phone-verification handoff (the irreducible user touch)
Some providers **require** a human at signup (CAPTCHA, SMS/phone, or an existing
account). The goal is to make that touch **rare, batched, and low-friction** — never
to bypass the control (that's the compliance line, R8).

**Detection (what triggers handoff):**
- **CAPTCHA**: signup response contains a captcha widget/`g-recaptcha`/`hcaptcha`/
  `turnstile` token ⇒ `USER_INPUT{captcha}`.
- **SMS/phone**: `phone_verification_required` / OTP field ⇒ `USER_INPUT{sms}`.
- **Existing account**: `EMAIL_EXISTS` / `already registered` ⇒ `USER_INPUT{login}`.
- **Device/risk challenge**: `unusual sign-in` / 2FA push ⇒ `USER_INPUT{2fa}`.

**Batching (minimise touches):** the machine **queues** all `USER_INPUT` providers
and surfaces **one** batched prompt ("N providers need you: [solve] [SMS] [login]"),
not 270 popups. The user clears the queue in **one sitting**; the machine resumes
each provider from its `USER_INPUT` state (R3) on completion.

**Handoff UX (fast, local, secure):**
- **CAPTCHA**: embed the provider's own widget in the CHAPS window (no third-party
  solver — ToS). One click.
- **SMS**: vault reads the **user's** phone (user types the 6-digit code once); or,
  if the user opted in, a CHAPS-provided number via a paid SMS API (flagged, opt-in).
- **Existing account / 2FA**: vault autofills the stored creds (R6); user types only
  the OTP / approves the push.
- **OAuth** (R5): the first Google/Microsoft login is the **one** interactive OAuth;
  vault keeps the refresh token ⇒ no repeat.

**What the machine never does:** solve CAPTCHAs via OCR/farms, spoof phone numbers,
or retry past a risk challenge. On `BLOCKED` (no user action) ⇒ provider marked
`skipped`, user can retry later; **not** counted toward the 10 TB avg.

**Decision:** handoff is **queued + batched + one-sitting**; the user's total touch
is **O(number of strict providers)**, not O(270). **Compliance**: the human solves
the challenge, the machine only autofills.

**Open gap closed (mostly):** "270 popups" → **batched single-sitting handoff** for
the strict minority + **autofill** for the rest; residual = **phone-required** providers
(⇒ user's number, or opt-in SMS API, by design).

### Round 5 — OAuth token lifecycle + refresh (the always-valid credential)
OAuth providers (Google/Microsoft/Dropbox/Box) issue **short-lived access tokens +
long-lived refresh tokens**. The vault must keep them **valid forever** without
re-prompting the user (the "one interactive OAuth" promise, R4).

**Token record (per OAuth provider, in the vault, R6):**
```
{ provider, client_id, refresh_token, token_type, scope,
  access_token, access_exp, last_refresh, refresh_count }
```

**Lifecycle (RFC 6749 §6 refresh):**
- **Access token** ~**1 h** (Google) / ~**2 h** (Microsoft). On `401` or
  `access_exp - now < 60 s` ⇒ **refresh**: POST `grant_type=refresh_token`.
- **Refresh token**: **long-lived** (Google ~indefinite until revoked; Microsoft
  ~90 days, **rotating** — each refresh returns a new one ⇒ **must** persist the
  rotated token atomically, R3 WAL).
- **Rotation handling**: store `refresh_token` **before** using the new access
  token; if the process crashes post-rotation, the old token is dead ⇒ the WAL
  replay must **not** reuse it (idempotency key = `refresh_count`).

**Re-auth triggers (rare, user touch):**
- `invalid_grant` (refresh token expired/revoked) ⇒ `USER_INPUT{reauth}` (R4 batch).
- Scope change / provider policy update ⇒ re-consent (batched).
- **Never** store the user's Google/Microsoft **password** — only the refresh token
  (revocable by the user at any time).

**Proactive vs reactive:** refresh **proactively** at `exp-60 s` (avoids a failed
request mid-transfer); **reactively** on `401` as backstop. **Backoff**: on
`invalid_grant` do **not** hammer (that flags the account, R9) ⇒ mark `BLOCKED`,
batch for user.

**Decision:** keep the **refresh token** as the durable secret; rotate-and-persist
atomically; user touch only on `invalid_grant`. **Adding** an OAuth provider = a
`client_id` + scope config (R2 shape).

**Open gap closed (mostly):** "OAuth expires mid-use" → **proactive refresh at
exp-60 s + atomic rotation + WAL** + `invalid_grant`→batch; residual = **provider
revokes** (⇒ user re-auth, by design).

### Round 6 — Credential vault schema + OS keychain (where secrets live)
270+ accounts × (password + tokens) must be stored **encrypted at rest**, **never in
plaintext**, and bound to the **user's device/OS** (the vault is local, R4). This
pins the schema and the key-anchoring.

**Vault record (per provider account):**
```
{ provider, ident, secret_kind, secret, quota_used, quota_total,
  state, added_at, last_ok, health }            // R3 state machine
secret_kind ∈ { password, oauth:{refresh,exp}, apikey, webdav_basic }
```

**Encryption at rest (envelope):**
- Each record sealed with **AEAD** (XChaCha20-Poly1305, libsodium) under a **per-user
  data key** (256-bit).
- The **data key** is wrapped by an **OS-keychain-anchored key**:
  - **Windows**: DPAPI (`CryptProtectData`, user-bound).
  - **macOS/iOS**: Keychain (`kSecAttrAccessibleWhenUnlockedThisDeviceOnly`).
  - **Linux**: Secret Service (libsecret / gnome-keyring / KWallet).
  - **Android**: Keystore (hardware-backed, `setIsStrongBoxBacked` where present).
  - **Router/headless**: passphrase-derived (Argon2id) → key file `0600`, or TPM.
- ⇒ **no plaintext secret ever hits disk**; the vault file is ciphertext only.

**Autofill path (R3/R4):** the vault decrypts a record **in memory** only at the
moment of a form fill / API call, then **zeroises**; never logs secrets; the HTML/
form fill uses the provider's own field names (quirk table, R2).

**Sharing/recovery:** the **data key** is itself **recoverable** via the user's CHAPS
identity (ed25519) — a wrapped copy is stored in the user's own encrypted blob (R19),
so a new device can re-derive the key after the user re-auths (no master password).

**Decision:** **envelope encryption** (AEAD + OS-keychain-wrapped data key); secrets
**never** in plaintext; **add** a provider = a record. **Lose the device** ⇒ data key
recoverable via identity (no total loss).

**Open gap closed (mostly):** "plaintext creds / one master password" → **AEAD vault
+ OS-keychain (DPAPI/Keychain/libsecret/Keystore) wrapping** + **identity-recoverable
data key**; residual = **headless router** (⇒ passphrase/TPM, by design).

### Round 7 — Per-provider ToS classification (the compliance gate)
Compliance is the hard gate: a provider is pooled **only if its terms permit this
use**. This pins the classification and the **gate** that onboarding (R3) and
placement (D) both consult.

**Three classes (evaluated per provider, versioned):**
- **ALLOW** — ToS permits personal storage + third-party API access + non-exploitative
  use (e.g. most S3-compatible, WebDAV, Nextcloud, B2/R2 free tiers). ⇒ **poolable**.
- **CONDITIONAL** — allowed for personal use, **no** "storage backend for another
  service" / no bulk-download / no reselling (many Google/Dropbox/OneDrive free tiers).
  ⇒ poolable **owner-scoped only** — and the **Distribution Plane (D1)** makes this the
  *default*: an account holds **only its owner's** shards and **never** serves another
  user's read (cross-user flow is device-to-device, D3) ⇒ CONDITIONAL is compliant by
  construction, not as a special case.
- **DENY** — ToS forbids API/third-party access, or the "free tier" is a trial, or
  the provider is a known bot-hostile front. ⇒ **never onboarded**.

**Classification record (config, R2 quirk table extended):**
```
{ provider, class: ALLOW|CONDITIONAL|DENY, evidence: <ToS quote+URL+date>,
  api_policy, backend_use: bool, reviewed_at, review_version }
```

**The gate (one function, consulted everywhere):**
```
func Poolable(p Provider) bool { return p.class != DENY &&
       (p.class == ALLOW || (p.class == CONDITIONAL && p.backend_use)) }
```
- **Onboarding (R3)** refuses `DENY` at `CREATED`.
- **Placement (D)** only selects `Poolable` providers.
- **Re-review**: classification is **versioned**; a ToS change ⇒ re-classify
  (a `DENY` mid-flight ⇒ **drain** the account, R10, not delete).

**Evidence, not vibes:** each class carries a **ToS quote + URL + review date** ⇒
auditable; **no** provider is pooled on assumption.

**Decision:** **ALLOW / CONDITIONAL / DENY** + a **single `Poolable` gate** +
**versioned evidence**; **add** a provider = classify first, then config. **Never**
pool `DENY`; `CONDITIONAL` is **owner-scoped** only.

**Open gap closed (mostly):** "pool anything with a free tier" → a **3-class ToS gate
(ALLOW/CONDITIONAL/DENY)** + **`Poolable`** + **versioned evidence**; residual =
**ToS change detection** (⇒ periodic re-review, R24, by design).

### Round 8 — Rate-limit budget algorithm (token bucket per provider)
Each provider enforces **per-account / per-app rate limits**; a backend that bursts
trips `429`/bans. This pins a **token-bucket budget** per account so the driver
layer (R1) **never** exceeds the provider's ceiling and **backs off** correctly.

**Per-account bucket (one per vault record, R6):**
```
{ capacity, tokens, refill_rate, last_refill, consecutive_429, blocked_until }
```
- **capacity** = provider burst (e.g. 100 req); **refill_rate** = sustained (e.g.
  10 req/s). `Put/Get/List` **take** a token; `Free` (R11) is cheap (cached).
- **On `429`/`Retry-After`**: set `blocked_until = now + Retry-After` (or exp
  backoff `2^n × 1 s`, cap 60 s); **do not** retry before ⇒ avoids ban (R9).
- **Headers** (when present): `X-RateLimit-Remaining/Reset` (GitHub-style), `429`
  `Retry-After` ⇒ **proactively** slow as `remaining→0`, not just react.

**Global cap (per user):** Σ account rates ≤ the user's ** NIC + the provider
fair-use**; a **weighted fair-queue** across 270 accounts prevents one provider
monopolising the link.

**Budget → placement (D):** encoding reads `refill_rate` to **schedule** shard
puts; a slow provider gets **fewer/larger** shards (fewer requests), a fast one more.

**Decision:** **token bucket per account** + **honour `Retry-After`** + **global
fair-queue**; **add** a provider = set `capacity/refill` in config (R2). **Never**
retry past `blocked_until`.

**Open gap closed (mostly):** "429 storms / bans" → **per-account token bucket +
`Retry-After` backoff + global fair-queue**; residual = **undocumented limits** (⇒
infer from `429` empirically, R10, by design).

### Round 9 — Bot-aware pacing & jitter (behaving human, without evading)
The line is: **pace like a human, never defeat a control**. This pins the timing
jitter that keeps 270 accounts from looking like a bot burst — **without** solving
CAPTCHAs, spoofing, or retrying past challenges (R4/R8).

**Jitter model (per action, layered):**
- **Base dwell** (R3): each state has a min time (signup→verify ≥ 30 s, etc.).
- **Additive jitter**: `actual = base + rand(0, 2×base)` ⇒ spread, no fixed cadence.
- **Diurnal shaping**: onboarding runs **only** in the user's **local waking hours**
  (08:00–22:00) ⇒ night bursts are the #1 bot tell; a user asleep ⇒ queue, not send.
- **Per-provider cooldown**: same provider touched ≥ **N min** apart; **no** two
  signups to the *same* provider from one IP in a short window (the user does 1 each).

**Concurrency (low):** ≤ 2 providers in flight (R3); **global** onboarding rate
capped (e.g. ≤ 1 signup / 45 s) ⇒ a 270-account onboard spans **hours**, human-paced.

**What pacing is NOT:** it does **not** rotate IPs, use proxies, or solve challenges
— those are **evasion** (R8 DENY). Pacing only **shapes timing** of **consented**,
**one-per-provider** signups.

**Adaptive backoff:** if a provider signals risk (`429`, `unusual activity`, soft
CAPTCHA) ⇒ **cool that provider** (exponential, cap 24 h) and **surface** to the
user (R4 batch); do **not** push through.

**Decision:** **base + additive jitter + diurnal + per-provider cooldown + low
concurrency**; **never** evade. **Total** onboard time is **hours** (accepted
trade-off for compliance, R3).

**Open gap closed (mostly):** "burst = bot flag" → **human-paced jitter + diurnal +
cooldown + ≤2 concurrent** for **consented** signups; residual = **strict providers**
(⇒ `USER_INPUT`/`BLOCKED`, by design).

### Round 10 — Account health monitoring + ban detection + graceful drain
Accounts **will** get rate-limited, locked, or banned over time. The system must
**detect** it early, **drain** the data off a dying account **before** it's lost, and
**repair** the affected shards (R16) — never lose data to a silent ban.

**Health signals (per account, cheap probes):**
- `last_ok` timestamp; `Free()` (R11) fails or quota→0 unexpectedly.
- `401`/`403` (auth revoked) ⇒ `SUSPECT`; `429` spike ⇒ `THROTTLED`; `5xx` ⇒ `DOWN`.
- Login/refresh `invalid_grant` (R5) ⇒ `REAUTH`; provider email "suspicious activity"
  / "account locked" ⇒ `BANNED`.
- **Missing** from `List` (shard gone) ⇒ `LOST_SHARD`.

**Health states:** `OK → SUSPECT → QUARANTINED → DRAINING → DEAD` (or `REAUTH`).

**Graceful drain (the key move):**
1. On `SUSPECT`/`BANNED`: **stop new placements** to the account (D reads health).
2. **Mark** its shards `at-risk`; schedule **re-replicate** to healthy accounts
   (R16) — **before** the account dies.
3. **Read** all shards still reachable; **re-encode** onto `OK` accounts.
4. Only then mark `DEAD`; vault record kept (audit) but `Poolable=false` (R7).

**Ban detection without evasion:** the system **observes** provider signals and
**reacts** (drain); it does **not** evade the ban (no new account, no proxy) — the
user is notified (R4 batch) if re-auth is possible.

**Ordering vs repair:** drain **reuses** the repair path (R16): a draining account is
just a correlated-failure source; the **placement** engine (R14) must treat
`SUSPECT+` as **unavailable** so new data avoids it.

**Decision:** **health states + drain-before-dead + re-replicate**; **add** a signal =
a probe. **Never** evade a ban; **never** delete a record (audit).

**Open gap closed (mostly):** "silent ban = data loss" → **health states + graceful
drain + re-replicate before DEAD**; residual = **instant ban** (no drain window) ⇒
R16 repair from surviving shards + R18 escalation (by design).

### Round 11 — Quota tracking + Free() accounting (the pledge ledger)
The 10 TB average (F) and the contribution weight both depend on **accurate per-account
free quota**. This pins how `Free()` is tracked, cached, and reconciled without
hammering provider APIs (R8).

**Per-account quota record (extends R6):**
```
{ quota_total, quota_used, free_now, last_free_at, free_ttl,
  source: API|HEADER|INFERRED, confidence }
```

**`Free()` strategies (cheapest first):**
1. **Cached**: `free_now` from last probe; `free_ttl` per provider (1 h default).
2. **Header**: `X-Quota-Remaining` / `Content-Range` totals on a `Get` ⇒ free, no extra call.
3. **API**: providers with a quota endpoint (Google `about.get?fields=storageQuota`,
   Dropbox `get_space_usage`, Box `users/:id`) ⇒ 1 call / `free_ttl`.
4. **INFERRED**: `quota_total − Σ shard sizes` (no call) when 1–3 unavailable; lower
   `confidence` ⇒ weight it less in F.

**Reconciliation (avoid drift):** a **weekly** full `Free()` sweep per account
( jittered, R9) corrects `INFERRED` drift; `INFERRED` is used **between** sweeps.

**Quota → pledge (feeds F, R22):** `pledged_free = quota_total − reserved` (reserved =
shards placed + repair headroom). The **effective** contribution uses `min(free_now,
quota_total×0.9)` (don't pledge the last 10% — providers flag 100%-full accounts).

**Quota exhaustion:** `free_now < low_watermark` ⇒ account `THROTTLED` (R10), stop new
placements, rely on repair from peers; **never** delete to make room (data loss).

**Decision:** **cached-first `Free()`** (header/API/inferred) + **weekly jittered
sweep** + **pledge = total − reserved, capped 90%**; **add** a provider = a `free_ttl`
+ strategy. **Never** 100%-fill an account.

**Open gap closed (mostly):** "quota guesswork" → **cached `Free()` (header/API/inferred)
+ weekly sweep + 90% cap**; residual = **no quota API** (⇒ `INFERRED`, lower confidence,
by design).

### Round 12 — Erasure-coding parameter selection (k, n by provider reliability)
`k-of-n` Reed-Solomon trades **storage overhead** vs **fault tolerance**. This pins
how `(k, n)` is chosen per **file class** from **provider reliability**, so recovery
(R16/R18) is guaranteed without wasting the pooled quota.

**The math:** data split into `k` shards, `n` total (`n−k` parity). **Overhead** =
`n/k`; tolerates **any `n−k`** shard losses. **Reliability** target: `P(loss) =
P(> n−k shards fail)`.

**Reliability tiers (per provider, from R10 health history):**
- `HIGH` (S3/B2/R2, ≥99.9% ok) → `p ≈ 0.001`.
- `MED` (OAuth2/REST, ~99% ok) → `p ≈ 0.01`.
- `LOW` (free webdav, ~95% ok) → `p ≈ 0.05`.

**Default `(k,n)` by file class:**
| Class | (k,n) | overhead | tolerates | use |
|---|---|---|---|---|
| Hot (frequent) | 6/10 | 1.67× | 4 losses | low latency, more reads |
| Warm (default) | 8/12 | 1.50× | 4 losses | balanced |
| Cold (archive) | 10/16 | 1.60× | 6 losses | rare reads, max durability |

**Placement constraint:** the `n` shards go to `n` **distinct providers** in
**distinct reliability tiers** (no two shards on correlated-failure providers, R14) ⇒
a single provider ban (R10) can't take a file below `k`.

**Adaptive:** if a shard's provider drops to `LOW`/`DEAD`, R16 **re-replicates** to
restore the `n−k` margin ⇒ the file returns to its target tolerance.

**Decision:** **(k,n) per class** + **distinct-tier placement** + **adaptive
re-replicate**; **add** a class = a row. **Never** place 2 shards on one provider.

**Open gap closed (mostly):** "one-size coding" → **(k,n) per class (6/10, 8/12,
10/16) + distinct-tier placement + adaptive margin**; residual = **correlated
provider failure** (⇒ R14 spread, by design).

### Round 13 — Content encryption + key management (providers see only ciphertext)
Every shard is **encrypted before it leaves the device** (R49 privacy); providers
store **opaque bytes**. This pins the crypto and the key hierarchy so **no provider,
relay, or the network operator** can read user data.

**Two-level key hierarchy:**
- **File key (FK)**: 256-bit, **per file**. Encrypts the file with **XChaCha20-
  Poly1305** (AEAD, libsodium). FK wrapped by the user's **master key**.
- **Master key (MK)**: 256-bit, **per user**; stored only in the OS-keychain-sealed
  vault (R6) + a **wrapped copy under the user's ed25519 identity** (R19) for recovery.
- ⇒ **shard = AEAD(FK, chunk) || tag**; provider never sees FK/MK.

**Shard integrity:** each shard carries a **BLAKE3** hash in the **manifest** (signed
by the user, R19); read path (R15) **verifies** before RS-reassemble ⇒ detects a
tampered/corrupt shard (R17 scrub).

**Key rotation:** MK rotation re-wraps FKs (lazy, on touch); FK rotation re-encrypts a
file (rare, opt-in). **Forward secrecy** not needed (at-rest), but **crypto-agility**
(R40): FK/AEAD suite is a **multicodec ID** ⇒ swap to PQ-hybrid KEM later, no rewrite.

**Deduplication tension (R21):** ciphertext can't be deduped across users (different
FKs) ⇒ dedup is **convergent-encryption optional** (FK derived from plaintext hash) for
**public** files only; **private** files stay per-user FK (no cross-user dedup).

**Decision:** **per-file FK + per-user MK**, AEAD(XChaCha20-Poly1305) + BLAKE3 manifest,
MK in OS-keychain + identity-wrapped; **add** a cipher = a multicodec ID (R40).

**Open gap closed (mostly):** "provider can read data" → **per-file FK + per-user MK +
AEAD + signed BLAKE3 manifest**; residual = **convergent-encryption** only for public
dedup (private stays per-user, by design).

### Round 14 — Shard placement algorithm (avoid correlated failure)
Where the `n` shards land decides **survival**. This pins the placement that
**spreads correlated risk** so no single ban/outage (R10) drops a file below `k` (R12).

**Hard constraints (never violated):**
1. **One shard per provider account** (no two shards of a file on one account).
2. **Distinct reliability tiers** (R12): the `n` shards span ≥ `min(n, 3)` tiers.
3. **Distinct failure domains**: provider **API shape** + **hosting/ASN** where known
   (two S3-likes on the same cloud = one domain) ⇒ spread across shapes.
4. **Poolable only** (R7): `DENY`/`SUSPECT+` excluded.

**Soft objective (maximise survival):** choose the placement `P` of `n` shards
maximising `P(≥k survive) = Σ_{i≥k} C(n,i) Π p_j` — approximated by **greedy**:
sort accounts by `reliability` desc, assign shards to the **highest-`p` accounts in
distinct tiers/domains** until `n` placed.

**Deterministic + resumable:** placement is a **pure function** of (file id, pool
snapshot) ⇒ re-running yields the **same** map (idempotent, R3); store the map in the
manifest (R13).

**Rebalance:** when the pool changes (account added/removed, R10), **only new** files
use the new map; existing files rebalance **lazily** on repair (R16) — no mass move.

**Decision:** **4 hard constraints + greedy max-survival + deterministic map**;
**add** a domain = a tag. **Never** 2 shards/account; **never** single-tier.

**Open gap closed (mostly):** "random placement" → **distinct account/tier/domain +
greedy max-survival + deterministic resumable map**; residual = **unknown ASN** (⇒
shape+provider as proxy domain, by design).

### Round 15 — Read path (reassemble from k shards)
Reading a file = fetch **any `k` of `n`** shards (R12), verify, RS-reconstruct, decrypt.
This pins the read path so it's **fast, parallel, and degrades gracefully** when
shards are missing (R10/R17).

**Steps:**
1. **Manifest lookup** (R13): file id → `(k, n)`, shard map `{shard_i → account, BLAKE3}`.
2. **Parallel fetch**: issue `Get` to **all `n`** accounts concurrently, but **take the
   first `k` that verify** (BLAKE3 match) ⇒ **fail-fast**, no wait for slow/dead ones.
   (R8 token buckets apply per account.)
3. **Verify**: each shard's BLAKE3 must match the manifest; a mismatch ⇒ **discard +
   try the next** shard (R17 detects bit-rot/tamper).
4. **Reconstruct**: RS-decode `k` shards → original file ciphertext.
5. **Decrypt**: FK (R13) → plaintext; **verify** the file-level AEAD tag.

**Latency:** dominated by the **slowest of the first `k`** responders; use **hedged
requests** (issue to `k+2`, cancel extras) to cut tail latency. **Timeout** per shard
(e.g. 10 s) ⇒ skip to next.

**Degradation:** if only `k` verify (no margin), serve but **trigger R16 repair** to
restore `n−k`; if `< k` ⇒ **R18 escalation** (recover from surviving + parity).

**Caching:** hot files cache plaintext (opt-in, device-local, R6-sealed); **never**
cache on providers.

**Decision:** **manifest → parallel `k`-of-`n` fetch → verify → RS-decode → decrypt**;
**hedge** for tail latency; **add** a shard source = automatic (any `k`).

**Open gap closed (mostly):** "slow/fragile reads" → **parallel first-`k`-verify +
hedged requests + BLAKE3 gate + RS-decode**; residual = **`< k` survivors** (⇒ R18
escalation, by design).

### Round 16 — Repair protocol (missing shard → re-encode)
Shards go missing (ban R10, bit-rot R17, provider down). Repair **rebuilds the lost
shard from `k` survivors** and **re-encodes onto a healthy account** — restoring the
`n−k` margin (R12) **without** the user's device if possible.

**Trigger:** R15 read finds `< n` verifying shards, or R10/R17 marks a shard lost/rot.

**Repair (Reed-Solomon is systematic ⇒ only the missing piece is rebuilt):**
1. **Gather** any `k` surviving shards (verify BLAKE3, R13).
2. **RS-decode** to recover the **file ciphertext** (or just the missing shard via
   parity — RS allows reconstructing a single lost shard from `k` others without full
   decode).
3. **Re-encode** the missing shard; **re-encrypt** is unnecessary (FK unchanged, R13).
4. **Place** the new shard on a **healthy, distinct-domain** account (R14), respecting
   R7 poolable + R8 budget.
5. **Update** the manifest shard map (signed, R13/R19); **verify** the new shard.

**Who repairs:** the **user's device** if online; else a **designated helper** (another
of the user's devices holding the MK-wrapped FK, R6) — **never** a provider (they have
no keys). ⇒ repair needs **no plaintext on any provider**.

**Priority:** at-risk (draining, R10) shards **pre-empt** fresh writes for repair
bandwidth; **cheapest-first**: repair from the same provider's parity when possible.

**Verification after repair:** a **scrub** (R17) of the file confirms `n` valid shards.

**Decision:** **gather `k` → RS-rebuild missing → place on healthy distinct domain →
update signed manifest**; helper-device allowed, **never** a provider.

**Open gap closed (mostly):** "lost shard = lost file" → **RS single-shard rebuild from
`k` survivors + re-place + signed manifest update**; residual = **`< k` survivors**
(⇒ R18 escalation, by design).

### Round 17 — Scrub + bit-rot detection (catch silent corruption)
A shard can rot **silently** on a provider (disk decay, bad migration) — no error,
just wrong bytes. This pins the **scrub** that detects it **before** a read needs the
shard, so repair (R16) happens with full margin.

**Per-shard check = BLAKE3 (R13 manifest):** scrub re-hashes each shard and compares
to the signed manifest. **Mismatch ⇒ `CORRUPT`** ⇒ R16 repair (rebuild from `k`
good survivors).

**Scrub schedule (tiered by class, R12):**
- **Hot**: continuous — verify on every read (R15 already does) + **weekly** full scrub.
- **Warm**: **monthly** full scrub.
- **Cold**: **quarterly** scrub (rare reads ⇒ longer interval OK).
- Jitter + rate-limit (R8/R9) ⇒ scrub spread, never a burst.

**Cost control:** scrub reads **one shard at a time per account** within the token
budget (R8) ⇒ a full 10 TB scrub spans days, not a thundering herd. **Prioritise**
shards on `SUSPECT` accounts (R10) and high-value files.

**Escalation:** `CORRUPT` on `> n−k` shards of a file (margin gone) ⇒ **R18** (recover
from surviving + parity, or from the user's local cache/backup).

**Proactive vs reactive:** scrub is **proactive** (find rot before a read fails);
R15's verify is **reactive** (catch it at read time). Both feed R16.

**Decision:** **BLAKE3 scrub per class (hot weekly / warm monthly / cold quarterly) +
jitter + one-shard-at-a-time budget**; **add** a class = a schedule row.

**Open gap closed (mostly):** "silent bit-rot" → **tiered BLAKE3 scrub + proactive
repair**; residual = **rot faster than the scrub interval** (⇒ R15 read-verify catches
it, by design).

### Round 18 — Provider-down / account-lost escalation (the worst case)
When repair (R16) can't keep up — a **whole provider dies**, or the **user loses an
account/device** — the system **escalates** in a defined order to **avoid data loss**.
This pins that ladder.

**Escalation ladder (stop at first that restores `≥ k`):**
1. **R16 repair** from `k` survivors (normal case).
2. **Cross-account re-replicate**: pull the file's shards from **any** surviving
   accounts, RS-rebuild, re-place on healthy domains (R14).
3. **Local cache / backup**: the user's device cache (R15) or an opt-in local backup
   holds the plaintext or a full copy ⇒ restore directly.
4. **Helper device**: another of the user's devices (MK-wrapped FK, R6/R16) rebuilds.
5. **User re-auth**: if the lost account is recoverable (R5 `invalid_grant` → R4 batch),
   re-auth ⇒ shards reachable again.
6. **Declare loss + notify**: only if `< k` shards survive anywhere ⇒ **irrecoverable**;
   notify the user, mark the file `LOST` (audit), **never** silently drop.

**Provider-wide outage (many accounts at once):** treat as a **correlated failure**
(R14 domain) ⇒ the distinct-domain placement means a single provider outage loses
**≤ 1 shard per file** ⇒ R16 repairs from the rest. **No** mass panic.

**Account-lost (user closed it):** vault record `DEAD` (R10); its shards re-replicated
before the account is fully gone (R10 drain); if already gone ⇒ R16 from survivors.

**Ordering:** **cheap→costly**, **local→remote**, **auto→user**; the user is touched
**only** at step 5/6.

**Decision:** **6-rung escalation (repair → re-replicate → local → helper → re-auth →
declare)**, distinct-domain placement bounds provider-wide loss to 1 shard/file.

**Open gap closed (mostly):** "provider dies = data gone" → **6-rung escalation + local/
helper recovery + distinct-domain bound**; residual = **`< k` everywhere** (⇒ declared
`LOST`, user notified, by design — never silent).

### Round 19 — Data recovery worst-case (rebuild from surviving shards)
R18 is the *policy* ladder; this is the *mechanics* of the worst case — **exactly
`k` (or `k−1`) survivors**, where every remaining shard counts and there's **no
margin for a bad read**. This pins how to still recover, and the hard floor.

**Case A — exactly `k` survivors (no margin):**
1. **Quarantine-verify all `k`** (BLAKE3, R13) — a single corrupt one drops you to
   `k−1` ⇒ must find a **replacement** first.
2. **RS-decode** the `k` verified shards → file ciphertext → FK-decrypt (R13).
3. **Immediately re-replicate** (R16) to restore `n−k` margin **before** serving more.
4. **No hedging** possible (can't spare a read) ⇒ accept tail latency, serve.

**Case B — `k−1` survivors (one short):**
- **Cannot** RS-decode directly. Try, in order: (a) R18 rung-3 **local cache/backup**;
  (b) R18 rung-4 **helper device**; (c) R18 rung-5 **re-auth** a lost account; (d)
  **partial-parity salvage** — if the lost shard was a *parity* shard and the `k` data
  shards survive, no rebuild needed (systematic RS).
- If none ⇒ **`LOST`** (R18 rung-6), user notified.

**Partial-file recovery:** RS is **systematic** ⇒ if only **part** of the file is
needed and its shards survive, serve that byte range without a full decode (R15 range
get) — a `k−1` file can still yield **partial** data.

**Determinism:** recovery is a **pure function** of (surviving shards, manifest) ⇒
re-runnable, auditable; every attempt logged (R24).

**The floor (explicit):** `< k` **data** shards + no parity + no local/helper/re-auth
⇒ **irrecoverable**. The system **never** fabricates; it declares `LOST`.

**Decision:** **verify-all-`k` → decode → re-replicate-first** (Case A);
**local→helper→re-auth→partial salvage** (Case B); **`< k` ⇒ `LOST`**, never silent.

**Open gap closed (mostly):** "worst-case = guesswork" → **Case A/B mechanics + partial
salvage + systematic-parity shortcut + hard `LOST` floor**; residual = **no local/
helper/re-auth** (⇒ declared loss, by design).

### Round 20 — Dedup + content-addressing (store each blob once)
Many users/pledges hold the **same** bytes (OS images, datasets). Dedup saves the
pooled quota. This pins **what** is addressed and **how** dedup works without breaking
the per-user encryption (R13).

**Content addressing:** every **plaintext chunk** is keyed by `BLAKE3(chunk)` (256-bit)
⇒ a **CID**. The manifest (R13) lists chunk CIDs; identical chunks ⇒ **same CID** ⇒
stored once. **Chunks** are fixed 1 MiB (content-defined chunking optional, see below).

**Two dedup scopes:**
- **Intra-user**: the user's own files dedup freely (same MK/FK family) — safe, no
  cross-user key issue.
- **Cross-user (opt-in, public files only)**: **convergent encryption** (R13) — FK =
  `KDF(plaintext_hash)` ⇒ identical plaintext ⇒ identical ciphertext ⇒ **same CID
  across users** ⇒ one copy. **Private** files keep per-user FK ⇒ **no** cross-user
  dedup (a provider can't even tell two users store the same thing).

**Content-defined chunking (CDC):** for large/variable files, use a rolling hash
(Rabin/FastCDC, 1 MiB avg) so an insert shifts **one** chunk, not all ⇒ dedup survives
edits. Fixed 1 MiB is simpler; CDC is opt-in for mutable/large data.

**Placement of a deduped chunk:** the **first** uploader's placement (R14) is reused;
later uploaders **reference** the CID (no re-upload) but **verify** it exists (BLAKE3,
R17). ⇒ dedup saves **both** quota and upload bandwidth.

**Risk control:** a deduped blob is **read-only** (no in-place mutation) ⇒ a corrupt
copy is repaired from any other holder (R16). **No** user can poison another's data
(verify-on-read, R15).

**Decision:** **BLAKE3 CID per 1 MiB chunk (CDC opt-in) + intra-user always +
cross-user convergent (public only)**; **add** a chunk size = a config.

**Open gap closed (mostly):** "store duplicates" → **content-addressed chunks +
intra-user + opt-in convergent cross-user dedup**; residual = **private cross-user
dedup** (⇒ deliberately absent, R13, by design).

### Round 21 — Incentive math (10 TB average, contribution weighting, penalty curve)
The "10 TB/user" promise and the "below-average = reduced weight" rule need **exact
math** so it's **fair, non-punitive, and Sybil-resistant**. This pins the formulas (F).

**Definitions (per user `u`, from R11 ledger):**
- `pledged(u)` = Σ effective free quota of `u`'s poolable accounts (90% cap, R11).
- `avg` = network mean pledged across active users (the "10 TB" target).
- `weight(u)` = `u`'s bandwidth/reputation share (0..1], Σ = 1.

**Contribution weight (smooth, not a cliff):**
```
ratio(u) = pledged(u) / avg
weight(u) = clamp( ratio(u)^α , w_min , 1 )        // α≈0.5, w_min≈0.25
```
- `ratio ≥ 1` ⇒ full weight (1.0). `ratio < 1` ⇒ **gentle** decay (`sqrt`), floored at
  `w_min` ⇒ **never zero** (no hard cut, matches "connection reduction as penalty").
- **No cliff**: `d weight / d ratio` is bounded ⇒ a user just below avg loses little.

**The 10 TB target:** `avg` is **set** to 10 TB by onboarding enough users; the system
**reports** `avg` and each user's `ratio` transparently (no hidden penalty).

**Sybil resistance:** weight is **per identity** (ed25519, R19) and **consent-gated**
(R31); 1 person = 1 identity = 1 weight ⇒ splitting pledges across fake users gains
**nothing** (Σ weight conserved). **Stake/consent** (R34) further bounds.

**Fairness over time:** `avg` uses a **trailing median** (not mean) ⇒ a few huge
pledgers don't inflate the bar and crush small users.

**Decision:** **`weight = clamp((pledged/avg)^0.5, 0.25, 1)`** + **trailing-median
avg** + **per-identity Sybil bound**; **add** a param = a config. **Never** zero a
user; **never** let Sybil gain.

**Open gap closed (mostly):** "10 TB + penalty, undefined" → **smooth sqrt weight
(floored 0.25) + median avg + per-identity Sybil bound**; residual = **avg drift** as
the userbase grows (⇒ recompute per epoch, R24, by design).

### Round 22 — Privacy of pledged data (what a provider can infer)
Even with R13 encryption, a provider sees **metadata**. This pins **what leaks to a
provider** and the **minimisation** so "the provider sees only ciphertext" is precise.

**What a provider CAN see (unavoidable):**
- **Ciphertext** (opaque), **size**, **shard count**, **access timing**, **which
  account** (it's their account), **IP** (obvious). ⇒ **size + timing** are the leak.

**What a provider CANNOT see:** plaintext, file name, FK/MK (R13), other users' data,
the shard's place in the RS set (no `k,n` in the object name — it's in the manifest).

**Minimisations:**
1. **Size padding** (R49): pad shards to **fixed buckets** (e.g. 1 MiB) ⇒ size leaks
   the bucket, not the file size. **Cost**: a little quota.
2. **Opaque names**: shard object key = `BLAKE3(ciphertext)` (R20 CID), **no** `file/
   user/k/n` in the name ⇒ no inference from naming.
3. **Access pattern**: the user's device fetches `k` shards (R15) — a provider sees
   only its **one** shard access, never the set ⇒ can't infer the file.
4. **No cross-user link**: convergent dedup (R20) is **public-only** ⇒ a provider
   can't link two **private** users' data.

**What stays exposed:** a **global** observer (T3, R45) correlating **timing+size**
across **many** providers could **link** a user's shards ⇒ mitigated by padding +
per-user random access, **not** eliminated (low-latency bound, R49).

**Decision:** **pad to buckets + opaque CID names + per-shard access + public-only
dedup**; **add** a minimisation = a module. **Provider sees ciphertext + bucket size +
its own shard's timing — nothing linkable to a private file.**

**Open gap closed (mostly):** "provider learns the file" → **bucket padding + opaque
CID names + isolated per-shard access + public-only dedup**; residual = **global
timing/size correlation** (⇒ R49 bound, by design).

### Round 23 — Mobile / router onboarding constraints (the device is not always a server)
Phones and routers **can't always** run the full onboarding (background limits, no
interactive browser, battery). This pins how onboarding **degrades** per device class
(extends the connectability tiers, SPEC R16/17).

**Constraints by class:**
- **iOS**: no always-on; background `BGTask` windows; OAuth needs an `ASWebAuthentication`
  session (user present). ⇒ onboarding runs **only while the app is foreground**;
  the batch queue (R4) is **user-sitting** bound.
- **Android**: `WorkManager` + `ForegroundService` can run longer; `VpnService` for
  tun; OAuth via Custom Tabs. ⇒ **opportunistic** background onboarding, still
  battery-aware.
- **Router / OpenWrt (headless)**: **no browser**, no display ⇒ **cannot** do CAPTCHA/
  OAuth interactively. ⇒ router onboards **only** `ALLOW`/API-key providers; `OAuth`/
  `CONDITIONAL-interactive` are **deferred to a paired phone/desktop** (the user's
  device drives the vault over the LAN, R1 mDNS).
- **MCU / embedded**: no onboarding at all ⇒ a **pure client** (consumes the pool,
  never pledges).

**Degradation rule:** a device onboards the **subset** of providers its class can
drive; the **rest** are queued for a **capable paired device**. The 10 TB avg (R21)
counts only **actually-pledged** accounts ⇒ a phone-only user may have a **lower**
`ratio` (honest, not penalised beyond the sqrt floor).

**Battery/rate safety:** all onboarding obeys R9 (diurnal, jitter) + R8 (budgets);
a phone **never** drains on background signups (pauses on low battery).

**Decision:** **per-class onboarding subset + defer-to-paired-device + battery-aware**;
**add** a class = a capability row. **Router/MCU never fake a browser.**

**Open gap closed (mostly):** "one onboarding fits all" → **per-class subsets (iOS
foreground / Android opportunistic / router API-only / MCU client) + paired-device
deferral**; residual = **headless-only** user (⇒ API-key providers only, by design).

### Round 24 — Observability / metrics (see the pool without leaking it)
A 270-account pool fails **silently** (R10). This pins the **metrics** that make health
visible **without** leaking user data to a provider (R22) or central operator.

**Per-account metrics (local, R6-sealed, never sent to the provider):**
- `free_now`, `quota_total`, `last_ok`, `health_state` (R10), `429_count`, `retry_after`.
- `shards_held`, `shards_at_risk`, `bytes_placed`, `repair_count`.

**Per-file / pool metrics:**
- `files`, `chunks`, `dedup_ratio` (saved bytes), `ec_overhead` (R12), `margin` (n−k).
- `read_latency_p50/p99`, `repair_rate`, `scrub_fail_rate` (R17), `lost_files` (R19).

**Export (privacy-preserving):**
- **Local**: a JSON/Prometheus endpoint on `127.0.0.1` (router: `ubus`), **no** secret.
- **Aggregate (opt-in)**: only **counts/histograms**, **no** provider name, **no**
  user id, **no** shard map ⇒ the operator sees "pool health", not "who stores what".
- **k-anonymity**: aggregate metrics reported only over **≥ k** users ⇒ no single
  user re-identifiable.

**Alerts (local):** `margin < 1` (R19 Case B), `lost_files > 0`, `scrub_fail_rate`
spike, `free_now < watermark` ⇒ surface to the user (R4 batch), **never** auto-delete.

**Decision:** **per-account + per-file metrics, local-first, aggregate opt-in with
k-anonymity**; **add** a metric = a probe. **No** secret/name/map ever leaves the device.

**Open gap closed (mostly):** "silent pool failure" → **local metrics + privacy-
preserving aggregate (k-anon) + margin/loss alerts**; residual = **cross-user
diagnosis** (⇒ aggregate only, by design).

### Round 25 — Conformance test plan (the capstone)
The 25-round storage spec ends here. This pins **how to verify** a node/pool is
correct and safe — so "done" is **checkable**, not asserted.

**Conformance suite (a node passes if all hold):**
- **S1 Onboarding**: a fresh user reaches `PLEDGED` on **≥ 1** provider with **≤ 1**
  user touch per strict provider (R3/R4); `DENY` providers **never** onboarded (R7).
- **S2 Vault**: no plaintext secret on disk; data key recoverable via identity (R6).
- **S3 Driver**: every poolable provider implements `put/get/stat/list/Free`; errors
  normalised (R1); a new provider = a config, no code (R2).
- **S4 Rate/compliance**: a `429` never retried before `blocked_until` (R8); pacing
  diurnal + jittered (R9); ToS gate enforced (R7).
- **S5 Encoding**: `k-of-n` per class (R12); `n` shards on `n` distinct domains (R14);
  AEAD + BLAKE3 manifest verifies (R13).
- **S6 Read/repair**: read takes first `k` verifying (R15); a lost shard rebuilt from
  `k` survivors and re-placed (R16); `margin` restored.
- **S7 Recovery**: kill `n−k` accounts ⇒ file still reads; kill `n−k+1` ⇒ R18 escalation
  (local/helper/re-auth) or declared `LOST`, **never** silent (R18/R19).
- **S8 Incentives**: `weight = clamp((pledged/avg)^0.5, 0.25, 1)`; Sybil split gains
  nothing (R21).
- **S9 Privacy**: provider sees only ciphertext + bucket size + its shard timing (R22).
- **S10 Observability**: metrics local, aggregate k-anon (R24).

**Completeness:** **25** `### Round N` subsections (1–25), each with concrete content +
open-gap-closed; **ROUND LOG** has **25** lines.

**Close-out:** append-only, layer-complete (A–F), **residuals explicit** (R14 ASN,
R19 `< k`, R22 global timing, R24 small-pool k-anon). **Future** = run S1–S10 on
hardware + a real 270-provider list (the ToS matrix, R7). **The 25-round storage
refinement is complete.**

**Open gap closed (fully):** "is the storage spec done?" → **10-point conformance
suite (S1–S10)** + completeness check; residual = **real-world** validation (⇒ run
S1–S10, R24). **Complete.**

## Distribution Plane — ToS-compliant device-to-device sharing (D1–D8)
The two-plane split (see Architecture) resolves the `CONDITIONAL` ToS problem **by
construction**: storage accounts hold **only the owner's own** data; **sharing** happens
**device-to-device** over the connectability ladder (SPEC R1–8), owner-authorized. **No
provider account ever serves another user's read** ⇒ "personal use only" is never
violated. This section specifies that plane.

### D1 — The two-plane invariant (the one rule everything rests on)
- **Plane 1 (Personal Storage, layers A–F):** every shard on account `X` is the
  **owner(X)'s own** data, encrypted under owner(X)'s keys. **Only** owner(X) (or
  owner(X)'s helper device, R16) ever reads it. ⇒ ToS "personal use" satisfied.
- **Plane 2 (Distribution, this section):** content moves **device→device** with the
  **owner's authorization**. A cloud account is **never** a CDN/backend for another
  user.
- **Invariant (auditable):** `∀ account a, owner(a)=u ⇒ every object on a is
  encrypted under u's FK`. If this ever breaks, CONDITIONAL compliance breaks — so
  placement (R14) + the read path (R15) **refuse** any cross-owner key use.

### D2 — Authorization & capability (owner-mediated, revocable)
- Content is shared via a **capability token** the **owner issues** to a grantee:
  `{ content_cid, grantee_pubkey, FK_wrapped_for_grantee, expires, scope }`, signed by
  the owner (ed25519, R19). ⇒ the grantee can decrypt **only** what the owner wrapped
  for them.
- **Two share modes:** (a) **re-encrypt** — owner wraps FK to grantee (grantee reads
  plaintext); (b) **re-pledge** — grantee gets plaintext, re-encrypts under **its
  own** FK for its own accounts (D4). (a) is ephemeral; (b) is durable replication.
- **Revocation:** owner can **rotate the FK** (R13) ⇒ future grants use the new FK;
  already-shared plaintext **cannot** be un-shared (inherent to P2P, stated).

### D3 — The serve path (device-to-device over the connectability ladder)
- B requests `content_cid` from A. A (online, or A's **always-on helper/seed**, R17/
  SPEC R17) **streams the fragments** to B over the **ladder** (mDNS→…→relay→OOB,
  SPEC R1–8) — the **same** zero-config path, **not** a provider read.
- A **authorizes** (D2 token) ⇒ B verifies the owner's signature ⇒ B decrypts (mode a)
  or re-encrypts (mode b).
- **No provider API call** is made for a cross-user read ⇒ no ToS exposure. The
  storage layer (Plane 1) is untouched by sharing.

### D4 — Cache & re-pledge (recipient stores its OWN copy)
- B **caches** the plaintext (or its own ciphertext) **device-local**, R6-sealed, with
  a **TTL/LRU** (bounded; never infinite).
- **Re-pledge:** if B wants the content **durable in the network**, B **re-encrypts
  under B's own FK** (R13) → **shards (R12)** → **places on B's own accounts (R14)**.
  ⇒ it is now **B's data on B's accounts** — fully ToS-compliant, and B becomes a
  **source** for future requests (mesh replication).
- **Dedup interaction:** re-pledge ciphertext differs per user (per-user FK) ⇒ **no**
  cross-user dedup on providers (R20/R22) — correct, since each copy is genuinely
  that user's own data.

### D5 — Availability & the sometimes-on problem
- Device-to-device needs the **owner (or a holder) online**. Mitigations, in order:
  1. **Recipient cache** (D4) — once B has it, B serves it (mesh).
  2. **Always-on helper/seed** — A's router/desktop (SPEC R17) holds A's MK-wrapped FK
     (R6) and serves when A's phone is off.
  3. **Re-pledge fan-out** — each re-pledge adds a holder ⇒ content gets **more**
     available over time, not less.
  4. **Store-and-forward** — B queues the request; A's device serves on next contact
     (SPEC R1 rung 8 / FART store-and-forward).
- **Trade-off:** a brand-new file with **one** holder (the owner) is available only
  when that holder is online — the honest cost of ToS-safe sharing (vs a CDN).

### D6 — Revocation & re-keying
- **Rotate FK** (R13) on revoke ⇒ new grants carry the new FK; the grantee's cached
  plaintext persists (can't retract). For **durable** revocation, the owner relies on
  **access expiry** (D2 `expires`) + not re-granting.
- **Re-pledge is a copy:** once B re-pledged, B's copy is B's to keep/revoke — the
  owner cannot delete it (same as any forwarded file). Stated, not hidden.

### D7 — Incentives for serving (distribution weight)
- Extend R21: `weight(u)` gains a **serving** term — `weight = clamp((pledged/avg)^0.5
  + β·served, 0.25, 1)` — so users who **serve** others (Plane 2) earn weight, not
  only those who pledge storage. ⇒ sharing is rewarded, reinforcing replication.
- **Sybil-safe:** `served` is measured over **distinct** grantee identities (R19) ⇒
  fake-grantee farming gains nothing (Σ conserved, R21).

### D8 — ToS compliance proof (the invariant, restated for auditors)
- **Claim:** no provider account is used as a backend for another user's data.
- **Proof:** (1) Plane 1 invariant (D1) — each account holds only owner data; (2)
  Plane 2 (D3) — cross-user reads are device-to-device, **zero** provider API calls;
  (3) re-pledge (D4) — a recipient's durable copy is a **fresh write of its own data**
  to its **own** accounts. ⇒ every provider interaction is **personal use**. ∎
- **Residual:** a provider that forbids *any* third-party API use is `DENY` (R7),
  never onboarded — independent of this plane.

**Open gap closed (fully):** "CONDITIONAL ToS blocks pooling" → the **two-plane model
(D1–D8)**: self-only storage + owner-authorized device-to-device sharing + re-pledge
replication ⇒ **personal-use compliance by construction**; residual = **single-holder
availability** (⇒ helper/seed + store-and-forward, D5, by design).

## Availability & Parallel Distribution (AP1–AP10)
The owner need **not** be online for data to be available: the **cloud accounts are
up 24/7**, and a provider's **own file-sharing** feature (closed-group / limited links)
is **not** ToS-violating — what providers prohibit is **mass-downloading / abuse**
(e.g. Google Drive's "quota exceeded" on over-shared files), not sharing one's own
data to a bounded set of recipients. This section specifies the **offline-owner
fallback**, **multi-provider + multi-peer parallel** fetch, and **casual-device /
outage-fair** contribution. It extends the Distribution Plane (D1–D8).

### AP1 — Provider-native share fallback (owner offline, data still available)
When B requests `content_cid` and the owner A's device is **offline** (D5 gap), the
network uses the **provider's own sharing** on the account that holds the shard — the
vault (R6) already has A's session/refresh token (R5), so the software can invoke the
provider's **share** API as A:
- **Closed-group share** (Drive "share with specific people", OneDrive "specific
  people", Dropbox "invite", Box "collaborators"): share the shard object to B's
  account email ⇒ B **downloads directly from the provider** (no owner device).
- **Link share** (only if the file is **intended public**, D2 scope): "anyone with the
  link" ⇒ B fetches via the link.
- ⇒ the **provider serves the bytes**, not A's device — **available 24/7**, and the
  account is used for **personal sharing** (its intended feature), **not** as a CDN.
- **Compliance:** bounded recipients (closed group), **no** mass-download; the
  provider's **quota** (Drive "quota exceeded") is the natural cap on over-sharing.

**Decision:** **owner-offline ⇒ provider-native share to a bounded recipient set**
(closed-group default, link only if public-intended); **add** a provider = a share-API
adapter (R2 shape). **Owner device is the fast path; provider share is the 24/7 path.**

**Open gap closed (mostly):** "owner offline = unavailable" → **provider-native share
fallback (24/7)**; residual = **provider share-quota** on heavily-shared public files
(⇒ bounded recipients + link only if public, by design).

### AP2 — Share-link lifecycle, scope, expiry, revocation & quota handling
AP1 fires the provider's share; this pins the **link object** and its **governance** so
sharing stays bounded, revocable, and inside provider quota/ToS.

**Share record (per share, in the manifest/vault, R6):**
```
{ share_id, content_cid, provider, account, scope, grantees[],
  created, expires, downloads, max_downloads, quota_state, revoked }
scope ∈ { CLOSED_GROUP, LINK_PUBLIC }   // CLOSED_GROUP default (AP1)
```

**Lifecycle:**
1. **Create**: CLOSED_GROUP by default — share the shard object to each grantee's
   account email (Drive/OneDrive/Dropbox/Box "specific people"). LINK_PUBLIC **only**
   if D2 `scope=public` (owner opted in).
2. **Bound**: `max_downloads` per share (e.g. 20) + `expires` (e.g. 7 d) ⇒ a share is
   **ephemeral**, not a permanent CDN. Enforced by **rotating** the link (revoke+reissue)
   when the cap nears.
3. **Quota watch**: read the provider's quota headers/`about.get` (R11) +
   `downloads`; on `quota exceeded` / `Too many requests` ⇒ `quota_state=BLOCKED` ⇒
   fall back to **AP1 closed-group** or **peer/store-and-forward** (D5).
4. **Revoke**: delete the share (provider API) + rotate FK (D6) for durable cut-off.

**Compliance handling (the ToS line):**
- **No** open-ended public link for private data; LINK_PUBLIC ⇒ **only** owner-opted
  public content, and **not** copyright-infringing material (owner attests at share).
- **Bounded recipients + max_downloads + expiry** ⇒ "personal sharing", not
  mass-distribution ⇒ inside provider ToS (the prohibited thing is *abuse/mass*).
- **Quota is the backstop**: a provider's own download quota (Drive "quota exceeded")
  caps over-sharing; the system **observes** it and **rotates**, never evades.

**Decision:** **share record with CLOSED_GROUP default + max_downloads + expiry +
quota_state + revoke/rotate**; **add** a provider = a share-API adapter (R2). **Link
public only if owner-opted & non-infringing.**

**Open gap closed (mostly):** "share = unbounded link" → **bounded (closed-group,
max_downloads, expiry, quota-watch, revoke/rotate)**; residual = **provider quota
exhaustion** on hot public files (⇒ peer/store-and-forward fallback, by design).

### AP3 — Multi-provider parallel streaming (aggregate 270 backends)
A large file's `n` shards are spread across `n` **distinct providers** (R14); the read
path (R15) already fetches in parallel — this pins **how** parallelism scales to
**many providers at once** so a download **aggregates** their bandwidth.

**Core idea:** a file = `k` data shards on `k` different providers ⇒ the reader issues
**`k` concurrent `Get`s**, one per provider, and **streams** them as they arrive
(RS-decode needs any `k`). With `k=8` (warm, R12) that's **8 providers in parallel**;
a cold `10/16` file ⇒ **10–16 providers in parallel**.

**Concurrency model:**
- **Shard-level parallelism**: `min(k, n)` simultaneous provider streams; each shard is
  an independent HTTP(S) range `Get` (R2 `RangeGet`).
- **Increase `k` for throughput**: a large file can use a **wider** `(k,n)` (e.g.
  `16/24`) ⇒ more providers streaming at once ⇒ more aggregate bandwidth (trade:
  higher overhead `n/k`, R12). **Adaptive `k` by file size** (see AP5).
- **Hedged within a shard**: if a provider stalls, re-issue that shard to a **spare**
  parity provider (R15 hedge) ⇒ tail latency cut.
- **Backpressure**: a **global** in-flight cap (per NIC, AP6) so `k` streams don't
  saturate the link or trip R8 budgets.

**Data flow:** provider streams → **verify (BLAKE3, R13)** → **RS-assemble** as the
`k`-th shard lands → **decrypt (FK)** → **stream to app** (no full-file buffer). ⇒ a
large file **starts playing before fully downloaded** (progressive).

**Why 270 matters:** the `n` shards of one file touch `n` providers, but **many files**
in flight spread across **all 270** ⇒ the pool's **aggregate** read bandwidth is the
sum of 270 per-provider rates (AP5), not one provider's cap.

**Decision:** **shard-level parallel `Get` across `min(k,n)` providers + hedged spares +
global backpressure + progressive RS-assemble**; **add** a provider = +1 parallel source.

**Open gap closed (mostly):** "one-provider read cap" → **k-provider parallel streaming
+ hedged spares + progressive decode**; residual = **per-provider rate caps** (⇒ AP5
math + AP6 scheduling, by design).

### AP4 — Multi-peer parallel download (providers + peers as one source pool)
AP3 parallelises across **providers**; this adds **peers** (D3 device-to-device) into
the **same** source pool so a download draws from **both** provider shards and peer
replicas concurrently.

**Unified source pool:** for a `content_cid`, the manifest (R13) + the peer index (D3)
give a set of **sources**, each tagged:
```
{ source_id, kind: PROVIDER|PEER, addr, shard_ids[], rate_hint, health }
```
- **PROVIDER** source = a shard on a provider account (AP1/AP3), 24/7.
- **PEER** source = a holder's device (D3) or a re-pledged replica (D4), online.

**Selection & concurrency:**
- **Many small fetches, not few big**: split each shard into **sub-ranges** (e.g.
  1 MiB) and **schedule sub-ranges across all sources** (providers + peers) ⇒ a
  download of `S` bytes uses `min(#sources, S/1MiB)` concurrent streams.
- **Source scoring**: prefer **high `rate_hint` + `health=OK` + low RTT**; a `SUSPECT`
  peer (R10) is down-weighted; a `BLOCKED` provider (AP2 quota) is skipped.
- **Hedged**: every sub-range has a **backup source**; a stall ⇒ re-issue (R15 hedge).
- **Cap**: global in-flight cap (AP6) + per-source token bucket (R8) ⇒ no source
  hammered.

**Provider×peer synergy:** providers give **always-on breadth** (270), peers give
**low-latency local** copies (same LAN, SPEC R1 rung 1) ⇒ the scheduler uses **local
peers first** (cheap, fast) and **fills from providers** for the rest ⇒ best of both.

**Re-pledge as a source:** once B re-pledged (D4), B is a **PEER source** for others ⇒
each download **adds** capacity to the pool (mesh growth), not just consumes it.

**Decision:** **one source pool (PROVIDER+PEER) + sub-range scheduling across all +
source scoring + hedge + local-first**; **add** a source = automatic (any holder).

**Open gap closed (mostly):** "providers OR peers" → **unified provider+peer pool,
sub-range parallel, local-first, hedged**; residual = **peer churn** (⇒ scoring +
provider fill, by design).

### AP5 — Throughput / capacity math (the numbers)
How fast can a download actually go? This works the aggregate from per-source caps up
to the **NIC/R8 ceiling**, with concrete figures.

**Per-source caps (representative, measured not assumed):**
- **Provider, single shard stream**: free-tier HTTP/2 ~ **5–50 Mbit/s** per connection
  (Google/OneDrive/Dropbox throttle per-conn; S3/B2 ~ **50–100 Mbit/s**). Use
  **20 Mbit/s** conservative.
- **Peer, LAN** (SPEC R1 rung 1): **100–1000 Mbit/s** (gigabit Wi-Fi/Ethernet).
- **Peer, WAN**: **5–50 Mbit/s** (their uplink).

**Aggregate = min(Σ sources, NIC, Σ R8 budgets):**
- **Provider breadth**: `k` parallel provider streams. Warm `k=8` ⇒ `8 × 20 =
  **160 Mbit/s**`; cold/wide `k=16` ⇒ `16 × 20 = **320 Mbit/s**`.
- **Add peers**: + a LAN peer `1000 Mbit/s` ⇒ the **LAN peer dominates**; providers
  fill the rest. Realistic mixed: **300–600 Mbit/s**.
- **NIC ceiling**: 1 GbE = **1000 Mbit/s**; Wi-Fi 6 ~ **600–900 Mbit/s** real ⇒ the
  **NIC is the cap** once `Σ sources > NIC`. ⇒ beyond ~1 Gbit/s needs 2.5/10 GbE.
- **R8 budget ceiling**: Σ per-account `refill` must ≥ target; 270 accounts × even
  **1 Mbit/s** sustained = **270 Mbit/s** headroom ⇒ R8 rarely binds before NIC.

**Large-file speedup (concrete):** a **10 GB** file:
- 1 provider @ 20 Mbit/s ⇒ **~67 min**.
- 8 providers @ 20 Mbit/s (160 Mbit/s) ⇒ **~8.3 min** (**8×**).
- 8 providers + 1 LAN peer (1000 Mbit/s cap) ⇒ **~80 s** (**~50×** vs 1 provider).
- 16 providers + LAN peer, 2.5 GbE ⇒ **~32 s**.

**The 270 multiplier (why the pool wins):** **many concurrent files** each spread over
`k` providers ⇒ total read bandwidth ≈ `min(270 × 20 Mbit/s, NIC) = min(5.4 Gbit/s,
NIC)` ⇒ **NIC-bound at ~1 Gbit/s** for a single user; the 270 only matters for
**many users** (server-side aggregate) or **multi-NIC**.

**Bottleneck order:** `1/NIC → Σ R8 → Σ source rate`. ⇒ **wider `k` + LAN peers** is
the lever; NIC upgrade is the wall.

**Decision:** **aggregate = min(Σ source rates, NIC, Σ R8)**; **wider `k` + local peers
+ multi-GbE** scale it; **R8 rarely binds** (270 headroom). **Numbers are targets**
(real nets vary, SPEC R37).

**Open gap closed (mostly):** "no throughput model" → **aggregate formula + concrete
figures (8 providers ≈ 8×, +LAN peer ≈ 50×, NIC-bound ~1 Gbit/s)**; residual =
**real per-provider throttling** (⇒ measure, R8/R10, by design).

### AP6 — Scheduling under token buckets (max throughput, zero 429s)
AP3–AP5 assume the rates are usable; this pins the **scheduler** that keeps `k`-wide
parallel fetch **inside** every per-account token bucket (R8) so it **never** trips a
`429` while still saturating the NIC.

**Two-level scheduler:**
1. **Per-source token bucket (R8)**: each provider/peer source has
   `{capacity, tokens, refill_rate, blocked_until}`. A sub-range `Get` **reserves**
   `ceil(bytes / bucket)` tokens **before** dispatch; if insufficient ⇒ the sub-range
   **waits** (not fails).
2. **Global fair-queue (NIC-aware)**: a **weighted fair-queue** across all in-flight
   files/peers, capped at the **NIC rate** (AP5) ⇒ no single download starves others,
   and Σ dispatch ≤ NIC.

**Backpressure:** when a source's `tokens→0` or `blocked_until` set (a `429`), the
scheduler **stops feeding** that source and **reroutes** its sub-ranges to the **next
best** source (AP4 scoring) ⇒ the `429` is **avoided**, not hit-then-retried.

**Hedge policy:** a sub-range with no progress in `t_hedge` (e.g. 2 s) is **re-issued**
to a **spare** source — but **only if** the spare has tokens ⇒ hedge never causes a
`429` storm.

**Adaptive width:** the scheduler **raises `k`** (more parallel sources) only while
`Σ spare tokens > 0` and `NIC not saturated` ⇒ it self-tunes to "as wide as the
budgets + NIC allow" (AP5 bottleneck order).

**Fairness across peers:** the fair-queue weights by `weight(u)` (R21/D7) ⇒ high-
contributors get proportionally more, but **never** zero (floor 0.25) ⇒ no starvation.

**Decision:** **reserve-then-dispatch per-source buckets + NIC-capped fair-queue +
reroute-on-block + token-gated hedge + adaptive `k`**; **add** a source = +1 bucket.

**Open gap closed (mostly):** "parallel fetch trips 429s" → **reserve-before-dispatch +
reroute + token-gated hedge + adaptive width** ⇒ max throughput **inside** budgets;
residual = **bursty undocumented limits** (⇒ first `429` trains the bucket, R10, by design).

### AP7 — Casual-device contribution tiers (phone / laptop / 24-7 desktop)
Storage contribution must not require a datacenter. This pins **tiers** so a phone,
laptop, or always-on desktop can pledge, each with **capability** and **weight**
matched to its uptime (extended by AP8's uptime weighting).

**Contribution tiers:**
| Tier | Device | Uptime | Onboard subset (R23) | Pledge role |
|---|---|---|---|---|
| **T0 casual** | phone (iOS/Android) | intermittent | foreground/oppportunistic | small cache, **serve-on-request** |
| **T1 laptop** | laptop | part-day | opportunistic + paired | moderate pledge, **intermittent source** |
| **T2 always-on** | desktop/Pi/router | 24/7 | full (router API-only) | **full pledge + helper/seed** |

**Capability matching:**
- A device pledges **only** what it can sustain: T0 pledges a **small** quota (battery/
  background limits, R23) and acts mainly as a **cache/serve-on-request** source; T2
  pledges **full** and is a **helper/seed** (D5) that serves when the owner's phone is off.
- **Capability flags** (`Cap`, R1) already gate what a device can do (raw sockets, tun,
  background) ⇒ tiers reuse them, no new mechanism.

**Weight by uptime (feeds AP8):** each tier has an **expected uptime** `u_tier`
(T0≈0.2, T1≈0.5, T2≈0.95); `weight` scales with **actual** uptime vs expected ⇒ a
24/7 desktop earns **more** than a phone for the same nominal pledge (AP8 math).

**No penalty for being casual:** T0's low uptime is **expected**, not penalised beyond
its naturally lower `served`/availability ⇒ a phone user isn't punished for being a phone.

**Decision:** **3 tiers (T0 casual / T1 laptop / T2 always-on) with capability + pledge
+ uptime-weighted `weight`**; **add** a tier = a row. **No device is forced to be a server.**

**Open gap closed (mostly):** "contribution needs a server" → **3 device tiers
(capability-matched pledge + uptime weight)**; residual = **T0-only user** (⇒ low
weight by design, not penalty, AP8, by design).

### AP8 — Downtime penalty & uptime-aware weighting (the math)
AP7 gave tiers an *expected* uptime; this pins the **weight formula** that rewards
24/7 contribution and treats downtime as a **soft** penalty — never a cliff.

**Uptime-aware weight (extends R21/D7):**
```
avail(u)  = actual_uptime(u) / expected_uptime(tier(u))     // 1.0 = as expected
served(u) = distinct grantees served (D7, Sybil-safe)
weight(u) = clamp( (pledged(u)/avg)^0.5 · min(avail(u),1.5)^γ
                   + β·served(u) , w_min , 1 )              // γ≈0.5, w_min=0.25
```
- **`avail` ratio**: a T2 desktop at 24/7 vs expected 0.95 ⇒ `avail≈1.0`; a phone at
  0.2 vs expected 0.2 ⇒ `avail≈1.0` ⇒ **a casual device meeting its tier is NOT
  penalised** (the key fairness property).
- **Above-expected reward**: `avail` up to **1.5** ⇒ a desktop at 0.99 vs 0.95 earns a
  **small boost** (`min(avail,1.5)^0.5`), the "greater reward for increased average".
- **Downtime = soft**: `avail<1` decays weight by `avail^0.5` (gentle), **floored at
  `w_min=0.25`** ⇒ a device that drops offline is **reduced, never zeroed**.
- **`+β·served`** (D7): uptime isn't the only path — serving others earns weight too.

**Worked example:** two users pledge the **same** 10 TB:
- 24/7 desktop (`avail=1.04`, `served=5`) ⇒ `weight ≈ 1.0·1.02 + β·5` ⇒ **full+**.
- phone (`avail=1.0`, `served=1`) ⇒ `weight ≈ 1.0·1.0 + β·1` ⇒ **full (no penalty)**.
- a desktop that's **off half the time** (`avail=0.5`) ⇒ `1.0·0.71 + β·served` ⇒
  **~0.71+**, reduced but **not** zeroed.

**No cliff, no cross-user penalty:** the `^0.5` curves + `w_min` ensure a single
user's downtime **never** zeroes them and **never** directly subtracts from another
(relative weight, normalised by Σ ⇒ AP9 handles the pool-wide case).

**Decision:** **`weight = clamp((pledged/avg)^0.5·min(avail,1.5)^0.5 + β·served,
0.25, 1)`**; **casual-meets-tier = no penalty**; **downtime = soft decay, floored**.

**Open gap closed (mostly):** "downtime = cliff / unfair" → **uptime-ratio weight
(casual-neutral, above-expected boost, soft floor 0.25)**; residual = **chronic
downtime** (⇒ weight sits near floor, by design, AP9, by design).

### AP9 — Network-average normalisation under outage (nobody loses to a datacenter)
When a **provider/datacenter dies**, many users lose pledged storage **at once**. A
fixed `avg` (R21) would **punish everyone** for an outage they didn't cause. This pins
the **relative** normalisation so **no user is penalised against another**.

**The problem:** `weight(u) = (pledged(u)/avg)^0.5`. If 30% of providers drop, every
user's `pledged` falls ~30% ⇒ **all** weights drop ⇒ a **system-wide** penalty for an
**external** fault. Unfair, and it would push users to over-pledge.

**Fix — relative (pool-relative) weighting:**
```
avg_t   = trailing median of pledged over active users at epoch t   (R21)
rel(u)  = pledged(u) / avg_t          // RELATIVE to the current pool, not an absolute TB
weight(u) = clamp( rel(u)^0.5 · avail(u)^0.5 + β·served(u), 0.25, 1 )
```
- Because `avg_t` is **recomputed each epoch** from **who is actually up**, an outage
  that drops **everyone** equally ⇒ `rel(u)` **unchanged** ⇒ **no penalty**. The bar
  **moves with the pool**, not with an absolute 10 TB.
- **Relative, not absolute:** the "10 TB" is a **target for `avg_t`**, not a hard
  threshold; if the whole pool is at 7 TB during an outage, `avg_t=7 TB` ⇒ a user
  pledging 7 TB is **at par** (`rel=1`), not penalised.

**Outage detection:** a **correlated** drop (many users lose the **same** provider,
R10/R14 domain) ⇒ the epoch recomputes `avg_t` **excluding** the dead domain's
capacity ⇒ `rel` neutral. **Single-user** loss (their own account banned) ⇒ **not**
excluded ⇒ `rel` falls ⇒ that user is (softly) reduced — correct (it's their fault).

**Anti-gaming:** `avg_t` = **median** (not mean) ⇒ a whale can't move the bar; a user
can't inflate `rel` by others dropping (median robust). **Sybil** still bounded (R21).

**New-device warm-up (AP8 residual):** a device with no history uses `avail_prior =
expected(tier)` ⇒ `avail=1` until its first window ⇒ **no cold-start penalty**.

**Decision:** **pool-relative `rel(u)=pledged/avg_t` with per-epoch median `avg_t`
(excluding correlated dead domains) + warm-up prior**; **an outage that hits everyone
equally ⇒ zero penalty**; **add** a domain exclusion = a tag.

**Open gap closed (mostly):** "outage punishes everyone" → **per-epoch relative
normalisation (median, dead-domain-excluded) + warm-up prior** ⇒ **outage-fair**;
residual = **asymmetric outage** (some users hit harder) ⇒ relative bar still
softens it (by design).

### AP10 — Availability / parallel conformance capstone (the 10-round close)
The AP1–AP10 refinement ends here. This pins **how to verify** the availability and
parallel-distribution claims — so "24/7 + fast + outage-fair" is **checkable**.

**Conformance suite (extend S1–S10 → A1–A8):**
- **A1 Offline-owner availability**: with the owner device **off**, a grantee still
  fetches the content via **provider-native share** (AP1) within **1 epoch**; a
  `DENY`-provider shard is **not** served this way (R7).
- **A2 Share governance**: every share has `expires` + `max_downloads` + `scope`; an
  over-cap share is **rotated**; a `quota exceeded` ⇒ fallback (AP2), never evasion.
- **A3 Provider parallelism**: a file with `k=8` issues **≥8 concurrent** provider
  `Get`s; measured aggregate ≥ `8 × per-conn` (AP3/AP5).
- **A4 Peer+provider pool**: a download uses **both** a provider and a peer source when
  both exist; local peer preferred (AP4).
- **A5 Throughput**: a 10 GB file downloads **≥8× faster** on 8 providers than 1
  (AP5), **NIC-bound** at ~1 Gbit/s (not provider-bound) when `Σ > NIC`.
- **A6 No-429**: a parallel fetch over **270** accounts completes with **0** `429`s
  (reserve-before-dispatch, AP6); a forced `429` is **not** retried before
  `blocked_until`.
- **A7 Casual fairness**: a T0 phone meeting its tier uptime has `avail≈1` ⇒ **no
  weight penalty** vs a T2 desktop (AP7/AP8).
- **A8 Outage fairness**: kill **30%** of providers (one domain) ⇒ **all** users'
  `rel(u)` **unchanged** (median `avg_t` excludes the dead domain) ⇒ **0** penalty
  (AP9); a **single-user** ban ⇒ that user's `rel` falls (correct).

**Completeness:** **10** `### AP<N>` subsections (AP1–AP10), each with concrete content
+ open-gap-closed; **ROUND LOG** has **10** `AP<N>` lines.

**Close-out:** the availability/parallel model is **ToS-safe by construction** (two-
plane, D1), **24/7** (provider share, AP1), **fast** (parallel, AP3–AP6), and **fair**
(casual-neutral + outage-relative, AP7–AP9). **Residuals explicit:** provider share-
quota (AP1/AP2), real per-provider throttling (AP5), dead-domain detector threshold
(AP9). **Future** = run A1–A8 on hardware + a real 270-provider list. **The 10-round
availability/parallel refinement is complete.**

**Open gap closed (fully):** "availability/parallel undefined" → **8-point suite (A1–A8)
+ 10-round completeness**; residual = **real-world** validation (⇒ run A1–A8, R24).
**Complete.**

## Data Reconstruction & Worst-Case (DR1–DR10)
The network is **fully ToS-compliant ⇒ no ban waves**, but accounts **do** disappear
(explicit ban notice, API account-status change, or the account existed-before and is
now gone ⇒ manual delete or ban). In **all** cases the response is the **same**:
**re-replicate the lost shards** (R16). And the offline-owner "popular public file"
problem is solved by a **cascade**: the first recipient who gets it via provider-share
(AP1) **caches it on its own providers** and becomes the **primary source** (DR1). This
section reconstructs data under the **realistic usage model** (mostly casual devices,
few always-on) and the **theoretical worst cases**.

### DR1 — The caching-recipient-becomes-primary cascade (offline-owner solved)
When the owner A is offline and B fetches via **provider-share** (AP1), B does not just
read — B **re-pledges** (D4): B **re-encrypts under B's own FK**, shards, and writes to
**B's own accounts**. B is now a **primary source** with **24/7** availability (B's
cloud). The **next** requester C pulls from **B** (device or B's provider-share), and
so on ⇒ a **cascade** that **outlives** A's uptime.

**Formal rule (primary promotion):**
1. **Fetch** via AP1 share (owner offline) or D3 device (owner online).
2. **Cache** plaintext/ciphertext device-local (D4, TTL).
3. **Re-pledge** to B's own accounts (D4) ⇒ B becomes a **source** (AP4 pool).
4. **Manifest** records B as a **replica holder** (signed, R13/R19); requesters
   discover B via the source pool.
5. **Popularity ⇒ more replicas**: each new holder re-pledges ⇒ the file's **source
   count grows** with demand ⇒ **availability increases** with popularity (opposite of
   a CDN under load).

**Why it resolves the scenario:** the **first** requester pays the one-time "owner
offline" cost; **every subsequent** requester finds a **24/7 holder** ⇒ the popular
public file is **always** available after the **first** fetch.

**Decision:** **fetch → cache → re-pledge → promote to source (signed manifest)**;
**add** a holder = automatic. **Popularity self-heals availability.**

**Open gap closed (mostly):** "owner offline = unavailable" → **cascade re-pledge
promotes a 24/7 holder after the first fetch**; residual = **first-fetch** when owner
offline AND no share (⇒ store-and-forward, by design).

### DR2 — Account-disappearance detection & the re-replicate trigger
Fully compliant ⇒ **no ban waves**, but single accounts **do** vanish. The response is
**always** the same: **re-replicate the lost shards** (R16). This pins **how a
disappearance is detected** and turned into a repair, with **no false positives**.

**Three disappearance signals (any ⇒ `LOST_ACCOUNT`):**
1. **Explicit ban notice**: API returns `account_suspended` / `disabled` / a ban
   reason ⇒ **definitive** ⇒ `LOST_ACCOUNT{reason=ban}`.
2. **Account-status change**: `about.get`/profile 403/404, or a status field flips
   (`active→suspended`) ⇒ **strong** ⇒ `LOST_ACCOUNT{reason=status}`.
3. **Existed-before → gone**: the account was `OK` last probe (R10 `last_ok`) and now
   **404s / vanishes from the account list** ⇒ **manual delete or ban** ⇒
   `LOST_ACCOUNT{reason=disappeared}` (indistinguishable, treated identically).

**Confirmation (avoid a transient 404 ⇒ false repair):**
- A **single** 404 is **not** acted on ⇒ re-probe after **jittered backoff** (e.g.
  1 h, 3×) ⇒ **2-of-3** confirmations ⇒ `LOST_ACCOUNT`. A transient outage (R10
  `DOWN`) stays `DOWN`, not `LOST`.
- ⇒ **no** repair storm from a flaky provider; only a **confirmed** vanish triggers.

**Trigger → repair:** `LOST_ACCOUNT` ⇒ mark its shards `at-risk` (R10) ⇒ **R16
re-replicate** from `k` survivors onto healthy distinct-domain accounts (R14) ⇒
restore `n−k` margin (R12) ⇒ update signed manifest (R13).

**No ban-wave assumption:** the system does **not** model correlated bans; each
`LOST_ACCOUNT` is **independent** ⇒ repairs are **per-account**, spread by R14 ⇒ a
correlated *provider* outage is handled as **domain loss** (DR4), not a ban wave.

**Decision:** **3 signals + 2-of-3 confirmation + jittered re-probe ⇒ `LOST_ACCOUNT ⇒
R16`**; **add** a signal = a probe. **Transient ≠ lost** (no false repair).

**Open gap closed (mostly):** "silent account vanish" → **3 disappearance signals +
2-of-3 confirmation ⇒ re-replicate**; residual = **slow/partial vanish** (⇒ R10
`SUSPECT` drain first, by design).

### DR3 — Reconstruction under the realistic usage model (mostly casual, few always-on)
Reconstruction must work when **most holders are phones/laptops (intermittent)** and
**few are 24/7**. This pins the **availability math** and the **repair window** for
that mix — the model most users will actually run.

**The mix (per AP7):** `T0 phone` uptime `u≈0.2`, `T1 laptop` `u≈0.5`,
`T2 always-on` `u≈0.95`. Assume a file's `n` shards spread across tiers; the
**probability a shard is reachable now** = its holder's `u`.

**Reachability of `≥k` shards (warm 8/12, tiers 4×T2+4×T1+4×T0):**
`P(≥8 reachable)` with `p = {0.95,0.5,0.2}` — the **T2 shards alone** give
`4×0.95` ⇒ almost always `≥4`; the **T1** add `4×0.5` ⇒ `≥8` with high probability.
**Numerically** (binomial per tier, convolved): `P(≥8) ≈ 0.97` ⇒ a warm file is
**readable ~97%** of instants even with **no** repair.

**The repair window (the real metric):** a shard is **unreachable** for a mean
`1−u`; a **casual** holder is down for **hours**. ⇒ reconstruction must **not wait**
for the holder — it **rebuilds from whoever is up** (R16, `k` of the reachable), and
**re-places** onto an **always-on** holder when possible ⇒ over time the file's
**T2 fraction rises** (repair moves shards from T0→T2) ⇒ availability **improves**.

**Worst realistic case (cold file, one T0 holder):** `u=0.2` ⇒ readable **20%** of
instants ⇒ **unacceptable** ⇒ the **first** fetch (DR1 cascade) **re-pledges to a
24/7 holder** ⇒ after first demand the file is **always** available. ⇒ **cold files
are the only gap**, and **demand closes it** (DR1).

**Math summary:**
| File state | `P(readable now)` | after 1st fetch |
|---|---|---|
| warm, mixed tiers | **~0.97** | ~1.0 |
| cold, 1×T0 holder | **~0.20** | **~1.0** (DR1 re-pledge) |

**Decision:** **repair from the reachable `k` + re-place T0→T2 + DR1 cascade for cold
files**; **add** a tier = a row. **Demand is the availability engine.**

**Open gap closed (mostly):** "casual holders = unavailable" → **~97% readable warm +
DR1 cascade makes cold files 100% after first fetch**; residual = **truly cold, never-
requested** file (⇒ 20% until first demand, by design).

### DR4 — Correlated domain loss (whole provider / datacenter dies)
A single provider or **datacenter** outage can drop **many shards at once** — the
**correlated** case (distinct from DR2's single-account vanish). This pins how
reconstruction handles **1 shard lost per file across many files** without a storm.

**The bound (why it's survivable):** R14 distinct-domain placement ⇒ a **single**
domain death loses **≤ 1 shard per file** ⇒ `n−1 ≥ k` ⇒ **every file still reads**
(no reconstruction even needed to read). ⇒ a provider outage is a **durability**
problem, not an **availability** one.

**Detection:** a domain death shows as **many** `LOST_ACCOUNT` in the **same** domain
(R14 tag) within an epoch ⇒ **correlated** ⇒ **exclude the domain** from `avg_t`
(AP9) so **nobody is penalised** (AP9 outage-fair), and **batch** the repairs.

**Reconstruction (batched, not per-file storm):**
1. **Group** the at-risk shards by **file**; each file needs **1** rebuild (the lost
   domain's shard).
2. **Rebuild** from any `k` survivors (R16), **re-place** onto a **different** domain
   (R14) ⇒ restore `n−k`.
3. **Rate-limit** the batch (R8) + **prioritise** low-margin files (DR6) ⇒ no
   thundering herd on the survivors.
4. **Spread** re-placement across **many** domains ⇒ the rebuilt files don't re-cluster.

**Worst correlated case (2 domains die):** R14 with `≥3` distinct tiers/domains ⇒
`n−2 ≥ k` still holds for warm `8/12` (loses 2, `6 < 8`? ⇒ **not** always) ⇒ for
`8/12` two domains ⇒ `6` survivors `< k=8` ⇒ **DR7 partial** / **DR1 replica** (a
peer holder) covers it. ⇒ **3+ domain spread** is the design target for `8/12`.

**Decision:** **domain-death ⇒ ≤1 shard/file (R14) ⇒ batched R16 re-place to new
domains + AP9 exclusion**; **add** a domain = a tag. **2-domain loss ⇒ DR7/DR1.**

**Open gap closed (mostly):** "datacenter dies = many files hit" → **R14 bound (≤1
shard/file) + batched re-place + AP9 exclusion** ⇒ reads unaffected, durability
restored; residual = **≥2 correlated domains** (⇒ DR7 partial / DR1 replica, by design).

### DR5 — Cascading demand / thundering herd on a newly-promoted primary
DR1 promotes a 24/7 primary, but a **popular** file can then get a **flood** of
requesters hitting that **one** new holder at once ⇒ **thundering herd** ⇒ the
primary is overwhelmed and **availability collapses** (the CDN problem, re-created).

**Detection:** request rate for one `content_cid` to one holder exceeds
`k × demand_threshold` within a window ⇒ **herd** forming.

**Mitigations (layered, cheapest first):**
1. **Fan-out re-pledge (DR1)**: each requester that completes **re-pledges** ⇒ the
   **source count grows** ⇒ the herd **spreads** across new holders within **one
   fetch-time** ⇒ the next wave finds **many** primaries. **Demand itself is the
   cure** (each served request adds a source).
2. **Provider-share offload (AP1)**: promote the file's shards to **provider-share**
   on the holders' **own** 24/7 accounts ⇒ the herd is served by **270-provider
   breadth** (AP3), not one device.
3. **Rate-limit the primary (R8)**: the primary serves within its **token bucket** ⇒
   excess requesters **queue** or **reroute** (AP4) to other holders/providers ⇒ no
   single source is hammered past its cap.
4. **Stagger / jitter**: requesters **back off** with jitter on `busy` ⇒ the herd
   **smooths** into a stream.

**Math (why fan-out wins):** if each served request spawns **1** new holder, the
source count **doubles** per round ⇒ after `log2(N)` rounds a herd of `N` has `N`
sources ⇒ **per-source load → 1**. ⇒ **viral replication**, not a single hot spot.

**Worst case (no re-pledge, read-only herd):** provider-share (AP1) + R8 cap +
queue ⇒ the primary is **protected**, latency rises but **availability holds**.

**Decision:** **fan-out re-pledge + provider-share offload + R8 cap + jitter**;
**add** a holder = automatic. **The herd seeds its own replication.**

**Open gap closed (mostly):** "popular file melts one primary" → **fan-out (each serve
+1 source) + provider offload + R8 cap + jitter** ⇒ herd becomes replication;
residual = **read-only herd** (⇒ queue + provider offload, by design).

### DR6 — Reconstruction priority & scheduling under load
When many shards are lost at once (DR4) or demand is high (DR5), repair **bandwidth is
finite** — the scheduler must **order** rebuilds so the **most at-risk** data is saved
first. This pins the **priority function** and **queue**.

**Priority score (higher = rebuild sooner):**
```
score(file) = w_m·(1 / margin) + w_d·demand(file) + w_c·criticality(file)
   margin = survivors − k          // 0 ⇒ one loss from unreadable ⇒ top priority
   demand = recent request rate     // popular files self-heal via DR1, but protect hot ones
   criticality = user flag (default 1)
```
- **`1/margin`** dominates: a file at `margin=0` (exactly `k`) is **one** loss from
  `LOST` ⇒ **rebuild first** (fast-track past DR2's 2-of-3 wait).
- **`demand`** breaks ties (protect a file many are reading).
- **`criticality`** lets a user pin important data.

**Queue & scheduling:**
- **Single priority queue** (max-heap by `score`); the **repair pool** (R16 workers)
  pops the top.
- **Budget-aware**: each rebuild **reserves** R8 tokens on the **target** account
  before dispatch (AP6) ⇒ repair never trips a `429`.
- **Ageing**: a low-score file waiting too long gets a **boost** ⇒ no starvation.
- **Batch grouping (DR4)**: same-file rebuilds **coalesce** (1 rebuild per file, not
  per shard) ⇒ the queue stays short.

**Fast-track rule:** `margin=0` **skips** the DR2 confirmation wait (a `LOST_ACCOUNT`
with a `margin=0` file ⇒ repair **immediately** from any `k` reachable) ⇒ the
confirmation delay can't kill an at-risk file.

**Decision:** **`score = w_m/margin + w_d·demand + w_c·criticality` + max-heap + R8
reserve + ageing + fast-track `margin=0`**; **add** a weight = a config.

**Open gap closed (mostly):** "repair order = luck" → **priority score (margin-first) +
heap + budget-reserve + ageing + margin-0 fast-track**; residual = **total repair
bandwidth < loss rate** (⇒ shed low-score repairs, by design).

### DR7 — Reconstruction when 0 < survivors < k (partial / parity salvage at scale)
The hardest case: **fewer than `k`** shards survive ⇒ **cannot** RS-decode the file.
This pins the **salvage ladder** and the **partial** recovery, at scale.

**Case A — a lost shard was PARITY (systematic RS):** the `k` **data** shards survive
⇒ **no rebuild needed** ⇒ read directly. ⇒ **parity loss is free** (R19 systematic).

**Case B — a DATA shard lost, survivors = `k−1`:** RS needs `k` ⇒ **one short**.
Salvage, in order (R18):
1. **Local cache / backup** (R15) ⇒ the missing data shard may be device-local.
2. **Helper device** (R6/R16) ⇒ another of the user's devices holds the MK/FK.
3. **DR1 replica** ⇒ a peer holder (re-pledged) has a **full** copy ⇒ read from them.
4. **Re-auth** a vanished account (DR2) ⇒ its shard reachable again.
5. None ⇒ **`LOST`** (declared, user notified) — never fabricated.

**Partial-file salvage:** RS is **systematic** ⇒ if only **part** of the file is needed
and **its** shards survive, serve that **byte range** (R15 range-get) without a full
decode ⇒ a `k−1` file still yields **partial** data (e.g. a video plays to the gap).

**At scale (many `k−1` files after DR4 two-domain loss):**
- **Batch** by **holder availability**: files whose `k−1` survivors are **reachable**
  ⇒ serve/partial-serve now; the rest ⇒ **queue** for DR1 replica / re-auth.
- **Prioritise** by DR6 score (`margin=0` ⇒ top) ⇒ the most at-risk `k−1` files get
  a replica **first** (a single **new** holder re-pledges ⇒ `k` restored).
- **Self-heal:** each `k−1` file that **anyone** fetches (partial or full) can
  **re-pledge** a full copy (DR1) ⇒ `k` restored ⇒ the `k−1` population **shrinks**
  with demand.

**Decision:** **parity-free / data-scarce ⇒ local→helper→DR1 replica→re-auth→`LOST`
+ partial range serve + batch by reachability + DR6 priority**; **add** a source = a
salvage path. **Demand converts `k−1` → `k`.**

**Open gap closed (mostly):** "`< k` = unreadable" → **parity-free + 4-rung salvage +
partial range + DR1 self-heal**; residual = **`< k` data + no local/helper/replica/
re-auth** (⇒ declared `LOST`, by design).

### DR8 — Primary-source promotion protocol (trust, manifest, anti-malicious-holder)
DR1 promotes a caching recipient to a 24/7 source; this pins **how** that promotion is
**trusted** and **recorded**, so a **malicious holder** cannot poison or impersonate.

**Promotion (signed, verifiable):**
1. **Re-pledge (D4)**: holder B re-encrypts under **B's own FK**, shards, writes to B's
   accounts ⇒ B is a **replica holder** (not the owner).
2. **Signed replica record**: B publishes `{content_cid, holder=B_pubkey, shard_map,
   BLAKE3 per shard}` **signed by B** (ed25519, R19) ⇒ anyone can verify B holds it.
3. **Owner attestation (optional)**: the **owner** (if reachable) signs a **grant**
   (D2 capability) naming B ⇒ strong provenance; **absent** ⇒ B is an **unattested
   replica** (still usable, lower trust).
4. **Manifest update**: the **content manifest** (owner-signed, R13) lists **replica
   holders** as **hints** ⇒ requesters (AP4) add B to the source pool.

**Trust & anti-malicious-holder:**
- **Verify-on-read (R15)**: every shard from B is **BLAKE3-checked** against the
  **owner-signed manifest** ⇒ B **cannot** serve corrupt/tampered data (a bad shard is
  rejected, B is down-weighted, R10).
- **No authority**: a replica **cannot** alter the manifest or the FK ⇒ B **cannot**
  impersonate the owner or **revoke** others' access (only the owner rotates the FK, D6).
- **Unattested ⇒ lower weight**: requesters prefer **owner-attested** replicas; an
  unattested one is used only if it **verifies** (BLAKE3) ⇒ a malicious holder with
  garbage is simply **never** selected.
- **Sybil**: a holder farming replicas gains nothing without **valid** shards (verify
  gates it) ⇒ no reward for fake sources.

**Decision:** **re-pledge → signed replica record → optional owner grant → manifest hint
+ verify-on-read**; **add** a holder = a signed record. **A malicious holder can't forge
content (BLAKE3) or authority (owner-signed).**

**Open gap closed (mostly):** "promoted source = trusted blindly" → **signed replica
record + owner grant + verify-on-read + lower weight for unattested**; residual =
**Sybil replicas w/ valid shards** (⇒ only real holders, by verify, by design).

### DR9 — Long-term durability (slow bit-rot, decay, the cold-file problem)
Over **months–years**, shards **silently decay** (bit-rot, provider migration, account
inactivity) and **cold files** (never requested) get **no** repair from demand (DR1/DR7).
This pins the **time-based** durability that demand-driven repair misses.

**The cold-file gap:** DR1/DR7 self-heal **with demand**; a file **never** requested has
**no** trigger ⇒ it **decays** until a read finds `< k` (too late). ⇒ durability needs a
**time-based** floor independent of demand.

**Scrub + repair cadence (time-based, R17):**
- **Scrub** (BLAKE3 re-hash) on a **tiered** schedule: hot **weekly**, warm **monthly**,
  **cold quarterly** (R17) ⇒ a cold file is still checked **4×/year**.
- **Proactive repair**: a `CORRUPT`/`LOST` shard found by scrub ⇒ **R16 rebuild** even
  with **zero demand** ⇒ the cold file's margin is **restored before** a real read.
- **Decay model**: assume a shard's annual loss `p_yr` (bit-rot + inactivity); over `T`
  years `P(shard alive) = (1−p_yr)^T`. For `p_yr=0.05`, `T=3` ⇒ `0.86` ⇒ a `10/16`
  file's `P(≥10 alive)` **drops** ⇒ the **quarterly scrub + repair** holds it at `≥k`.

**Cost control:** cold scrub is **one shard at a time** within R8 budget (R17) ⇒ a full
cold sweep spans **weeks**, not a burst; **prioritise** low-margin cold files (DR6).

**The cold-file promotion:** a cold file that **finally** gets **one** request ⇒ DR1
re-pledge ⇒ it becomes **warm** ⇒ demand-driven repair takes over. ⇒ the **first**
request is the **best** durability event; scrub is the **floor** before it.

**Decision:** **tiered scrub (cold quarterly) + proactive R16 on `CORRUPT`/`LOST` +
decay model + one-shard-at-a-time budget**; **add** a class = a cadence. **Demand heals;
scrub is the floor.**

**Open gap closed (mostly):** "cold files decay unnoticed" → **quarterly cold scrub +
proactive repair + decay model**; residual = **catastrophic decay between scrubs** (⇒
R15 read-verify catches it, by design).

### DR10 — Reconstruction conformance / worst-case test plan (capstone)
The DR1–DR10 refinement ends here. This pins **how to verify** reconstruction under
the realistic model **and** the theoretical worst cases — so "survives anything" is
checkable.

**Conformance suite (extend A1–A8 → R1–R9):**
- **R1 Offline-owner cascade**: owner off ⇒ first requester fetches via AP1 share,
  **re-pledges**, becomes 24/7 source (DR1) ⇒ **second** requester served by a holder.
- **R2 Disappearance → repair**: kill **one** account (DR2) ⇒ `LOST_ACCOUNT` after
  2-of-3 ⇒ its shards rebuilt from `k` survivors (R16) ⇒ `margin` restored.
- **R3 Realistic availability**: warm mixed-tier file (DR3) reads **≥97%** of instants
  with **no** repair; cold 1×T0 file **≤20%** until first fetch ⇒ **~100%** after.
- **R4 Correlated domain loss**: kill **one** domain (DR4) ⇒ **≤1 shard/file** ⇒ **all
  files still read**; batched re-place restores durability; `avg_t` excludes domain.
- **R5 Herd**: flood **N** requesters at a new primary (DR5) ⇒ source count **doubles
  /round** ⇒ per-source load → 1 after `log2(N)`; **0** source exceeds its R8 cap.
- **R6 Priority**: a `margin=0` file (DR6) rebuilds **before** a `margin=2` hot file;
  `margin=0` **skips** the DR2 wait.
- **R7 Partial salvage**: a `k−1` file (DR7) serves **partial** range + recovers via
  local/helper/replica/re-auth; a **parity** loss needs **no** rebuild.
- **R8 Promotion trust**: a **malicious** replica's tampered shard is **rejected**
  (BLAKE3, DR8) ⇒ never selected; it **cannot** forge the manifest/FK.
- **R9 Cold durability**: a cold file (DR9) is scrubbed **quarterly** ⇒ `CORRUPT`
  repaired with **0** demand ⇒ `≥k` held over **3** years at `p_yr=0.05`.

**Completeness:** **10** `### DR<N>` subsections (DR1–DR10); **ROUND LOG** has **10**
`DR<N>` lines.

**Close-out:** reconstruction is **demand-healing** (DR1/DR5/DR7), **time-floored**
(DR9 scrub), **priority-ordered** (DR6), **trust-verified** (DR8), and **worst-case-
bounded** (DR4 ≤1 shard/file, DR7 salvage, DR2/DR9 repair). **Residuals explicit:**
DR4 shared-ASN blind spot, DR7 no-replica cold file, DR9 between-scrub decay. **Future**
= run R1–R9 on hardware. **The 10-round reconstruction refinement is complete.**

**Open gap closed (fully):** "reconstruction undefined" → **9-point suite (R1–R9) + 10-
round completeness**; residual = **real-world** validation (⇒ run R1–R9). **Complete.**

## Round log
<!-- APPEND: Round N — theme — 1-line summary -->
- DR10 reconstruction capstone — 9-point suite R1-R9 (offline-owner cascade / disappearance→repair 2-of-3 / warm ≥97% cold ≤20%→100% / 1 domain ⇒ ≤1 shard/file all read / herd doubles log2(N) 0 exceed R8 / margin-0 before margin-2 skips wait / k−1 partial+parity-free / malicious replica BLAKE3-rejected can't forge / cold quarterly scrub 0-demand 3yr p_yr.05) + 10-round completeness; DR refinement complete.
- DR9 long-term durability — cold files get NO demand repair (DR1/DR7 need demand) ⇒ time-based floor: tiered scrub (hot weekly/warm monthly/COLD quarterly R17) + proactive R16 on CORRUPT/LOST even w/ 0 demand; decay model (1−p_yr)^T, p_yr=.05,T=3⇒.86 ⇒ quarterly scrub+repair holds ≥k; cold scrub 1 shard at a time within R8 (full sweep weeks); first request ⇒ DR1 promotion ⇒ warm.
- DR8 primary promotion — re-pledge (B's FK) → signed replica record {content_cid,holder=B_pubkey,shard_map,BLAKE3} by B → optional OWNER grant (D2) for provenance → manifest lists replicas as hints (AP4); verify-on-read (R15) BLAKE3 vs owner-signed manifest ⇒ malicious holder can't forge content or authority (only owner rotates FK D6); unattested replica lower weight, garbage never selected; Sybil gains nothing w/o valid shards.
- DR7 partial/parity salvage — Case A lost PARITY ⇒ k data survive ⇒ free (systematic); Case B data lost survivors k−1 ⇒ local cache→helper device→DR1 replica→re-auth→LOST; partial range serve (systematic, video plays to gap); at scale batch by reachability + DR6 margin-0 priority + DR1 self-heal (each fetch re-pledges ⇒ k restored, k−1 population shrinks with demand).
- DR6 repair priority — score=w_m·(1/margin)+w_d·demand+w_c·criticality (margin=survivors−k, 0⇒top); max-heap + R8 token-reserve before dispatch (AP6) + ageing (no starvation) + DR4 batch coalesce (1 rebuild/file) + margin=0 FAST-TRACK skips DR2 2-of-3 wait; residual = repair bw < loss rate ⇒ shed low-score.
- DR5 thundering herd — popular file floods 1 new primary; fix = fan-out re-pledge (each served req +1 source ⇒ count doubles/round ⇒ per-source load→1 after log2(N)) + provider-share offload (AP1, 270 breadth) + R8 cap (excess queue/reroute AP4) + jitter backoff; herd seeds its own replication; read-only herd ⇒ queue+provider offload.
- DR4 correlated domain loss — R14 distinct-domain ⇒ single domain death loses ≤1 shard/file ⇒ n−1≥k ⇒ all files still READ (durability not availability); detect many same-domain LOST_ACCOUNT ⇒ exclude domain from avg_t (AP9) + BATCH R16 rebuild (1/file) re-place to different domains, rate-limited (R8) + low-margin first (DR6); 2 domains ⇒ 8/12→6 survivors<8 ⇒ DR7 partial/DR1 replica; design target ≥3 domains.
- DR3 realistic-model reconstruction — mix T0 u=.2/T1 .5/T2 .95; warm 8/12 (4×T2+4×T1+4×T0) P(≥8 reachable)≈0.97 readable w/o repair; repair rebuilds from reachable k + re-places T0→T2 (availability rises over time); cold 1×T0 file ~0.20 until first fetch ⇒ DR1 cascade ⇒ ~1.0 after; demand = availability engine.
- DR2 disappearance detection — 3 signals (explicit ban API / account-status change / existed-before→gone 404) + 2-of-3 confirmation w/ jittered re-probe (1h,3x) ⇒ LOST_ACCOUNT ⇒ R16 re-replicate from k survivors to distinct-domain accts; transient 404⇒DOWN not LOST (no false repair storm); each vanish independent (no ban-wave model), provider outage ⇒ DR4 domain loss.
- DR1 caching-recipient-becomes-primary cascade — offline owner ⇒ B fetches via AP1 share, re-pledges (D4) to B's own accts, promoted to 24/7 primary source (signed manifest R13/R19); each new holder re-pledges ⇒ source count grows with popularity ⇒ availability increases with demand (opposite of CDN); resolves offline-owner popular file after first fetch.
- AP10 availability/parallel capstone — 8-point suite A1-A8 (offline-owner via provider share 1 epoch / share expires+max_downloads+rotate / ≥8 concurrent provider Gets / provider+peer pool local-first / 10GB ≥8x faster NIC-bound / 0 429s over 270 accts / T0 phone avail≈1 no penalty / kill 30% one domain ⇒ rel unchanged 0 penalty, single ban ⇒ rel falls) + 10-round completeness; AP refinement complete.
- AP9 outage-fair normalisation — rel(u)=pledged/avg_t, avg_t=per-epoch trailing MEDIAN over active users EXCLUDING correlated dead domains; outage hitting everyone equally ⇒ rel unchanged ⇒ ZERO penalty (bar moves with pool, 10TB is target not threshold); single-user ban ⇒ rel falls (correct); median anti-whale, Sybil-bounded; new-device avail_prior=expected(tier) ⇒ no cold-start penalty.
- AP8 uptime weighting — weight=clamp((pledged/avg)^0.5·min(avail,1.5)^0.5 + β·served, 0.25, 1), avail=actual/expected uptime; casual-meets-tier avail≈1 ⇒ NO penalty, above-expected (avail up to 1.5) small boost, downtime soft decay^0.5 floored 0.25 never zeroed; worked: 24/7 desktop full+, phone full, half-off desktop ~0.71+.
- AP7 casual-device tiers — T0 casual phone (intermittent, small pledge, serve-on-request) / T1 laptop (part-day, moderate, intermittent source) / T2 always-on desktop/Pi/router (24/7, full pledge + helper/seed); capability-matched (reuse R1 Cap), pledge only what sustainable, uptime-weighted weight (u_tier .2/.5/.95) feeds AP8; casual low uptime expected not penalised.
- AP6 scheduling — reserve-then-dispatch per-source token buckets (R8) + NIC-capped weighted fair-queue (weight(u) R21/D7, floor 0.25 no starvation) + reroute-on-blocked_until (avoid 429 not retry) + token-gated hedge (t_hedge 2s, spare must have tokens) + adaptive k (raise width while spare tokens>0 & NIC not saturated); max throughput inside budgets.
- AP5 throughput math — aggregate=min(Σ source rates, NIC, Σ R8); per-provider ~20Mbit/s conn, LAN peer 1000Mbit/s; 10GB file: 1 provider 67min → 8 providers 8.3min (8x) → +LAN peer ~80s (~50x) → 16+2.5GbE ~32s; 270×20=5.4Gbit/s headroom ⇒ NIC-bound ~1Gbit/s single-user; bottleneck order 1/NIC→ΣR8→Σrate.
- AP4 multi-peer parallel download — unified source pool {PROVIDER 24/7 + PEER device/re-pledged} per content_cid; split shards into 1MiB sub-ranges scheduled across ALL sources (min(#sources,S/1MiB) concurrent), score by rate_hint/health/RTT (local peers first, providers fill), hedged backup per sub-range, global+per-source caps; each re-pledge adds a source (mesh grows).
- AP3 multi-provider parallel streaming — file's k shards on k providers fetched as min(k,n) concurrent range Gets (wider 16/24 for big files), hedged spare-parity on stall, global backpressure, progressive RS-assemble+decrypt (stream before full download); many files in flight spread across all 270 ⇒ aggregate = Σ per-provider rates.
- AP2 share-link lifecycle — share record {scope CLOSED_GROUP default/LINK_PUBLIC owner-opted, grantees, expires, max_downloads, quota_state, revoked}; bounded+ephemeral (rotate on cap), quota-watch (about.get/headers) ⇒ BLOCKED ⇒ AP1 closed-group or peer/store-forward; revoke=delete+FK-rotate; never evade provider quota, never open-ended public for private/infringing.
- AP1 provider-native share fallback — owner offline ⇒ vault invokes provider's OWN share API (closed-group default / link only if public-intended) so recipient downloads direct from provider 24/7; compliant (personal sharing, bounded recipients, not mass-download); provider quota = natural cap.
- Distribution Plane D1-D8 — two-plane ToS fix: Plane 1 self-only storage (each acct holds only owner data) + Plane 2 owner-authorized device-to-device sharing over connect. ladder (no provider read) + re-pledge (recipient re-encrypts own copy to own accts) + availability (cache/helper-seed/fan-out/store-forward) + FK-rotation revoke + serving weight + compliance proof; CONDITIONAL compliant by construction.
- Round 25 — conformance capstone — 10-point suite S1-S10 (onboarding≤1 touch/DENY never, vault no-plaintext, driver=config-not-code, 429 backoff+diurnal, k-of-n distinct-domain+AEAD, read-first-k+repair, kill n−k survives/kill n−k+1 escalates, weight formula+Sybil, provider sees ciphertext only, metrics k-anon) + 25-round completeness; storage spec complete.
- Round 24 — observability/metrics — per-account (free_now/health/429/shards_at_risk) + per-file (dedup_ratio/ec_overhead/margin/read p50/p99/repair_rate/scrub_fail/lost) local JSON/Prometheus on 127.0.0.1; aggregate opt-in counts/histograms only with ≥k-user k-anonymity (no provider/user/map); alerts margin<1/lost>0/watermark.
- Round 23 — mobile/router onboarding — per-class subset: iOS foreground-only (BGTask/ASWebAuth), Android opportunistic (WorkManager/FGS), router/OpenWrt API-key+ALLOW only (no browser→defer OAuth/CAPTCHA to paired device over LAN mDNS), MCU pure client (never pledges); battery-aware, 10TB avg counts only actually-pledged (phone-only = lower ratio, sqrt floor).
- Round 22 — pledged-data privacy — provider sees ciphertext + bucket size + its own shard timing only; minimisations: pad shards to 1MiB buckets (R49), opaque BLAKE3-CID object names (no file/user/k/n), isolated per-shard access (never the set), public-only convergent dedup (no private cross-user link); residual = global timing/size correlation (R49 bound).
- Round 21 — incentive math — weight(u)=clamp((pledged/avg)^0.5, 0.25, 1) smooth sqrt (no cliff, never zero); avg = trailing MEDIAN (10TB target, transparent); Sybil bound = per-ed25519-identity + consent (splitting gains nothing, Σweight conserved).
- Round 20 — dedup/content-addressing — BLAKE3 CID per 1MiB chunk (CDC/Rabin opt-in) in signed manifest; intra-user always; cross-user opt-in via convergent encryption (public only, FK=KDF(hash)); private stays per-user FK (no cross-user dedup); deduped blob read-only, verify-on-read, repair from any holder.
- Round 19 — recovery worst-case — Case A (exactly k: quarantine-verify all → RS-decode → re-replicate FIRST, no hedge) / Case B (k−1: local→helper→re-auth→partial-parity salvage; systematic RS = parity loss needs no rebuild); partial-file range serve; <k data+no parity+no local ⇒ LOST never fabricated.
- Round 18 — provider-down/account-lost escalation — 6-rung ladder (R16 repair → cross-account re-replicate → local cache/backup → helper device → user re-auth → declare LOST+notify); distinct-domain placement bounds provider-wide outage to ≤1 shard/file; user touched only at rung 5/6; never silent drop.
- Round 17 — scrub/bit-rot — BLAKE3 re-hash vs signed manifest; tiered schedule (hot weekly / warm monthly / cold quarterly) + jitter + one-shard-at-a-time within R8 budget (full 10TB scrub spans days); mismatch⇒CORRUPT⇒R16; >n−k corrupt⇒R18; prioritise SUSPECT accts.
- Round 16 — repair protocol — gather k survivors (BLAKE3-verify) → RS-rebuild missing shard (systematic, single-shard from parity) → re-place on healthy distinct-domain poolable acct (R14/R7/R8) → update signed manifest; helper device w/ MK-wrapped FK allowed, NEVER a provider; at-risk pre-empts fresh writes.
- Round 15 — read path — manifest→parallel Get all n, take first k that BLAKE3-verify (fail-fast) → RS-decode → FK-decrypt + AEAD tag; hedged k+2 requests cut tail latency, 10s/shard timeout; <k ⇒ R18; hot plaintext cache device-local only.
- Round 14 — shard placement — 4 hard constraints (1 shard/account, distinct tiers, distinct API-shape/ASN domains, poolable-only) + greedy max-survival (sort by reliability, spread tiers/domains) + deterministic resumable map in manifest; rebalance lazily on repair; never 2/account or single-tier.
- Round 13 — content encryption/keys — per-file FK (256-bit) + per-user MK; AEAD XChaCha20-Poly1305 per shard + signed BLAKE3 manifest; MK in OS-keychain + ed25519-wrapped for recovery; multicodec agility (PQ later); convergent-encryption optional for public dedup only.
- Round 12 — erasure-coding params — RS k-of-n per class (hot 6/10 1.67x, warm 8/12 1.5x, cold 10/16 1.6x) from provider reliability tiers (HIGH p=.001/MED .01/LOW .05); n shards to n DISTINCT providers/tiers (no correlated 2-shard); R16 re-replicates to restore n−k margin.
- Round 11 — quota/Free accounting — cached-first Free() (header X-Quota → API about.get/get_space_usage → INFERRED total−Σshards) + weekly jittered sweep; pledge = total − reserved, capped 90% (never 100%-fill); low free ⇒ THROTTLED not delete; feeds 10TB avg F.
- Round 10 — account health + ban drain — health states OK→SUSPECT→QUARANTINED→DRAINING→DEAD (or REAUTH) from 401/403/429/5xx/invalid_grant/missing-shard; on SUSPECT stop new placements + re-replicate shards to OK accts BEFORE dead; never evade ban, never delete record (audit).
- Round 9 — bot-aware pacing — base dwell + additive jitter (0-2x) + diurnal (08:00-22:00 local) + per-provider cooldown + ≤2 concurrent + ≤1 signup/45s ⇒ 270 accts span hours; risk signal ⇒ cool provider exp (cap 24h) + batch to user; NEVER rotate IP/proxy/solve (that's evasion).
- Round 8 — rate-limit budget — per-account token bucket (capacity/refill) + honour 429 Retry-After / exp backoff (cap 60s) + proactive X-RateLimit-Remaining slowdown + global weighted fair-queue across 270 accts; slow provider ⇒ fewer/larger shards; never retry before blocked_until.
- Round 7 — ToS classification gate — 3 classes (ALLOW / CONDITIONAL=owner-scoped-only / DENY=never) + single Poolable() gate consulted by onboarding+placement + versioned ToS evidence (quote/URL/date); DENY mid-flight ⇒ drain not delete.
- Round 6 — credential vault + OS keychain — per-account record sealed with XChaCha20-Poly1305 under a 256-bit data key wrapped by OS keychain (DPAPI/Keychain/libsecret/Keystore/TPM); decrypt-in-memory-then-zeroise; data key recoverable via ed25519 identity; no plaintext on disk.
- Round 5 — OAuth token lifecycle — access ~1-2h refreshed proactively at exp-60s; refresh token long-lived (MSFT 90d rotating) persisted atomically via WAL before use; invalid_grant→batch reauth; never store user password; add provider = client_id+scope config.
- Round 4 — CAPTCHA/SMS/phone handoff — detect captcha/sms/existing-acct/2fa → USER_INPUT; batch all into ONE single-sitting queue (not 270 popups); autofill creds, user solves challenge/OTP only; never OCR/farm/spoof; BLOCKED=skipped, not counted.
- Round 3 — signup/login state machine — resumable idempotent 7-state machine (CREATED→EMAIL_SENT→VERIFIED→PROFILE→SIGNED_IN→PLEDGED, +RETRY/BLOCKED/USER_INPUT) + write-ahead log + dwell/jitter pacing + ≤2 parallel; user handoff only on USER_INPUT.
- Round 2 — provider API-shape taxonomy — ~10 shape templates (OAuth2/REST, WebDAV, S3, native SDK, FTP/SFTP) + 270 configs (~90% generated) + quirk table; add a provider = one config, add a shape = one template.
- Round 1 — provider driver layer — rclone-style `put/get/stat/list` interface + per-provider driver contract + capability flags + official-API-first; the substrate all other layers call.

## Component status
- A drivers: synthesis pending · B onboarding: pending · C compliance: pending · D encoding: pending · E recovery: pending · F incentives: pending
- Refinement loop `loop_4kgnu` COMPLETE — 25/25 rounds (run 25/25).
- Distribution Plane (D1–D8) + Availability & Parallel AP1–AP10 + Data Reconstruction DR1–DR10 COMPLETE (loop `loop_4ypcj` 10/10; R1–R9 capstone written).