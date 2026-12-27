import { SPP } from './shared.ts'
import type { Film } from './film.ts'

// A reflection with fine edges reads better than empty background. Use only the frozen film.
export function bestDetail({ width, height, rgba }: Film) {
  let best = { x: width / 2 - 8, y: height / 2 - 8 }
  let score = 0
  for (let y = 0; y <= height - 16; y += 8) {
    for (let x = 0; x <= width - 16; x += 8) {
      let edges = 0
      for (let i = y + 1; i < y + 16; i++) {
        for (let j = x + 1; j < x + 16; j++) {
          const p = (i * width + j) * 4 + 1
          edges += Math.abs(rgba[p] - rgba[p - 4]) + Math.abs(rgba[p] - rgba[p - width * 4])
        }
      }
      if (edges > score) {
        score = edges
        best = { x, y }
      }
    }
  }
  return best
}

type Sample = { ms: number; badge: string; tile: { w: number; h: number } }
export function windows(events: Sample[], elapsed: number) {
  const end = Math.min(elapsed, 60_000)
  if (end < 10_000) return null
  function rate(at: number) {
    let samples = 0
    const workers = new Set<string>()
    for (const e of events) {
      if (e.ms >= at && e.ms < at + 5000) {
        samples += e.tile.w * e.tile.h * SPP
        workers.add(e.badge)
      }
    }
    return { rate: samples / 5, workers: workers.size }
  }
  return { first: rate(0), last: rate(end - 5000) }
}
