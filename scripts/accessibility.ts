import { AxeBuilder } from '@axe-core/playwright'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import type { Page } from 'playwright'
import { createApp } from '../server/app.ts'
import { launch } from './browser.ts'

const app = createApp({ wifiAddress: '127.0.0.1' })
const browser = await launch()
let views = 0
const failures: string[] = []
async function check(page: Page, label: string) {
  await page.evaluate(() => document.fonts.ready)
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  views++
  for (const v of result.violations) {
    for (const n of v.nodes)
      failures.push(label + ' / ' + v.id + ' / ' + n.target.join(' ') + ' / ' + n.failureSummary)
  }
}
try {
  app.server.listen(0, '127.0.0.1')
  await once(app.server, 'listening')
  const addr = app.server.address()
  assert(addr && typeof addr !== 'string')
  const url = 'http://127.0.0.1:' + addr.port
  const host = await (await browser.newContext({ viewport: { width: 1366, height: 768 } })).newPage()
  const phone = await (
    await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true })
  ).newPage()
  await host.goto(url)
  await host.waitForSelector('#split')
  await check(host, 'Home')
  await host.focus('#open-join')
  await host.keyboard.press('Enter')
  await host.waitForSelector('#join-room[open]')
  assert(await host.locator('#entry').evaluate((el) => el === document.activeElement))
  await check(host, 'Join by code')
  await host.keyboard.press('Escape')
  assert(await host.locator('#open-join').evaluate((el) => el === document.activeElement))
  await host.click('#guide')
  await check(host, 'Guide')
  await host.keyboard.press('Escape')
  await host.click('#create')
  const code = await host.innerText('#code:not(:empty)')
  await check(host, 'Studio')
  await host.click('#wifi')
  await check(host, 'Wi-Fi opt-in')
  await host.click('#cancel-wifi')
  await host.selectOption('#mode', 'trial')
  await host.click('#solo-open')
  await check(host, 'Solo')
  await host.click('#solo-close')
  await host.selectOption('#mode', 'live')
  await phone.goto(url + '/r/' + code)
  await phone.waitForSelector('#join')
  await check(phone, 'Consent')
  await phone.tap('#join')
  await host.waitForSelector('#start:enabled')
  await check(phone, 'Contributor')
  await host.click('#start')
  await host.waitForSelector('#picture[data-coverage="1"]')
  await check(host, 'Live')
  await host.click('#freeze')
  await check(host, 'Frozen')
  await host.click('#end')
  await host.waitForSelector('#results-link[href]')
  await host.waitForSelector('[data-verdict="passed"]')
  await check(host, 'Finished')
  await phone.click('#guest-result')
  await phone.waitForSelector('#result-image')
  await check(phone, 'Phone result')
} finally {
  await browser.close()
  app.close()
}
console.log(views + ' views scanned')
if (failures.length) console.error(failures.join('\n'))
assert.equal(failures.length, 0)
