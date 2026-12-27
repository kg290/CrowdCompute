import assert from 'node:assert/strict'
import test from 'node:test'
import { renderCPU } from '../src/render/cpu.ts'
import { configFor, durations, SPP, type Backend, type Scene, type Tile } from '../src/shared.ts'
import { compute } from '../src/compute.ts'
import { solo } from '../src/solo.ts'

const config = configFor('42', 'amber', 256, 'trial', false)

// Run real rendering and composition against a controlled clock and worker transport.
async function rehearsal(mode: 'cpu' | 'gpu' | 'bad' | 'hide' | 'abort' | 'lost') {
  const page = Object.assign(new EventTarget(), { hidden: false })
  const signal = new AbortController()
  const active = new Set<FakeWorker>()
  let now = 0
  class FakeWorker {
    onmessage?: (event: { data: Uint8Array | null }) => void
    constructor() {
      active.add(this)
    }
    terminate() {
      active.delete(this)
    }
    postMessage({ scene, tile, backend }: { scene: Scene; tile: Tile; backend: Backend }) {
      const warm = scene.digits !== config.scene.digits
      const gpu = backend === 'GPU'
      queueMicrotask(() => {
        if (!active.has(this)) return
        now += warm ? (gpu ? 50 : 100) : 1450
        const pixels = renderCPU(scene, tile)
        if (gpu && ((mode === 'cpu' && warm) || (mode === 'bad' && !warm))) pixels.fill(255)
        this.onmessage?.({ data: mode === 'lost' && gpu && !warm ? null : pixels })
      })
    }
  }
  const names = ['Worker', 'document', 'navigator', 'performance']
  const saved = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name))
  Object.defineProperties(globalThis, {
    Worker: { configurable: true, value: FakeWorker },
    document: { configurable: true, value: page },
    navigator: { configurable: true, value: { hardwareConcurrency: 1 } },
    performance: { configurable: true, value: { now: () => now } },
  })
  try {
    return await solo(config, signal.signal, (_, stats) => {
      if (stats.count < 2) return
      if (mode === 'abort') signal.abort()
      if (mode === 'hide') {
        page.hidden = true
        page.dispatchEvent(new Event('visibilitychange'))
      }
    })
  } finally {
    names.forEach((name, i) => {
      if (saved[i]) Object.defineProperty(globalThis, name, saved[i]!)
      else Reflect.deleteProperty(globalThis, name)
    })
    assert.equal(active.size, 0, 'every worker must be terminated')
  }
}

test('solo drops inaccurate GPU warm-ups and excludes late and calibration work', async () => {
  const run = await rehearsal('cpu')
  assert.match(run.backend, /^CPU/)
  assert.equal(run.calibration.gpu, 0)
  assert.ok(run.calibration.cpu > 0 && run.warmupMs > 0)
  assert.equal(run.summary.ms, durations.trial)
  assert.equal(run.summary.interrupted, false)
  assert.equal(run.summary.count, 10)
  assert.equal(run.summary.total, 1)
  assert.equal(run.checks, 'passed')
  assert.equal(run.events.length, run.summary.count)
  assert.ok(run.events.every(({ ms }) => ms > 0 && ms < durations.trial))
  assert.equal(
    run.events.reduce((n, { tile }) => n + tile.w * tile.h * SPP, 0),
    run.summary.samples,
  )
})

test('solo selects the faster passing backend and spot-checks after the trial', async () => {
  const run = await rehearsal('gpu')
  assert.equal(run.backend, 'GPU')
  assert.ok(run.calibration.gpu > run.calibration.cpu)
  assert.equal(run.checks, 'passed')
  assert.equal((await rehearsal('bad')).checks, 'withdrawn')
})

test('hiding or losing a device invalidates a trial, cancellation always throws AbortError', async () => {
  for (const mode of ['hide', 'lost'] as const) {
    const run = await rehearsal(mode)
    assert.ok(run.summary.interrupted)
    assert.equal(run.checks, 'withdrawn')
    assert.ok(run.summary.ms < durations.trial)
  }
  await assert.rejects(rehearsal('abort'), { name: 'AbortError' })
})

test('worker requests reject overlap, release on abort or timeout and clear every handler', async () => {
  let stopped = 0
  const worker = {
    postMessage() {},
    terminate() {
      stopped++
    },
  } as unknown as Worker
  const tile = { x: 0, y: 0, w: 32, h: 32, pass: 0 }
  const controller = new AbortController()
  const request = compute(worker, 'CPU', config.scene, tile, controller.signal)
  await assert.rejects(compute(worker, 'CPU', config.scene, tile, controller.signal), /busy/i)
  controller.abort()
  await assert.rejects(request, { name: 'AbortError' })
  assert.equal(stopped, 1)
  assert.equal(worker.onmessage, null)
  assert.equal(worker.onerror, null)
  assert.equal(worker.onmessageerror, null)
  const other = {
    postMessage() {},
    terminate() {
      stopped++
    },
  } as unknown as Worker
  await assert.rejects(compute(other, 'GPU', config.scene, tile, new AbortController().signal, 5), {
    name: 'TimeoutError',
  })
  assert.equal(stopped, 2)
  assert.equal(other.onmessage, null)
  assert.equal(other.onerror, null)
  assert.equal(other.onmessageerror, null)
})
