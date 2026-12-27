type Point = [number, number, number]
type Surface = (u: number, v: number) => Point
type Model = 'teapot' | 'knot'
export const GRID = [128, 72] as const
export const CAMERAS = {
  teapot: { yaw: 14, elevation: 15, centre: 0.995, height: 2.61 },
  knot: { yaw: -4, elevation: 8, centre: 0.986, height: 2.42 },
} as const
export const IVORY = [2.5, 2.3125, 1.6875] as const // #f7f6f1 after the common display transform
export const GLAZES = {
  amber: [0.715, 0.119, 0.039],
  cyan: [0.038, 0.34, 0.34],
  violet: [0.29, 0.142, 0.51],
} as const

const { PI, sin, cos, min, max, floor, sqrt, exp } = Math
const TAU = 2 * PI
const square = (n: number) => n * n

// Original ceramic profile and swept tubes. Each control point is in model space.
const body = [
  [0.001, 0.042],
  [0.57, 0.042],
  [0.625, 0.011],
  [0.695, 0.012],
  [0.709, 0.068],
  [0.737, 0.105],
  [0.885, 0.182],
  [1.036, 0.315],
  [1.137, 0.52],
  [1.185, 0.74],
  [1.181, 0.948],
  [1.13, 1.13],
  [1.014, 1.318],
  [0.86, 1.449],
  [0.706, 1.531],
  [0.65, 1.566],
  [0.637, 1.603],
  [0.651, 1.624],
  [0.67, 1.647],
  [0.661, 1.675],
  [0.634, 1.689],
  [0.587, 1.687],
  [0.57, 1.65],
  [0.56, 1.61],
  [0.001, 1.58],
]
const lid = [
  [0.528, 1.632],
  [0.575, 1.684],
  [0.591, 1.705],
  [0.584, 1.727],
  [0.552, 1.746],
  [0.497, 1.757],
  [0.43, 1.786],
  [0.33, 1.817],
  [0.173, 1.853],
  [0.116, 1.87],
  [0.094, 1.891],
  [0.092, 1.939],
  [0.146, 1.987],
  [0.177, 2.035],
  [0.168, 2.087],
  [0.127, 2.121],
  [0.071, 2.137],
  [0.001, 2.14],
]
const handle = [
  [-0.724, 1.364, 0.158],
  [-0.985, 1.438, 0.139],
  [-1.28, 1.54, 0.117],
  [-1.565, 1.567, 0.111],
  [-1.79, 1.48, 0.109],
  [-1.916, 1.289, 0.103],
  [-1.915, 1.067, 0.095],
  [-1.821, 0.839, 0.091],
  [-1.633, 0.631, 0.088],
  [-1.393, 0.469, 0.091],
  [-1.168, 0.372, 0.101],
  [-0.94, 0.363, 0.147],
]
const spout = [
  [0.802, 0.704, 0.349],
  [1.081, 0.767, 0.326],
  [1.284, 0.887, 0.248],
  [1.448, 1.081, 0.172],
  [1.565, 1.301, 0.13],
  [1.685, 1.47, 0.115],
  [1.819, 1.568, 0.125],
  [1.923, 1.62, 0.163],
  [1.955, 1.638, 0.184],
]

function spline(points: number[][], t: number, axis: number) {
  const p = max(0, min(1, t)) * (points.length - 1)
  const i = min(points.length - 2, floor(p))
  const a = points[max(0, i - 1)][axis],
    b = points[i][axis]
  const c = points[i + 1][axis],
    d = points[min(points.length - 1, i + 2)][axis]
  const u = p - i
  return b + 0.5 * u * (c - a + u * (2 * a - 5 * b + 4 * c - d + u * (3 * (b - c) + d - a)))
}

function lathe(points: number[][]): Surface {
  return (u, v) => {
    const radius = spline(points, v, 0)
    return [radius * cos(TAU * u), spline(points, v, 1), radius * sin(TAU * u)]
  }
}

function tube(points: number[][], open = false): Surface {
  return (u, v) => {
    // Continue around a rolled lip and down the inside of the pouring channel.
    const along = v * (open ? 2.1 : 1)
    const t = min(1, along, 2.1 - along)
    const lip = open ? PI * min(1, max(0, (along - 1) * 10)) : 0
    const dx = spline(points, t + 0.0001, 0) - spline(points, t - 0.0001, 0)
    const dy = spline(points, t + 0.0001, 1) - spline(points, t - 0.0001, 1)
    const length = sqrt(dx * dx + dy * dy)
    const radius = spline(points, t, 2) - 0.021 * (1 - cos(lip))
    const side = radius * cos(TAU * u)
    const tip = 0.021 * sin(lip)
    return [
      spline(points, t, 0) + (dy * side + dx * tip) / length,
      spline(points, t, 1) + (dy * tip - dx * side) / length,
      radius * sin(TAU * u),
    ]
  }
}

function ceramicAO(piece: number, x: number, y: number, z: number, v: number) {
  const radius = sqrt(x * x + z * z)
  let value = 0.54 + 0.46 * min(1, y * 3.6)
  if (piece === 0) {
    value *= 1 - 0.83 * exp(-square((y - 1.683) * 49) - square((radius - 0.58) * 30))
    value *= 1 - 0.37 * exp(-square((y - 1.606) * 42))
    if (x > 0) value *= 1 - 0.74 * exp(-square((y - 0.82) * 2.62) - square(z * 2.9))
    else value *= 1 - 0.7 * exp(-square(z * 5)) * (exp(-square((y - 1.4) * 5)) + exp(-square((y - 0.36) * 6)))
  } else if (piece === 1) {
    value *= 1 - 0.72 * exp(-square((y - 1.683) * 64))
    value *= 1 - 0.46 * exp(-square((y - 1.895) * 16) - square(radius * 4))
  } else {
    value *= 0.39 + 0.61 * min(1, max(0, (radius - 0.98) * 3))
    if (piece === 3 && v > 0.49) value *= 0.024 + 0.976 * exp(-square((v - 0.49) * 19))
  }
  return value
}

function spine(v: number): Point {
  const t = TAU * v
  return [0.47 * (sin(t) + 2 * sin(2 * t)), 1.01 + 0.31 * (2 * cos(2 * t) - cos(t) - 0.47), 0.512 * sin(3 * t)]
}

// Sweep a twisted oval cross-section around a closed trefoil. The frame is
// periodic so the last section joins the first without a crease.
const knot: Surface = (u, v) => {
  const [x, y, z] = spine(v)
  const t = TAU * v
  const dx = 0.47 * (cos(t) + 4 * cos(2 * t))
  const dy = 0.31 * (sin(t) - 4 * sin(2 * t))
  const dz = 1.536 * cos(3 * t)
  const flat = sqrt(dx * dx + dy * dy)
  const length = sqrt(dx * dx + dy * dy + dz * dz)
  const twist = t * 2 + 0.3 * sin(3 * t)
  const flute = 1 + 0.00134 * cos(12 * TAU * u)
  const a = 0.232 * flute * cos(TAU * u),
    b = 0.184 * flute * sin(TAU * u)
  const side = (a * cos(twist) - b * sin(twist)) / flat
  const forward = (a * sin(twist) + b * cos(twist)) / length
  return [
    x + dy * side - (dx * dz * forward) / flat,
    y - dx * side - (dy * dz * forward) / flat,
    z + flat * forward,
  ]
}

const samples = Array.from({ length: 80 }, (_, i) => spine(i / 80))
function knotAO(x: number, y: number, z: number, nx: number, ny: number, nz: number, v: number) {
  // Occlusion from neighbouring turns, integrated once per vertex.
  let obscured = 0
  for (let i = 0; i < samples.length; i++) {
    const delta = Math.abs(i - v * samples.length)
    if (delta < 4 || delta > samples.length - 4) continue
    const p = samples[i]
    const dx = p[0] - x,
      dy = p[1] - y,
      dz = p[2] - z
    const cosine = nx * dx + ny * dy + nz * dz
    if (cosine <= 0) continue
    const r2 = dx * dx + dy * dy + dz * dz
    obscured += (0.013 * cosine) / (r2 * sqrt(r2))
  }
  return (0.41 + 0.59 * min(1, max(0, y * 4))) / (1 + 3.1 * obscured)
}

const parts: Record<Model, [Surface, number, number, number, number][]> = {
  teapot: [
    [lathe(body), 96, 96, 7, 0],
    [lathe(lid), 96, 68, 10, 1],
    [tube(handle), 32, 66, 8.5, 2],
    [tube(spout, true), 40, 105, 10, 3],
  ],
  knot: [[knot, 80, 240, 96, 4]],
}

export function camera(model: Model) {
  const { yaw, elevation, centre, height } = CAMERAS[model]
  const azimuth = (yaw * PI) / 180,
    pitch = (elevation * PI) / 180
  return { a: cos(azimuth), b: sin(azimuth), c: cos(pitch), s: sin(pitch), centre, height }
}

function buildMesh(model: Model) {
  const { a, b, c, s, centre, height } = camera(model)
  const vertices: number[] = []
  const faces: number[] = []

  // Each vertex holds three vec4s: orthographic XY/depth and world Y,
  // camera normal and ambient visibility, then grid UV, part ID and curve parameter.
  function grid(point: Surface, slices: number, rows: number, rings: number, piece: number) {
    const first = vertices.length / 12
    const stride = slices + 1
    let arc = 0
    let last = point(0, 0)
    for (let row = 0; row <= rows; row++) {
      const v = row / rows
      const centreline = point(0, v)
      arc += Math.hypot(centreline[0] - last[0], centreline[1] - last[1], centreline[2] - last[2])
      last = centreline
      for (let col = 0; col <= slices; col++) {
        const u = col / slices
        const [x, y, z] = point(u, v)
        const eyeZ = x * b + z * a
        const px = 0.5 + ((x * a - z * b) * 9) / (height * 16)
        const py = 0.5 - ((y - centre) * c - eyeZ * s) / height
        const pz = (y - centre) * s + eyeZ * c
        const p = point(u + 0.0001, v),
          q = point(u - 0.0001, v)
        const h = point(u, min(1, v + 0.0001)),
          k = point(u, max(0, v - 0.0001))
        const ux = p[0] - q[0],
          uy = p[1] - q[1],
          uz = p[2] - q[2]
        const vx = h[0] - k[0],
          vy = h[1] - k[1],
          vz = h[2] - k[2]
        const nx = vy * uz - vz * uy,
          ny = vz * ux - vx * uz,
          nz = vx * uy - vy * ux
        const inv = 1 / max(1e-16, sqrt(nx * nx + ny * ny + nz * nz))
        const nzEye = nx * b + nz * a
        const ao = piece === 4 ? knotAO(x, y, z, nx * inv, ny * inv, nz * inv, v) : ceramicAO(piece, x, y, z, v)
        const across = piece === 4 ? 16 : piece < 2 ? 32 : 12
        vertices.push(
          px,
          py,
          pz,
          y,
          (nx * a - nz * b) * inv,
          (ny * c - nzEye * s) * inv,
          (ny * s + nzEye * c) * inv,
          ao,
          across * u,
          (piece === 4 ? v : arc) * rings,
          piece,
          v,
        )
        if (!row || !col) continue
        const i = first + (row - 1) * stride + col - 1
        faces.push(i, i + 1, i + stride, i + 1, i + stride + 1, i + stride)
      }
    }
  }

  for (const part of parts[model]) grid(...part)

  // Orthographic buckets keep each sample local. Depth picks the frontmost
  // triangle, including in the mouth, the handle opening and the lid seam.
  const [cols, rows] = GRID
  const buckets = Array.from({ length: cols * rows }, (): number[] => [])
  const data = new Float32Array(vertices)
  const ids: number[] = []
  for (let i = 0; i < faces.length; i += 3) {
    const p = faces[i] * 12,
      q = faces[i + 1] * 12,
      r = faces[i + 2] * 12
    const x = data[p],
      y = data[p + 1]
    const det = (data[q] - x) * (data[r + 1] - y) - (data[r] - x) * (data[q + 1] - y)
    if (det <= 1e-12) continue
    const left = max(0, floor(min(x, data[q], data[r]) * cols))
    const right = min(cols - 1, floor(max(x, data[q], data[r]) * cols))
    const top = max(0, floor(min(y, data[q + 1], data[r + 1]) * rows))
    const bottom = min(rows - 1, floor(max(y, data[q + 1], data[r + 1]) * rows))
    const face = ids.length
    ids.push(p, q, r)
    for (let v = top; v <= bottom; v++) {
      for (let u = left; u <= right; u++) buckets[v * cols + u].push(face)
    }
  }
  const bins = new Uint32Array(buckets.reduce((sum, list) => sum + list.length, buckets.length + 1))
  let offset = buckets.length + 1
  for (let i = 0; i < buckets.length; i++) {
    bins[i] = offset
    bins.set(buckets[i], offset)
    offset += buckets[i].length
  }
  bins[buckets.length] = offset
  return { data, ids: new Uint32Array(ids), bins, triangles: faces.length / 3 }
}

const cache: Partial<Record<Model, ReturnType<typeof buildMesh>>> = {}
export function getMesh(model: Model) {
  return (cache[model] ??= buildMesh(model))
}
export function meshInfo(model: Model) {
  return {
    projection: 'orthographic',
    ...CAMERAS[model],
    triangles: parts[model].reduce((count, [, u, v]) => count + 2 * u * v, 0),
    bounces: 0,
  }
}
