import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Page } from 'playwright'
import { launch, readQR } from './browser.ts'
import { readFileSync } from 'node:fs'
import { verify } from './verify.ts'
import { once } from 'node:events'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { createApp } from '../server/app.ts'

const engine = process.env.ENGINE || 'chrome'
const out = resolve('artifacts', engine)
mkdirSync(out, { recursive: true })
const tls =
  process.env.TEST_HTTPS === '1'
    ? { cert: readFileSync('artifacts/localhost.pem'), key: readFileSync('artifacts/localhost.key') }
    : undefined
const click = async (page: Page, id: string) => page.locator('#' + id).click()
const shot = async (page: Page, name: string) =>
  page.screenshot({ path: out + '/' + name + '.png', fullPage: true, animations: 'disabled' })
const root = (page: Page) => page.locator('#app')

test(
  'one room, voluntary rendering, exact delivery, late joins, spotlight, close-up and result',
  { timeout: 90_000 },
  async (t) => {
    const app = createApp({ tls })
    app.server.listen(0, '127.0.0.1')
    await once(app.server, 'listening')
    t.after(() => app.close())
    const addr = app.server.address()
    if (!addr || typeof addr === 'string') throw new Error('No local address')
    const url = (tls ? 'https' : 'http') + '://127.0.0.1:' + addr.port
    const browser = await launch(engine)
    const errors: string[] = []
    t.after(() => browser.close())
    const page = async (width = 1440, height = 900) => {
      const p = await browser.newPage({
        viewport: { width, height },
        acceptDownloads: true,
        ignoreHTTPSErrors: !!tls,
      })
      p.setDefaultTimeout(9000)
      p.on('pageerror', (e) => errors.push(e.message))
      p.on('console', (m) => {
        if (m.type() === 'error') console.error(m.text().slice(0, 200))
      })
      return p
    }
    const host = await page(),
      a = await page(390, 844),
      b = await page(375, 812),
      watch = await page(1280, 800)
    t.after(async () => {
      if (errors.length) console.error(errors)
    })
    await host.goto(url)
    await host.locator('#create').waitFor()
    await host.evaluate(() => document.fonts.ready)
    await shot(host, 'home')
    await click(host, 'create')
    const code = await host.locator('#code:not(:empty)').innerText()
    assert.match(code, /^[A-Z2-9]{6}$/)
    const room = app.rooms.get(code)!
    await host.selectOption('#model-select', process.env.MODEL || 'teapot')
    await host.locator('#digits').fill('27')
    await host.locator('#size').selectOption(process.env.SIZE || '256')
    await host.locator('[data-color="cyan"]').click()
    await host.waitForTimeout(400)
    assert.equal(room.config.scene.digits, '27')
    assert.equal(room.config.scene.color, 'cyan')
    await shot(host, 'lobby')
    let workers = 0
    for (const p of [a, watch]) p.on('worker', () => workers++)
    const fromQR = await readQR(host)
    assert.equal(fromQR, url + '/r/' + code)
    await a.goto(fromQR)
    await watch.goto(url + '/screen/' + code)
    await a.locator('#join').waitFor()
    await watch.locator('#picture').waitFor({ state: 'attached' })
    assert.equal(await readQR(watch, '#projector-qr'), fromQR)
    await shot(a, 'consent')
    assert.equal(workers, 0)
    assert.equal(await watch.locator('#start').count(), 0)
    await click(a, 'join')
    await host.waitForFunction(() => !document.querySelector<HTMLButtonElement>('#start')!.disabled)
    assert.ok(workers > 0)
    await click(host, 'start')
    await a.waitForFunction(() => Number(document.querySelector('#credited')?.textContent) > 0)
    await shot(a, 'participant')
    await click(a, 'stop')
    await host.waitForTimeout(600)
    const stopped = room.stats.count
    await host.waitForTimeout(900)
    assert.equal(room.stats.count, stopped)
    assert.ok(stopped > 0)
    await b.goto(url)
    await shot(b, 'mobile-home')
    await click(b, 'open-join')
    await b.locator('#entry').fill(code)
    await click(b, 'go')
    await click(b, 'join')
    await b.waitForFunction(() => Number(document.querySelector('#credited')?.textContent) > 0)
    await click(a, 'join')
    await host.waitForFunction(() => Number(document.querySelector('#total')?.textContent) === 2)
    await click(b, 'request')
    await host
      .locator('#members option')
      .filter({ hasText: 'requested' })
      .first()
      .waitFor({ state: 'attached' })
    await host.selectOption('#members', await b.locator('#badge').innerText())
    await click(host, 'highlight')
    await host.locator('#spot:not([hidden])').waitFor()
    await shot(host, 'live')
    await host.waitForFunction(
      () => document.querySelector('#picture')?.getAttribute('data-coverage') === '1',
      null,
      { timeout: 58_000 },
    )
    await click(host, 'freeze')
    await host.locator('#zoom').waitFor()
    await host.selectOption('#members', await b.locator('#badge').innerText())
    await click(host, 'zoom')
    await b.locator('#release').waitFor()
    await watch.waitForSelector('#zoom-window', { timeout: 1800 })
    await watch.waitForFunction(() => document.querySelector('#hold-note')?.textContent?.includes('Release'))
    assert.equal(await watch.locator('#detail').isVisible(), false)
    await shot(b, 'held')
    await click(b, 'release')
    await host.locator('#detail-ready').waitFor()
    await watch.locator('#detail-ready').waitFor()
    const readDetail = (p: Page, selector: string) =>
      p
        .locator(selector)
        .evaluate((el: HTMLCanvasElement) => Array.from(el.getContext('2d')!.getImageData(0, 0, 64, 64).data))
    const patch = await readDetail(b, '#private-patch')
    assert(patch.some((v, i) => i % 4 !== 3 && v > 30))
    assert.deepEqual(await readDetail(watch, '#detail'), patch)
    assert.deepEqual(await readDetail(host, '#detail'), patch)
    await shot(watch, 'projector')
    await shot(host, 'released')
    await click(host, 'end')
    await host.locator('#results-link[href]').waitFor()
    await host.locator('[data-verdict="passed"]').first().waitFor()
    const link = await host.locator('#results-link').getAttribute('href')
    assert.ok(link)
    await watch.waitForSelector('#result-page[href]')
    await click(watch, 'join-badge')
    assert.equal(await readQR(watch, '#invite-qr'), link)
    await watch.goto(link)
    await watch.locator('#result-image').waitFor()
    await shot(watch, 'result')
    await shot(host, 'finished')
    const downloading = host.waitForEvent('download')
    await click(host, 'evidence')
    await (await downloading).saveAs(out + '/run.json')
    const exported = JSON.parse(readFileSync(out + '/run.json', 'utf-8'))
    const audit = verify(exported, true)
    assert.ok(audit.pixels?.pass)
    if (room.config.scene.model !== 'orbit') {
      assert.equal(exported.renderer.camera.projection, 'orthographic')
      assert.equal(exported.renderer.bounces, 0)
      assert.equal(exported.renderer.triangles, room.config.scene.model === 'teapot' ? 44112 : 38400)
    }
    assert.equal(audit.count, room.stats.count)
    assert.equal(room.phase, 'ended')
    assert.ok(room.stats.count > stopped)
    assert.equal(room.stats.total, 2)
    assert.deepEqual(errors, [])
    console.log(engine, room.stats)
  },
)
