import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { widths } from '../src/shared.ts'
import { launch, readQR } from './browser.ts'
import { verify } from './verify.ts'

// node --experimental-strip-types scripts/public.ts https://example.org
const [address, flag, ...extra] = process.argv.slice(2)
assert.ok(address && !extra.length && (!flag || flag === '--local'), 'Supply an HTTPS origin')
const target = new URL(address)
const local = flag === '--local'
const { origin } = target
assert.equal(target.href, origin + '/', 'Supply only the origin, without a path or credentials')
if (local) assert.ok(['127.0.0.1', 'localhost'].includes(target.hostname))
assert.equal(target.protocol, local ? 'http:' : 'https:')
const relay = (local ? 'ws://' : 'wss://') + target.host
const engine = process.env.ENGINE || 'chrome'
const size = process.env.SIZE || '256'
assert.ok(['chrome', 'edge', 'chromium', 'firefox', 'webkit'].includes(engine), 'Unsupported ENGINE')
assert.ok(
  widths.some((width) => String(width) === size),
  'Unsupported SIZE',
)
const out = resolve('artifacts', (local ? 'local-' : 'public-') + engine)
const shot = (p: Page, name: string) =>
  p.screenshot({ path: out + '/' + name + '.png', fullPage: true, animations: 'disabled' })
const credited = (p: Page, previous = 0) =>
  p.waitForFunction((n) => Number(document.querySelector('#credited')?.textContent) > n, previous)
const detail = (p: Page, selector = '#detail') =>
  p
    .locator(selector)
    .evaluate((el: HTMLCanvasElement) => Array.from(el.getContext('2d')!.getImageData(0, 0, 64, 64).data))

test('published room, two volunteers, projector and independent replay', { timeout: 240_000 }, async (t) => {
  mkdirSync(out, { recursive: true })
  const browser = await launch(engine)
  t.after(() => browser.close())
  const errors: string[] = [],
    sockets: string[] = []
  let workers = 0
  // browser.newPage creates a separate browser context per participant.
  async function page(width = 1440, height = 900) {
    const p = await browser.newPage({ viewport: { width, height }, acceptDownloads: true })
    p.setDefaultTimeout(30_000)
    p.on('pageerror', (e) => errors.push(e.message))
    p.on('websocket', (ws) => sockets.push(ws.url()))
    p.on('worker', () => workers++)
    return p
  }
  const [host, a, b, screen] = await Promise.all([page(), page(390, 844), page(375, 812), page(1280, 800)])
  await Promise.all([host.goto(origin), b.goto(origin)])
  await host.click('#create')
  const code = await host.locator('#code:not(:empty)').innerText()
  if (!local) {
    assert.match(await host.innerText('#network-hint'), /Anyone with this link can join online/)
    assert.equal(await host.isVisible('#wifi-controls'), false)
  }
  // Exercise the actual buttons without writing test links to the system clipboard.
  await host.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        async writeText(value: string) {
          document.body.dataset.copied = value
        },
      },
    })
  })
  const copied = () => host.evaluate(() => document.body.dataset.copied)
  assert.match(code, /^[A-Z2-9]{6}$/)
  await host.selectOption('#size', size)
  const invite = await readQR(host)
  assert.equal(invite, origin + '/r/' + code)
  await host.click('#copy-room')
  assert.equal(await copied(), invite)
  await Promise.all([a.goto(invite), screen.goto(origin + '/screen/' + code), b.click('#open-join')])
  await b.fill('#entry', code)
  await b.click('#go')
  await Promise.all([a.waitForSelector('#join'), b.waitForSelector('#join')])
  assert.equal(b.url(), invite)
  assert.equal(await readQR(screen, '#projector-qr'), invite)
  assert.equal(workers, 0, 'Rendering began before consent')
  assert.deepEqual(
    sockets.slice().sort(),
    ['/guest', '/guest', '/guest', '/host'].map((path) => relay + path),
  )
  await Promise.all([shot(host, 'lobby'), shot(a, 'consent')])
  await b.click('#watch')
  await b.waitForSelector('#projector-qr')
  assert.equal(b.url(), origin + '/watch/' + code)
  assert.equal(await readQR(b, '#projector-qr'), invite)
  await b.click('#switch')
  await b.waitForSelector('#join')
  assert.equal(b.url(), invite)
  assert.equal(workers, 0, 'Watch only must not create a renderer')

  await a.click('#join')
  await host.click('#start')
  await credited(a)
  const running = a.workers()
  assert.ok(running.length)
  await Promise.all([...running.map((w) => w.waitForEvent('close')), a.click('#stop')])
  await a.waitForSelector('#join')
  assert.equal(a.workers().length, 0)
  await b.click('#join')
  await credited(b)
  const before = Number(await a.locator('#credited').textContent())
  await a.click('#join')
  await credited(a, before)
  assert.ok(a.workers().length)
  const badge = await b.locator('#badge').innerText()
  await b.click('#request')
  await host.locator('#members option').filter({ hasText: 'requested' }).waitFor({ state: 'attached' })
  await host.selectOption('#members', badge)
  await host.click('#highlight')
  await screen.locator('#spot').filter({ hasText: badge }).waitFor()
  await shot(screen, 'spotlight')
  await host.waitForSelector('#picture[data-coverage="1"]', { timeout: 60_000 })
  await host.click('#freeze')
  await host.selectOption('#members', badge)
  await host.click('#zoom')
  await b.waitForSelector('#release')
  await screen.locator('#hold-note').filter({ hasText: 'Release' }).waitFor()
  assert.equal(await screen.isVisible('#detail'), false)
  const patch = await detail(b, '#private-patch')
  await b.click('#release')
  assert.ok(patch.some((v, i) => i % 4 !== 3 && v > 30))
  for (const p of [host, screen]) {
    await p.locator('#detail-ready').filter({ hasText: badge }).waitFor()
    assert.deepEqual(await detail(p), patch)
  }
  await shot(screen, 'released')

  await host.click('#end')
  await host.waitForSelector('#status[data-verdict="passed"]')
  await host.waitForSelector('#results-link[href]')
  const link = await host.locator('#results-link[href]').getAttribute('href')
  assert.ok(link && link.startsWith(origin + '/result/'))
  await host.click('#share')
  assert.equal(await copied(), link)
  const id = link.slice((origin + '/result/').length)
  assert.match(id, /^[a-f0-9]{32}$/)
  await screen.waitForSelector('#result-page[href]')
  await screen.click('#join-badge')
  assert.equal(await readQR(screen, '#invite-qr'), link)
  const [download] = await Promise.all([host.waitForEvent('download'), host.click('#evidence')])
  await download.saveAs(out + '/run.json')
  await shot(host, 'finished')
  await host.close()

  const result = await page()
  const image = result.waitForResponse(origin + '/api/result/' + id + '/image')
  await result.goto(link)
  const png = await image
  assert.equal(png.status(), 200)
  await result.waitForSelector('#status[data-verdict="passed"]')
  await result.locator('#result-image').evaluate((img: HTMLImageElement) => img.decode())
  await shot(result, 'result')
  const evidence = JSON.parse(readFileSync(out + '/run.json', 'utf8'))
  const audit = verify(evidence, true)
  assert.equal(evidence.config.scene.width, Number(size))
  assert.equal(audit.total, 2)
  assert.equal(audit.completion, 'complete')
  assert.equal(audit.interrupted, false)
  assert.equal(audit.verdict, 'passed')
  assert.ok(audit.pixels?.pass)
  assert.ok(
    (await png.body()).equals(Buffer.from(evidence.image.split(',')[1], 'base64')),
    'Published PNG differs from evidence',
  )
  assert.equal(sockets.length, 6)
  assert.deepEqual(sockets.slice(4), [relay + '/guest', relay + '/guest'])
  assert.deepEqual(errors, [])
  const proof = {
    origin,
    engine,
    size,
    invite,
    link,
    sockets,
    audit,
    pngMatched: true,
    copyMatched: true,
    watchOnlyChecked: true,
  }
  writeFileSync(out + '/proof.json', JSON.stringify(proof, null, 2) + '\n')
  console.log(proof)
})
