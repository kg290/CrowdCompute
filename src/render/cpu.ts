import { SPP, type Scene, type Tile } from '../shared.ts'
import { BOUNCES, CAMERA, SPHERES, studio } from './scene.ts'
import { renderMesh, renderSurface } from './ceramic.ts'
import { encodeRGBE } from './pixels.ts'

const { abs, min, max, sqrt, imul } = Math
const FIRST_LIGHT = (1 + SPHERES) * 4

function hash(n: number) {
  n = imul(n ^ (n >>> 16), 0x7feb352d)
  n = imul(n ^ (n >>> 15), 0x846ca68b)
  return n ^ (n >>> 16)
}

function square(n: number) {
  return n * n
}

// Distance to the closest mitred panel in the plane of the sign.
function sign(shapes: Float32Array, x: number, y: number) {
  let nearest = 10
  for (let i = FIRST_LIGHT; i < shapes.length; i += 4) {
    const u = abs(x - shapes[i])
    const v = abs(y - shapes[i + 1])
    const vertical = shapes[i + 2]
    const normal = vertical ? u : v,
      along = vertical ? v : u
    const corner = along + normal - 0.58
    const d = normal - 0.14
    let edge = max(d, corner * 0.7071)
    if (along > 0.58 + normal) edge = sqrt(square(along - 0.58) + normal * normal)
    else if (d > 0 && along > 0.44 && along < 0.44 + d) edge = sqrt(square(along - 0.44) + d * d)
    nearest = min(nearest, edge)
  }
  return nearest
}

// Scalar ray state and a shared output avoid allocating vectors in the inner loop.
// The WGSL kernel mirrors the order, sample stream and material constants here.
function trace(scene: Scene, shapes: Float32Array, x: number, y: number, pass: number, out: Float64Array) {
  const key = scene.seed ^ imul(x, 0x632be5ab) ^ imul(y, 0x85157af5)
  const rotation = hash(key ^ pass) & 7
  const tr = shapes[0],
    tg = shapes[1],
    tb = shapes[2]
  let r = 0,
    g = 0,
    b = 0

  for (let sample = 0; sample < SPP; sample++) {
    let rng = hash(key ^ imul(pass * SPP + sample + 1, 0x9e3779b9))
    const sx = (sample + (rng & 65535) / 65536) / SPP
    const sy = (((sample * 3 + rotation) & 7) + (rng >>> 16) / 65536) / SPP
    // Thin lens focused on the illuminated strips. Jitter the pupil independently.
    rng = hash(rng + 121)
    let ox = CAMERA[0] + ((rng & 65535) / 65536 - 0.5) * 0.085
    let oy = CAMERA[1] + ((rng >>> 16) / 65536 - 0.5) * 0.085
    let oz: number = CAMERA[2]
    let dx = ((x + sx - 0.5 * scene.width) * CAMERA[3]) / scene.height - ox
    let dy = ((0.5 * scene.height - y - sy) * CAMERA[3]) / scene.height + CAMERA[4] - oy
    let dz = -oz
    let energy = 1 / (1 + 0.016 * (dx * dx + square(dy + 0.73)))
    let previous = 0
    let mr = 1,
      mg = 1,
      mb = 1
    let mirror = false

    for (let bounce = 0; bounce <= BOUNCES; bounce++) {
      const inv = 1 / sqrt(dx * dx + dy * dy + dz * dz)
      dx *= inv
      dy *= inv
      dz *= inv
      let target = dy < -0.00001 ? 0 : -1
      let t = target === 0 ? -oy / dy : 1000
      for (let i = 4; i < FIRST_LIGHT; i += 4) {
        if (i === previous) continue
        const lx = shapes[i] - ox,
          ly = shapes[i + 1] - oy,
          lz = shapes[i + 2] - oz
        const s = lx * dx + ly * dy + lz * dz
        if (s <= 0) continue
        // Project before squaring. Subtracting two large squared distances loses
        // the small sphere silhouettes on f32 hardware, especially at grazing angles.
        const det = square(shapes[i + 3]) - (square(lx - s * dx) + square(ly - s * dy) + square(lz - s * dz))
        if (det <= 0) continue
        const hit = s - sqrt(det)
        if (hit > 0.0001 && hit < t) {
          target = i
          t = hit
        }
      }

      const plane = -oz / dz
      if (plane > 0 && plane < t) {
        const u = ox + plane * dx,
          v = oy + plane * dy
        if (abs(u) < 3.8 && v < 5) {
          const d = sign(shapes, u, v)
          const edge = max(0, d)
          const glow = energy * (0.75 / (1 + square(edge * 47)) + 0.12 / (1 + square(edge * 8)))
          r += mr * (glow * tr)
          g += mg * (glow * tg)
          b += mb * (glow * tb)
          if (d < 0) {
            const hot = min(1, -d * 11)
            const core = energy * (0.4 * hot + 0.09 + 0.92 / (1 + square((d + 0.022) * 550)))
            const tube = energy * (2.4 + hot * 2)
            r += mr * (core + tube * tr)
            g += mg * (core + tube * tg)
            b += mb * (core + tube * tb)
            break
          }
        }
      }

      // Blend the wet floor into the seamless cyclorama at the far end of the set.
      const fog = target < 0 ? 1 : target === 0 ? max(0, min(1, (-oz - dz * t - 1) * 0.25)) : 0
      if (fog > 0) {
        const back = 0.025 / (1 + square((dy + 0.143) * 4.5) + dx * dx * 6)
        const veil = dx + dy * 1.12 + 0.26
        const air =
          (0.042 + dy * 0.22) / (1 + square(veil * 4.4)) +
          0.019 / (1 + square((dx - 0.32 + dy * 0.11) * 7)) +
          0.024 / (1 + square((veil + 0.085) * 48))
        const haze = max(0, air)
        r += mr * (energy * fog * (0.0016 + back * tr + 0.17 * haze))
        g += mg * (energy * fog * (0.0023 + back * tg + 0.42 * haze))
        b += mb * (energy * fog * (0.0055 + back * tb + 0.92 * haze))
      }
      if (target < 0) {
        if (!mirror) break
        // Studio backdrop. Large high-contrast softboxes live outside the camera cone.
        const band = dy - 0.21 * dx
        const lin = dx + dz * 0.07
        const hdr = 0.025 + 0.96 * square(max(0, dy + 0.12)) + 0.14 * max(0, -dx)
        const stripe = 0.18 / (1 + square((band - 0.37) * 44)) + 0.42 / (1 + square((band - 0.23) * 4))
        let white =
          hdr * stripe +
          2.2 * max(0, 1 - abs(band - 0.68) * 5.1) * (dx < 0.62 ? 1 : 0) +
          (lin < -0.9 && dy < 0.27 ? 1.6 * abs(dy - 0.27) : 0)
        let warm = 1.7 / (1 + square((lin - 0.91) * 43))
        if (dz > 0.1) {
          const distance = (5.7 - oz) / dz
          const u = ox + dx * distance,
            v = oy + dy * distance
          const side = abs(u - 4)
          white +=
            (abs(u) < 3 && v > 3.75 && v < 4.28 ? 2.3 : 0) +
            (abs(u + 6.6) < 0.31 && v > 0.6 && v < 3.47 ? 3.5 : 0) +
            0.51 / (1 + square((u + 5) * 0.68) + square((v - 3) * 0.61))
          warm +=
            (side < 0.15 && v > 0 && v < 5 ? 2.7 : 0) +
            0.43 / (1 + square(side * 0.68) + square((v - 1) * 0.53))
        }
        r += mr * (energy * (warm * tr + white * 0.57))
        g += mg * (energy * (warm * tg + white * 0.8))
        b += mb * (energy * (warm * tb + white))
        break
      }

      ox += dx * t
      oy += dy * t
      oz += dz * t
      previous = target
      if (target === 0) {
        let visible = 1
        for (let i = 4; i < FIRST_LIGHT; i += 4) {
          const rr = square(shapes[i + 3])
          const distance =
            square(ox - shapes[i]) + square(oz - shapes[i + 2]) + 2 * square(shapes[i + 1] - shapes[i + 3])
          visible *= distance / (distance + 0.37 * rr)
        }
        const pool =
          0.23 / (1 + square(ox * 0.69) + square(oz * 2.0)) +
          0.017 / (1 + square((abs(ox) - 0.91) * 2.4) + square(oz * 0.38))
        const spill = 0.042 / (1 + square((ox + 2.8) * 0.98) + square(oz * 0.77))
        // A brushed finish varies by world position, independent of how the image is split.
        const brush = hash(imul(Math.floor(ox * 12), 419) ^ Math.floor(oz * 494))
        energy *= visible * (1 - fog) * (0.87 + (brush & 255) * 0.001)
        r += mr * (energy * (0.002 + tr * pool + 0.16 * spill))
        g += mg * (energy * (0.004 + tg * pool + 0.39 * spill))
        b += mb * (energy * (0.009 + tb * pool + 0.98 * spill))
        energy *= 0.72 / (1 - dy * 2)
        rng = hash(rng + bounce + 1)
        dx += ((rng & 65535) / 65536 - 0.5) * 0.014
        dy = max(0.001, -dy + ((rng >>> 16) / 65536 - 0.5) * 0.035 + ((brush >>> 16) / 65536 - 0.5) * 0.022)
        oy = 0.0001
      } else {
        const radius = shapes[target + 3]
        const nx = (ox - shapes[target]) / radius
        const ny = (oy - shapes[target + 1]) / radius
        const nz = (oz - shapes[target + 2]) / radius
        const dot = dx * nx + dy * ny + dz * nz
        dx -= 2 * dot * nx
        dy -= 2 * dot * ny
        dz -= 2 * dot * nz
        const rim = square(1 + dot)
        mirror = true
        const metal = (target / 4 - 1) % 4
        const steel = metal === 3
        const bronze = metal === 2
        const fill = 0.001 + 0.002 * (ny + 1) + 0.62 * rim * rim * max(0, ny - nx * 0.7)
        const tint = 0.0007 + 0.58 * rim * rim * max(0, nx + ny * 0.42)
        const fresnel = 0.18 + 0.62 * rim
        r += mr * (energy * (fill * 0.42 + tr * tint))
        g += mg * (energy * (fill * 0.75 + tg * tint))
        b += mb * (energy * (fill + tb * tint))
        if (bronze) {
          mr *= fresnel + (1 - fresnel) * tr
          mg *= fresnel + (1 - fresnel) * tg
          mb *= fresnel + (1 - fresnel) * tb
        }
        energy *= steel ? fresnel : 0.92
        rng = hash(rng + bounce + 2)
        const blur = steel ? 0.055 : 0.011
        dx += ((rng & 65535) / 65536 - 0.5) * blur
        dy += ((rng >>> 16) / 65536 - 0.5) * blur
      }
    }
  }
  out[0] = r / SPP
  out[1] = g / SPP
  out[2] = b / SPP
}

export function renderCPU(scene: Scene, tile: Tile): Uint8Array {
  if (scene.model === 'teapot' || scene.model === 'knot') return renderMesh(scene, tile)
  const shapes = studio(scene)
  const rgb = new Float64Array(3)
  const result = new Uint8Array(4 * tile.w * tile.h)
  for (let y = 0, i = 0; y < tile.h; y++) {
    for (let x = 0; x < tile.w; x++, i += 4) {
      trace(scene, shapes, x + tile.x, y + tile.y, tile.pass, rgb)
      encodeRGBE(result, i, rgb[0], rgb[1], rgb[2])
    }
  }
  return result
}

export function renderReference(scene: Scene, tile: Tile): Float64Array {
  if (scene.model === 'teapot' || scene.model === 'knot') return renderSurface(scene, tile)
  const shapes = studio(scene)
  const rgb = new Float64Array(3)
  const result = new Float64Array(3 * tile.w * tile.h)
  for (let y = 0, i = 0; y < tile.h; y++) {
    for (let x = 0; x < tile.w; x++, i += 3) {
      trace(scene, shapes, x + tile.x, y + tile.y, tile.pass, rgb)
      result.set(rgb, i)
    }
  }
  return result
}
