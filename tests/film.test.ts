import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compare } from '../src/check.ts'
import { Film } from '../src/film.ts'
import { decodeRGBE, displayByte, toRGBA } from '../src/render/pixels.ts'
import { SPP, TILE, type Scene, type Tile } from '../src/shared.ts'

const full = { x: 0, y: 0, w: TILE, h: TILE, pass: 0 }
const black = new Uint8Array(TILE * TILE * 4)
const point = { ...full, w: 1, h: 1 }
const bright = new Uint8Array([240, 128, 36, 131])

test('rejects malformed or overlapping tiles without mutating the film', () => {
  const film = new Film(33, 32)
  const before = film.rgba.slice()
  for (const change of [
    { x: String(0) as unknown as number },
    { y: null as unknown as number },
    { x: -32 },
    { x: 1 },
    { x: 32 },
    { y: 32 },
    { w: 31 },
    { h: 0 },
    { pass: -1 },
    { pass: 1.1 },
    { pass: NaN },
    { pass: Number.MAX_SAFE_INTEGER },
  ]) {
    assert.equal(film.add({ ...full, ...change }, black, 'ghost', 0), false)
  }
  assert.equal(film.add(full, black.subarray(0, -1), 'ghost', 0), false)
  assert.equal(film.add(full, new Uint8Array(black.length + 1), 'ghost', 0), false)
  assert.equal(film.add(full, black, 'ghost', NaN), false)
  assert.equal(film.add(full, black, '', 0), false)
  assert.equal(film.add(full, new Uint16Array(black.length) as unknown as Uint8Array, 'ghost', 0), false)
  assert.equal(film.samples + film.covered + film.count + film.checks.length, 0)
  assert.deepEqual(film.rgba, before)
  assert.equal(film.footprints.size, 0)
  assert.equal(film.add(full, black, 'Mint 01', 0), true)
  assert.equal(film.add({ ...full }, black, 'ghost', 1), false)
  assert.deepEqual([...film.footprints], [['Mint 01', new Set([0])]])
})

test('windowed rate and active badges expire while coverage and total stay credited', () => {
  const film = new Film(34, 33)
  assert.equal(film.add(full, black, 'A', 0), true)
  assert.equal(film.add({ ...full, x: 32, w: 2 }, black.subarray(0, 64 * 4), 'B', 1000), true)
  assert.equal(film.add({ ...full, pass: 1 }, black, 'B', 2000), true)
  assert.deepEqual([...film.footprints.get('B')!], [1, 0])
  assert.equal(film.covered, 1088)
  assert.equal(film.count, 3)
  const samples = 2112 * SPP
  assert.deepEqual(film.stats(4999), {
    active: 2,
    total: 2,
    rate: samples / 5,
    coverage: 1088 / (34 * 33),
    spp: samples / (34 * 33),
  })
  assert.equal(film.stats(5000).rate, (1088 * SPP) / 5)
  assert.equal(film.stats(5000).active, 1)
  assert.equal(film.stats(6000).rate, (1024 * SPP) / 5)
  assert.equal(film.stats(7000).rate, 0)
  assert.equal(film.stats(7000).active, 0)
  assert.equal(film.stats(7000).total, 2)
})

test('a tile crossing the absolute deadline restores prior pixels and earns no credit', (t) => {
  const film = new Film(34, 35)
  const edge = { x: 32, y: 32, w: 2, h: 3, pass: 0 }
  const first = new Uint8Array(24)
  for (let i = 0; i < first.length; i += 4) first.set([140, 95, 32, 126], i)
  assert.ok(film.add(edge, first, 'A', 1))
  const previous = film.rgba.slice()
  const second = { ...edge, pass: 1 }

  let now = 100
  t.mock.method(performance, 'now', () => ++now)
  assert.equal(film.add(second, new Uint8Array(24).fill(255), 'B', 2, 102), false)
  assert.equal(now, 102)
  assert.deepEqual(film.rgba, previous)
  assert.equal(film.count, 1)
  assert.equal(film.checks.length, 1)
  assert.equal(film.samples, 6 * SPP)
  assert.equal(film.stats(2).total, 1)
  assert.equal(film.add(second, first, 'B', 3, 101), false)
  assert.ok(film.add(second, first, 'B', 4, 110))
  assert.deepEqual(film.rgba, previous)
  assert.equal(film.count, 2)
})

test('averages passes in linear light, including a zero-energy first pass', () => {
  const film = new Film(1, 1)
  film.add(point, new Uint8Array(4), 'A', 0)
  film.add({ ...point, pass: 1 }, bright, 'B', 1)
  const rgb = new Float32Array(3)
  decodeRGBE(bright, 0, rgb, 0)
  assert.deepEqual([...film.rgba], [...rgb].map((channel) => displayByte(channel / 2)).concat(255))
  assert.equal(film.covered, 1)
  assert.equal(film.samples, 2 * SPP)
})

test('spot checks keep independent pixels for every badge and at least 1% of all tasks', () => {
  const film = new Film(1, 1)
  const tile = { ...point }
  const bytes = new Uint8Array(4)
  for (let i = 0; i < 1001; i++) {
    tile.pass = i
    bytes[0] = i % 256
    assert.ok(film.add(tile, bytes, i === 75 ? 'B' : 'A', i))
  }
  tile.pass = -1
  bytes.fill(0)
  assert.ok(film.checks.length >= 11)
  assert.deepEqual(new Set(film.checks.map((check) => check.badge)), new Set(['A', 'B']))
  assert.equal(new Set(film.checks.map((check) => check.tile.pass)).size, film.checks.length)
  for (const check of film.checks) assert.equal(check.pixels[0], check.tile.pass % 256)
})

test('tone-mapped checks detect damaged buffers and implausible colour', () => {
  assert.deepEqual(compare(bright, bright.slice()), { mae: 0, p99: 0, pass: true })
  assert.equal(compare(bright, black).pass, false)
  assert.equal(compare(new Uint8Array(), new Uint8Array()).pass, false)
  assert.equal(compare(bright.subarray(1), bright.subarray(1)).pass, false)
  assert.equal(compare(bright, new Uint8Array([24, 100, 239, 131])).pass, false)
  const delta = new Uint8Array(400)
  const reference = delta.slice()
  delta.set(bright)
  assert.equal(compare(reference, delta).p99, 0)
  assert.equal(compare(reference, delta).pass, false)
  const faint = [128, 128, 128, 121]
  delta.set(faint)
  assert.equal(compare(reference, delta).pass, true)
  delta.set(faint, 4)
  const outliers = compare(reference, delta)
  assert.ok(outliers.p99 > 4 && outliers.mae <= 1)
  assert.equal(outliers.pass, false)
})

test('four full passes yield exactly the published counts', () => {
  const film = new Film(1024, 576)
  for (let pass = 0; pass < 4; pass++) {
    for (let y = 0; y < 576; y += TILE) {
      for (let x = 0; x < 1024; x += TILE) {
        assert.ok(film.add({ ...full, x, y, pass }, black, 'A', film.count * 10))
      }
    }
  }
  assert.equal(film.count, 2304)
  assert.equal(film.samples, 18_874_368)
  assert.equal(film.covered, 589_824)
  assert.deepEqual(film.stats(23_040), {
    active: 1,
    total: 1,
    rate: (499 * 8192) / 5,
    coverage: 1,
    spp: 32,
  })
})

test('shuffled, missing, retried and duplicate real tiles match a single full-frame render', async () => {
  const { renderCPU } = await import('../src/render/cpu.ts')
  const scene: Scene = { width: 65, height: 35, digits: '42', color: 'amber', seed: 42 }
  const film = new Film(scene.width, scene.height)
  const reference = renderCPU(scene, { ...full, w: scene.width, h: scene.height })
  const tiles: Tile[] = []
  for (let y = 0; y < scene.height; y += TILE) {
    for (let x = 0; x < scene.width; x += TILE) {
      tiles.push({ x, y, w: Math.min(TILE, scene.width - x), h: Math.min(TILE, scene.height - y), pass: 0 })
    }
  }
  for (const [turn, index] of [3, 1, 5, 0, 4, 1, 2].entries()) {
    const tile = tiles[index]
    const pixels = renderCPU(scene, tile)
    if (index === 2) {
      assert.equal(film.covered, scene.width * scene.height - tile.w * tile.h)
      assert.equal(film.add(tile, pixels.subarray(4), 'lost', film.count), false)
    }
    assert.equal(film.add(tile, pixels, 'A', turn), turn !== 5)
  }
  assert.equal(film.count, tiles.length)
  assert.deepEqual(film.rgba, toRGBA(reference))
})

test('footprints list each region once with most recent work last', () => {
  const film = new Film(64, 32)
  for (const [x, pass] of [
    [0, 0],
    [32, 0],
    [0, 1],
  ])
    film.add({ x, y: 0, w: 32, h: 32, pass }, new Uint8Array(4096), 'One', 10 + pass)
  assert.deepEqual([...film.footprints.get('One')!], [1, 0])
})

test('acceptance time includes composition and stays below the absolute deadline', (t) => {
  const film = new Film(32, 32)
  let now = 50
  t.mock.method(performance, 'now', () => ++now)
  assert.ok(film.add(full, black, 'A', 10, 200, 40))
  assert.equal(film.lastAcceptedMs, 12)
  assert.equal(film.stats(5011).active, 1)
  assert.equal(film.stats(5012).active, 0)
})
