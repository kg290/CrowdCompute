import { once } from 'node:events'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { createApp } from '../server/app.ts'
import { VERSION, type Assignment } from '../src/shared.ts'
import { launch, readQR } from './browser.ts'
import { verify } from './verify.ts'

// Real pixels on a single test machine. One synthetic browser session and one production
// worker per participant. This measures the complete data path, never physical-phone speed.
const count = Number(process.env.CLIENTS ?? 100)
assert(Number.isInteger(count) && count >= 4 && count <= 100)
const dropGoal = Math.floor(count / 4)
const folder = 'artifacts/crowd-' + Date.now()
mkdirSync(folder, { recursive: true })

test(
  'browser workers fill the exact four-pass scene despite 25% leaving with active work',
  { timeout: 150_000 },
  async (t) => {
    const file = readdirSync('dist/assets').find((n) => /^compute\.worker-.*\.js$/.test(n))
    assert(file, 'Build the site first')
    const app = createApp()
    const browser = await launch()
    t.after(async () => {
      await browser.close()
      app.close()
    })
    app.server.listen(0, '127.0.0.1')
    await once(app.server, 'listening')
    const addr = app.server.address()
    if (!addr || typeof addr === 'string') throw Error('No listener')
    const url = 'http://127.0.0.1:' + addr.port
    const host = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    const clients = await browser.newPage()
    await host.goto(url + '/studio?model=orbit')
    await host.selectOption('#size', '1024')
    await host.selectOption('#mode', 'finite')
    const code = (await readQR(host)).split('/').pop()!
    const room = app.rooms.get(code)!
    await clients.goto(url + '/?model=orbit')
    const work = clients.evaluate(
      ({ count, dropGoal, code, file, version }) =>
        new Promise<{
          credits: number
          dropped: number
          unfinished: number
          firstResults: number
          admitted: number
          maxCalibrationMs: number
        }>((resolve, reject) => {
          const encoder = new TextEncoder()
          let dropped = 0,
            finished = 0,
            credits = 0,
            unfinished = 0,
            firstResults = 0,
            admitted = 0,
            maxCalibrationMs = 0
          const complete = () => {
            if (++finished === count)
              resolve({ credits, dropped, unfinished, firstResults, admitted, maxCalibrationMs })
          }
          for (let id = 0; id < count; id++) {
            const ws = new WebSocket('ws://' + location.host + '/guest')
            const worker = new Worker('/assets/' + file, { type: 'module' })
            const send = (m: object) => ws.send(JSON.stringify(m))
            let run = 0,
              scene: object,
              ready = false,
              earned = 0,
              joined = 0,
              stopped = false
            let todo: Assignment[] = []
            const pending = new Set<number>()
            const fail = (why: string) => reject(Error('Client ' + id + ' ' + why))
            const stop = () => {
              stopped = true
              worker.terminate()
              ws.close()
              complete()
            }
            const compute = () => {
              if (todo.length) worker.postMessage({ backend: 'CPU', scene, tile: todo[0].tile })
            }
            worker.onerror = (e) => fail(e.message)
            worker.onmessage = ({ data }) => {
              if (stopped) return
              if (!(data instanceof Uint8Array) || data.length !== 4096) return fail('invalid pixels')
              if (!ready) {
                if (!data.some((x) => x > 100)) return fail('blank calibration')
                ready = true
                admitted++
                maxCalibrationMs = Math.max(maxCalibrationMs, performance.now() - joined)
                send({ t: 'ready', backend: 'CPU' })
                return
              }
              const job = todo.shift()!
              const header = encoder.encode(JSON.stringify({ t: 'tile', v: version, run, id: job.id }))
              const packet = new Uint8Array(2 + header.length + data.length)
              new DataView(packet.buffer).setUint16(0, header.length)
              packet.set(header, 2)
              packet.set(data, header.length + 2)
              ws.send(packet)
              compute()
            }
            ws.onopen = () => send({ t: 'enter', role: 'guest', code })
            ws.onerror = () => fail('socket error')
            ws.onclose = () => {
              if (!stopped) fail('unexpected disconnect')
            }
            ws.onmessage = (event) => {
              const m = JSON.parse(event.data)
              switch (m.t) {
                case 'welcome':
                  run = m.run
                  joined = performance.now()
                  send({ t: 'join', v: version, light: false })
                  break
                case 'admitted':
                  worker.postMessage({
                    backend: 'CPU',
                    scene: { model: 'orbit', width: 256, height: 144, color: 'cyan', digits: '73', seed: 73 },
                    tile: { x: 32, y: 86, w: 32, h: 32, pass: 0 },
                  })
                  break
                case 'started':
                  scene = m.config.scene
                  break
                case 'work':
                  if (pending.size || todo.length || m.run !== run) return fail('overlapping work')
                  if (earned && dropped < dropGoal) {
                    dropped++
                    unfinished += m.jobs.length
                    stop()
                    return
                  }
                  todo = m.jobs
                  for (const job of todo) pending.add(job.id)
                  compute()
                  break
                case 'accepted':
                  if (!pending.delete(m.id)) return fail('duplicate receipt')
                  if (!earned++) firstResults++
                  credits++
                  if (!pending.size) send({ t: 'pull' })
                  break
                case 'ended':
                  stop()
                  break
                case 'rejected':
                case 'expired':
                case 'abandon':
                case 'error':
                  fail(JSON.stringify(m))
                  break
              }
            }
          }
        }),
      { count, dropGoal, code, file, version: VERSION },
    )
    const failed = work.then(() => {
      throw Error('Clients ended before the host')
    })
    const drive = async () => {
      await host.waitForFunction(
        (n) => document.querySelector('#ready')?.textContent === n + ' ready to render',
        count,
        { timeout: 30_000 },
      )
      console.log(count + ' browser workers calibrated on one test computer')
      await host.click('#start')
      await host.waitForFunction(() => document.querySelector('#phase')?.textContent === 'Frozen', null, {
        timeout: 90_000,
      })
    }
    await Promise.race([drive(), failed])
    await host.click('#end')
    const live = await work
    await host.waitForSelector('[data-verdict="passed"]')
    const download = host.waitForEvent('download')
    await host.click('#evidence')
    await (await download).saveAs(folder + '/run.json')
    await host.screenshot({ path: folder + '/finished.png', fullPage: true })
    const data = JSON.parse(readFileSync(folder + '/run.json', 'utf8'))
    const report = verify(data, true)
    assert.equal(live.admitted, count)
    assert.equal(live.dropped, dropGoal)
    assert.equal(live.firstResults, count)
    assert(live.unfinished >= dropGoal)
    assert.equal(live.credits, 2304)
    assert.equal(room.stats.count, live.credits)
    assert.equal(report.count, live.credits)
    assert.equal(report.total, count)
    assert.equal(report.samples, 18_874_368)
    assert.equal(report.coverage, 1)
    assert.equal(report.spp, 32)
    assert.equal(report.verdict, 'passed')
    assert.equal(report.pixels?.pass, true)
    const summary = {
      kind: 'Single-computer Chromium simulation using the production CPU workers',
      ...live,
      ...report,
    }
    console.log(folder, JSON.stringify(summary))
    writeFileSync(folder + '/report.json', JSON.stringify(summary, null, 2))
  },
)
