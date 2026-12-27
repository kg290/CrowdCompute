import { createApp } from '../server/app.ts'
import { launch } from './browser.ts'
import { once } from 'node:events'
import { mkdirSync } from 'node:fs'
import assert from 'node:assert/strict'

const base = 'artifacts/layout'
mkdirSync(base, { recursive: true })
const app = createApp({ wifiAddress: '127.0.0.1' })
const browser = await launch(process.env.ENGINE || 'chrome')
const failures: string[] = []
try {
  app.server.listen(0, '127.0.0.1')
  await once(app.server, 'listening')
  const addr = app.server.address()
  if (!addr || typeof addr === 'string') throw Error('No address')
  const url = 'http://127.0.0.1:' + addr.port
  const p = await browser.newPage({ hasTouch: true })
  p.on('pageerror', (e) => failures.push(e.message))
  p.setDefaultTimeout(5000)
  async function shot(name: string, page = p) {
    await page.evaluate(async () => {
      await document.fonts.ready
      await Promise.all([...document.images].map((i) => i.decode().catch(() => {})))
    })
    const health = await page.evaluate(() => ({
      bad: [...document.images].filter((i) => i.offsetWidth && !i.naturalWidth).map((i) => i.src),
      width: document.documentElement.scrollWidth,
      viewport: innerWidth,
    }))
    if (health.bad.length || health.width > health.viewport) failures.push(name + ' ' + JSON.stringify(health))
    await page.screenshot({ path: base + '/' + name + '.png', fullPage: true, animations: 'disabled' })
  }
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
    [1280, 720],
    [1024, 768],
    [768, 1024],
    [360, 800],
    [320, 640],
    [393, 680],
    [1366, 768],
  ]) {
    await p.setViewportSize({ width, height })
    await p.goto(url)
    await p.waitForSelector('#split')
    await shot('landing-' + width)
    if (width === 390) {
      const area = await p.locator('#split').boundingBox()
      assert(area)
      await p.touchscreen.tap(area.x + area.width * 0.82, area.y + area.height / 2)
      assert(Number(await p.inputValue('#split')) > 75, 'Tapping the comparison should move the handle')
    }
    if (width === 1440) {
      for (const name of ['orbit', 'knot']) {
        await p.click('button[data-model="' + name + '"]')
        await shot('model-' + name)
        for (const finish of ['amber', 'cyan', 'violet']) {
          await p.click('[data-color="' + finish + '"]')
          assert.equal(
            new URL(
              await p.locator('#create').evaluate((link: HTMLAnchorElement) => link.href),
            ).searchParams.get('light'),
            finish,
          )
          await p.evaluate(() => Promise.all([...document.images].map((img) => img.decode())))
        }
      }
      await p.click('button[data-model="teapot"]')
      await p.focus('#split')
      await p.keyboard.press('End')
      assert.equal(await p.inputValue('#split'), '100')
      await p.keyboard.press('Home')
      assert.equal(await p.inputValue('#split'), '0')
      await p.click('#guide')
      await shot('guide')
      await p.keyboard.press('Escape')
    }
    await p.click('#create')
    await p.waitForSelector('#code:not(:empty)')
    await shot('studio-' + width)
    if (width <= 393) {
      const phone = await browser.newPage({ viewport: { width, height }, hasTouch: true })
      phone.on('pageerror', (e) => failures.push(e.message))
      const code = await p.innerText('#code')
      await phone.goto(url + '/r/' + code)
      await phone.waitForSelector('#join')
      await shot('consent-' + width, phone)
      const preview = await phone
        .locator('#preview-model img')
        .evaluate((img: HTMLImageElement) => img.naturalWidth)
      assert.equal(preview, 224)
      await phone.tap('#join')
      await p.waitForSelector('#start:enabled')
      await shot('participant-' + width, phone)
      if (width === 393) {
        const clear = await phone.evaluate(
          () =>
            document.querySelector('#request')!.getBoundingClientRect().bottom <=
            document.querySelector('.stop-row')!.getBoundingClientRect().top,
        )
        assert(clear, 'Compact Android screen should expose the spotlight button above Pause and Stop')
      }
      await phone.tap('#stop')
      await phone.waitForSelector('#join')
      await phone.tap('#watch')
      await phone.waitForSelector('#projector-qr')
      await shot('watch-' + width, phone)
      assert.equal(phone.workers().length, 0)
      await phone.close()
    }
  }
} finally {
  await browser.close()
  app.close()
}
assert.deepEqual(failures, [])
console.log('All layout snapshots fit the viewport with decoded imagery.')
