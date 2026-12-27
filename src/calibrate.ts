import { compute, makeWorker } from './compute.ts'
import { configFor, type Backend, type Model } from './shared.ts'
import { compare } from './check.ts'
import { toRGBA } from './render/pixels.ts'

const warm = configFor('73', 'cyan', 256, 'trial', false).scene
export function probeFor(model: Model = 'orbit') {
  return model === 'orbit' ? { x: 32, y: 86, w: 32, h: 32, pass: 0 } : { x: 100, y: 58, w: 32, h: 32, pass: 0 }
}

// Fixed RGB checkpoints from the cyan 73 reference renders. Each probe crosses the model.
const anchors = {
  orbit: [
    [0, 10, 39, 69],
    [140, 37, 82, 103],
    [255, 10, 25, 40],
    [300, 81, 153, 174],
    [511, 118, 194, 216],
    [600, 116, 199, 218],
    [768, 8, 30, 44],
    [940, 11, 31, 51],
    [1000, 12, 33, 51],
  ],
  knot: [
    [0, 26, 98, 98],
    [140, 22, 90, 89],
    [255, 30, 115, 114],
    [300, 16, 64, 64],
    [511, 25, 66, 65],
    [600, 247, 246, 241],
    [768, 23, 85, 84],
    [940, 21, 70, 70],
    [1000, 19, 68, 67],
  ],
  teapot: [
    [0, 59, 180, 180],
    [140, 86, 184, 183],
    [255, 73, 171, 170],
    [300, 145, 195, 193],
    [511, 80, 172, 171],
    [600, 110, 181, 179],
    [768, 71, 171, 170],
    [940, 52, 156, 155],
    [1000, 48, 154, 153],
  ],
}
export function validProbe(bytes: Uint8Array, model: Model = 'orbit') {
  if (bytes.length !== 32 * 32 * 4) return false
  const rgb = toRGBA(bytes)
  return anchors[model].every(([i, ...channels]) => channels.every((v, c) => Math.abs(rgb[i * 4 + c] - v) <= 4))
}

export async function calibrate(signal: AbortSignal, cpuOnly = false, model?: Model) {
  const cpu = makeWorker()
  const scene = { ...warm, model }
  const tile = probeFor(model)
  let gpu: Worker | undefined
  let keep: Worker | undefined
  const speed = async (worker: Worker, backend: Backend) => {
    const start = performance.now()
    for (let i = 0; i < 3; i++) await compute(worker, backend, scene, tile, signal, 2000)
    return performance.now() - start
  }
  try {
    const reference = await compute(cpu, 'CPU', scene, tile, signal, 3500)
    if (!validProbe(reference, model)) throw Error('The CPU image check failed.')
    const cpuTime = await speed(cpu, 'CPU')
    if (!cpuOnly && isSecureContext) {
      try {
        gpu = makeWorker()
        const pixels = await compute(gpu, 'GPU', scene, tile, signal, 2800)
        if (compare(reference, pixels).pass && (await speed(gpu, 'GPU')) < cpuTime) {
          keep = gpu
          return { worker: gpu, backend: 'GPU' as const }
        }
      } catch {
        signal.throwIfAborted()
      }
    }
    keep = cpu
    return { worker: cpu, backend: 'CPU' as const }
  } finally {
    if (keep !== cpu) cpu.terminate()
    if (gpu && keep !== gpu) gpu.terminate()
  }
}
