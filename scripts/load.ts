import assert from 'node:assert/strict'
import { once } from 'node:events'
import { WebSocket } from 'ws'
import { createApp } from '../server/app.ts'
import { Film } from '../src/film.ts'
import { configFor, decode, frame, VERSION, type Assignment, type Tile } from '../src/shared.ts'

// Transport only. These clients return small, identifiable fixture packets without rendering.
const clients = 100,
  drops = 25,
  holdAfter = 256,
  holdCount = 320
const config = configFor('42', 'amber', 1024, 'finite', false)
const { width, height } = config.scene
const film = new Film(width, height)
const app = createApp()
const sockets: WebSocket[] = []
const send = (ws: WebSocket, value: object) => ws.send(JSON.stringify(value))
const key = (tile: Tile) => [tile.x, tile.y, tile.pass].join('/')

function fixture(id: number) {
  const bytes = Buffer.alloc(4096)
  bytes.writeUInt32LE(id)
  return bytes
}

async function exercise() {
  app.server.listen(0, '127.0.0.1')
  await once(app.server, 'listening')
  const addr = app.server.address()
  assert.ok(addr && typeof addr !== 'string' && addr.address === '127.0.0.1')
  const origin = 'http://127.0.0.1:' + addr.port
  const attempts = new Map<number, { badge: string; tile: Tile }>()
  const lost = new Map<string, { id: number; at: number }>()
  const restored = new Map<string, number>()
  const credited = new Set<number>()
  const held = new Set<number>()
  let run = 0,
    joined = 0,
    ended = 0,
    started = 0,
    frozen = 0
  let repeated = 0,
    accepted = 0,
    payload = 0,
    wire = 0,
    peakHeld = 0
  let retried = 0,
    stalled = 0,
    hostEnded = false
  const began = performance.now()
  let timeout: ReturnType<typeof setTimeout> | undefined

  await new Promise<void>((resolve, reject) => {
    timeout = setTimeout(() => reject(new Error('Transport timed out at ' + film.count + ' tiles')), 45_000)
    const complete = () => {
      if (hostEnded && ended === clients - drops) resolve()
    }

    function connect(path: '/host' | '/guest', hello: object, onMessage: (m: any, data?: Uint8Array) => void) {
      const ws = new WebSocket(origin.replace('http', 'ws') + path, { origin, perMessageDeflate: false })
      sockets.push(ws)
      ws.on('error', reject)
      ws.on('open', () => send(ws, hello))
      ws.on('message', (raw, binary) => {
        try {
          if (binary) {
            assert.equal(path, '/host')
            assert.ok(Buffer.isBuffer(raw))
            const packet = decode(raw)
            assert.ok(packet)
            onMessage(packet.header, packet.data)
          } else {
            const m = JSON.parse(raw.toString())
            if (['error', 'expired', 'abandon', 'rejected'].includes(m.t)) throw new Error(JSON.stringify(m))
            onMessage(m)
          }
        } catch (error) {
          reject(error)
        }
      })
      return ws
    }

    function guest(index: number, code: string) {
      let badge = ''
      const pending = new Set<number>()
      const ws = connect('/guest', { t: 'enter', code, role: 'guest' }, (m) => {
        if (m.t === 'welcome') {
          badge = m.badge
          assert.equal(m.run, run)
          send(ws, { t: 'join', light: false, v: VERSION })
        } else if (m.t === 'admitted') {
          joined++
          send(ws, { t: 'ready', backend: 'CPU' })
        } else if (m.t === 'work') {
          assert.equal(m.run, run)
          assert.equal(pending.size, 0, 'Received another batch before credit')
          assert.ok(m.jobs.length > 0 && m.jobs.length <= 8)
          for (const { id, tile } of m.jobs as Assignment[]) {
            assert.ok(!attempts.has(id), 'Attempt ID reused')
            attempts.set(id, { badge, tile })
            const region = key(tile)
            if (index < drops) {
              assert.equal(m.jobs.length, 1)
              lost.set(region, { id, at: performance.now() })
              ws.terminate()
              return
            }
            const previous = lost.get(region)
            if (previous) {
              assert.notEqual(previous.id, id)
              assert.ok(!restored.has(region))
              restored.set(region, performance.now() - previous.at)
            }
            pending.add(id)
            ws.send(frame({ t: 'tile', v: VERSION, run, id }, fixture(id)))
          }
        } else if (m.t === 'accepted') {
          assert.ok(credited.has(m.id) && pending.delete(m.id), 'Missing or duplicated credit')
          accepted++
          if (!pending.size) send(ws, { t: 'pull' })
        } else if (m.t === 'ended') {
          assert.equal(pending.size, 0)
          ended++
          complete()
        }
      })
    }

    const host = connect('/host', { t: 'create', config }, (m, data) => {
      if (m.t === 'created') {
        run = m.run
        for (let i = 0; i < clients; i++) guest(i, m.code)
      } else if (m.t === 'state') {
        assert.equal(m.rejected, 0)
        retried = m.retried
        stalled = m.stalled
        if (!started && m.state.ready === clients) {
          started = performance.now()
          send(host, { t: 'start' })
        }
      } else if (m.t === 'tile') {
        const { id, tile, badge } = m
        assert.equal(m.run, run)
        assert.equal(m.v, VERSION)
        assert.deepEqual(attempts.get(id), { badge, tile })
        assert.ok(data && fixture(id).equals(data))
        wire += data.byteLength
        const added = film.add(tile, data, badge, performance.now() - started)
        assert.equal(added, !credited.has(id), 'Duplicate accounting diverged from the stage')
        if (added) {
          credited.add(id)
          payload += data.byteLength
          // A slow stage acknowledges this slice only upon receiving the retry.
          if (film.count > holdAfter && film.count <= holdAfter + holdCount) {
            held.add(id)
            peakHeld = Math.max(peakHeld, held.size)
            return
          }
        } else {
          repeated++
          held.delete(id)
        }
        send(host, { t: 'ack', run, id })
      } else if (m.t === 'frozen') {
        frozen = performance.now()
        send(host, { t: 'end' })
      } else if (m.t === 'ended') {
        hostEnded = true
        complete()
      }
    })
  }).finally(() => clearTimeout(timeout))

  const recovery = Math.max(...restored.values())
  assert.equal(joined, clients)
  assert.equal(lost.size, drops)
  assert.equal(restored.size, drops)
  assert.ok(recovery <= 5000, 'Reassignment exceeded five seconds')
  assert.equal(attempts.size, 2304 + drops)
  assert.equal(held.size, 0)
  assert.equal(retried, repeated)
  assert.ok(repeated >= holdCount)
  assert.equal(film.count, 2304)
  assert.equal(accepted, film.count)
  assert.equal(film.footprints.size, clients - drops)
  assert.equal(film.samples, 18_874_368)
  assert.equal(film.covered, width * height)
  assert.equal(payload, 9 * 1024 * 1024)
  assert.equal(wire, payload + 4096 * repeated)

  return {
    ok: true,
    test: 'Loopback transport only, synthetic WebSockets and fixture bytes, no renderer benchmark',
    joined,
    dropped: lost.size,
    reassigned: restored.size,
    maxReassignmentMs: Math.ceil(recovery),
    contributingSessions: film.footprints.size,
    uniqueTiles: film.count,
    credits: accepted,
    coverage: film.covered / (width * height),
    scheduledSamples: film.samples,
    acceptedPayloadBytes: payload,
    withheldAcks: holdCount,
    peakWithheld: peakHeld,
    relayStallTicks: stalled,
    retransmissions: retried,
    duplicateFramesDiscarded: repeated,
    projectorPayloadBytesWithRetries: wire,
    joinBurstMs: Math.round(started - began),
    transportMs: Math.round(frozen - started),
  }
}

try {
  console.log(JSON.stringify(await exercise(), null, 2))
} catch (error) {
  console.error(JSON.stringify({ ok: false, error: String(error) }))
  process.exitCode = 1
} finally {
  for (const ws of sockets) ws.terminate()
  app.close()
}
