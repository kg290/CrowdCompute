import { SPP, type Scene, type Tile } from '../shared.ts'
import { camera, getMesh, GLAZES, GRID, IVORY } from './mesh.ts'
import { encodeRGBE } from './pixels.ts'

const { abs, min, max, floor, sqrt, imul } = Math
const square = (n: number) => n * n
const fourth = (n: number) => square(n * n)

function hash(n: number) {
  n = imul(n ^ (n >>> 16), 0x7feb352d)
  n = imul(n ^ (n >>> 15), 0x846ca68b)
  return n ^ (n >>> 16)
}

// Distance in screen pixels to the next surface isoline. The depth test is
// identical to the shaded pass, so back-facing quads never show through.
function lineDistance(
  scene: Scene,
  v: Float32Array,
  i: number,
  j: number,
  k: number,
  u: number,
  w: number,
  axis: number,
) {
  const a = v[i + axis],
    b = v[j + axis] - a,
    c = v[k + axis] - a
  const value = a + u * b + w * c
  const bx = v[j] - v[i],
    by = v[j + 1] - v[i + 1]
  const cx = v[k] - v[i],
    cy = v[k + 1] - v[i + 1]
  const det = bx * cy - by * cx
  const gx = (b * cy - c * by) / (det * scene.width)
  const gy = (c * bx - b * cx) / (det * scene.height)
  return abs(value - Math.round(value)) / max(1e-10, sqrt(gx * gx + gy * gy))
}

export function renderSurface(scene: Scene, tile: Tile, wire = false): Float64Array {
  const model = scene.model === 'knot' ? 'knot' : 'teapot'
  const { data: v, ids, bins } = getMesh(model)
  const { c, s, height, centre } = camera(model)
  const [cols, rows] = GRID
  const glaze = GLAZES[scene.color]
  const result = new Float64Array(3 * tile.w * tile.h)
  let at = 0
  for (let y = tile.y; y < tile.y + tile.h; y++) {
    for (let x = tile.x; x < tile.x + tile.w; x++) {
      const key = scene.seed ^ imul(x, 0x632be5ab) ^ imul(y, 0x85157af5)
      const shift = hash(key ^ tile.pass) & 7
      let red = 0,
        green = 0,
        blue = 0
      for (let sample = 0; sample < SPP; sample++) {
        const rng = hash(key ^ imul(tile.pass * SPP + sample + 1, 0x9e3779b9))
        const px = (x + (sample + (rng & 65535) / 65536) / SPP) / scene.width
        const py = (y + (((sample * 3 + shift) & 7) + (rng >>> 16) / 65536) / SPP) / scene.height
        const cell = min(rows - 1, floor(py * rows)) * cols + min(cols - 1, floor(px * cols))
        let depth = -100,
          face = -1,
          u = 0,
          w = 0
        for (let n = bins[cell]; n < bins[cell + 1]; n++) {
          const id = bins[n]
          const i = ids[id],
            j = ids[id + 1],
            k = ids[id + 2]
          const ax = v[i],
            ay = v[i + 1]
          const dx = px - ax,
            dy = py - ay
          const bx = v[j] - ax,
            by = v[j + 1] - ay
          const cx = v[k] - ax,
            cy = v[k + 1] - ay
          const b = dx * cy - dy * cx
          if (b < 0) continue
          const d = bx * dy - by * dx
          if (d < 0) continue
          const det = bx * cy - by * cx
          if (b + d > det) continue
          const z = v[i + 2] + (b * (v[j + 2] - v[i + 2]) + d * (v[k + 2] - v[i + 2])) / det
          if (z <= depth) continue
          depth = z
          face = id
          u = b / det
          w = d / det
        }

        if (face < 0) {
          const fx = ((px - 0.5) * height * 16) / 9
          const fz = ((py - 0.5) * height - centre * c) / s
          const r2 = fx * fx + fz * fz
          let contact = 4.7 / (1 + fourth(r2 / 0.535))
          let shadow = 1.57 / (1 + square(square((fx - 0.55) * 0.85) + square((fz + 0.1) * 1.12)))
          if (model === 'knot') {
            const foot = square((abs(fx) - 0.665) * 2.7) + square((fz + (fx > 0 ? 0.52 : -0.52)) * 3.8)
            contact = 4.77 / (1 + foot)
            shadow *= 0.57
          }
          const attenuation = 2 ** (-contact - shadow - 0.82 / (1 + r2 * r2 * 0.87))
          red += IVORY[0] * attenuation
          green += IVORY[1] * attenuation
          blue += IVORY[2] * attenuation
          continue
        }

        const i = ids[face],
          j = ids[face + 1],
          k = ids[face + 2],
          t = 1 - u - w
        const h = v[i + 3] * t + v[j + 3] * u + v[k + 3] * w
        let nx = v[i + 4] * t + v[j + 4] * u + v[k + 4] * w
        let ny = v[i + 5] * t + v[j + 5] * u + v[k + 5] * w
        let nz = v[i + 6] * t + v[j + 6] * u + v[k + 6] * w
        const ao = v[i + 7] * t + v[j + 7] * u + v[k + 7] * w
        const normal = 1 / max(1e-8, sqrt(nx * nx + ny * ny + nz * nz))
        nx *= normal
        ny *= normal
        nz *= normal

        if (wire) {
          const d = min(lineDistance(scene, v, i, j, k, u, w, 8), lineDistance(scene, v, i, j, k, u, w, 9))
          const ink = d < scene.width * 0.00071 || nz < 0.1
          const light = (0.97 + 0.34 * ny - 0.15 * nx) * (0.38 + 0.62 * ao)
          red += ink ? 0.103 : light * 1.12
          green += ink ? 0.083 : light * 1.04
          blue += ink ? 0.067 : light * 0.89
          continue
        }

        // A pair of incised bands on the shoulder. The audience input sets the
        // separation and height of the two grooves on the greenware.
        let groove = 0
        if (v[i + 10] === 0) {
          const d = h - 1.32 - (scene.seed % 10) * 0.012
          const path = abs(d) - 0.012 - floor(scene.seed / 10) * 0.0011
          groove = 1 / (1 + square(path * 275))
          ny += groove * min(1, max(-1, path * 400)) * (d > 0 ? 0.13 : -0.13)
        }
        if (model === 'knot') {
          const along = v[i + 11] * t + v[j + 11] * u + v[k + 11] * w
          groove = 0.25 * Math.sin(6.2831853 * (along * (18 + (scene.seed % 9)) + scene.seed * 0.039))
        }
        const grain = (hash(rng + 47) & 65535) / 65536 - 0.5
        // Soft light falloff and the reflected studio windows in the ceramic glaze.
        const keyDot = -0.61 * nx + 0.63 * ny + 0.45 * nz
        const fillDot = 0.84 * nx + 0.24 * ny + 0.18 * nz
        const keyLight = 0.5 * (keyDot + sqrt(keyDot * keyDot + 0.07))
        const fill = 0.5 * (fillDot + sqrt(fillDot * fillDot + 0.06))
        const bounce = square(max(0, -ny))
        const texture = Math.sin(291 * h + 2 * nx)
        const diffuse =
          (0.121 + 0.89 * keyLight + 0.29 * fill + 0.163 * bounce) *
          ao *
          (1 - 0.18 * groove + grain * 0.046 + texture * 0.009)
        const rx = 2 * nx * nz + grain * 0.036
        const ry = 2 * ny * nz + grain * 0.034 + texture * 0.003
        const rz = 2 * nz * nz - 1
        const softbox = 1 / (1 + fourth((rx + 0.525 + ry * 0.17) * 3.95) + fourth((ry - 0.592) * 10))
        const strip = 1 / (1 + fourth((rx - 0.741) * 21) + fourth((ry - 0.29) * 2.79))
        const hot = 0.27 / (1 + square((rx + 0.66) * 3.67) + square((ry - 0.64) * 6))
        const reflection = (softbox * 0.92 + strip * 0.3 + hot) * max(0, min(1, rz * 5))
        const rim = fourth(1 - max(0, nz))
        const gloss = ao * (reflection + (0.14 + 0.4 * max(0, ny)) * rim + 0.008 * (ny + 1) + 0.019 * bounce)
        red += glaze[0] * diffuse + gloss
        green += glaze[1] * diffuse + gloss * 0.95
        blue += glaze[2] * diffuse + gloss * 0.86
      }
      result[at++] = red / SPP
      result[at++] = green / SPP
      result[at++] = blue / SPP
    }
  }
  return result
}

export function renderMesh(scene: Scene, tile: Tile) {
  const hdr = renderSurface(scene, tile)
  const result = new Uint8Array(tile.w * tile.h * 4)
  for (let i = 0, j = 0; i < hdr.length; i += 3, j += 4) encodeRGBE(result, j, hdr[i], hdr[i + 1], hdr[i + 2])
  return result
}
