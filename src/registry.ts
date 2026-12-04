// CHAPS technology registry — the single integration point for all 200+ links.
// Raw data lives in data/technologies.tsv (url, httpStatus, title) captured from resources.txt.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

export type Layer =
  | 'transport' | 'discovery' | 'nat' | 'content' | 'state' | 'naming'
  | 'sync' | 'mesh' | 'anonymity' | 'social' | 'fs' | 'sim' | 'lists' | 'misc'

/** [S] serverless-critical · [o] optional/deferred · [-] tangential/reading */
export type Serverless = 'S' | 'o' | '-'

export interface Tech {
  url: string
  status: string
  title: string
  layer: Layer
  serverless: Serverless
}

// Ordered rules: first match wins. Kept coarse on purpose — refine as modules land.
const RULES: Array<[Layer, RegExp]> = [
  ['sim', /oversim/i],
  ['lists', /awesome|alternative-internet|decentralizedweb|protocol\.ai|saft|maidsafe|autonomi|gist\.github|redecentralize/i],
  ['discovery', /airpaste|airswarm|polo|dns-discovery|multicast-dns|node_mdns|bonjour|discovery-swarm|discovery-channel|dht|k-bucket|k-rpc|dhtkv|kad|nostr|hash-to-port|network-address/i],
  ['nat', /upnp|nat[_-]|nat\.|stun|turn|application-level|openwrt|dd-wrt|firmae|deviwiki|techinfodepot|hash-to-port|network-address/i],
  ['naming', /ipns|handshake|uniform_resource|kerberos|indieauth|social-proof|webmention|bitcore|elliptic|libsodium|openssh/i],
  ['state', /m-ld|gun\.eco|orbitdb|hyperdb|noms|zerotier|etcd|assassin|genos|gdb|mutex/i],
  ['mesh', /reticulum|meshtastic|meshcore|disaster-radio|cellsol|qaul|n2n|dn42|freifunk|guifi|nyc_mesh|netsukuku|batman|optimized_link|bitchat|blecat|meshbird|geocode|wifi-triangulate/i],
  ['anonymity', /i2p|freenet|hyphanet|fred|torproject|riffle|urbit|hidden-lake|tribler|cryptor|retroshare|waste|twister|nntpchan|secushare/i],
  ['social', /indieweb|microformats|webmention|indieauth|activitypub|ostatus|websub|micropub|posse|bridgy|friendica|pleroma|socialhome|scuttlebutt|ssb|nostr|solid|radicle|databag|berty/i],
  ['sync', /syncthing|resilio|fromsmash|copyparty|onionshare|croc|filepizza|dat-cp|airpaste|blecat|vdo\.ninja|slskd|retroshare|aether/i],
  ['content', /ipfs|boxo|chunker|ipld|multiformats|dat-ecosystem|dat-js|dat-now|hypercore|hyperdrive|hyperdiscovery|hypercloud|btfs|tahoe|storj|sia\.tech|filebase|polybase|zeronet|arvados|sneakernet|hyperdb|hyperirc|hypertweet|multidrive|multidat/i],
  ['fs', /ceph|gluster|lizardfs|moosefs|beegfs|xtreemfs|elliptics|coda|whamcloud|lustre|perkeep|tahoe/i],
  ['transport', /libp2p|webrtc|quic|webtransport|simple-peer|simple-websocket|trystero|chitchatter|signalhub|webcat|webtorrent|bittorrent|libutp|utp|dumbpipe|croc|filepizza|peervision|hyperpipe|hypervision|rtsp|torrent-stream|peerflix|torrent-mount|noise|telehash|go-peer|secushare|openlibernet|cryptor|mutex/i],
]

const SERVERLESS_BY_LAYER: Record<Layer, Serverless> = {
  transport: 'S', discovery: 'S', nat: 'S', content: 'S', state: 'S',
  naming: 'o', sync: 'S', mesh: 'o', anonymity: 'o', social: 'o',
  fs: 'o', sim: 'S', lists: '-', misc: '-',
}

export function classify(url: string, title = ''): Layer {
  const hay = `${url} ${title}`
  for (const [layer, re] of RULES) if (re.test(hay)) return layer
  return 'misc'
}

let cache: Tech[] | null = null

export function loadRegistry(): Tech[] {
  if (cache) return cache
  const here = dirname(fileURLToPath(import.meta.url))
  const tsv = readFileSync(join(here, '..', 'data', 'technologies.tsv'), 'utf8')
  cache = tsv.split('\n').filter(Boolean).map((line) => {
    const [status, url, title = ''] = line.split('\t')
    const layer = classify(url, title)
    return { url, status, title, layer, serverless: SERVERLESS_BY_LAYER[layer] }
  })
  return cache
}

export const listByLayer = (l: Layer) => loadRegistry().filter((t) => t.layer === l)
export const listServerless = () => loadRegistry().filter((t) => t.serverless === 'S')
export const get = (url: string) => loadRegistry().find((t) => t.url === url)