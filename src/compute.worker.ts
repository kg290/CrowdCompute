import { renderCPU } from './render/cpu.ts'
import { createGPU } from './render/gpu.ts'
import type { Backend, Scene, Tile } from './shared.ts'

let gpu: Awaited<ReturnType<typeof createGPU>> | undefined

self.onmessage = async ({ data }: MessageEvent<{ backend: Backend; scene: Scene; tile: Tile }>) => {
  try {
    const { backend, scene, tile } = data
    let pixels: Uint8Array
    if (backend === 'GPU') {
      gpu ??= await createGPU()
      pixels = await gpu.render(scene, tile)
    } else {
      pixels = renderCPU(scene, tile)
    }
    self.postMessage(pixels, { transfer: [pixels.buffer] })
  } catch {
    gpu?.destroy()
    gpu = undefined
    self.postMessage(null)
  }
}
