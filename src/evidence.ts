import {
  SPP,
  TILE,
  type Backend,
  type Config,
  type Scene,
  type Summary,
  type Tile,
  type Verdict,
} from './shared.ts'
import { meshInfo } from './render/mesh.ts'
import { BOUNCES, CAMERA } from './render/scene.ts'

export function rendererSettings(scene: Scene) {
  const base = { samplesPerPass: SPP, tileSize: TILE, encoding: 'RGBE', seed: scene.seed }
  if (!scene.model || scene.model === 'orbit') return { ...base, camera: CAMERA, bounces: BOUNCES }
  const { triangles, bounces, ...camera } = meshInfo(scene.model)
  return { ...base, camera, triangles, bounces }
}

export interface Evidence {
  version: string
  renderer?: ReturnType<typeof rendererSettings>
  order?: string[]
  run: number
  config: Config
  summary: Summary
  verdict: Verdict
  reason: string
  generated: string
  image: string
  clock: {
    started: string
    firstJoinMs: number | null
    firstResultMs: number | null
    cutoffMs: number
  }
  accepted: {
    id: number
    badge: string
    backend: Backend
    light: boolean
    tile: Tile
    ms: number
    latency: number
    bytes: number
  }[]
  rejected: { id: number; badge: string; reason: string; ms: number }[]
  relay: { rejected: number; retried: number; stalled: number }
  checks: { badge: string; tile: Tile; mae: number; p99: number; pass: boolean }[]
  solo?: {
    backend: string
    model: string
    summary: Summary
    calibration: { cpu: number; gpu: number }
    warmupMs: number
    checks: 'passed' | 'withdrawn'
    events: { tile: Tile; ms: number }[]
  }
}
