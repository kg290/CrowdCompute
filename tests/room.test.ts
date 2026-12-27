import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Room } from '../server/room.ts'
import { MAX_QUEUE, VERSION, configFor, decode, frame } from '../src/shared.ts'

class Client {
  bufferedAmount = 0
  messages: any[] = []
  send(raw: string | Uint8Array) {
    this.messages.push(typeof raw === 'string' ? JSON.parse(raw) : decode(raw)?.header)
  }
  last(t: string) {
    return this.messages.findLast((m) => m?.t === t)
  }
  count(t: string) {
    return this.messages.filter((m) => m?.t === t).length
  }
}

function setup() {
  const host = new Client()
  const room = new Room(host, 'ABCDE2', configFor('42', 'amber', 256, 'live', false), 0)
  const join = (now = 10, light = false) => {
    const client = new Client()
    room.enter(client, 'guest', now)
    room.guestMessage(client, { t: 'join', v: VERSION, light }, now)
    room.guestMessage(client, { t: 'ready', backend: 'CPU' }, now + 1)
    return client
  }
  const result = (c: Client, offset = 0, overrides = {}, len?: number) => {
    const { run, jobs } = c.last('work')
    const { id, tile } = jobs[offset]
    return frame({ t: 'tile', run, id, v: VERSION, ...overrides }, new Uint8Array(len ?? tile.w * tile.h * 4))
  }
  return { room, host, join, result }
}

test('Watch is inert, version is checked, only the presenter can start', () => {
  const { room, host, join } = setup()
  const w = new Client()
  room.enter(w, 'screen', 0)
  room.guestMessage(w, { t: 'join', v: VERSION, light: false }, 10)
  room.guestMessage(w, { t: 'ready', backend: 'CPU' }, 11)
  const c = new Client()
  room.enter(c, 'guest', 11)
  room.guestMessage(c, { t: 'join', v: 'wrong-version', light: false }, 12)
  room.guestMessage(c, { t: 'ready', backend: 'GPU' }, 13)
  const a = join(18)
  room.guestMessage(a, { t: 'start' }, 20)
  room.tick(21)
  assert.equal(a.last('work'), undefined)
  room.hostMessage({ t: 'start' }, 22)
  room.tick(23)
  assert.equal(host.last('started').run, a.last('work').run)
  assert.equal(a.last('work').jobs.length, 1)
  assert.equal(w.last('work'), undefined)
  assert.equal(c.last('work'), undefined)
})

test('wrong run, version, byte length and duplicate cannot earn credit; lost ACK resends', () => {
  const { room, host, join, result } = setup()
  const a = join(),
    b = join()
  room.hostMessage({ t: 'start' }, 20)
  room.tick(21)
  const id = a.last('work').jobs[0].id
  room.guestFrame(a, result(a, 0, { run: -1 }), 22)
  room.guestFrame(a, result(a, 0, { v: 'evil' }), 23)
  room.guestFrame(a, result(a, 0, {}, 3), 24)
  room.guestFrame(b, result(a), 25)
  assert.equal(host.count('tile'), 0)
  room.guestFrame(a, result(a), 30)
  room.guestFrame(a, result(a), 31)
  assert.equal(host.count('tile'), 1)
  assert.equal(a.count('accepted'), 0)
  room.tick(1130)
  assert.equal(host.count('tile'), 2)
  const ack = { t: 'ack', run: host.last('tile').run, id }
  room.hostMessage(ack, 1131)
  room.hostMessage(ack, 1132)
  assert.equal(a.count('accepted'), 1)
  assert.equal(a.last('accepted').id, id)
  assert.equal(room.rejected, 5)
})

test('hidden, stopped and expired sessions cannot compute; stale work is reissued', () => {
  const { room, host, join, result } = setup()
  const a = join()
  room.hostMessage({ t: 'start' }, 20)
  room.tick(21)
  const job = a.last('work').jobs[0]
  room.guestMessage(a, { t: 'pause' }, 22)
  const b = join(23)
  room.tick(25)
  assert.deepEqual(b.last('work').jobs[0].tile, job.tile)
  assert.notEqual(b.last('work').jobs[0].id, job.id)
  room.guestFrame(a, result(a), 26)
  assert.equal(host.count('tile'), 0)
  room.guestMessage(b, { t: 'stop' }, 28)
  room.guestMessage(b, { t: 'ready', backend: 'CPU' }, 29)
  room.tick(50)
  assert.equal(b.count('work'), 1)
  const second = setup()
  const c = second.join()
  second.room.hostMessage({ t: 'start' }, 89_990)
  second.room.tick(89_991)
  second.room.guestFrame(c, second.result(c), 90_010)
  second.room.tick(90_011)
  assert.equal(c.count('expired'), 1)
  assert.equal(second.host.count('tile'), 0)
})

test('congestion halts assignments, light workers rest; timed freeze refuses all late data', () => {
  const { room, host, join, result } = setup()
  const a = join(10, true)
  host.bufferedAmount = MAX_QUEUE + 1
  room.hostMessage({ t: 'start' }, 20)
  room.tick(21)
  assert.equal(a.count('work'), 0)
  host.bufferedAmount = 0
  room.tick(30)
  room.guestFrame(a, result(a), 530)
  room.hostMessage({ t: 'ack', run: host.last('tile').run, id: host.last('tile').id }, 540)
  room.guestMessage(a, { t: 'pull' }, 541)
  room.tick(1029)
  assert.equal(a.count('work'), 1)
  room.tick(1030)
  assert.equal(a.count('work'), 2)
  room.tick(60_020)
  assert.equal(room.phase, 'drain')
  room.tick(65_020)
  assert.equal(room.phase, 'frozen')
  room.guestFrame(a, result(a), 65_021)
  assert.equal(host.count('tile'), 1)
})

test('close-up data waits for release, never scores and changes hands exactly once', () => {
  const { room, host, join, result } = setup()
  const a = join(),
    b = join()
  room.hostMessage({ t: 'start' }, 20)
  room.tick(21)
  for (const c of [a, b]) {
    room.guestFrame(c, result(c), 22)
    room.hostMessage({ t: 'ack', run: room.run, id: c.last('work').jobs[0].id }, 23)
  }
  room.hostMessage({ t: 'stats', stats: { ...room.stats, coverage: 1 } }, 25)
  room.hostMessage({ t: 'freeze' }, 26)
  room.hostMessage({ t: 'zoom', x: 128, y: 12, badge: a.last('welcome').badge }, 27)
  const z = a.last('magnify')
  assert.equal(z.tile.w, 64)
  assert.notEqual(z.run, room.run)
  const sendDetail = (c: Client, run: number, t: number) =>
    room.guestFrame(c, frame({ t: 'detail', v: VERSION, run }, new Uint8Array(16384)), t)
  sendDetail(a, z.run, 30)
  room.guestMessage(a, { t: 'held', run: z.run }, 31)
  assert.equal(host.count('holding'), 1)
  assert.equal(host.count('detail'), 0)
  const audience = new Client()
  room.enter(audience, 'screen', 31)
  assert.equal(audience.last('focus').badge, a.last('welcome').badge)
  assert.equal(audience.count('holding'), 1)
  room.shareDetail(z.run, new Uint8Array(16384))
  assert.equal(audience.count('closeup'), 0)
  room.remove(a, 32)
  const next = b.last('magnify')
  assert.ok(next.automatic)
  assert.notEqual(z.run, next.run)
  sendDetail(a, z.run, 33)
  sendDetail(b, next.run, 34)
  sendDetail(b, next.run, 35)
  assert.equal(host.count('detail'), 1)
  assert.equal(host.count('tile'), 2)
  assert.equal(host.last('detail').badge, b.last('welcome').badge)
  assert.equal(audience.count('detail'), 0)
  room.shareDetail(z.run, new Uint8Array(16384))
  room.shareDetail(next.run, new Uint8Array(1))
  assert.equal(audience.count('closeup'), 0)
  room.shareDetail(next.run, new Uint8Array(16384))
  room.shareDetail(next.run, new Uint8Array(16384))
  assert.equal(audience.count('closeup'), 1)
  assert.equal(b.count('closeup'), 0)
  const late = new Client()
  room.enter(late, 'screen', 36)
  assert.equal(late.last('closeup').badge, b.last('welcome').badge)
  assert.equal(b.count('accepted'), 1)
})

test('a nonphysical exponent cannot contaminate the stage or consume the lease', () => {
  const { room, host, join, result } = setup()
  const a = join()
  room.hostMessage({ t: 'start' }, 20)
  room.tick(21)
  const invalid = result(a)
  invalid[invalid.length - 1] = 255
  room.guestFrame(a, invalid, 22)
  assert.equal(host.count('tile'), 0)
  assert.equal(room.rejected, 1)
  room.guestFrame(a, result(a), 23)
  assert.equal(host.count('tile'), 1)
})

test('closed admission does not waste battery on a late guest', () => {
  const { room, join } = setup()
  join()
  room.hostMessage({ t: 'start' }, 20)
  room.tick(21)
  const late = join(60_020)
  assert.equal(late.count('admitted'), 0)
  assert.equal(late.count('work'), 0)
})

test('a forwarded tile can be acknowledged just after freeze without changing the frozen score', () => {
  const { room, host, join, result } = setup()
  const a = join()
  room.hostMessage({ t: 'start' }, 20)
  room.tick(21)
  room.guestFrame(a, result(a), 30)
  const ack = { t: 'ack', id: host.last('tile').id, run: room.run }
  room.hostMessage({ t: 'freeze' }, 31)
  room.hostMessage(ack, 35)
  room.hostMessage(ack, 36)
  assert.equal(a.count('accepted'), 1)
  assert.equal(room.phase, 'frozen')
  assert.equal(host.count('tile'), 1)
  assert.equal(room.awaiting, 0)
  room.tick(1500)
  assert.equal(host.count('tile'), 1)
  const badge = a.last('welcome').badge
  room.guestMessage(a, { t: 'request' }, 1501)
  room.report(1502)
  assert.equal(host.last('state').state.members[0].requested, true)
  room.hostMessage({ t: 'spotlight', badge }, 1503)
  assert.equal(host.last('spotlight').badge, badge)
})

test('full and closed rooms end waiting guest connections with a visible reason', () => {
  const { room } = setup()
  let closed = 0
  class Rejectable extends Client {
    close() {
      closed++
    }
  }
  for (let i = 0; i < 256; i++) room.enter(new Client(), 'screen', 10)
  const extra = new Rejectable()
  room.enter(extra, 'screen', 10)
  assert.ok(extra.last('error'))
  assert.equal(closed, 1)
  const next = setup()
  next.room.end(10)
  next.room.enter(extra, 'guest', 11)
  assert.equal(closed, 2)
})

test('a newcomer gets a first tile before refills consume a finite queue', () => {
  const { room, join, host, result } = setup()
  room.hostMessage({ t: 'configure', config: configFor('42', 'amber', 256, 'finite', false) }, 5)
  const initial = Array.from({ length: 40 }, () => join())
  room.hostMessage({ t: 'start' }, 20)
  room.tick(21)
  for (const a of initial) {
    room.guestFrame(a, result(a), 31)
    room.hostMessage({ t: 'ack', id: host.last('tile').id, run: room.run }, 32)
    room.guestMessage(a, { t: 'pull' }, 33)
  }
  const next = join(40)
  room.tick(42)
  assert.equal(next.last('work')?.jobs.length, 1)
})

test('late returns remain rejected and numbered after the final stats report', () => {
  const { room, host, join, result } = setup()
  const a = join()
  room.hostMessage({ t: 'start' }, 20)
  room.tick(21)
  const id = a.last('work').jobs[0].id
  room.end(22)
  room.guestFrame(a, result(a), 25)
  assert.equal(host.count('tile'), 0)
  assert.equal(room.stats.samples, 0)
  assert.equal(host.last('rejected').total, room.rejected)
  assert.equal(host.last('rejected').id, id)
  assert.equal(host.last('rejected').reason, 'closed')
})

test('a busy presenter bounds all leased and unacknowledged tiles across volunteers', () => {
  const { host, room, join, result } = setup()
  room.hostMessage({ t: 'configure', config: configFor('42', 'amber', 1024, 'live', false) }, 5)
  const peers = Array.from({ length: 100 }, () => join())
  room.hostMessage({ t: 'start' }, 20)
  room.tick(21)
  for (const peer of peers) {
    const id = peer.last('work').jobs[0].id
    room.guestFrame(peer, result(peer), 25)
    room.hostMessage({ t: 'ack', run: room.run, id }, 30)
    room.guestMessage(peer, { t: 'pull' }, 32)
  }
  room.tick(33)
  const issued = peers.filter((p) => p.count('work') === 2)
  assert.equal(
    issued.reduce((n, p) => n + p.last('work').jobs.length, 0),
    256,
  )
  const guest = issued[0]
  const id = guest.last('work').jobs[0].id
  room.guestFrame(guest, result(guest), 40)
  room.tick(50)
  assert.equal(peers[issued.length].count('work'), 1)
  room.hostMessage({ t: 'ack', run: room.run, id }, 55)
  room.tick(56)
  assert.equal(peers[issued.length].last('work').jobs.length, 1)
  assert.equal(peers[issued.length].count('work'), 2)
})

test('slow presenter acknowledgements extend the retry window without losing a missing receipt', () => {
  const { host, room, join, result } = setup()
  const a = join(),
    b = join()
  room.hostMessage({ t: 'start' }, 20)
  room.tick(21)
  room.guestFrame(a, result(a), 30)
  room.guestFrame(b, result(b), 31)
  room.hostMessage({ t: 'ack', run: room.run, id: a.last('work').jobs[0].id }, 720)
  room.tick(850)
  assert.equal(host.count('tile'), 2)
  room.tick(4200)
  assert.equal(host.count('tile'), 3)
  assert.equal(room.retried, 1)
})
