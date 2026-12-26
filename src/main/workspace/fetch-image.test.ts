import { createServer, type RequestListener, type Server } from 'http'
import type { AddressInfo } from 'net'
import { BlockList } from 'net'
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchImage, localAddresses, readImage } from './fetch-image'

const PNG = Buffer.from('\x89PNG\r\n\x1a\n0000', 'latin1')
const none = new BlockList()
let server: Server | undefined

async function serve(listener: RequestListener): Promise<string> {
  server = createServer(listener).listen(0, '127.0.0.1')
  await new Promise((ok) => server!.once('listening', ok))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

afterEach(() => {
  vi.restoreAllMocks()
  server?.closeAllConnections()
  server?.close()
  server = undefined
})

describe('fetchImage', () => {
  it('follows redirects and names the image by its bytes', async () => {
    let agent: string | undefined
    const base = await serve((req, res) => {
      agent = req.headers['user-agent']
      if (req.url === '/old%20gate.php') res.writeHead(302, { location: '/new' }).end()
      else res.writeHead(200, { 'content-type': 'text/plain' }).end(PNG)
    })
    const image = await fetchImage(`${base}/old%20gate.php`, undefined, none)
    expect(image.name).toBe('old gate.png')
    expect(Buffer.from(image.data)).toEqual(PNG)
    expect(agent).toBe('Hytale-Builder-Studio')
    // a host name goes through the lookup
    const named = await fetchImage(base.replace('127.0.0.1', 'localhost'), undefined, none)
    expect(named.name).toBe('image.png')
  })

  it('checks every redirect again', async () => {
    const base = await serve((req, res) => {
      const location = { '/lan': 'http://192.168.1.1/a.png', '/file': 'file:///c:/a.png' }[req.url!]
      res.writeHead(302, { location: location ?? '/loop' }).end()
    })
    const lan = new BlockList()
    lan.addSubnet('192.168.0.0', 16)
    await expect(fetchImage(`${base}/lan`, undefined, lan)).rejects.toThrow('local network')
    await expect(fetchImage(`${base}/file`, undefined, none)).rejects.toThrow('not a web address')
    await expect(fetchImage(`${base}/loop`, undefined, none)).rejects.toThrow('more than 5 times')
  })

  it('refuses a page, an error, too many bytes and a slow server', async () => {
    const base = await serve((req, res) => {
      if (req.url === '/page')
        res.writeHead(200, { 'content-type': 'image/png' }).end('<!doctype html>')
      else if (req.url === '/text') res.end('hello')
      else if (req.url === '/gone') res.writeHead(404).end()
      else if (req.url === '/slow') res.write(PNG)
      else {
        // no content-length: only counting the bytes can stop it
        res.write(PNG)
        res.end(Buffer.alloc(25 * 1024 * 1024))
      }
    })
    const load = (path: string): Promise<unknown> => fetchImage(base + path, undefined, none)
    await expect(load('/page')).rejects.toThrow('add it as a link')
    await expect(load('/text')).rejects.toThrow('not a png, jpg, webp or gif')
    await expect(load('/gone')).rejects.toThrow('HTTP 404')
    await expect(load('/big')).rejects.toThrow('larger than 25 MB')
    const timeout = AbortSignal.timeout(200)
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout)
    await expect(load('/slow')).rejects.toThrow('took longer')
  })

  it.each([
    '127.0.0.1',
    '2130706433',
    '[::1]',
    '[::ffff:127.0.0.1]',
    '192.168.1.1',
    '169.254.169.254',
    '[fd00::1]',
    'localhost'
  ])('refuses %s by default', async (host) => {
    await expect(fetchImage(`http://${host}:9/a.png`)).rejects.toThrow('local network')
  })
})

it('lets public and fake-ip addresses through', () => {
  const blocked = localAddresses()
  expect(blocked.check('8.8.8.8')).toBe(false)
  expect(blocked.check('::ffff:8.8.8.8', 'ipv6')).toBe(false)
  expect(blocked.check('2606:4700::1111', 'ipv6')).toBe(false)
  expect(blocked.check('198.18.7.7')).toBe(false)
})

it('reads local images by their bytes, up to the same size', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-image-'))
  try {
    const write = (name: string, bytes: string): string => {
      writeFileSync(join(dir, name), Buffer.from(bytes, 'latin1'))
      return join(dir, name)
    }
    expect((await readImage(write('a.png', '\xff\xd8\xff\xe0'))).name).toBe('a.jpg')
    expect((await readImage(write('b', 'GIF89a'))).name).toBe('b.gif')
    expect((await readImage(write('c.webp', 'RIFF1234WEBPVP8 '))).name).toBe('c.webp')
    await expect(readImage(write('d.png', 'secret'))).rejects.toThrow('not a png')
    await expect(readImage(dir)).rejects.toThrow('not a file')
    truncateSync(join(dir, 'a.png'), 25 * 1024 * 1024 + 1)
    await expect(readImage(join(dir, 'a.png'))).rejects.toThrow('larger than 25 MB')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
