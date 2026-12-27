import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { test } from 'node:test'
import type { Page } from 'playwright'
import type { WebSocket } from 'ws'
import { createApp } from '../server/app.ts'
import { Cloud } from '../server/cloud.ts'
import { launch } from './browser.ts'
import { verify } from './verify.ts'

const database = process.env.CROWD_TEST_DATABASE
const loopback = '127.0.0.1'

// The cloud gateway needs its exact browser Origin before it starts listening.
async function freePort() {
  const probe = createServer()
  probe.listen(0, loopback)
  await once(probe, 'listening')
  const address = probe.address()
  const closed = once(probe, 'close')
  probe.close()
  await closed
  assert.ok(address && typeof address !== 'string')
  return address.port
}

async function resultLink(page: Page, selector: string) {
  const link = page.locator(selector + '[href]')
  await link.waitFor({ timeout: 35_000 })
  return link.evaluate((a: HTMLAnchorElement) => a.href)
}

test(
  'a frozen public render survives a lost presenter socket on all three screens',
  {
    skip: database ? false : 'Set CROWD_TEST_DATABASE to a disposable loopback PostgreSQL database',
    timeout: 110_000,
  },
  async (t) => {
    assert.match(new URL(database!).hostname, /^(localhost|127\.0\.0\.1)$/)
    const port = await freePort()
    const origin = 'http://' + loopback + ':' + port
    const cloud = new Cloud(database!)
    const app = createApp({ cloud, publicOrigin: origin, dist: resolve('dist') })
    t.after(async () => {
      app.close()
      await cloud.close()
    })
    app.server.listen(port, loopback)
    await once(app.server, 'listening')
    const browser = await launch(process.env.ENGINE)
    t.after(() => browser.close())
    const host = await browser.newPage({ acceptDownloads: true })
    const phone = await browser.newPage({ viewport: { width: 390, height: 844 } })
    const projector = await browser.newPage()
    const errors: string[] = []
    for (const page of [host, phone, projector]) {
      page.setDefaultTimeout(12_000)
      page.on('pageerror', (e) => errors.push(e.message))
    }

    await host.goto(origin + '/studio?model=teapot')
    const code = await host.locator('#code:not(:empty)').innerText()
    const room = app.rooms.get(code)
    assert.ok(room)
    await host.selectOption('#size', '256')
    await Promise.all([phone.goto(origin + '/r/' + code), projector.goto(origin + '/screen/' + code)])
    await projector.waitForSelector('#projector-qr')
    await phone.click('#join')
    await host.click('#start')
    await host.waitForSelector('#picture[data-coverage="1"]', { timeout: 45_000 })
    await host.click('#freeze')
    await host.waitForSelector('#zoom')
    // The presenter verdict lives in the hidden download panel until Finish.
    await host.waitForSelector('#status[data-verdict="passed"]', { state: 'attached' })
    await projector.waitForSelector('#phase.frozen')
    await projector.waitForSelector('#status[data-verdict="passed"]')
    assert.equal(room.phase, 'frozen')
    assert.equal(room.stats.coverage, 1)
    assert.equal(room.verdict, 'passed')
    assert.equal(room.result, '')
    const socket = room.host as WebSocket
    socket.terminate()

    const [link, guestLink, projectorLink] = await Promise.all([
      resultLink(host, '#results-link'),
      resultLink(phone, '#guest-result'),
      resultLink(projector, '#result-page'),
    ])
    assert.equal(guestLink, link)
    assert.equal(projectorLink, link)
    const id = new URL(link).pathname.split('/').at(-1)!
    assert.match(id, /^[a-f0-9]{32}$/)
    assert.equal(link, origin + '/result/' + id)

    const [download] = await Promise.all([host.waitForEvent('download'), host.click('#evidence')])
    const path = resolve('artifacts', 'recovery-' + code + '.json')
    await download.saveAs(path)
    const evidence = JSON.parse(readFileSync(path, 'utf8'))
    const audit = verify(evidence, true)
    assert.equal(evidence.run, room.run)
    assert.equal(evidence.config.scene.model, 'teapot')
    assert.equal(evidence.config.scene.width, 256)
    assert.equal(audit.completion, 'complete')
    assert.equal(audit.interrupted, false)
    assert.equal(audit.verdict, 'passed')
    assert.ok(audit.pixels?.pass)
    const api = origin + '/api/result/' + id
    const metadata = await (await fetch(api)).json()
    assert.equal(metadata.verdict, audit.verdict)
    assert.equal(metadata.stats.count, audit.count)
    const image = await fetch(api + '/image')
    assert.equal(image.status, 200)
    assert.ok(
      Buffer.from(await image.arrayBuffer()).equals(Buffer.from(evidence.image.split(',')[1], 'base64')),
      'Recovered PNG differs from the presenter evidence',
    )
    assert.equal((await fetch(origin + '/api/health')).status, 200)
    assert.deepEqual(errors, [])
  },
)
