import assert from 'node:assert/strict'
import test from 'node:test'
import { Scheduler } from '../server/scheduler.ts'

test('a fixed seed covers even clipped edges exactly once per pass', () => {
  function run(seed: number) {
    const s = new Scheduler(65, 33, seed, 4, true)
    const pixels = new Uint8Array(65 * 33 * 4)
    const order = []
    for (let i = 0; i < 24; i++) {
      const jobs = s.take('a', i)
      assert.equal(jobs.length, 1)
      const { id, tile } = jobs[0]!
      const { x, y, w, h, pass } = tile
      assert.equal(pass, Math.floor(i / 6))
      assert.equal(w, Math.min(32, 65 - x))
      assert.equal(h, Math.min(32, 33 - y))
      for (let j = y; j < y + h; j++) {
        for (let k = x; k < x + w; k++) pixels[(pass * 33 + j) * 65 + k]!++
      }
      order.push([x, y])
      assert.deepEqual(s.submit('a', id, i), tile)
      assert.equal(s.done, false)
      assert.ok(s.ack(id, i + 1))
    }
    assert.ok(s.done)
    assert.deepEqual(s.take('a', 24), [])
    assert.ok(pixels.every((value) => value === 1))
    return order
  }
  assert.deepEqual(run(42), run(42))
  assert.notDeepEqual(run(42), run(7))
})

test('rejects the wrong worker, stale attempts, premature and duplicate acknowledgements', () => {
  const s = new Scheduler(32, 32, 0, 1)
  const { id, tile } = s.take('a', 0)[0]!
  assert.equal(s.expected('b', id), null)
  assert.equal(s.submit('b', id, 20), null)
  assert.deepEqual(s.expected('a', id), tile)
  assert.equal(s.ack(id, 21), false)
  assert.deepEqual(s.take('a', 22), [])
  assert.deepEqual(s.expire(1999), [])
  assert.equal(s.submit('a', id, 2000), null)
  assert.deepEqual(s.expire(2000), [{ worker: 'a', ids: [id] }])
  assert.deepEqual(s.expire(2001), [])
  assert.equal(s.expected('a', id), null)
  const again = s.take('a', 2002)[0]!
  assert.notEqual(again.id, id)
  assert.deepEqual(again.tile, tile)
  assert.equal(s.submit('a', id, 2003), null)
  assert.deepEqual(s.submit('a', again.id, 2004), tile)
  assert.equal(s.expected('a', again.id), null)
  assert.equal(s.submit('a', again.id, 2005), null)
  assert.deepEqual(s.expire(9999), [])
  assert.ok(s.ack(again.id, 10000))
  assert.equal(s.ack(again.id, 10001), false)
  assert.ok(s.done)
})

test('adaptive batches grow for fast workers, respect light mode and recover after partial release', () => {
  const s = new Scheduler(1024, 32, 8, 1)
  const first = s.take('a', 0)
  assert.equal(first.length, 1)
  assert.ok(s.submit('a', first[0]!.id, 4))
  assert.deepEqual(s.take('a', 5), [])
  assert.ok(s.ack(first[0]!.id, 8))
  const light = s.take('a', 10, true)
  assert.equal(light.length, 1)
  assert.ok(s.submit('a', light[0]!.id, 15))
  assert.ok(s.ack(light[0]!.id, 20))
  const batch = s.take('a', 30)
  assert.equal(batch.length, 8)
  assert.ok(s.submit('a', batch[0]!.id, 40))
  assert.ok(s.submit('a', batch[1]!.id, 41))
  assert.ok(s.ack(batch[1]!.id, 44))
  const unfinished = batch.slice(2)
  assert.deepEqual(
    s.release('a'),
    unfinished.map((job) => job.id),
  )
  assert.deepEqual(s.release('a'), [])
  const replacements = unfinished.map((_, i) => s.take(String(i), 45)[0]!)
  assert.deepEqual(new Set(replacements.map((job) => job.tile)), new Set(unfinished.map((job) => job.tile)))
  for (const task of unfinished) assert.equal(s.submit('a', task.id, 46), null)
  const fresh = s.take('a', 47)
  assert.equal(fresh.length, 1)
  assert.ok(s.ack(batch[0]!.id, 48))
  assert.deepEqual(s.take('a', 49), [])
  assert.ok(s.submit('a', fresh[0]!.id, 50))
  assert.ok(s.ack(fresh[0]!.id, 51))
})

test('lease follows three times the last end-to-end duration with a five-second ceiling', () => {
  for (const [elapsed, lease] of [
    [100, 2000],
    [980, 2940],
    [1988, 5000],
  ] as const) {
    const s = new Scheduler(64, 32, 10)
    const { id } = s.take('a', 0)[0]!
    assert.ok(s.submit('a', id, 20))
    assert.ok(s.ack(id, elapsed))
    const batch = s.take('a', 2000)
    assert.deepEqual(s.expire(2000 + lease - 1), [])
    assert.deepEqual(s.expire(2000 + lease), [{ worker: 'a', ids: batch.map((task) => task.id) }])
  }
})

test('a slow result permits overlap while keeping at most two passes in flight', () => {
  const s = new Scheduler(32, 32, 6)
  const a = s.take('a', 0)[0]!
  const b = s.take('b', 0)[0]!
  assert.equal(a.tile.pass, 0)
  assert.equal(b.tile.pass, 1)
  assert.ok(s.submit('b', b.id, 1))
  assert.ok(s.ack(b.id, 2))
  assert.deepEqual(s.take('c', 3), [])
  assert.deepEqual(s.release('a'), [a.id])
  const retry = s.take('c', 4)[0]!
  assert.equal(retry.tile.pass, 0)
  assert.ok(s.submit('c', retry.id, 5))
  assert.ok(s.ack(retry.id, 6))
  for (let i = 2; i < 5000; i++) {
    const task = s.take('d', i * 10, true)[0]!
    assert.equal(task.tile.pass, i)
    assert.ok(s.submit('d', task.id, i * 10 + 1))
    assert.ok(s.ack(task.id, i * 10 + 2))
    assert.equal(s.done, false)
  }
})

test('100 simulated workers finish four passes after 25 leave and intermittent partial retries', () => {
  const s = new Scheduler(1024, 576, 2026, 4)
  const credited = new Set<string>()
  const stale = []
  let seed = 812
  function random() {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return seed / 2 ** 32
  }
  for (let round = 0; round < 100 && !s.done; round++) {
    const now = round * 6000
    const jobs = []
    for (let i = round === 0 ? 0 : 25; i < 100; i++) {
      const worker = String(i)
      const batch = s.take(worker, now, i % 5 === 0)
      if (round === 0) assert.equal(batch.length, 1)
      for (const job of batch) jobs.push({ ...job, worker, elapsed: 1 + Math.floor(random() * 600) })
    }
    for (let i = 0; i < 25 && round === 0; i++) assert.equal(s.release(String(i)).length, 1)
    for (const { worker, id, tile, elapsed } of jobs.sort((a, b) => a.elapsed - b.elapsed)) {
      if (+worker < 25 || random() < 0.07) {
        stale.push({ worker, id })
        continue
      }
      assert.deepEqual(s.submit(worker, id, now + elapsed), tile)
      assert.ok(s.ack(id, now + elapsed + 1))
      const key = [tile.x, tile.y, tile.pass].join('/')
      assert.equal(credited.has(key), false)
      credited.add(key)
    }
    s.expire(now + 5000)
    for (const { worker, id } of stale.splice(0)) {
      assert.equal(s.submit(worker, id, now + 5001), null)
      assert.equal(s.ack(id, now + 5002), false)
    }
  }
  assert.ok(s.done)
  assert.equal(credited.size, 2304)
})

test('high latency links probe two tiles and learn the actual gap between returned tiles', () => {
  const slow = new Scheduler(512, 288, 1)
  const far = new Scheduler(512, 288, 1)
  for (const s of [slow, far]) {
    const first = s.take('phone', 0)
    assert.equal(first.length, 1)
    assert.ok(s.submit('phone', first[0].id, 270))
    assert.ok(s.ack(first[0].id, 385))
    const probe = s.take('phone', 600)
    assert.equal(probe.length, 2)
    for (const [i, t] of probe.entries()) {
      const when = 870 + i * (s === slow ? 540 : 9)
      assert.ok(s.submit('phone', t.id, when))
      assert.ok(s.ack(t.id, when + 115))
    }
    const next = s.take('phone', 1790)
    if (s === slow) assert.equal(next.length, 1)
    else assert.ok(next.length >= 4)
  }
})

test('light, fixed and timed-out clients keep a single job on delayed links', () => {
  for (const mode of ['fixed', 'light', 'timeout']) {
    const s = new Scheduler(512, 288, 1, 4, mode === 'fixed')
    const first = s.take('phone', 0, mode === 'light')
    if (mode === 'timeout') s.expire(2000)
    else {
      assert.ok(s.submit('phone', first[0].id, 270))
      assert.ok(s.ack(first[0].id, 385))
    }
    assert.equal(s.take('phone', 2300, mode === 'light').length, 1)
  }
})
