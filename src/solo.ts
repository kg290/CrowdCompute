import { Scheduler } from '../server/scheduler.ts'
import { probeFor } from './calibrate.ts'
import { compare } from './check.ts'
import { compute, makeWorker } from './compute.ts'
import { Film } from './film.ts'
import { renderCPU } from './render/cpu.ts'
import { configFor, durations, SPP, type Backend, type Config, type Summary, type Tile } from './shared.ts'

type Progress = (rgba: Uint8ClampedArray<ArrayBuffer>, stats: Summary, status: string) => void

export async function solo(config: Config, signal: AbortSignal, progress: Progress) {
  const { scene } = config
  const film = new Film(scene.width, scene.height)
  const events: { tile: Tile; ms: number }[] = []
  const calibration = { cpu: 0, gpu: 0 }
  const workers = new Set<Worker>()
  const session = new AbortController()
  const stop = () => session.abort()
  const visibility = () => {
    if (document.hidden) stop()
  }
  const begin = performance.now()
  let start: number | undefined
  let interrupted = false
  let backend = ''
  let checks: 'passed' | 'withdrawn' = 'withdrawn'

  function launch() {
    session.signal.throwIfAborted()
    const worker = makeWorker()
    workers.add(worker)
    return worker
  }

  function close(worker: Worker) {
    worker.terminate()
    workers.delete(worker)
  }

  function summary(): Summary {
    const ms = start === undefined ? 0 : Math.min(durations.trial, performance.now() - start)
    return { ...film.stats(ms), samples: film.samples, count: film.count, ms, interrupted }
  }

  signal.addEventListener('abort', stop)
  document.addEventListener('visibilitychange', visibility)
  try {
    if (signal.aborted || document.hidden) stop()
    session.signal.throwIfAborted()
    progress(film.rgba, summary(), 'Warming CPU workers')
    const warm = configFor(scene.digits === '73' ? '28' : '73', 'cyan', 256, 'trial', false, scene.model).scene
    const probe = probeFor(scene.model)
    const reference = renderCPU(warm, probe)
    async function measure(pool: Worker[], path: Backend) {
      const first = await Promise.all(pool.map((worker) => compute(worker, path, warm, probe, session.signal)))
      if (!first.every((pixels) => compare(reference, pixels).pass)) return 0

      const t = performance.now()
      let samples = 0
      await Promise.all(
        pool.map(async (worker) => {
          do {
            await compute(worker, path, warm, probe, session.signal)
            samples += probe.w * probe.h * SPP
          } while (performance.now() - t < 400)
        }),
      )
      return (samples * 1000) / (performance.now() - t)
    }

    const n = Math.min(16, Math.max(1, navigator.hardwareConcurrency || 4))
    const cpu = Array.from({ length: n }, launch)
    calibration.cpu = await measure(cpu, 'CPU')
    if (!calibration.cpu) throw new Error('CPU calibration did not match the reference')
    progress(film.rgba, summary(), 'Checking WebGPU')
    const gpu = launch()
    try {
      calibration.gpu = await measure([gpu], 'GPU')
    } catch {
      session.signal.throwIfAborted()
    }

    const path = calibration.gpu > calibration.cpu ? 'GPU' : 'CPU'
    const pool = path === 'GPU' ? [gpu] : cpu
    for (const worker of workers) if (!pool.includes(worker)) close(worker)
    backend = path === 'GPU' ? 'GPU' : 'CPU × ' + pool.length
    const scheduler = new Scheduler(scene.width, scene.height, scene.seed, Infinity, true)
    const launchTime = (start = performance.now())
    const deadline = launchTime + durations.trial
    let nextPaint = 0
    await Promise.all(
      pool.map(async (worker, index) => {
        const id = String(index)
        while (performance.now() < deadline) {
          session.signal.throwIfAborted()
          const job = scheduler.take(id, performance.now())[0]
          if (!job) {
            await new Promise((resolve) => setTimeout(resolve, 1))
            continue
          }
          const pixels = await compute(worker, path, scene, job.tile, session.signal)
          const now = performance.now()
          if (now >= deadline) break
          if (!scheduler.submit(id, job.id, now)) throw new Error('Local render stalled')
          const ms = now - launchTime
          if (!film.add(job.tile, pixels, 'Solo', ms, deadline, launchTime)) {
            if (performance.now() >= deadline) break
            throw new Error('Invalid solo result')
          }
          scheduler.ack(job.id, performance.now())
          events.push({ tile: job.tile, ms: film.lastAcceptedMs })
          if (now >= nextPaint) {
            progress(film.rgba, summary(), 'Solo · ' + backend)
            nextPaint = now + 100
          }
        }
      }),
    )
    pool.forEach(close)

    progress(film.rgba, summary(), 'Checking rendered pixels')
    const verifier = launch()
    let valid = film.checks.length > 0
    for (const { tile, pixels } of film.checks) {
      const reference = await compute(verifier, 'CPU', scene, tile, session.signal)
      if (!compare(reference, pixels).pass) valid = false
    }
    if (valid) checks = 'passed'
  } catch (error) {
    if (signal.aborted) throw new DOMException('Solo cancelled', 'AbortError')
    if (start === undefined && !session.signal.aborted) throw error
    interrupted = true
  } finally {
    document.removeEventListener('visibilitychange', visibility)
    signal.removeEventListener('abort', stop)
    stop()
    workers.forEach(close)
  }

  return {
    summary: summary(),
    rgba: film.rgba,
    backend,
    warmupMs: (start ?? performance.now()) - begin,
    calibration,
    checks,
    events,
  }
}
