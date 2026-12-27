import type { Backend, Scene, Tile } from './shared.ts'

export function makeWorker() {
  return new Worker(new URL('./compute.worker.ts', import.meta.url), { type: 'module' })
}

// One request per worker. Abort and timeout retire it so late pixels cannot enter a later job.
export function compute(
  worker: Worker,
  backend: Backend,
  scene: Scene,
  tile: Tile,
  signal: AbortSignal,
  timeout = 5000,
): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) throw new DOMException('Rendering cancelled', 'AbortError')
    if (worker.onmessage) throw new Error('Renderer is busy')

    function clear() {
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      worker.onmessage = worker.onerror = worker.onmessageerror = null
    }
    function fail() {
      clear()
      reject(new Error(backend + ' worker failed to return a complete tile'))
    }
    function stop(error: DOMException) {
      clear()
      worker.terminate()
      reject(error)
    }
    const cancel = () => stop(new DOMException('Rendering cancelled', 'AbortError'))
    const timer = setTimeout(() => stop(new DOMException('Rendering timed out', 'TimeoutError')), timeout)
    signal.addEventListener('abort', cancel)
    worker.onerror = worker.onmessageerror = fail
    worker.onmessage = ({ data }) => {
      if (!(data instanceof Uint8Array) || data.length !== tile.w * tile.h * 4) return fail()
      clear()
      resolve(data)
    }
    try {
      worker.postMessage({ backend, scene, tile })
    } catch (error) {
      clear()
      reject(error)
    }
  })
}
