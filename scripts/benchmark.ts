import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { once } from 'node:events'
import { launch, readQR } from './browser.ts'
import { createApp } from '../server/app.ts'
import { verify } from './verify.ts'
import type { Evidence } from '../src/evidence.ts'

const out = 'artifacts/' + (process.argv.includes('--scale') ? 'scale-' : 'benchmark-') + Date.now()
mkdirSync(out, { recursive: true })
console.log('Local test sessions on one computer. Outputs', out)

// Repeat an identical image five times per setup. Rotate the order to
// spread warm-up and thermal effects across counts, keeping every trial.
type Kind = 'adaptive' | 'fixed' | 'comparison'
type Trial = { kind: Kind; participants: number; round: number }
const scale = process.argv.includes('--scale')
const standard: Kind[] = ['adaptive', 'fixed', 'comparison']
const variants: Omit<Trial, 'round'>[] = [
  { kind: 'adaptive', participants: 1 },
  { kind: 'adaptive', participants: 2 },
  { kind: 'adaptive', participants: 5 },
  { kind: 'adaptive', participants: 10 },
  { kind: 'fixed', participants: 2 },
]
const trials: Trial[] = scale
  ? variants.flatMap((_, index) =>
      [...variants.slice(index), ...variants.slice(0, index)].map((v) => ({ ...v, round: index + 1 })),
    )
  : standard.map((kind) => ({ kind, participants: 2, round: 1 }))
const reports: object[] = []
for (const { kind, participants, round } of trials) {
  const tag = scale ? 'r' + round + '-' + kind + '-' + participants : kind
  test(
    tag + ' benchmark from the built UI through independent verification',
    { timeout: 160_000 },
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
      const host = await browser.newPage({ viewport: { width: 1536, height: 960 } })
      host.setDefaultTimeout(20_000)
      const errors: string[] = []
      host.on('pageerror', (e) => errors.push(e.message))
      if (kind === 'comparison') {
        await host.goto(base)
        await host.click('#rehearse')
        await host.fill('#model', 'Same computer · browser test')
        await host.click('#solo-start')
        await host.waitForSelector('#solo-done:visible', { timeout: 55_000 })
        await host.screenshot({ path: out + '/solo.png' })
        const save = host.waitForEvent('download')
        await host.click('#solo-save')
        const png = out + '/solo-render.png'
        await (await save).saveAs(png)
        assert.equal(readFileSync(png).readUInt32BE(16), 512)
        await host.click('#solo-done')
      } else {
        await host.goto(base + '/studio')
        await host.selectOption('#mode', 'finite')
        await host.selectOption('#size', '1024')
        if (kind === 'fixed') await host.check('#fixed')
      }
      const link = await readQR(host)
      const room = app.rooms.get(link.split('/').pop()!)!
      const people = await Promise.all(
        Array.from({ length: participants }, async () => {
          const p = await browser.newPage({ viewport: { width: 400, height: 844 } })
          p.on('pageerror', (e) => errors.push(e.message))
          await p.goto(link)
          await p.click('#join')
          return p
        }),
      )
      await host.waitForFunction(
        (n) => document.querySelector('#ready')?.textContent?.startsWith(n + ' '),
        participants,
      )
      await host.click('#start')
      await host.waitForFunction(() => document.querySelector('#phase')?.textContent === 'Frozen', null, {
        timeout: 95_000,
      })
      await host.click('#end')
      await host.waitForSelector('[data-verdict="passed"]')
      await host.waitForSelector('#results-link[href]')
      const result = host.waitForEvent('download')
      await host.click('#evidence')
      const path = out + '/' + tag + '.json'
      await (await result).saveAs(path)
      const data = JSON.parse(readFileSync(path, 'utf8')) as Evidence
      await host.screenshot({ path: out + '/' + tag + '.png', fullPage: true })
      await Promise.all(people.map((p) => p.close()))
      const report = verify(data, true)
      assert.equal(report.count, room.stats.count)
      assert.equal(report.coverage, 1)
      assert.equal(report.total, participants)
      assert.equal(report.interrupted, false)
      assert.equal(report.verdict, 'passed')
      assert.ok(report.pixels?.pass)
      if (kind === 'comparison') {
        assert.ok(data.solo)
        assert.equal(data.solo.summary.ms, 15_000)
        assert.equal(data.summary.ms, 15_000)
        assert.ok(report.roomRatio && report.roomRatio > 0)
        assert.ok(await host.isVisible('#compare'))
        const interrupted = structuredClone(data)
        interrupted.summary.interrupted = true
        assert.equal(verify(interrupted).roomRatio, null)
      } else {
        assert.equal(data.config.fixed, kind === 'fixed')
        assert.equal(report.count, 2304)
        assert.equal(report.samples, 18_874_368)
        assert.equal(report.bytes, 9_437_184)
        assert.equal(report.spp, 32)
        assert.equal(report.elapsedMs, report.lastResultMs)
      }
      assert.deepEqual(errors, [])
      const backends = [...new Map(data.accepted.map((event) => [event.badge, event.backend])).values()]
      const entry = { tag, kind, participants, round, backends, ...report }
      reports.push(entry)
      writeFileSync(out + '/report.json', JSON.stringify(reports, null, 2))
      console.log(JSON.stringify(entry))
    },
  )
}
