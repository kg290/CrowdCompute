import { createServer as http, type RequestListener } from 'node:http'
import { createServer as https } from 'node:https'
import { createReadStream, statSync } from 'node:fs'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes, randomInt } from 'node:crypto'
import { WebSocket, WebSocketServer } from 'ws'
import { decode, MAX_PNG, parseConfig, VERSION, type Summary, type Verdict } from '../src/shared.ts'
import { shareRoom } from './wifi.ts'
import { Room } from './room.ts'

export const RESULT_TTL = 15 * 60_000
interface Options {
  dist?: string
  tls?: { cert: Buffer; key: Buffer }
  publicOrigin?: string
  inviteOrigin?: string
  wifiAddress?: string
  clock?: () => number
}
type Publication = { image: Buffer; expires: number; stats: Summary; verdict: Verdict; mode: string }
const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.woff2': 'font/woff2',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
}
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const codeFor = () => Array.from({ length: 6 }, () => alphabet[randomInt(alphabet.length)]).join('')
const text = (ws: WebSocket, data: object) => ws.send(JSON.stringify(data))

export function createApp(opts: Options = {}) {
  const now = opts.clock ?? (() => performance.now())
  const dist = opts.dist ?? fileURLToPath(new URL('../dist', import.meta.url))
  const rooms = new Map<string, Room>()
  const results = new Map<string, Publication>()
  const shares = new Map<Room, () => void>()
  // Coalesce requests from one I/O turn. The normal fair queue still enforces
  // leases, rest periods and pressure limits, without a timer delay per batch.
  const scheduled = new Set<Room>()
  function wake(room: Room) {
    if (room.phase !== 'render' || scheduled.has(room)) return
    scheduled.add(room)
    setImmediate(() => {
      scheduled.delete(room)
      if (rooms.get(room.code) === room && room.phase === 'render') room.tick(now())
    })
  }
  function unshare(room: Room) {
    shares.get(room)?.()
    shares.delete(room)
  }
  const scheme = opts.tls ? 'https://' : 'http://'
  const publicOrigin = opts.publicOrigin ? new URL(opts.publicOrigin).origin : null
  const inviteOrigin = opts.inviteOrigin ? new URL(opts.inviteOrigin).origin : null

  const serve: RequestListener = (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; worker-src 'self'; connect-src 'self' ws: wss:; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    )
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')
    res.setHeader('Cache-Control', 'no-store')
    const reject = (status = 404) => {
      res.writeHead(status)
      res.end()
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return reject(405)
    const pathname = req.url?.split('?')[0] ?? ''
    const json = (data: object) => {
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify(data))
    }
    if (pathname === '/api/health') return json({ app: 'CrowdCompute', ok: true, version: VERSION })
    const record = pathname.match(/^\/api\/result\/([a-f0-9]{32})(\/image)?$/)
    if (record) {
      const item = results.get(record[1])
      if (!item || now() >= item.expires) return reject()
      if (!record[2])
        return json({
          stats: item.stats,
          verdict: item.verdict,
          mode: item.mode,
          remaining: item.expires - now(),
        })
      res.setHeader('Content-Type', 'image/png')
      res.end(item.image)
      return
    }
    const page = /^\/(?:studio|(?:r|watch|screen)\/[a-zA-Z0-9]{6}|result\/[a-f0-9]{32})?\/?$/.test(pathname)
    const file = page ? 'index.html' : pathname.slice(1)
    if (!/^(?:assets\/)?[\w.-]+$/.test(file) || !mime[extname(file)] || file.includes('..')) return reject()
    const target = join(dist, file)
    const stat = statSync(target, { throwIfNoEntry: false })
    if (!stat?.isFile()) return reject()
    res.setHeader('Content-Type', mime[extname(target)])
    res.setHeader('Content-Length', stat.size)
    if (file.startsWith('assets/')) res.setHeader('Cache-Control', 'public,max-age=31536000,immutable')
    if (req.method === 'HEAD') {
      res.end()
      return
    }
    createReadStream(target)
      .on('error', () => res.destroy())
      .pipe(res)
  }
  const server = opts.tls ? https(opts.tls, serve) : http(serve)
  const hosts = new WebSocketServer({ noServer: true, maxPayload: MAX_PNG + 1026, perMessageDeflate: false })
  const guests = new WebSocketServer({ noServer: true, maxPayload: 18 * 1024, perMessageDeflate: false })

  function publish(room: Room, raw: Uint8Array) {
    if (room.phase !== 'ended' || room.result || !room.stats.count) return
    const image = Buffer.from(raw)
    const { width, height } = room.config.scene
    if (
      image.length < 45 ||
      image.length > width * height * 4 + 131072 ||
      !image.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ||
      image.readUInt32BE(16) !== width ||
      image.readUInt32BE(20) !== height ||
      image.toString('ascii', image.length - 8, image.length - 4) !== 'IEND'
    )
      return
    const stored = [...results.values()].reduce((sum, item) => sum + item.image.length, 0)
    if (results.size >= 64 || stored + image.length > 96 * 1024 * 1024) {
      room.host.send(JSON.stringify({ t: 'error', message: 'The result store is full. Save the image here.' }))
      return
    }
    room.result = randomBytes(16).toString('hex')
    results.set(room.result, {
      image,
      expires: now() + RESULT_TTL,
      stats: { ...room.stats },
      verdict: room.verdict,
      mode: room.config.mode,
    })
    room.report(now())
  }

  function attach(ws: WebSocket, host: boolean, origin: string, only?: Room) {
    const canShare =
      !!opts.wifiAddress &&
      !opts.tls &&
      !publicOrigin &&
      !inviteOrigin &&
      /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin) &&
      ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(wsIncomingAddress.get(ws) ?? '')
    const opened = now()
    let lastWindow = opened,
      messages = 0,
      unsolicited = 0,
      refill = false,
      alive = true,
      room: Room | undefined,
      lastPreview = -Infinity
    const fail = (message: string) => {
      text(ws, { t: 'error', message })
      ws.close(1008, 'Invalid session')
    }
    ws.on('error', () => ws.terminate())
    ws.on('pong', () => {
      alive = true
    })
    const pulse = setInterval(() => {
      if (!alive || (!room && now() - opened > 10_000)) return ws.terminate()
      alive = false
      ws.ping()
    }, 15_000)
    pulse.unref()
    ws.on('close', () => {
      clearInterval(pulse)
      if (!room) return
      if (host) {
        if (rooms.get(room.code) === room) rooms.delete(room.code)
        // A lost stage cannot publish. Announce the interruption before closing its peer sockets.
        room.disconnectGuests(
          !room.result && room.phase !== 'ended' ? 'The presenter left. Rendering has stopped.' : undefined,
        )
        if (!room.result) unshare(room)
      } else room.remove(ws, now())
    })
    ws.on('message', (raw, binary) => {
      if (ws.readyState !== WebSocket.OPEN || !Buffer.isBuffer(raw)) return
      const time = now()
      if (time - lastWindow >= 1000) {
        lastWindow = time
        messages = unsolicited = 0
      }
      // Each validated response to a leased tile permits one matching refill.
      // Keep a hard ceiling as well as the tighter limit for unrequested traffic.
      const overLimit = () => fail('Too many messages. Reconnect to try again.')
      if (++messages > (host ? 50_000 : 8192)) return overLimit()
      if (binary) {
        if (!room) return fail('Open a room first.')
        if (!host) {
          if (room.guestFrame(ws, raw, time) === true) refill = true
          else if (++unsolicited > 800) overLimit()
          return
        }
        const packet = decode(raw)
        if (!packet) return
        if (packet.header.t === 'publish') publish(room, packet.data)
        if (packet.header.t === 'closeup') room.shareDetail(packet.header.run, packet.data)
        if (
          packet.header.t === 'preview' &&
          time - lastPreview >= 200 &&
          packet.data.length <= 256 * 1024 &&
          packet.data[0] === 255 &&
          packet.data[1] === 216
        ) {
          lastPreview = time
          room.preview(raw)
        }
        return
      }
      if (raw.length > 4096) return fail('Message too long.')
      let m
      try {
        m = JSON.parse(raw.toString())
      } catch {
        return fail('Invalid message.')
      }
      if (!m || typeof m.t !== 'string') return fail('Invalid message.')
      if (!host) {
        if (m.t === 'pull' && refill) refill = false
        else if (++unsolicited > 800) return overLimit()
      }
      if (!room) {
        if (host) {
          const config = parseConfig(m.config)
          if (m.t !== 'create' || !config) return fail('Choose a valid scene.')
          if (rooms.size >= 12) return fail('All rooms are in use. Try again soon.')
          let code = codeFor()
          while (rooms.has(code)) code = codeFor()
          room = new Room(ws, code, config, time, publicOrigin ?? inviteOrigin ?? origin)
          rooms.set(code, room)
          text(ws, { t: 'created', code, run: room.run, base: room.invite, v: VERSION, canShare })
          room.report(time)
        } else {
          if (m.t !== 'enter' || !['guest', 'screen'].includes(m.role)) return fail('Enter a room code.')
          if (only && only.code !== m.code) return fail('This link is for a different room.')
          room = rooms.get(m.code)
          if (!room) return fail('Room unavailable. Check the code or ask the host for a new link.')
          room.enter(ws, m.role, time)
        }
        return
      }
      if (!host) {
        room.guestMessage(ws, m, time)
        if (m.t === 'ready' || m.t === 'pull') wake(room)
        return
      }
      if (canShare && m.t === 'wifi' && room.phase === 'lobby') {
        const target = room
        if (m.enabled === true && !shares.has(target)) {
          const close = shareRoom(
            opts.wifiAddress!,
            target,
            serve,
            guests,
            (guest, base, allowed) => attach(guest, false, base, allowed),
            () => {
              unshare(target)
              target.setInvite(origin, false)
              text(ws, {
                t: 'error',
                message: 'Wi-Fi sharing failed. Reconnect to your network and restart the app.',
              })
            },
          )
          shares.set(target, close)
        } else if (m.enabled === false) {
          unshare(target)
          target.setInvite(origin, false)
        }
        return
      }
      room.hostMessage(m, time)
      if (m.t === 'start') wake(room)
      if (m.t === 'verdict') {
        const item = results.get(room.result)
        if (item) item.verdict = room.verdict
      }
    })
  }

  const wsIncomingAddress = new WeakMap<WebSocket, string>()
  server.on('upgrade', (req, socket, head) => {
    const origin = scheme + req.headers.host
    const path = req.url
    const host = path === '/host'
    const wss = host ? hosts : guests
    if (
      (!host && path !== '/guest') ||
      req.headers.origin !== (publicOrigin ?? origin) ||
      wss.clients.size >= (host ? 24 : 512)
    ) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      return
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      if (host) wsIncomingAddress.set(ws, req.socket.remoteAddress ?? '')
      attach(ws, host, origin)
    })
  })

  function tick() {
    const time = now()
    for (const room of rooms.values()) {
      room.tick(time)
      if (time - room.endedAt >= RESULT_TTL) {
        rooms.delete(room.code)
        room.disconnectGuests()
        room.host.close?.()
      }
    }
    for (const [id, item] of results) if (time >= item.expires) results.delete(id)
    for (const room of shares.keys()) {
      if (room.phase === 'ended' && time >= room.endedAt + RESULT_TTL && !results.has(room.result))
        unshare(room)
    }
  }
  const timer = setInterval(tick, 12)
  timer.unref()
  function close() {
    clearInterval(timer)
    for (const room of shares.keys()) unshare(room)
    for (const group of [hosts, guests]) {
      for (const ws of group.clients) ws.terminate()
      group.close()
    }
    server.close()
    server.closeAllConnections()
  }
  return { server, close, tick, rooms, results }
}
