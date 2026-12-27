import { toRGBA } from './render/pixels.ts'

// Compare displayed RGB channels, excluding the constant display alpha.
export function compare(a: Uint8Array, b: Uint8Array) {
  if (!a.length || a.length !== b.length || a.length % 4 !== 0) {
    return { mae: 255, p99: 255, pass: false }
  }

  return compareRGBA(toRGBA(a), toRGBA(b))
}

type Display = Uint8ClampedArray | Uint8Array

export function compareRGBA(left: Display, right: Display) {
  if (!left.length || left.length !== right.length || left.length % 4 !== 0) {
    return { mae: 255, p99: 255, pass: false }
  }
  const histogram = new Uint32Array(256)
  let sum = 0
  for (let i = 0; i < left.length; i++) {
    if (i % 4 === 3) continue
    const error = Math.abs(left[i] - right[i])
    histogram[error]++
    sum += error
  }

  const channels = (left.length / 4) * 3
  const mae = sum / channels
  let rank = Math.ceil(channels * 0.99)
  let p99 = 0
  while (rank > histogram[p99]) rank -= histogram[p99++]
  return { mae, p99, pass: mae <= 1 && p99 <= 4 }
}
