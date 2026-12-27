import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { WebSocket } from 'ws'
import { createApp } from '../server/app.ts'
import { configFor, VERSION, frame, decode } from '../src/shared.ts'

test(
  'loopback browser sockets exchange only assigned bytes and acknowledge once',
  { timeout: 9000 },
  async (t) => {
    // Renders should start and refill on demand even if the housekeeping timer is delayed.
    t.mock.timers.enable({ apis: ['setInterval'] })
    const app = createApp()
    app.server.listen(0, '127.0.0.1')
    await once(app.server, 'listening')
    const addr = app.server.address()
    if (!addr || typeof addr === 'string') throw new Error('No local socket')
    const origin = 'http://127.0.0.1:' + addr.port
    t.after(() => app.close())
    const socket = async (path: string) => {
      const ws = new WebSocket(origin.replace('http', 'ws') + path, { origin })
      const q: any[] = []
      ws.on('message', (m, binary) => q.push(binary ? decode(m as Buffer) : JSON.parse(m.toString())))
      await once(ws, 'open')
      return {
        send: (x: unknown) => ws.send(x instanceof Uint8Array ? x : JSON.stringify(x)),
        get: async (tag: string) => {
          for (let i = 0; i < 200; i++) {
            const index = q.findIndex((r) => r.t === tag || r.header?.t === tag)
            if (index !== -1) return q.splice(index, 1)[0]
            await new Promise((r) => setTimeout(r, 10))
          }
          throw new Error('Missing ' + tag + ' in ' + JSON.stringify(q).slice(0, 500))
        },
      }
    }
    const host = await socket('/host'),
      guest = await socket('/guest')
    host.send({ t: 'create', config: configFor('42', 'amber', 256, 'live', false) })
    const { code, run } = await host.get('created')
    assert.match(code, /^[A-Z2-9]{6}$/)
    guest.send({ t: 'enter', code, role: 'guest' })
    await guest.get('welcome')
    guest.send({ t: 'join', light: false, v: VERSION })
    await guest.get('admitted')
    guest.send({ t: 'ready', backend: 'CPU' })
    await new Promise((r) => setTimeout(r, 60))
    host.send({ t: 'start' })
    const { jobs } = await guest.get('work')
    const { id, tile } = jobs[0]
    guest.send(frame({ t: 'tile', run, id, v: VERSION }, new Uint8Array(tile.w * tile.h * 4).fill(17)))
    const got = await host.get('tile')
    assert.equal(got.header.id, id)
    assert.deepEqual(got.header.tile, tile)
    assert.equal(got.data[0], 17)
    host.send({ t: 'ack', run, id })
    assert.equal((await guest.get('accepted')).id, id)
    guest.send({ t: 'pull' })
    const next = await guest.get('work')
    assert.ok(next.jobs.length > 0 && next.jobs.every((job: { id: number }) => job.id !== id))
    host.send({ t: 'end' })
    await guest.get('ended')
    const wrong = new WebSocket(origin.replace('http', 'ws') + '/guest', { origin: 'https://foreign.invalid' })
    await assert.rejects(once(wrong, 'open'), /403/)
    assert.equal((await fetch(origin + '/server/room.ts')).status, 404)
    assert.equal((await fetch(origin + '/api/result/bad')).status, 404)
  },
)

test(
  'a fast renderer may return assigned tiles and pull again, while unsolicited traffic stays limited',
  { timeout: 12_000 },
  async (t) => {
    // Keep all messages in one rate window regardless of how fast the test computer is.
    const app = createApp({ clock: () => 100 })
    t.after(() => app.close())
    app.server.listen(0, '127.0.0.1')
    await once(app.server, 'listening')
    const addr = app.server.address()
    if (!addr || typeof addr === 'string') throw Error('Missing test address')
    const origin = 'http://127.0.0.1:' + addr.port
    const socket = (path: string) => new WebSocket(origin.replace('http', 'ws') + path, { origin })
    const host = socket('/host'),
      guest = socket('/guest')
    const send = (s: WebSocket, message: object) => s.send(JSON.stringify(message))
    await Promise.all([once(host, 'open'), once(guest, 'open')])
    let credits = 0
    host.on('message', (raw, binary) => {
      if (binary) {
        const { run, id } = decode(raw as Buffer)!.header
        return send(host, { t: 'ack', run, id })
      }
      const m = JSON.parse(raw.toString())
      if (m.t === 'created') send(guest, { t: 'enter', code: m.code, role: 'guest' })
    })
    guest.on('message', (raw) => {
      const m = JSON.parse(raw.toString())
      if (m.t === 'welcome') send(guest, { t: 'join', light: false, v: VERSION })
      if (m.t === 'admitted') {
        send(guest, { t: 'ready', backend: 'CPU' })
        // The pong confirms that this connection's ready message reached the relay.
        guest.once('pong', () => send(host, { t: 'start' }))
        guest.ping()
      }
      if (m.t === 'work') {
        const { id, tile } = m.jobs[0]
        guest.send(frame({ t: 'tile', run: m.run, id, v: VERSION }, new Uint8Array(tile.w * tile.h * 4)))
      }
      if (m.t === 'accepted') {
        if (++credits < 420) send(guest, { t: 'pull' })
        else for (let i = 0; i < 801; i++) send(guest, { t: 'pull' })
      }
    })
    const closed = once(guest, 'close')
    send(host, { t: 'create', config: configFor('42', 'amber', 1024, 'finite', true) })
    const [code] = await closed
    assert.equal(credits, 420)
    assert.equal(code, 1008)
  },
)
