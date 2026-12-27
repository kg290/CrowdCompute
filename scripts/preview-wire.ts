import { SPP, type Scene, type Tile } from '../src/shared.ts'
import { CAMERA, SPHERES, studio } from '../src/render/scene.ts'
import { IVORY } from '../src/render/mesh.ts'

// Offline construction view of the studio. Use the same eye, sphere centres and
// bevelled strips, with a pinhole aperture to leave the drafting lines crisp.
export function orbitWire(scene: Scene, tile: Tile) {
  const data = studio(scene)
  const linear = new Float64Array(tile.w * tile.h * 3)
  const [, eyeY, eyeZ, height, centre] = CAMERA
  const end = (1 + SPHERES) * 4
  const { sqrt, abs, min, max, round, acos, atan2, PI } = Math
  const distance = (x: number) => abs(x - round(x))
  const half = 0.0061
  let at = 0
  for (let y = 0; y < tile.h; y++) {
    for (let x = 0; x < tile.w; x++) {
      for (let j = 0; j < SPP; j++) {
        const sx = (j + ((tile.pass * 0.618 + 0.5) % 1)) / SPP
        const sy = (((j * 3 + tile.pass) % SPP) + ((tile.pass * 0.461 + 0.5) % 1)) / SPP
        const px = ((x + tile.x + sx - scene.width / 2) * height) / scene.height
        const py = ((scene.height / 2 - y - tile.y - sy) * height) / scene.height + centre
        const inv = 1 / sqrt(px * px + (py - eyeY) ** 2 + eyeZ ** 2)
        const dx = px * inv,
          dy = (py - eyeY) * inv,
          dz = -eyeZ * inv
        let shade = 1,
          ink = false,
          hit = 0
        let t = dy < 0 ? -eyeY / dy : 1000
        for (let i = 4; i < end; i += 4) {
          const a = data[i],
            b = data[i + 1] - eyeY,
            c = data[i + 2] - eyeZ
          const d = dx * a + dy * b + dz * c
          const det = data[i + 3] ** 2 - ((a - d * dx) ** 2 + (b - d * dy) ** 2 + (c - d * dz) ** 2)
          if (det < 0) continue
          const near = d - sqrt(det)
          if (near > 0.001 && near < t) {
            hit = i
            t = near
          }
        }
        if (t > 1 / inv) {
          for (let i = end; i < data.length; i += 4) {
            const a = abs(px - data[i]),
              b = abs(py - data[i + 1])
            const vertical = data[i + 2] > 0
            const d = max((vertical ? a : b) - 0.14, (a + b - 0.58) * 0.7071)
            if (d >= 0) continue
            hit = -1
            shade = 0.29
            ink = d > -half * 2 || abs(d + 0.086) < half || distance((vertical ? b : a) / 0.14) * 0.14 < half
            break
          }
        }
        if (hit > 0) {
          const radius = data[hit + 3]
          const nx = (dx * t - data[hit]) / radius
          const ny = (eyeY + dy * t - data[hit + 1]) / radius
          const nz = (eyeZ + dz * t - data[hit + 2]) / radius
          const facing = max(0.001, -nx * dx - ny * dy - nz * dz)
          const count = radius > 0.7 ? 14 : radius > 0.32 ? 10 : 6
          const phi = (acos(max(-1, min(1, ny))) * count) / PI
          const theta = (atan2(nx, nz) * count) / PI
          const pitch = (radius * PI) / count
          const grid = pitch * min(distance(phi), distance(theta) * sqrt(max(0, 1 - ny * ny)))
          const line = half * t * inv
          ink = grid < line || facing * facing < (2.3 * line) / radius
          shade = 0.44 + 0.14 * ny - 0.09 * nx
        } else if (!hit && t < 28) {
          const a = dx * t,
            b = eyeZ + dz * t
          for (let i = 4; i < end; i += 4) {
            const d = (a - data[i]) ** 2 + (b - data[i + 2]) ** 2 + (data[i + 1] - data[i + 3]) ** 2
            shade *= 1 - 0.92 / (1 + ((d * 1.9) / data[i + 3] ** 2) ** 2)
          }
        }
        linear[at] += (ink ? 0.103 : shade * IVORY[0]) / SPP
        linear[at + 1] += (ink ? 0.083 : shade * IVORY[1]) / SPP
        linear[at + 2] += (ink ? 0.067 : shade * IVORY[2]) / SPP
      }
      at += 3
    }
  }
  return linear
}
