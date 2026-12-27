import type { Model, Scene, Tile } from '../shared.ts'
import { SPHERES, studio } from './scene.ts'
import { camera, getMesh, GLAZES } from './mesh.ts'
import { kernel } from './kernel.ts'
import { meshKernel } from './mesh-kernel.ts'

export async function createGPU() {
  const adapter = await navigator.gpu?.requestAdapter()
  if (!adapter) throw Error('WebGPU unavailable in this worker')
  const device = await adapter.requestDevice()
  let unavailable = false
  void device.lost.then(() => {
    unavailable = true
  })
  device.addEventListener('uncapturederror', () => {
    unavailable = true
  })

  const params = device.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
  const shapes = device.createBuffer({
    size: (1 + SPHERES + 14) * 16,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  })
  // One dispatch in flight, including the optional 64x64 close-up.
  const size = 64 * 64 * 4
  const output = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC })
  const readback = device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST })
  const programs = new Map<Model, { pipeline: GPUComputePipeline; group: GPUBindGroup }>()
  let meshPipeline: GPUComputePipeline | undefined
  let busy = false

  function storage(data: Float32Array | Uint32Array) {
    const buffer = device.createBuffer({
      size: data.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    })
    device.queue.writeBuffer(buffer, 0, data)
    return buffer
  }

  async function compile(code: string) {
    const module = device.createShaderModule({ code })
    try {
      return await device.createComputePipelineAsync({
        layout: 'auto',
        compute: { module, entryPoint: 'render' },
      })
    } catch (error) {
      const { messages } = await module.getCompilationInfo()
      const reasons = messages.filter((m) => m.type === 'error').map((m) => m.lineNum + ' ' + m.message)
      if (reasons.length) throw Error(reasons.join('\n'))
      throw error
    }
  }

  // Compile only the chosen renderer. The mesh and its spatial index stay on
  // the device for the whole session, so tiles only need an 80-byte uniform.
  async function prepare(model: Model) {
    device.pushErrorScope('validation')
    let buffers: GPUBuffer[], pipeline: GPUComputePipeline
    if (model === 'orbit') {
      pipeline = await compile(kernel)
      buffers = [params, shapes, output]
    } else {
      const mesh = getMesh(model)
      meshPipeline ??= await compile(meshKernel)
      pipeline = meshPipeline
      buffers = [params, storage(mesh.data), output, storage(mesh.ids), storage(mesh.bins)]
    }
    const group = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })),
    })
    const error = await device.popErrorScope()
    if (error) throw error
    programs.set(model, { pipeline, group })
    return { pipeline, group }
  }

  const words = new Uint32Array(20)
  const floats = new Float32Array(words.buffer)
  return {
    async render(scene: Scene, tile: Tile): Promise<Uint8Array> {
      if (unavailable || busy) throw Error('GPU device unavailable')
      if (tile.w < 1 || tile.h < 1 || tile.w > 64 || tile.h > 64) throw Error('Invalid GPU tile extent')
      busy = true
      try {
        const model = scene.model ?? 'orbit'
        const { pipeline, group } = programs.get(model) ?? (await prepare(model))
        const length = tile.w * tile.h * 4
        words.set([scene.width, scene.height, tile.x, tile.y, tile.w, tile.h, tile.pass, scene.seed])
        if (model === 'orbit') {
          const data = studio(scene)
          words[8] = data.length / 4
          device.queue.writeBuffer(shapes, 0, data)
        } else {
          const { c, s, height, centre } = camera(model)
          words[8] = Number(model === 'knot')
          floats.set(GLAZES[scene.color], 12)
          floats.set([c, s, height, centre], 16)
        }
        device.queue.writeBuffer(params, 0, words)
        const commands = device.createCommandEncoder()
        const pass = commands.beginComputePass()
        pass.setPipeline(pipeline)
        pass.setBindGroup(0, group)
        pass.dispatchWorkgroups(Math.ceil(tile.w / 8), Math.ceil(tile.h / 8))
        pass.end()
        commands.copyBufferToBuffer(output, 0, readback, 0, length)
        device.queue.submit([commands.finish()])
        await readback.mapAsync(GPUMapMode.READ, 0, length)
        if (unavailable) throw Error('GPU lost during dispatch')
        return new Uint8Array(readback.getMappedRange(0, length)).slice()
      } finally {
        if (readback.mapState === 'mapped') readback.unmap()
        busy = false
      }
    },
    destroy() {
      unavailable = true
      device.destroy()
    },
  }
}
