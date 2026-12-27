import type { Scene } from '../shared.ts'

// XYZ and radius, proceeding around the suspended orbit, then floor positions.
// Both backends read these exact f32 coordinates, including the seed offsets.
const orbit = [
  [-3.55, 1.27, 0.47, 1.27],
  [-4.48, 3.36, -3.35, 0.23],
  [-3.23, 3.42, -1.53, 0.49],
  [-1.96, 3.92, -3.62, 0.29],
  [-0.6, 4.82, -0.94, 0.43],
  [0.36, 4.59, -1.4, 0.19],
  [1.65, 3.9, -1.77, 0.2],
  [3.66, 3.25, -1.79, 1.09],
  [2.15, 1.93, 0.22, 0.133],
  [5.68, 1.78, -2.95, 0.31],
  [2.8, 0.8, 0.87, 0.8],
  [1.67, 0.165, 1.44, 0.165],
  [0.55, 0.25, 2.51, 0.25],
  [-0.4, 0.085, 1.81, 0.085],
  [-1.4, 0.442, 2.48, 0.442],
  [-2.07, 0.125, 1.26, 0.125],
  [-3.42, 0.24, -3.01, 0.24],
  [-2.43, 2.48, 0.34, 0.155],
]
export const SPHERES = orbit.length
export const BOUNCES = 3
export const CAMERA = [0, 2.05, 7, 5.08, 1.32] as const // eye, frame height and centre at z=0

const colors = {
  amber: [1, 0.209, 0.021],
  cyan: [0.033, 0.72, 1],
  violet: [0.44, 0.113, 1],
}

const masks = [0x3f, 0x06, 0x5b, 0x4f, 0x66, 0x6d, 0x7d, 0x07, 0x7f, 0x6f]
// X, Y, vertical. Clockwise from the top plus the middle segment.
const strips = [
  [0, 1.22, 0],
  [0.61, 0.61, 1],
  [0.61, -0.61, 1],
  [0, -1.22, 0],
  [-0.61, -0.61, 1],
  [-0.61, 0.61, 1],
  [0, 0, 0],
]

export function studio(scene: Scene): Float32Array {
  const shapes = [...colors[scene.color], 0]
  let seed = scene.seed
  const jitter = () => {
    seed = Math.imul(seed, 1664525) + 1013904223
    return (seed >>> 0) / 4294967296 - 0.5
  }
  for (const [x, y, z, radius] of orbit) {
    const r = radius * (1 + jitter() * 0.17)
    shapes.push(x + jitter() * 0.23, y === radius ? r : y + jitter() * 0.29, z + jitter() * 0.29, r)
  }
  for (let i = 0; i < 2; i++) {
    const digit = Number(scene.digits[i])
    const mask = masks[digit]
    const centre = (i ? 1 : -1) * (scene.digits[1 - i] === '1' ? 0.53 : 0.927) - (digit === 1 ? 0.61 : 0)
    for (let j = 0; j < strips.length; j++) {
      if (!(mask & (1 << j))) continue
      const [x, y, vertical] = strips[j]
      shapes.push(x + centre, y + 1.72, vertical, 0)
    }
  }
  return new Float32Array(shapes)
}
