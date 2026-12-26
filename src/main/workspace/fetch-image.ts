// An agent picks these addresses, so the download must not reach this PC or the local network.
import { lookup as dnsLookup } from 'dns'
import { readFile, stat } from 'fs/promises'
import { get as httpGet, type IncomingMessage } from 'http'
import { get as httpsGet } from 'https'
import { BlockList, isIP, type LookupFunction } from 'net'
import { networkInterfaces } from 'os'
import { parse } from 'path'

const MAX_BYTES = 25 * 1024 * 1024
const TIMEOUT_MS = 30_000
const MAX_REDIRECTS = 5
const REDIRECTS = [301, 302, 303, 307, 308]

export interface ImageFile {
  name: string // its extension matches the bytes
  data: Uint8Array<ArrayBuffer>
}

// 198.18.0.0/15 is left out on purpose: VPN tools with fake-ip DNS resolve public hosts there.
// IPv4 rules also match IPv4-mapped IPv6 addresses.
const LOCAL: [net: string, prefix: number, family: 'ipv4' | 'ipv6'][] = [
  ['0.0.0.0', 8, 'ipv4'],
  ['10.0.0.0', 8, 'ipv4'],
  ['100.64.0.0', 10, 'ipv4'],
  ['127.0.0.0', 8, 'ipv4'],
  ['169.254.0.0', 16, 'ipv4'],
  ['172.16.0.0', 12, 'ipv4'],
  ['192.0.0.0', 24, 'ipv4'],
  ['192.168.0.0', 16, 'ipv4'],
  ['224.0.0.0', 4, 'ipv4'],
  ['240.0.0.0', 4, 'ipv4'],
  ['::', 96, 'ipv6'], // ::, ::1 and the old IPv4-compatible form
  ['64:ff9b::', 96, 'ipv6'],
  ['64:ff9b:1::', 48, 'ipv6'],
  ['fc00::', 7, 'ipv6'],
  ['fe80::', 10, 'ipv6'],
  ['fec0::', 10, 'ipv6'],
  ['ff00::', 8, 'ipv6']
]

export function localAddresses(): BlockList {
  const list = new BlockList()
  for (const rule of LOCAL) list.addSubnet(...rule)
  // This PC can also have public addresses, and with IPv6 so can the rest of its network.
  for (const a of Object.values(networkInterfaces()).flat()) {
    if (!a || a.internal) continue
    if (a.family === 'IPv6') list.addSubnet(a.address, 64, 'ipv6')
    else list.addAddress(a.address)
  }
  return list
}

function imageFile(name: string, data: ImageFile['data'], source: string, hint = ''): ImageFile {
  const head = Buffer.from(data.subarray(0, 12)).toString('latin1')
  const ext = head.startsWith('\x89PNG\r\n\x1a\n')
    ? 'png'
    : head.startsWith('\xff\xd8\xff')
      ? 'jpg'
      : head.startsWith('GIF87a') || head.startsWith('GIF89a')
        ? 'gif'
        : head.startsWith('RIFF') && head.endsWith('WEBP')
          ? 'webp'
          : null
  if (!ext) throw new Error(`${source} is not a png, jpg, webp or gif image${hint}`)
  return { name: `${parse(name).name || 'image'}.${ext}`, data }
}

const tooBig = (source: string): Error =>
  new Error(`${source} is larger than ${MAX_BYTES / 1024 / 1024} MB: use a smaller image`)

export async function readImage(path: string): Promise<ImageFile> {
  const info = await stat(path)
  if (!info.isFile()) throw new Error(`${path} is not a file`)
  if (info.size > MAX_BYTES) throw tooBig(path)
  return imageFile(path, await readFile(path), path)
}

/** The checked address is the one connected to, so a DNS answer cannot change in between. */
function open(url: URL, blocked: BlockList, signal: AbortSignal): Promise<IncomingMessage> {
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw new Error(`not a web address: ${url}`)
  const refused = (): Error =>
    new Error(`${url.host} is on this PC or the local network: only public addresses are allowed`)
  const isBlocked = (address: string): boolean =>
    blocked.check(address.split('%')[0], isIP(address) === 6 ? 'ipv6' : 'ipv4')
  const lookup: LookupFunction = (host, options, done) =>
    dnsLookup(host, { ...options, all: true }, (error, found) => {
      if (error) return done(error, [])
      const allowed = found.filter((a) => !isBlocked(a.address))
      if (!allowed.length) return done(refused(), [])
      if (options.all) done(null, allowed)
      else done(null, allowed[0].address, allowed[0].family)
    })
  // `lookup` is not called for an IP address
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (isIP(host) && isBlocked(host)) throw refused()
  const headers = {
    'User-Agent': 'Hytale-Builder-Studio',
    Accept: 'image/png,image/jpeg,image/webp,image/gif,*/*;q=0.1'
  }
  return new Promise((resolve, reject) => {
    const get = url.protocol === 'https:' ? httpsGet : httpGet
    // agent: false, so no socket that skipped the lookup is reused
    get(url, { agent: false, headers, lookup, signal }, resolve).on('error', reject)
  })
}

async function download(
  start: URL,
  blocked: BlockList,
  signal: AbortSignal
): Promise<ImageFile['data']> {
  let url = start
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await open(url, blocked, signal)
    const status = res.statusCode ?? 0
    if (REDIRECTS.includes(status) && res.headers.location) {
      res.destroy()
      url = new URL(res.headers.location, url)
      continue
    }
    if (status !== 200) {
      res.destroy()
      throw new Error(`${url} answered HTTP ${status}`)
    }
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of res as AsyncIterable<Buffer>) {
      size += chunk.length
      if (size > MAX_BYTES) throw tooBig(url.href)
      chunks.push(chunk)
    }
    return Buffer.concat(chunks)
  }
  throw new Error(`${start} redirects more than ${MAX_REDIRECTS} times`)
}

const urlName = (url: URL): string => {
  const last = url.pathname.split('/').pop() ?? ''
  try {
    return decodeURIComponent(last)
  } catch {
    return last
  }
}

export async function fetchImage(
  address: string,
  signal?: AbortSignal,
  blocked = localAddresses()
): Promise<ImageFile> {
  const url = new URL(address)
  const timeout = AbortSignal.timeout(TIMEOUT_MS)
  let data: ImageFile['data']
  try {
    data = await download(url, blocked, signal ? AbortSignal.any([signal, timeout]) : timeout)
  } catch (e) {
    if (timeout.aborted && !signal?.aborted)
      throw new Error(`${url} took longer than ${TIMEOUT_MS / 1000} seconds`, { cause: e })
    throw e
  }
  return imageFile(
    urlName(url),
    data,
    url.href,
    ". If it is a page, use the image's own address, or add it as a link"
  )
}
