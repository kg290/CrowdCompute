import { test } from 'node:test'
import assert from 'node:assert/strict'
import { validProbe } from '../src/calibrate.ts'
import { configFor, type Scene } from '../src/shared.ts'
import { renderCPU, renderReference } from '../src/render/cpu.ts'
import { decodeRGBE, displayByte, encodeRGBE, toRGBA } from '../src/render/pixels.ts'

test('linear RGBE keeps black exact and preserves highlights above display range', () => {
  const payload = new Uint8Array(8)
  encodeRGBE(payload, 0, 0, 0, 0)
  encodeRGBE(payload, 4, 4, 1.5, 0.25)
  assert.deepEqual([...payload], [0, 0, 0, 0, 128, 48, 8, 131])
  const hdr = new Float32Array(6)
  decodeRGBE(payload, 4, hdr, 3)
  assert.deepEqual([...hdr], [0, 0, 0, 4, 1.5, 0.25])
  assert.deepEqual(
    [...toRGBA(payload)],
    [0, 0, 0, 255, displayByte(4), displayByte(1.5), displayByte(0.25), 255],
  )
  assert.ok(displayByte(4) > displayByte(1.5) && displayByte(4) <= 255)
})

const scene: Scene = { width: 256, height: 144, digits: '42', color: 'amber', seed: 42 }
const area = { x: 136, y: 43, w: 32, h: 32, pass: 3 }

test('global sample indexes make tiles byte-identical across splits, retries and assignment order', () => {
  const pixels = renderCPU(scene, area)
  const bottom = renderCPU(scene, { ...area, y: 60, h: 15 })
  const top = renderCPU(scene, { ...area, h: 17 })
  assert.equal(pixels.length, 32 * 32 * 4)
  assert.deepEqual(pixels, new Uint8Array([...top, ...bottom]))
  assert.deepEqual(pixels, renderCPU(scene, area))
  assert.notDeepEqual(pixels, renderCPU(scene, { ...area, pass: 4 }))
  assert.notDeepEqual(pixels, renderCPU({ ...scene, color: 'cyan' }, area))
  assert.notDeepEqual(pixels, renderCPU({ ...scene, digits: '40' }, area))
})

test('upper and reflected areas respond to live digits even with seed held constant', () => {
  for (const y of [20, 104]) {
    const strip = { ...area, x: 73, y, w: 112, h: 40 }
    const a = renderCPU(scene, strip)
    const b = renderCPU({ ...scene, digits: '88' }, strip)
    const changed = a.filter((c, i) => c !== b[i]).length
    assert.ok(changed > a.length * 0.03)
  }
})

test('RGBE packing stays within display error limits for highlights, silhouettes and edge tiles', () => {
  for (const tile of [area, { ...area, x: 23, y: 71 }, { ...area, x: 224, y: 128, h: 16 }]) {
    const hdr = renderReference(scene, tile)
    const actual = toRGBA(renderCPU(scene, tile))
    const errors = [...hdr]
      .map((linear, i) => {
        assert.ok(linear >= 0 && Number.isFinite(linear))
        return Math.abs(displayByte(linear) - actual[i + Math.floor(i / 3)])
      })
      .sort((a, b) => a - b)
    assert.ok(errors.reduce((sum, e) => sum + e, 0) / errors.length <= 1)
    assert.ok(errors[Math.floor(0.99 * errors.length)] <= 4)
  }
})

test('worker calibration matches the studio-1 reference and rejects blank, corrupt or clipped tiles', () => {
  const warm = configFor('73', 'cyan', 256, 'trial', false).scene
  const tile = renderCPU(warm, { x: 32, y: 86, w: 32, h: 32, pass: 0 })
  assert.ok(validProbe(tile))
  assert.equal(validProbe(new Uint8Array(tile.length)), false)
  assert.equal(validProbe(tile.subarray(4)), false)
  tile.fill(0, 0, 4)
  assert.equal(validProbe(tile), false)
})

test('calibration probes touch the chosen mesh and reject cross-model results', () => {
  for (const model of ['teapot', 'knot'] as const) {
    const scene = configFor('73', 'cyan', 256, 'trial', false, model).scene
    const tile = renderCPU(scene, { x: 100, y: 58, w: 32, h: 32, pass: 0 })
    assert.equal(validProbe(tile, model), true)
    assert.equal(validProbe(tile, model === 'knot' ? 'teapot' : 'knot'), false)
    assert.equal(validProbe(new Uint8Array(tile.length), model), false)
  }
})
