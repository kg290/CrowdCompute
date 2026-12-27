import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderSurface } from '../src/render/ceramic.ts'
import { getMesh, meshInfo } from '../src/render/mesh.ts'
import { renderCPU, renderReference } from '../src/render/cpu.ts'
import { displayByte, toRGBA } from '../src/render/pixels.ts'
import type { Scene } from '../src/shared.ts'

const scene: Scene = { model: 'teapot', width: 256, height: 144, digits: '42', color: 'amber', seed: 42 }
const tile = { x: 76, y: 48, w: 32, h: 32, pass: 0 }

test('teapot shares the ivory viewport and uses depth-tested shading, anti-aliasing and the chosen glaze', () => {
  const corner = renderCPU(scene, { ...tile, x: 0, y: 0, w: 1, h: 1 })
  assert.deepEqual([...toRGBA(corner)], [247, 246, 241, 255])
  const pixels = renderCPU(scene, tile)
  assert.notDeepEqual(pixels, renderCPU({ ...scene, model: 'orbit' }, tile))
  assert.notDeepEqual(pixels, renderCPU({ ...scene, color: 'cyan' }, tile))
  assert.notDeepEqual(pixels, renderCPU({ ...scene, seed: 93, digits: '93' }, tile))
  assert.notDeepEqual(pixels, renderCPU(scene, { ...tile, pass: 1 }))
  assert.deepEqual(pixels, renderCPU(scene, tile))
})

test('tiled rendering matches a single model pass, including partial tiles on the handle', () => {
  const a = renderCPU(scene, { ...tile, x: 12, y: 69, h: 13 })
  const b = renderCPU(scene, { ...tile, x: 12, y: 82, h: 19 })
  const merged = renderCPU(scene, { ...tile, x: 12, y: 69 })
  assert.deepEqual(merged, new Uint8Array([...a, ...b]))
  const actual = toRGBA(merged)
  const ref = renderReference(scene, { ...tile, x: 12, y: 69 })
  const diffs = [...ref]
    .map((v, i) => Math.abs(displayByte(v) - actual[i + Math.floor(i / 3)]))
    .sort((x, y) => x - y)
  assert.ok(diffs[Math.floor(0.99 * diffs.length)] <= 4)
})

test('the sculptural knot is a distinct surface with exposed crossings and an ivory background', () => {
  const knot: Scene = { ...scene, model: 'knot', color: 'violet' }
  const shape = renderCPU(knot, tile)
  assert.notDeepEqual(shape, renderCPU({ ...knot, model: 'teapot' }, tile))
  assert.deepEqual(shape, renderCPU(knot, tile))
  const corner = renderCPU(knot, { ...tile, x: 0, y: 0, w: 1, h: 1 })
  assert.deepEqual([...toRGBA(corner)], [247, 246, 241, 255])
})

test('mesh metadata counts actual triangles, with finite normals and consistent coverage in wire view', () => {
  for (const model of ['teapot', 'knot'] as const) {
    const mesh = getMesh(model)
    assert.equal(meshInfo(model).triangles, mesh.triangles)
    assert.ok(mesh.triangles > 30_000)
    assert.ok(mesh.data.every(Number.isFinite))
    assert.ok(mesh.ids.every((i) => i % 12 === 0 && i + 11 < mesh.data.length))
    const sample = { ...scene, model }
    const through = { ...tile, x: model === 'teapot' ? 45 : 125, y: model === 'teapot' ? 54 : 78, w: 3, h: 3 }
    assert.deepEqual(renderSurface(sample, through, true), renderReference(sample, through))
    assert.notDeepEqual(renderSurface(sample, tile, true), renderReference(sample, tile))
  }
})
