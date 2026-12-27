export const TILE = 32
export const SPP = 8
export const VERSION = 'studio-2'
export const models = ['teapot', 'knot', 'orbit'] as const
export type Model = (typeof models)[number]
export interface Scene {
  model?: Model
  width: number
  height: number
  digits: string
  color: 'amber' | 'cyan' | 'violet'
  seed: number
}
export interface Tile {
  x: number
  y: number
  w: number
  h: number
  pass: number
}

export type Mode = 'live' | 'trial' | 'finite'
export type Backend = 'CPU' | 'GPU'
export type Phase = 'lobby' | 'render' | 'drain' | 'frozen' | 'ended'
export type Verdict = 'provisional' | 'passed' | 'withdrawn'
export type Config = { scene: Scene; mode: Mode; fixed: boolean }
export type Assignment = { id: number; tile: Tile }
export type Stats = { active: number; total: number; rate: number; coverage: number; spp: number }
export type Summary = Stats & { samples: number; count: number; ms: number; interrupted: boolean }
export type Member = { badge: string; backend: Backend; requested: boolean; available: boolean; light: boolean }
export type RoomState = {
  phase: Phase
  config: Config
  ready: number
  watching: number
  members?: Member[]
  stats: Summary
  verdict: Verdict
  result: string
  reserved?: string
  spotlight: string
}
export const CONSENT = 90_000
export const MAX_QUEUE = 256 * 1024
export const initialStats = (): Summary => ({
  active: 0,
  total: 0,
  rate: 0,
  coverage: 0,
  spp: 0,
  samples: 0,
  count: 0,
  ms: 0,
  interrupted: false,
})
export const durations = { live: 60_000, trial: 15_000, finite: 90_000 }
export const colors = ['amber', 'cyan', 'violet'] as const
export const widths = [256, 512, 1024, 1920] as const
// Maximum display PNG includes deflate/container overhead for an opaque 1080p canvas.
export const MAX_PNG = 9 * 1024 * 1024

export function configFor(
  digits: string,
  color: Scene['color'],
  width: number,
  mode: Mode,
  fixed: boolean,
  model?: Model,
): Config {
  return {
    scene: {
      ...(model ? { model } : {}),
      digits,
      color,
      width,
      height: (width * 9) / 16,
      seed: Number(digits),
    },
    mode,
    fixed,
  }
}
export function parseConfig(value: unknown): Config | null {
  const cfg = value as Config
  if (!cfg?.scene || !['live', 'trial', 'finite'].includes(cfg.mode) || typeof cfg.fixed !== 'boolean')
    return null
  const { digits, color, width, height, seed, model } = cfg.scene
  if (model !== undefined && !models.includes(model)) return null
  if (
    typeof digits !== 'string' ||
    !/^[0-9]{2}$/.test(digits) ||
    !colors.includes(color) ||
    !widths.some((w) => w === width) ||
    height !== (width * 9) / 16 ||
    seed !== Number(digits)
  )
    return null
  return configFor(digits, color, width, cfg.mode, cfg.fixed, model)
}

// The close-up is an independent sample grid with four times the linear resolution.
export function detail(scene: Scene, x: number, y: number) {
  return {
    scene: { ...scene, width: scene.width * 4, height: scene.height * 4 },
    tile: { x: x * 4, y: y * 4, w: 64, h: 64, pass: 0 },
  }
}

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })
export function frame(header: object, data: Uint8Array): Uint8Array<ArrayBuffer> {
  const meta = encoder.encode(JSON.stringify(header))
  if (meta.length > 1024) throw new RangeError('Oversized header')
  const packet = new Uint8Array(2 + meta.length + data.length)
  packet[0] = meta.length >> 8
  packet[1] = meta.length
  packet.set(meta, 2)
  packet.set(data, 2 + meta.length)
  return packet
}
export function decode(bytes: Uint8Array) {
  const size = bytes[0] * 256 + bytes[1]
  if (!size || size > 1024 || bytes.length < 2 + size) return null
  try {
    const header = JSON.parse(decoder.decode(bytes.subarray(2, 2 + size)))
    if (!header || typeof header !== 'object' || Array.isArray(header)) return null
    return { header, data: bytes.subarray(2 + size) }
  } catch {
    return null
  }
}
