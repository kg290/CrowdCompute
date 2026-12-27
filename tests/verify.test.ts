import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { PNG } from 'pngjs'
import { verify } from '../scripts/verify.ts'
import { rendererSettings, type Evidence } from '../src/evidence.ts'
import { Film } from '../src/film.ts'
import { renderCPU } from '../src/render/cpu.ts'
import { TILE, VERSION, configFor } from '../src/shared.ts'

function dataUrl(png: PNG) {
  return 'data:image/png;base64,' + PNG.sync.write(png).toString('base64')
}

function fixture(): Evidence {
  const config = configFor('42', 'amber', 256, 'finite', false)
  const { width, height } = config.scene
  const film = new Film(width, height)
  const accepted: Evidence['accepted'] = []
  for (const [x, y, pass] of [
    [0, 0, 0],
    [0, 0, 1],
    [224, 128, 0],
  ]) {
    const id = accepted.length + 1
    const tile = { x, y, w: TILE, h: Math.min(TILE, height - y), pass }
    const pixels = renderCPU(config.scene, tile)
    const badge = id === 3 ? 'Pear 03' : 'Mint 01'
    const ms = id * 2000
    assert.ok(film.add(tile, pixels, badge, ms))
    accepted.push({ id, badge, tile, backend: 'CPU', light: false, latency: 35, ms, bytes: pixels.length })
  }
  const png = new PNG({ width, height })
  png.data.set(film.rgba)
  const started = '2026-12-27T15:45:00.000Z'
  return {
    version: VERSION,
    run: 7,
    config,
    renderer: rendererSettings(config.scene),
    image: dataUrl(png),
    reason: 'Host ended the run',
    generated: '2026-12-27T15:45:12.000Z',
    verdict: 'passed',
    clock: { started, firstJoinMs: -500, firstResultMs: 2000, cutoffMs: 90_000 },
    summary: { ...film.stats(8000), count: film.count, samples: film.samples, ms: 8000, interrupted: false },
    accepted,
    rejected: [{ id: 4, ms: 7999, reason: 'stale', badge: 'Pear 03' }],
    relay: { rejected: 1, retried: 1, stalled: 0 },
    checks: [accepted[0], accepted[2]].map(({ badge, tile }) => ({ badge, tile, pass: true, p99: 0, mae: 0 })),
  }
}

test('independent replay validates clipped tiles, refinements and a partial finite run', () => {
  const report = verify(fixture(), true)
  assert.equal(report.completion, 'incomplete')
  assert.equal(report.samples, 20480)
  assert.equal(report.bytes, 10240)
  assert.equal(report.total, 2)
  assert.equal(report.rate, 2457.6)
  assert.equal(report.coverage, 1536 / (256 * 144))
  assert.deepEqual(report.pixels, { mae: 0, p99: 0, pass: true })
  assert.equal(report.roomRatio, null)
})

test('contradictory counts, durations, bad bounds and forged checks fail closed', () => {
  const original = fixture()
  const alterations: ((e: Evidence) => void)[] = [
    (e) => e.summary.samples++,
    (e) => e.summary.rate++,
    (e) => e.summary.active++,
    (e) => (e.summary.coverage = 1),
    (e) => e.accepted[1].bytes--,
    (e) => (e.accepted[1].id = 1),
    (e) => (e.accepted[1].tile.pass = 0),
    (e) => (e.accepted[1].tile.pass = 4),
    (e) => (e.accepted[1].tile.x = 17),
    (e) => (e.accepted[1].ms = 9000),
    (e) => (e.clock.firstResultMs = 500),
    (e) => e.clock.cutoffMs--,
    (e) => (e.version = 'unknown'),
    (e) => (e.renderer = undefined),
    (e) => e.renderer!.bounces++,
    (e) => (e.config.scene.model = 'knot'),
    (e) => (e.config.scene.width = 2 ** 28),
    (e) => e.checks.pop(),
    (e) => (e.checks[1].p99 = 5),
    (e) => (e.checks[1].badge = 'Mint 01'),
    (e) => (e.image = 'data:image/png;base64,AAAA'),
  ]
  for (const change of alterations) {
    const copy = structuredClone(original)
    change(copy)
    assert.throws(() => verify(copy), Error, change.toString())
  }
})

test('pixels option detects even a plausible but incorrect image in a valid PNG', () => {
  const e = fixture()
  const png = PNG.sync.read(Buffer.from(e.image.split(',')[1], 'base64'))
  for (let row = 0; row < TILE; row++) png.data.fill(255, row * png.width * 4, (row * png.width + TILE) * 4)
  e.image = dataUrl(png)
  assert.equal(verify(e).pixels, null)
  assert.throws(() => verify(e, true), /pixel/i)
})

test('trial ratio appears only when both matching trials are valid', () => {
  const e = fixture()
  e.config.mode = 'trial'
  e.clock.cutoffMs = 15_000
  e.summary = { ...e.summary, active: 0, rate: 0, ms: 15_000 }
  e.solo = {
    model: 'test',
    backend: 'CPU × 2',
    summary: { ...e.summary, total: 1 },
    calibration: { cpu: 1e6, gpu: 0 },
    checks: 'passed',
    warmupMs: 500,
    events: e.accepted.map(({ tile, ms }) => ({ tile, ms })),
  }
  assert.equal(verify(e).roomRatio, null)
  e.order = ['solo', 'room']
  assert.equal(verify(e).roomRatio, 1)
  e.solo.calibration.cpu = 0
  assert.equal(verify(e).roomRatio, null)
  e.solo.calibration.cpu = 1e6
  e.relay.rejected++
  assert.equal(verify(e).roomRatio, null)
  e.relay.rejected--
  e.verdict = 'provisional'
  assert.equal(verify(e).roomRatio, null)
  e.verdict = 'passed'
  e.solo.summary.interrupted = true
  assert.equal(verify(e).roomRatio, null)
  e.solo.summary.samples++
  assert.throws(() => verify(e))
})

test('paused or empty trials cannot establish a score or a speedup', () => {
  const e = fixture()
  const film = new Film(256, 144)
  const png = new PNG({ width: 256, height: 144 })
  png.data.set(film.rgba)
  e.config.mode = 'trial'
  e.image = dataUrl(png)
  e.accepted = []
  e.checks = []
  e.clock.cutoffMs = 15_000
  e.clock.firstResultMs = null
  e.summary = { ...film.stats(15_000), samples: 0, count: 0, ms: 15_000, interrupted: false }
  assert.throws(() => verify(e), /spot check/i)
  e.verdict = 'provisional'
  e.solo = {
    model: 'test',
    backend: '',
    calibration: { cpu: 0, gpu: 0 },
    checks: 'withdrawn',
    warmupMs: 300,
    events: [],
    summary: { ...e.summary, interrupted: true, ms: 0 },
  }
  assert.equal(verify(e).roomRatio, null)
  png.data[0] = 123
  e.image = dataUrl(png)
  assert.throws(() => verify(e), /uncredited/i)
})

test('PNG headers cannot override the locked scene dimensions or force interlaced decoding', () => {
  const e = fixture()
  const bytes = Buffer.from(e.image.split(',')[1], 'base64')
  const toUrl = (raw: Buffer) => 'data:image/png;base64,' + raw.toString('base64')
  e.image = toUrl(Buffer.concat([bytes.subarray(0, 33), bytes.subarray(8)]))
  assert.throws(() => verify(e), /PNG chunk/i)
  bytes[28] = 1
  e.image = toUrl(bytes)
  assert.throws(() => verify(e), /PNG dimensions/i)
  bytes[28] = 0
  bytes.writeUInt32BE(2 ** 30, 16)
  e.image = toUrl(bytes)
  assert.throws(() => verify(e), /PNG dimensions/i)
})

test('CLI reads an export and exits nonzero on corrupted evidence', (t) => {
  const path = join(tmpdir(), 'crowdcompute-' + crypto.randomUUID() + '.json')
  const e = fixture()
  writeFileSync(path, JSON.stringify(e), { flag: 'wx' })
  t.after(() => unlinkSync(path))
  function run() {
    return spawnSync(process.execPath, ['--experimental-strip-types', 'scripts/verify.ts', path, '--pixels'], {
      encoding: 'utf8',
      timeout: 15_000,
    })
  }
  const result = run()
  assert.equal(result.status, 0, result.stderr)
  assert.equal(JSON.parse(result.stdout).samples, 20480)
  e.summary.count++
  writeFileSync(path, JSON.stringify(e))
  const invalid = run()
  assert.equal(invalid.status, 1)
  assert.match(invalid.stderr, /count/i)
})
