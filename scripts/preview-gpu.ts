import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import type { Scene, Tile } from '../src/shared.ts'

// GPU integration check against the same reference and thresholds as the stage.
// Append --full to include the complete four-pass benchmark on the local device.
const server = await createServer({
  configFile: false,
  server: { host: '127.0.0.1', port: 0, hmr: false },
  optimizeDeps: { noDiscovery: true },
})
await server.listen()
try {
  const browser = await chromium.launch({ channel: process.env.CHANNEL || 'chrome' })
  try {
    const page = await browser.newPage()
    page.on('console', (msg) => console.log(msg.text()))
    await page.route('**/favicon.ico', (route) => route.fulfill({ status: 204 }))
    await page.goto(new URL('src/render/pixels.ts', server.resolvedUrls!.local[0]).href)
    const results = await page.evaluate(async (full) => {
      const root = '/src/'
      const { createGPU }: typeof import('../src/render/gpu.ts') = await import(root + 'render/gpu.ts')
      const { renderCPU }: typeof import('../src/render/cpu.ts') = await import(root + 'render/cpu.ts')
      const { compare }: typeof import('../src/check.ts') = await import(root + 'check.ts')
      const gpu = await createGPU()
      const results: {
        model: string
        digits: string
        width: number
        count: number
        worstMean: number
        worstP99: number
      }[] = []

      async function check(scene: Scene, tiles: Tile[]) {
        let worstMean = 0,
          worstP99 = 0
        for (const tile of tiles) {
          const expected = renderCPU(scene, tile)
          const actual = await gpu.render(scene, tile)
          const { mae, p99, pass } = compare(expected, actual)
          if (!pass && worstMean <= 1 && worstP99 <= 4) console.log(JSON.stringify({ scene, tile, mae, p99 }))
          worstMean = Math.max(mae, worstMean)
          worstP99 = Math.max(p99, worstP99)
        }
        results.push({
          model: scene.model ?? 'orbit',
          digits: scene.digits,
          width: scene.width,
          count: tiles.length,
          worstMean,
          worstP99,
        })
      }

      const tiles = (width: number, height: number, passes: number) => {
        const jobs: Tile[] = []
        for (let i = 0; i < passes; i++) {
          for (let y = 0; y < height; y += 32) {
            for (let x = 0; x < width; x += 32) {
              const pass = passes > 1 ? i : (x + y) / 32
              jobs.push({ x, y, w: 32, h: Math.min(32, height - y), pass })
            }
          }
        }
        return jobs
      }

      for (const [digits, color] of [
        ['42', 'amber'],
        ['73', 'cyan'],
        ['08', 'violet'],
        ['11', 'amber'],
      ] as const) {
        await check({ digits, color, width: 256, height: 144, seed: Number(digits) }, tiles(256, 144, 1))
      }
      const scene = { digits: '42', color: 'amber', width: 4096, height: 2304, seed: 42 } as const
      const crop = { x: 1792, y: 1072, w: 64, h: 64, pass: 7 }
      await check(scene, [crop])
      const large = { ...scene, width: 1024, height: 576 }
      // These small chrome balls stress grazing rays and the reflected floor.
      await check(
        large,
        full
          ? tiles(1024, 576, 4)
          : [
              [160, 96],
              [192, 160],
              [768, 192],
              [576, 512],
            ].map(([x, y]) => ({ x, y, w: 32, h: 32, pass: 0 })),
      )
      for (const model of ['teapot', 'knot'] as const) {
        for (const [digits, color] of [
          ['42', 'amber'],
          ['73', 'cyan'],
          ['08', 'violet'],
        ] as const) {
          await check(
            { model, digits, color, width: 256, height: 144, seed: Number(digits) },
            tiles(256, 144, 1),
          )
        }
        await check({ ...scene, model }, [crop, { ...crop, x: 2280, y: 648 }])
        if (full) await check({ ...large, model }, tiles(1024, 576, 4))
      }
      gpu.destroy()
      let stopped = false
      try {
        await gpu.render(scene, crop)
      } catch {
        stopped = true
      }
      if (!stopped) throw Error('Rendering succeeded after disposal')

      for (const model of ['orbit', 'teapot', 'knot'] as const) {
        const warm = { model, digits: '73', color: 'cyan', width: 256, height: 144, seed: 73 } as const
        const probe = { x: model === 'orbit' ? 32 : 100, y: model === 'orbit' ? 86 : 58, w: 32, h: 32, pass: 0 }
        const worker = new Worker('/src/compute.worker.ts', { type: 'module' })
        const pixels = await new Promise<Uint8Array | null>((resolve, reject) => {
          const timeout = setTimeout(() => reject(Error('Worker did not reply')), 10_000)
          worker.onerror = () => reject(Error('Worker failed'))
          worker.onmessage = ({ data }) => {
            clearTimeout(timeout)
            resolve(data)
          }
          worker.postMessage({ backend: 'GPU', scene: warm, tile: probe })
        }).finally(() => worker.terminate())
        if (!pixels || !compare(renderCPU(warm, probe), pixels).pass) throw Error('Worker calibration failed')
      }
      return results
    }, process.argv.includes('--full'))
    console.table(results)
    for (const { worstMean, worstP99 } of results) assert.ok(worstMean <= 1 && worstP99 <= 4)
  } finally {
    await browser.close()
  }
} finally {
  await server.close()
}
