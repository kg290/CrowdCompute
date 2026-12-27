import { test } from 'node:test'
import assert from 'node:assert/strict'
import { configFor, decode, frame, parseConfig, detail, VERSION } from '../src/shared.ts'

test('freeze clean scene attributes and reject unapproved work or settings', () => {
  const c = configFor('07', 'violet', 256, 'live', false)
  assert.equal(c.scene.height, 144)
  assert.equal(c.scene.digits, '07')
  assert.equal(c.scene.seed, configFor('07', 'violet', 512, 'finite', true).scene.seed)
  assert.deepEqual(parseConfig(c), c)
  for (const invalid of [
    { mode: 'hack' },
    { fixed: 0 },
    { scene: null },
    ...[
      { digits: 'x0' },
      { digits: '777' },
      { digits: '1\n' },
      { color: 'pink' },
      { width: -1 },
      { height: 1 },
      { seed: 0 },
    ].map((bad) => ({ scene: { ...c.scene, ...bad } })),
  ]) {
    assert.equal(parseConfig({ ...c, ...invalid }), null)
  }
  assert.deepEqual(parseConfig({ ...c, executable: 'denied' }), c)
  assert.deepEqual(detail(c.scene, 240, 128), {
    scene: { ...c.scene, width: 1024, height: 576 },
    tile: { x: 960, y: 512, w: 64, h: 64, pass: 0 },
  })
})

test('binary frame preserves subarrays and rejects truncated or malformed headers', () => {
  const data = new Uint8Array([10, 20, 30, 40, 50, 60]).subarray(1, 5)
  const head = { run: 10, id: 20, v: VERSION }
  const bytes = frame(head, data)
  const result = decode(bytes)!
  assert.deepEqual(result.header, head)
  assert.deepEqual([...result.data], [20, 30, 40, 50])
  assert.equal(decode(bytes.subarray(0, 3)), null)
  assert.equal(decode(new Uint8Array([0, 2, 91, 93])), null)
  assert.equal(decode(new Uint8Array([0, 1, 0])), null)
  assert.equal(decode(new Uint8Array()), null)
})

test('the selected model is frozen and a close-up preserves the same model', () => {
  const c = configFor('08', 'amber', 512, 'live', false, 'teapot')
  assert.equal(c.scene.model, 'teapot')
  assert.deepEqual(parseConfig(c), c)
  assert.equal(detail(c.scene, 10, 20).scene.model, 'teapot')
  assert.equal(parseConfig({ ...c, scene: { ...c.scene, model: 'not-a-model' } }), null)
})

test('Full HD is a fixed 16:9 preset, including the clipped last row', async () => {
  const c = configFor('46', 'amber', 1920, 'live', false, 'teapot')
  assert.equal(c.scene.height, 1080)
  assert.deepEqual(parseConfig(c), c)
  assert.equal(parseConfig({ ...c, scene: { ...c.scene, width: 3840, height: 2160 } }), null)
  const { Scheduler } = await import('../server/scheduler.ts')
  const jobs = new Scheduler(c.scene.width, c.scene.height, c.scene.seed, 1, true)
  let pixels = 0,
    lastRow = 0
  for (let i = 0; i < 2040; i++) {
    const [{ id, tile }] = jobs.take('A', i * 2)
    if (tile.y === 1056) {
      assert.equal(tile.h, 24)
      lastRow++
    }
    pixels += tile.w * tile.h
    assert.ok(jobs.submit('A', id, i * 2 + 1))
    assert.ok(jobs.ack(id, i * 2 + 1))
  }
  assert.equal(pixels, 1920 * 1080)
  assert.equal(lastRow, 60)
  assert.equal(jobs.done, true)
})
