import { randomBytes } from 'node:crypto'
import { Postgres, token, type Packet } from './postgres.ts'
import type { Endpoint, Room } from './room.ts'
import { MAX_QUEUE } from '../src/shared.ts'

export interface Remote {
  forward(bytes: Buffer, binary: boolean): void
  close(): void
}
type Link = { target: string; socket: Endpoint; room?: Room; seen: number }
const missing = 'Room unavailable. Check the code or ask the host for a new link.'

// Each room has exactly one scheduler, running beside its host socket. A remote
// guest only gets an Endpoint in that scheduler, never the host command path.
export class Cloud {
  readonly lobby = 180_000
  readonly db: Postgres
  private rooms = new Map<string, Room>()
  private links = new Map<string, Link>()
  private nextCheck = 0

  constructor(url: string) {
    this.db = new Postgres(url)
    this.db.onPacket = (packet) => this.receive(packet)
    this.db.onLost = () => {
      for (const [id] of this.links) this.drop(id, false)
      if (this.rooms.size) void this.db.maintain()
    }
  }

  async claim(room: Room) {
    const slot = { id: randomBytes(16).toString('hex'), key: randomBytes(24).toString('hex') }
    if (!(await this.db.claim(room.code, room.invite, slot))) return false
    room.publication = slot
    this.rooms.set(room.code, room)
    return true
  }

  release(room: Room) {
    if (this.rooms.get(room.code) !== room) return
    this.rooms.delete(room.code)
    void this.db.release(room.code).catch(() => {})
  }

  async enter(
    code: string,
    origin: string,
    role: 'screen' | 'guest',
    socket: Endpoint,
  ): Promise<Remote | undefined> {
    if (!/^[A-Z2-9]{6}$/.test(code)) return
    const target = await this.db.find(code, origin)
    if (!target) return
    const id = token()
    this.links.set(id, { target, socket, seen: performance.now() })
    this.db.send(target, id, 'enter', JSON.stringify({ code, role }))
    return {
      forward: (bytes, binary) => {
        if (!this.links.has(id)) return
        if (this.db.buffered > 8 * 1024 * 1024) return this.drop(id, true)
        this.db.send(target, id, binary ? 'binary' : 'text', bytes)
      },
      close: () => this.drop(id, true),
    }
  }

  private drop(id: string, notify: boolean) {
    const link = this.links.get(id)
    if (!link) return
    this.links.delete(id)
    if (link.room) link.room.remove(link.socket, performance.now())
    else link.socket.close?.()
    if (notify) this.db.send(link.target, id, 'close')
  }

  private receive({ from, id, kind, body }: Packet) {
    const link = this.links.get(id)
    if (kind === 'enter' && !link) {
      const { code, role } = JSON.parse(body.toString())
      const room = this.rooms.get(code)
      if (!room || !['guest', 'screen'].includes(role)) {
        this.db.send(from, id, 'text', JSON.stringify({ t: 'error', message: missing }))
        this.db.send(from, id, 'close')
        return
      }
      const db = this.db
      const socket: Endpoint = {
        get bufferedAmount() {
          return db.buffered > 4 * 1024 * 1024 ? MAX_QUEUE : db.bufferedFor(id)
        },
        send: (data) => {
          if (!this.links.has(id)) return
          if (db.buffered > 8 * 1024 * 1024) return this.drop(id, true)
          db.send(from, id, typeof data === 'string' ? 'text' : 'binary', data)
        },
        close: () => this.drop(id, true),
      }
      this.links.set(id, { target: from, socket, room, seen: performance.now() })
      room.enter(socket, role, performance.now())
      return
    }
    if (!link && kind === 'ping') return this.db.send(from, id, 'close')
    if (!link || link.target !== from) return
    link.seen = performance.now()
    if (kind === 'close') return this.drop(id, false)
    if (kind === 'ping') return this.db.send(from, id, 'pong')
    if (kind === 'pong') return
    const { socket, room } = link
    if (!room) {
      if (socket.bufferedAmount > MAX_QUEUE * 8) return this.drop(id, true)
      socket.send(kind === 'binary' ? body : body.toString())
    } else if (kind === 'binary') {
      room.guestFrame(socket, body, link.seen)
    } else if (kind === 'text') {
      // The guest server already validated the JSON, type, size and message rate.
      room.guestMessage(socket, JSON.parse(body.toString()), link.seen)
    }
  }

  tick(now: number) {
    if (now < this.nextCheck) return
    this.nextCheck = now + 5000
    if (this.rooms.size) void this.db.maintain()
    for (const [id, link] of this.links) {
      if (now - link.seen > 16_000) this.drop(id, true)
      else if (!link.room) this.db.send(link.target, id, 'ping')
    }
  }

  async close() {
    await this.db.close()
  }
}
