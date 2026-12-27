import assert from 'node:assert/strict'
import { once } from 'node:events'
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import type { Browser, Page } from 'playwright'
import { createApp } from '../server/app.ts'
import { launch, readQR } from './browser.ts'
import { verify } from './verify.ts'
import type { Evidence } from '../src/evidence.ts'
import { windows } from '../src/presentation.ts'

const output = resolve('artifacts', 'dress-' + Date.now())
mkdirSync(output, { recursive: true })
cpSync('dist', output + '/dist', { recursive: true })
console.log('Dress rehearsal output', output)
const tls =
  process.env.TEST_HTTPS === '1'
    ? { cert: readFileSync('artifacts/localhost.pem'), key: readFileSync('artifacts/localhost.key') }
    : undefined
const engines = process.env.MIXED === '1' ? ['chrome', 'webkit', 'firefox'] : ['chrome']
const rounds = Number(process.env.ROUNDS ?? '3')
assert.ok(Number.isInteger(rounds) && rounds > 0 && rounds <= 5)

test('timed 90-second stage rehearsals', { timeout: rounds * 150_000 + 30_000 }, async (t) => {
  const browsers: Browser[] = []
  const app = createApp({ dist: output + '/dist', tls })
  app.server.listen(0, '127.0.0.1')
  await once(app.server, 'listening')
  t.after(async () => {
    app.close()
    await Promise.all(browsers.map((b) => b.close()))
  })
  for (const e of engines) browsers.push(await launch(e))
  const addr = app.server.address()
  if (!addr || typeof addr === 'string') throw new Error('No address')
  const url = (tls ? 'https' : 'http') + '://127.0.0.1:' + addr.port
  const results = []
  for (let r = 0; r < rounds; r++) {
    const tag = output + '/round-' + (r + 1)
    const pages: Page[] = []
    const errors: string[] = []
    async function page(index: number, width: number, height: number) {
      const p = await browsers[index % browsers.length].newPage({
        viewport: { width, height },
        acceptDownloads: true,
        ignoreHTTPSErrors: !!tls,
      })
      p.setDefaultTimeout(15_000)
      p.on('pageerror', (e) => errors.push(e.message))
      pages.push(p)
      return p
    }
    const host = await page(0, 1600, 1000)
    await host.goto(url + '/studio')
    const link = await readQR(host)
    const code = link.split('/').pop()!
    const room = app.rooms.get(code)!
    const projector = await page(0, 1440, 810)
    await projector.goto(url + '/screen/' + code)
    assert.equal(await readQR(projector, '#projector-qr'), link)
    const color = ['amber', 'cyan', 'violet'][r % 3]
    await host.selectOption('#model-select', ['teapot', 'knot', 'orbit'][r % 3])
    await host.fill('#digits', ['42', '07', '85'][r % 3])
    await host.selectOption('#size', ['1920', '1024', '1024'][r % 3])
    await host.click('[data-color="' + color + '"]')
    const a = await page(0, 390, 844),
      b = await page(1, 375, 812),
      c = await page(2, 412, 915)
    await Promise.all([a, b, c].map((p) => p.goto(link)))
    await a.check('#light')
    await a.click('#join')
    await host.click('#start')
    const start = performance.now()
    const at = async (s: number) =>
      new Promise((resolve) => setTimeout(resolve, Math.max(0, s * 1000 - performance.now() + start)))
    const credited = () => room.stats.count
    await a.waitForFunction(() => Number(document.querySelector('#credited')?.textContent) > 0)
    console.log('round', r + 1, 'started with a light contributor')
    await at(6)
    const firstCount = credited()
    assert.ok(firstCount > 0)
    await b.click('#join')
    await at(12)
    await c.click('#join')
    await host.waitForFunction(() => document.querySelector('#total')?.textContent === '3')
    assert.ok(credited() > firstCount)
    await at(18)
    assert.equal(room.phase, 'render')
    await projector.waitForFunction(() => {
      const cv = document.querySelector<HTMLCanvasElement>('#picture')
      return (
        cv &&
        cv.width > 300 &&
        cv
          .getContext('2d')!
          .getImageData(0, 0, cv.width, cv.height)
          .data.some((v, i) => i % 4 !== 3 && v > 90)
      )
    })
    await projector.screenshot({ path: tag + '-projector.png' })
    await b.screenshot({ path: tag + '-guest.png' })
    await at(45)
    await b.click('#request')
    await host.locator('#members option').filter({ hasText: 'requested' }).waitFor({ state: 'attached' })
    const chosen = await b.locator('#badge').innerText()
    await host.selectOption('#members', chosen)
    await host.click('#highlight')
    await host.waitForSelector('#spot:not([hidden])')
    await at(47)
    await projector.screenshot({ path: tag + '-spotlight.png' })
    await at(62)
    assert.equal(room.phase, 'drain')
    await at(66)
    assert.equal(room.phase, 'frozen')
    const frozen = credited()
    assert.equal(room.stats.coverage, 1)
    assert.equal(room.stats.total, 3)
    await host.selectOption('#members', chosen)
    await host.click('#zoom')
    await b.waitForSelector('#release:visible')
    await b.screenshot({ path: tag + '-held.png' })
    assert.equal(await host.locator('#detail-ready').isVisible(), false)
    await b.click('#release')
    await host.waitForSelector('#detail-ready:visible')
    await projector.waitForSelector('#detail-ready:visible')
    await projector.screenshot({ path: tag + '-projected-detail.png' })
    await host.screenshot({ path: tag + '-release.png' })
    await at(89)
    assert.equal(room.phase, 'frozen')
    assert.equal(credited(), frozen)
    await host.waitForSelector('#results-link[href]')
    const end = performance.now() - start
    assert.equal(room.phase, 'ended')
    assert.equal(credited(), frozen)
    await host.waitForSelector('[data-verdict="passed"]')
    await c.waitForSelector('#guest-result')
    const download = host.waitForEvent('download')
    await host.click('#evidence')
    await (await download).saveAs(tag + '.json')
    const evidence = JSON.parse(readFileSync(tag + '.json', 'utf8')) as Evidence
    const audit = verify(evidence)
    assert.equal(audit.completion, 'complete')
    assert.equal(audit.interrupted, false)
    assert.equal(audit.verdict, 'passed')
    assert.equal(audit.total, 3)
    assert.equal(audit.count, frozen)
    assert.ok(evidence.summary.ms >= 64900 && evidence.summary.ms <= 65000)
    const saved = await host.locator('#results-link').getAttribute('href')
    await c.goto(saved!)
    await c.waitForSelector('#result-image')
    await host.screenshot({ path: tag + '-finished.png', fullPage: true })
    assert.deepEqual(errors, [])
    const record = {
      round: r + 1,
      engines,
      https: !!tls,
      elapsedToPublicationMs: end,
      scene: evidence.config.scene,
      workWindows: windows(evidence.accepted, evidence.summary.ms),
      backends: [...new Set(evidence.accepted.map((e) => e.backend))],
      ...audit,
    }
    results.push(record)
    writeFileSync(output + '/rehearsals.json', JSON.stringify(results, null, 2))
    console.log(JSON.stringify(record))
    await Promise.all(pages.map((p) => p.close()))
  }
})
