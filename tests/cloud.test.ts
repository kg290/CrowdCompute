import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { WebSocket } from 'ws'
import { createApp } from '../server/app.ts'
import { Cloud } from '../server/cloud.ts'
import { Room } from '../server/room.ts'
import { token } from '../server/postgres.ts'
import { setTimeout as delay } from 'node:timers/promises'
import { configFor, decode, frame, initialStats, VERSION } from '../src/shared.ts'
import { PNG } from 'pngjs'

const database = process.env.CROWD_TEST_DATABASE
const origin = 'https://crowdcompute.test'

function inbox(ws: WebSocket) {
  const messages: any[] = []
  let wake: (() => void) | undefined
  ws.on('message', (bytes, binary) => {
    messages.push(binary ? decode(new Uint8Array(bytes as Buffer)) : JSON.parse(bytes.toString()))
    wake?.()
  })
  return async (kind: string, filter: (event: any) => boolean = () => true) => {
    const deadline = Date.now() + 5000
    for (;;) {
      const i = messages.findIndex((m) => (m?.t ?? m?.header?.t) === kind && filter(m))
      if (i >= 0) return messages.splice(i, 1)[0]
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () =>
            reject(
              new Error(
                'Timed out waiting for ' +
                  kind +
                  ' after ' +
                  messages
                    .map((m) => m?.t ?? m?.header?.t)
                    .slice(-8)
                    .join(','),
              ),
            ),
          deadline - Date.now(),
        )
        wake = () => {
          clearTimeout(timer)
          resolve()
        }
      })
    }
  }
}

test(
  'separate HTTPS relay instances share live tiles, previews and an expiring result',
  { skip: !database, timeout: 25_000 },
  async (t) => {
    assert.match(new URL(database!).hostname, /^(localhost|127\.0\.0\.1)$/)
    const apps = await Promise.all(
      [0, 1, 2].map(async () => {
        const cloud = new Cloud(database!)
        const app = createApp({ cloud, publicOrigin: origin })
        app.server.listen(0, '127.0.0.1')
        await once(app.server, 'listening')
        const addr = app.server.address()
        if (!addr || typeof addr === 'string') throw new Error('Missing port')
        const address = '127.0.0.1:' + addr.port
        t.after(async () => {
          app.close()
          await cloud.close()
        })
        const connect = async (path: string) => {
          const ws = new WebSocket('ws://' + address + path, { origin })
          const receive = inbox(ws)
          await once(ws, 'open')
          return { ws, receive, send: (m: object) => ws.send(JSON.stringify(m)) }
        }
        return { app, connect, http: 'http://' + address }
      }),
    )
    const host = await apps[0].connect('/host')
    const config = configFor('42', 'amber', 256, 'live', false, 'teapot')
    host.send({ t: 'create', config })
    const { code, run, base, canShare } = await host.receive('created')
    assert.equal(base, origin)
    assert.equal(canShare, false)
    const guest = await apps[1].connect('/guest')
    const screen = await apps[2].connect('/guest')
    guest.send({ t: 'enter', role: 'guest', code })
    screen.send({ t: 'enter', role: 'screen', code })
    const { badge } = await guest.receive('welcome')
    await screen.receive('welcome')
    assert.equal(apps[1].app.rooms.size, 0)
    assert.equal(apps[0].app.rooms.get(code)?.audience, 2)
    guest.send({ t: 'start' })
    screen.send({ t: 'join', light: false, v: VERSION })
    guest.send({ t: 'join', light: false, v: VERSION })
    await guest.receive('admitted')
    guest.send({ t: 'ready', backend: 'CPU' })
    const lobby = await host.receive('state', (m) => m.state.ready === 1 && m.state.watching === 1)
    assert.equal(lobby.state.phase, 'lobby')
    host.send({ t: 'start' })
    const { jobs } = await guest.receive('work')
    const { id, tile } = jobs[0]
    const pixels = new Uint8Array(tile.w * tile.h * 4).fill(17)
    guest.ws.send(frame({ t: 'tile', v: VERSION, id, run }, pixels))
    const received = await host.receive('tile')
    assert.equal(received.header.badge, badge)
    assert.deepEqual(received.data, pixels)
    host.send({ t: 'ack', run, id })
    assert.equal((await guest.receive('accepted')).id, id)
    const more = await Promise.all([apps[1].connect('/guest'), apps[2].connect('/guest')])
    for (const viewer of more) {
      viewer.send({ t: 'enter', code, role: 'screen' })
      await viewer.receive('welcome')
    }
    const screens = [screen, ...more]
    const preview = new Uint8Array(188_000).fill(113)
    preview.set([255, 216])
    host.ws.send(frame({ t: 'preview' }, preview))
    for (const viewer of screens) assert.deepEqual((await viewer.receive('preview')).data, preview)
    host.send({ t: 'stats', stats: { ...initialStats(), count: 1, total: 1 } })
    host.send({ t: 'end' })
    await host.receive('ended')
    const png = PNG.sync.write(new PNG({ width: 256, height: 144 }))
    host.ws.send(frame({ t: 'publish' }, png))
    const result = (await screen.receive('state', (m) => !!m.state.result)).state.result
    host.send({ t: 'verdict', verdict: 'passed' })
    for (const viewer of screens) {
      const message = await viewer.receive('state', (m) => m.state.verdict === 'passed' && m.state.result)
      assert.equal(message.state.result, result)
    }
    const closed = once(guest.ws, 'close')
    host.ws.close()
    await closed
    const url = apps[1].http + '/api/result/' + result
    const doc = await (await fetch(url)).json()
    assert.equal(doc.verdict, 'passed')
    assert.ok(doc.remaining > 0 && doc.remaining <= 900000)
    assert.deepEqual(Buffer.from(await (await fetch(url + '/image')).arrayBuffer()), png)
    assert.equal((await fetch(apps[2].http + '/api/result/' + '0'.repeat(32))).status, 404)
  },
)

test(
  'a dropped directory listener recovers without a second presenter opening a room',
  { skip: !database, timeout: 10_000 },
  async (t) => {
    assert.match(new URL(database!).hostname, /^(localhost|127\.0\.0\.1)$/)
    const owner = new Cloud(database!)
    const guest = new Cloud(database!)
    const room = new Room(
      { bufferedAmount: 0, send() {} },
      token().slice(0, 6).toUpperCase().replace(/[01]/g, 'X'),
      configFor('12', 'amber', 256, 'live', false),
      performance.now(),
      origin,
    )
    t.after(async () => {
      owner.release(room)
      await Promise.all([owner.close(), guest.close()])
    })
    assert.equal(await owner.claim(room), true)
    // Terminate just this test process's dedicated LISTEN connection.
    await owner.db['client']!.end()
    await delay(150)
    owner.tick(performance.now())
    await delay(100)
    const replies: string[] = []
    const line = await guest.enter(room.code, origin, 'guest', {
      bufferedAmount: 0,
      send(m) {
        if (typeof m === 'string') replies.push(JSON.parse(m).t)
      },
    })
    assert.ok(line)
    for (let i = 0; i < 40 && !replies.length; i++) await delay(40)
    assert.deepEqual(replies, ['welcome'])
    line.close()
  },
)

test('terminal room state reaches an occupied display even when previews are throttled', () => {
  const room = new Room(
    { bufferedAmount: 0, send() {} },
    'ABCDE2',
    configFor('42', 'amber', 256, 'live', false),
    0,
  )
  const states: string[] = []
  const viewer = {
    bufferedAmount: 500000,
    send(m: string | Uint8Array) {
      if (typeof m === 'string' && JSON.parse(m).t === 'state') states.push(JSON.parse(m).state.result)
    },
  }
  room.enter(viewer, 'screen', 1)
  room.end(2)
  room.result = 'example'
  room.report(3)
  assert.equal(states.at(-1), 'example')
})

test(
  'only the original host can retry a frozen upload, even on a different relay',
  {
    skip: !database,
    timeout: 24_000,
  },
  async (t) => {
    assert.match(new URL(database!).hostname, /^(localhost|127\.0\.0\.1)$/)
    async function relay() {
      const cloud = new Cloud(database!)
      const app = createApp({ cloud, publicOrigin: origin })
      app.server.listen(0, '127.0.0.1')
      await once(app.server, 'listening')
      const addr = app.server.address()
      if (!addr || typeof addr === 'string') throw Error('Missing port')
      const root = '127.0.0.1:' + addr.port
      t.after(async () => {
        app.close()
        await cloud.close()
      })
      return {
        cloud,
        root,
        async open(path = '/host') {
          const ws = new WebSocket('ws://' + root + path, { origin })
          const receive = inbox(ws)
          await once(ws, 'open')
          return { ws, receive, send: (m: object) => ws.send(JSON.stringify(m)) }
        },
      }
    }
    const local = await relay(),
      other = await relay()
    const host = await local.open()
    const config = configFor('23', 'cyan', 256, 'live', false)
    host.send({ t: 'create', config })
    const { code } = await host.receive('created')
    const guest = await other.open('/guest')
    guest.send({ t: 'enter', role: 'guest', code })
    await guest.receive('welcome')
    guest.send({ t: 'join', light: false, v: VERSION })
    await guest.receive('admitted')
    guest.send({ t: 'ready', backend: 'CPU' })
    const lobby = await host.receive('state', (m) => m.state.ready === 1)
    assert.equal(lobby.restoreKey, undefined)
    assert.equal(lobby.state.reserved, undefined)
    host.send({ t: 'start' })
    await host.receive('started')
    const stats = { ...initialStats(), count: 1, total: 1, samples: 8192, ms: 541 }
    host.send({ t: 'stats', stats })
    host.send({ t: 'freeze' })
    const frozen = await host.receive('state', (m) => m.state.phase === 'frozen')
    const id = frozen.state.reserved
    assert.match(id, /^[0-9a-f]{32}$/)
    assert.match(frozen.restoreKey, /^[0-9a-f]{48}$/)
    const audience = await guest.receive('state', (m) => m.state.phase === 'frozen')
    assert.equal(audience.state.reserved, id)
    assert.equal(audience.restoreKey, undefined)
    assert.ok(!JSON.stringify(audience).includes(frozen.restoreKey))
    const left = once(guest.ws, 'close')
    host.ws.terminate()
    await left
    const image = new PNG({ width: 256, height: 144 })
    const png = PNG.sync.write(image)
    const api = 'http://' + other.root + '/api/result/' + id
    const packet = (key: string, pixels: Uint8Array) =>
      frame({ t: 'recover', key, config, stats, verdict: 'passed' }, pixels)
    const invalid = await other.open()
    invalid.ws.send(packet('0'.repeat(48), png))
    await invalid.receive('error')
    assert.equal((await fetch(api)).status, 404)
    const retry = await other.open()
    retry.ws.send(packet(frozen.restoreKey, png))
    assert.equal((await retry.receive('restored')).id, id)
    const result = await (await fetch(api)).json()
    assert.equal(result.verdict, 'passed')
    assert.deepEqual(result.stats, stats)
    assert.equal(result.image, undefined)
    image.data.fill(128)
    const duplicate = await local.open()
    duplicate.ws.send(packet(frozen.restoreKey, PNG.sync.write(image)))
    assert.equal((await duplicate.receive('restored')).id, id)
    assert.deepEqual(Buffer.from(await (await fetch(api + '/image')).arrayBuffer()), png)
    assert.equal(await other.cloud.db.reserved(frozen.restoreKey, 'https://elsewhere.test'), undefined)
  },
)
