import test from 'node:test'
import assert from 'node:assert/strict'
import { bestDetail, windows } from '../src/presentation.ts'
import { Film } from '../src/film.ts'

test('a detailed patch is selected from the received pixels within bounds', () => {
  const film = new Film(256, 144)
  for (let y = 96; y < 112; y++)
    for (let x = 24; x < 40; x++)
      film.rgba.fill((x + y) % 2 ? 255 : 0, (y * 256 + x) * 4, (y * 256 + x) * 4 + 3)
  const { x, y } = bestDetail(film)
  assert.equal(x, 24)
  assert.equal(y, 96)
  assert.deepEqual(bestDetail(new Film(256, 144)), { x: 120, y: 64 })
})

test('two 5-second rates require disjoint windows with no drain or partial window', () => {
  const hit = (ms: number, badge: string, h = 32) => ({ ms, badge, tile: { w: 32, h } })
  const a = [hit(1, 'a'), hit(4999, 'a', 16), hit(5100, 'b'), hit(58900, 'b'), hit(59300, 'c'), hit(62500, 'd')]
  assert.equal(windows(a, 9999), null)
  assert.deepEqual(windows(a, 65_000), {
    first: { rate: (8192 + 4096) / 5, workers: 1 },
    last: { rate: 16384 / 5, workers: 2 },
  })
  assert.deepEqual(windows(a, 10_000), {
    first: { rate: (8192 + 4096) / 5, workers: 1 },
    last: { rate: 8192 / 5, workers: 1 },
  })
})
