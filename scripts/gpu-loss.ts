import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { launch } from './browser.ts'
import { createApp } from '../server/app.ts'

// Only this test origin receives the fault injection. Warm-up still evaluates real WGSL and checks its pixels.
test(
  'loss of the selected WebGPU device surrenders the lease and recovers on a CPU worker',
  { timeout: 45_000 },
  async (t) => {
    const browser = await launch()
    const app = createApp()
    t.after(async () => {
      app.close()
      await browser.close()
    })
    app.server.listen(0, '127.0.0.1')
    await once(app.server, 'listening')
    const addr = app.server.address()
    if (!addr || typeof addr === 'string') throw Error('No listener')
    const base = 'http://127.0.0.1:' + addr.port
    const host = await browser.newPage()
    const phone = await browser.newPage({ viewport: { width: 390, height: 850 } })
    const failures: string[] = []
    let losses = 0
    phone.on('console', (m) => {
      if (m.text() === 'Destroyed test WebGPU device') losses++
    })
    for (const page of [host, phone]) {
      page.on('pageerror', (e) => failures.push(e.message))
      page.setDefaultTimeout(12_000)
    }
    await phone.route('**/assets/compute.worker-*.js', async (route) => {
      const response = await route.fetch()
      const install = `
    ;(() => {
      let current
      if (typeof GPUAdapter==='undefined') throw Error('The GPU loss test needs WebGPU in a worker')
      const acquire=GPUAdapter.prototype.requestDevice
      GPUAdapter.prototype.requestDevice=async function(...args){
        current=await acquire.apply(this,args)
        return current
      }
      const render=self.onmessage
      self.onmessage=async event=>{
        const {backend,scene}=event.data
        if (backend==='CPU' && scene.width===256) {
          // Bias warm-up timing only, so the same branch is exercised even on fast CPU hosts.
          await new Promise(resolve=>setTimeout(resolve,70))
        }
        if (backend==='GPU' && scene.width===512) {
          current.destroy()
          await current.lost
          console.log('Destroyed test WebGPU device')
        }
        return render.call(self,event)
      }
    })()
    `
      await route.fulfill({ response, body: (await response.text()) + '\n' + install })
    })
    await host.goto(base + '/studio')
    await host.selectOption('#mode', 'finite')
    const code = await host.locator('#code:not(:empty)').innerText()
    const room = app.rooms.get(code)!
    await phone.goto(base + '/r/' + code)
    await phone.click('#join')
    await host.waitForSelector('#start:enabled')
    assert.match(await phone.innerText('#backend'), /^GPU/)
    await host.click('#start')
    await phone.waitForFunction(() => document.querySelector('#backend')?.textContent?.startsWith('CPU'))
    await phone.waitForFunction(() => Number(document.querySelector('#credited')?.textContent) > 3)
    assert.equal(losses, 1)
    // Reaching the exact finite count proves the job destroyed with the GPU was reissued.
    await host.waitForFunction(() => document.querySelector('#phase')?.textContent === 'Frozen', null, {
      timeout: 25_000,
    })
    assert.equal(room.stats.count, 16 * 9 * 4)
    assert.equal(room.stats.coverage, 1)
    await host.click('#end')
    await host.waitForSelector('[data-verdict="passed"]')
    await host.waitForSelector('#results-link[href]')
    await phone.waitForFunction(() => document.querySelector('#activity')?.textContent === 'Session ended')
    assert.equal(Number(await phone.innerText('#credited')), room.stats.count)
    assert.equal(room.stats.total, 1)
    assert.equal(room.rejected, 0)
    assert.deepEqual(failures, [])
  },
)
