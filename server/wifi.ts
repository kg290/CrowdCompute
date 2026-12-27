import { createServer, type RequestListener } from 'node:http'
import { type WebSocket, type WebSocketServer } from 'ws'
import type { Room } from './room.ts'

// This listener is created only on the local presenter's explicit request.
// It can admit guests to exactly one room and never accepts a host connection.
export function shareRoom(
  address: string,
  room: Room,
  serve: RequestListener,
  guests: WebSocketServer,
  enter: (socket: WebSocket, origin: string, only: Room) => void,
  onError: () => void,
) {
  const peers = new Set<WebSocket>()
  let origin = ''
  const listener = createServer((req, res) => {
    const path = req.url?.split('?')[0] ?? ''
    const result = path.startsWith('/api/result/')
    if (
      origin !== 'http://' + req.headers.host ||
      /^\/studio\/?$/.test(path) ||
      (result && (!room.result || path.split('/')[3] !== room.result))
    ) {
      res.writeHead(404)
      res.end()
      return
    }
    if (path === '/' && (req.method === 'GET' || req.method === 'HEAD')) {
      res.writeHead(302, {
        Location: room.result ? '/result/' + room.result : '/r/' + room.code,
        'Cache-Control': 'no-store',
      })
      res.end()
      return
    }
    res.setHeader('X-CrowdCompute-Access', 'guest')
    serve(req, res)
  })
  listener.on('upgrade', (req, socket, head) => {
    if (
      req.url !== '/guest' ||
      req.headers.origin !== origin ||
      origin !== 'http://' + req.headers.host ||
      guests.clients.size >= 512
    ) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      return
    }
    guests.handleUpgrade(req, socket, head, (ws) => {
      peers.add(ws)
      ws.on('close', () => peers.delete(ws))
      enter(ws, origin, room)
    })
  })
  listener.on('error', onError)
  listener.listen(0, address, () => {
    const addr = listener.address()
    if (addr && typeof addr === 'object') {
      origin = 'http://' + address + ':' + addr.port
      room.setInvite(origin, true)
    }
  })
  return () => {
    for (const ws of peers) ws.terminate()
    listener.close()
    listener.closeAllConnections()
  }
}
