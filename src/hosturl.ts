// Host URL resolution — how a joiner finds the host's LAN signaling endpoint.
//
// The Phase 0 two-device test is: a laptop runs `serve <port>` (the host) and an Android
// phone runs its own `serve <port>` in Termux (the joiner). The join page is HTML served by
// whichever server the phone opened. If that page posted /signal to its *own* origin it would
// talk to the phone's Termux server, not the laptop — so the two never meet.
//
// Resolution order for the signaling base (first hit wins):
//   1. invite.host          — the laptop embedded its LAN URL in the token (authoritative)
//   2. same-origin          — the page was opened directly from the laptop (host page, or a
//                             phone that loaded the laptop's URL), so relative /signal is right
//   3. explicit override    — a `?host=` query param / <input> for manual entry
//
// The laptop computes its LAN URL from the OS network interfaces (no external service, no
// mDNS): the first non-internal IPv4 on a private range, combined with the listen port.
import { networkInterfaces } from 'node:os'
import type { InvitePayload } from './invite.js'

/** A candidate signaling base, normalised (no trailing slash). */
export type SignalBase = string

/** Normalise a base URL: trim, drop a trailing slash, reject non-http(s). */
export function normalizeBase(raw: string): SignalBase {
  let s = (raw || '').trim()
  if (!s) throw new Error('empty host url')
  s = s.replace(/\/+$/, '')
  if (!/^https?:\/\//i.test(s)) throw new Error(`not an http(s) url: ${s}`)
  return s
}

/** Build the signaling base from the invite payload, an optional override, and the page's
 *  own origin (window.location.origin in the browser; '' in Node/tests).
 *
 *  Resolution: override → invite.host → same-origin. Throws if none resolve. */
export function resolveSignalBase(
  invite: Pick<InvitePayload, 'host'> | null | undefined,
  opts: { override?: string; origin?: string } = {},
): SignalBase {
  if (opts.override) return normalizeBase(opts.override)
  if (invite && invite.host) return normalizeBase(invite.host)
  if (opts.origin) return normalizeBase(opts.origin)
  throw new Error('no signaling base: invite has no host and no same-origin available')
}

/** Join a base and a path into a full URL, collapsing duplicate slashes. */
export function signalUrl(base: SignalBase, path = '/signal'): string {
  return base.replace(/\/+$/, '') + path
}

/** Find the first private (RFC1918) IPv4 address on the host, preferring en0/eth0 order.
 *  Returns null if none (e.g. a phone with only a loopback or a cellular-only route). */
export function firstPrivateIPv4(): string | null {
  const ifaces = networkInterfaces()
  // stable-ish preference: common LAN interface names first, then everything else
  const preferred = ['en0', 'eth0', 'wlan0', 'en1', 'eth1']
  const names = Object.keys(ifaces).sort((a, b) => {
    const ia = preferred.indexOf(a)
    const ib = preferred.indexOf(b)
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib)
  })
  for (const name of names) {
    for (const addr of ifaces[name] ?? []) {
      // family is 'IPv4' on Node ≥18, 4 on older; skip internal (127.0.0.1)
      const fam = (addr as any).family
      if (fam !== 'IPv4' && fam !== 4) continue
      if (addr.internal) continue
      const p = addr.address.split('.').map(Number)
      if (p.length !== 4) continue
      const isPrivate =
        p[0] === 10 ||
        (p[0] === 172 && p[1] >= 16 && p[1] <= 31) ||
        (p[0] === 192 && p[1] === 168)
      if (isPrivate) return addr.address
    }
  }
  return null
}

/** Compute the host's LAN signaling base (e.g. 'http://192.168.0.153:8098'), or null if the
 *  host has no private IPv4 (then the invite simply omits `host` and same-origin is used). */
export function hostSignalBase(port: number): string | null {
  const ip = firstPrivateIPv4()
  if (!ip) return null
  return `http://${ip}:${port}`
}