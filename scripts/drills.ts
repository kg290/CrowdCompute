import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createApp, RESULT_TTL } from '../server/app.ts'
import { launch, readQR } from './browser.ts'
import type { Browser } from 'playwright'

async function fixture(browser: Browser, distinctInvite = false) {
  let offset = 0
  const invite = 'http://192.168.24.25:4173'
  const app = createApp({
    clock: () => performance.now() + offset,
    inviteOrigin: distinctInvite ? invite : undefined,
  })
  app.server.listen(0, '127.0.0.1')
  await once(app.server, 'listening')
  const addr = app.server.address()
  if (!addr || typeof addr === 'string') throw Error('Server address missing')
  const url = 'http://127.0.0.1:' + addr.port
  const errors: string[] = []

  async function page() {
    const p = await browser.newPage({ viewport: { width: 411, height: 830 } })
    p.setDefaultTimeout(10_000)
    p.on('pageerror', (e) => errors.push(e.stack || e.message))
    return p
  }
  const host = await page()
  await host.setViewportSize({ width: 1440, height: 900 })
  await host.goto(url + '/studio')
  const code = await host.locator('#code:not(:empty)').innerText()
  const room = app.rooms.get(code)!
  const join = url + '/r/' + code
  const screen = url + '/screen/' + code
  const jump = (ms: number) => {
    offset += ms
    app.tick()
  }
  const close = () => {
    app.close()
    assert.deepEqual(errors, [])
  }
  return { host, room, join, screen, invite: invite + '/r/' + code, app, jump, page, close }
}

test('projector QR always uses the invite address, including on the loopback operator screen', async (t) => {
  const browser = await launch()
  t.after(() => browser.close())
  const f = await fixture(browser, true)
  t.after(() => f.close())
  assert.equal(await readQR(f.host), f.invite)
  const p = await f.page()
  await p.goto(f.screen)
  assert.equal(await readQR(p, '#projector-qr'), f.invite)
  assert.equal(await p.locator('#audience-url').innerText(), new URL(f.invite).host)
})

test(
  'late spectator receives the final image, share expires, and stale sockets close',
  { timeout: 45_000 },
  async (t) => {
    const browser = await launch()
    t.after(() => browser.close())
    const f = await fixture(browser)
    t.after(() => f.close())
    await f.host.selectOption('#size', '256')
    const a = await f.page()
    await a.goto(f.join)
    await a.click('#join')
    await f.host.click('#start')
    await f.host.waitForSelector('#picture[data-coverage="1"]')
    await f.host.click('#end')
    await f.host.waitForSelector('#results-link[href]')
    await f.host.waitForSelector('[data-verdict="passed"]')
    const address = (await f.host.locator('#results-link').getAttribute('href'))!
    const api = address.replace('/result/', '/api/result/')
    const body = (await (await fetch(api)).json()) as any
    assert.deepEqual(Object.keys(body).sort(), ['mode', 'remaining', 'stats', 'verdict'])
    assert.equal(body.verdict, 'passed')
    assert.ok(body.remaining > 895000)
    await f.host.waitForTimeout(2300)
    const late = await f.page()
    await late.goto(f.screen)
    await late.waitForFunction(
      () => {
        const c = document.querySelector<HTMLCanvasElement>('#picture')
        return (
          c &&
          c
            .getContext('2d')!
            .getImageData(0, 0, c.width, c.height)
            .data.some((x, i) => i % 4 !== 3 && x > 40)
        )
      },
      null,
      { timeout: 3000 },
    )
    const closed = once(f.room.host as any, 'close')
    f.jump(RESULT_TTL + 100)
    assert.equal((await fetch(api)).status, 404)
    assert.equal((await fetch(api + '/image')).status, 404)
    assert.equal(f.app.rooms.size, 0)
    assert.equal(f.app.results.size, 0)
    await closed
  },
)

test(
  'Wi-Fi is opt-in, isolates the host and refreshes both invitation codes',
  { timeout: 30_000 },
  async (t) => {
    const browser = await launch()
    const app = createApp({ wifiAddress: '127.0.0.1' })
    app.server.listen(0, '127.0.0.1')
    await once(app.server, 'listening')
    t.after(async () => {
      app.close()
      await browser.close()
    })
    const addr = app.server.address()
    if (!addr || typeof addr === 'string') throw Error('No address')
    const url = 'http://127.0.0.1:' + addr.port
    const host = await browser.newPage()
    await host.goto(url + '/studio')
    const first = await readQR(host)
    assert.equal(new URL(first).origin, url)
    const p = await browser.newPage()
    await p.goto(first.replace('/r/', '/screen/'))
    assert.equal(await readQR(p, '#projector-qr'), first)
    await host.click('#wifi', { timeout: 2500 })
    await host.click('#wifi-start')
    await host.waitForSelector('#wifi-stop:visible')
    const invite = await readQR(host)
    assert.notEqual(new URL(invite).origin, url)
    assert.equal(new URL(invite).pathname, new URL(first).pathname)
    assert.equal(await readQR(p, '#projector-qr'), invite)
    const guest = await browser.newPage()
    await guest.goto(new URL(invite).origin)
    await guest.waitForSelector('#join', { timeout: 2000 })
    assert.equal(guest.url(), invite)
    await guest.click('#join')
    await host.waitForSelector('#start:enabled')
    const blocked = await guest.evaluate(
      () =>
        new Promise<boolean>((resolve) => {
          const s = new WebSocket('ws://' + location.host + '/host')
          s.onopen = () => {
            s.close()
            resolve(false)
          }
          s.onerror = () => resolve(true)
        }),
    )
    assert.equal(blocked, true)
    await host.click('#wifi-stop')
    await guest.waitForSelector('#issue')
    assert.equal(await readQR(host), first)
    assert.equal(await readQR(p, '#projector-qr'), first)
    await assert.rejects(fetch(invite))
  },
)

test(
  'hide, explicit resume, pause, reload and relay loss never start background work',
  { timeout: 45_000 },
  async (t) => {
    const browser = await launch()
    t.after(() => browser.close())
    const f = await fixture(browser)
    t.after(() => f.close())
    const a = await f.page()
    let workers = 0
    a.on('worker', () => workers++)
    await a.goto(f.join)
    await a.waitForSelector('#join')
    assert.equal(workers, 0)
    await a.check('#light')
    await a.click('#join')
    await f.host.click('#start')
    await a.waitForFunction(() => Number(document.querySelector('#credited')?.textContent) > 1)
    async function hidden(value: boolean) {
      // Controlled Page Visibility signal. Headless pages otherwise remain visible.
      await a.evaluate((hidden) => {
        Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
        document.dispatchEvent(new Event('visibilitychange'))
      }, value)
    }
    await hidden(true)
    await a.waitForFunction(() => document.querySelector('#pause')?.textContent === 'Resume')
    await hidden(false)
    await a.waitForTimeout(550)
    const before = f.room.stats.count
    await a.waitForTimeout(750)
    assert.equal(f.room.stats.count, before)
    assert.equal(a.workers().length, 0)
    await a.click('#pause')
    await a.waitForTimeout(1500)
    assert.ok(f.room.stats.count > before)
    await a.click('#pause')
    await a.reload()
    await a.waitForSelector('#join')
    await a.waitForTimeout(350)
    assert.equal(a.workers().length, 0)
    await a.click('#join')
    await a.waitForFunction(() => Number(document.querySelector('#credited')?.textContent) > 0)
    const stopped = Promise.all(a.workers().map((w) => w.waitForEvent('close', { timeout: 2500 })))
    f.app.close()
    await a.waitForFunction(
      () =>
        document.getElementById('activity')?.textContent === 'Session ended' ||
        document.getElementById('issue'),
    )
    await stopped
    await a.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => r())))
    assert.equal(a.workers().length, 0)
    assert.ok(workers >= 3)
  },
)

test(
  'a volunteer closing the tab while holding a detail causes an automatic handoff and no score change',
  { timeout: 35_000 },
  async (t) => {
    const browser = await launch()
    t.after(() => browser.close())
    const f = await fixture(browser)
    t.after(() => f.close())
    await f.host.selectOption('#size', '256')
    const a = await f.page(),
      b = await f.page()
    await Promise.all([a.goto(f.join), b.goto(f.join)])
    await Promise.all([a.click('#join'), b.click('#join')])
    await f.host.waitForFunction(() => document.querySelector('#ready')?.textContent?.startsWith('2 '))
    await f.host.click('#start')
    await f.host.waitForSelector('#picture[data-coverage="1"]')
    await f.host.waitForFunction(() => document.querySelector('#total')?.textContent === '2')
    await f.host.click('#freeze')
    await f.host.selectOption('#members', await a.locator('#badge').innerText())
    await f.host.click('#zoom')
    await a.waitForSelector('#release:visible')
    const score = f.room.stats.samples
    assert.equal(await f.host.locator('#detail').isVisible(), false)
    await a.close()
    await f.host.waitForSelector('#detail-ready:visible')
    const next = await b.locator('#badge').innerText()
    assert.equal(await f.host.locator('#detail-ready').innerText(), 'Automatic handoff · ' + next)
    assert.equal(f.room.stats.samples, score)
  },
)

test(
  'plausible wrong pixels are detected outside the score and withdraw the public result',
  { timeout: 35_000 },
  async (t) => {
    const browser = await launch()
    t.after(() => browser.close())
    const f = await fixture(browser)
    t.after(() => f.close())
    const a = await f.page()
    await a.addInitScript(() => {
      // Emulate a faulty renderer, preserving the genuine job header and RGBE byte length.
      const original = WebSocket.prototype.send
      WebSocket.prototype.send = function (data) {
        if (data instanceof Uint8Array) {
          data = new Uint8Array(data)
          if (data instanceof Uint8Array) data.fill(0, 2 + data[0] * 256 + data[1])
        }
        original.call(this, data)
      }
    })
    await a.goto(f.join)
    await a.click('#join')
    await f.host.click('#start')
    await a.waitForFunction(() => Number(document.querySelector('#credited')?.textContent) > 0)
    // Cross the threshold for two complete non-overlapping rate windows.
    await f.host.waitForFunction(() => document.querySelector('#timer')?.textContent === '49s', null, {
      timeout: 16000,
    })
    await f.host.click('#end')
    await f.host.waitForSelector('#results-link[href]')
    await f.host.waitForSelector('[data-verdict="withdrawn"]')
    const href = (await f.host.locator('#results-link').getAttribute('href'))!
    const p = await f.page()
    await p.goto(href)
    await p.waitForSelector('[data-verdict="withdrawn"]')
    assert.equal(await f.host.locator('#compare').isVisible(), false)
    assert.equal(f.room.verdict, 'withdrawn')
  },
)

test(
  'the relay enforces the wall clock even if the client does not report expiry',
  { timeout: 25_000 },
  async (t) => {
    const browser = await launch()
    t.after(() => browser.close())
    const f = await fixture(browser)
    t.after(() => f.close())
    const p = await f.page()
    await p.goto(f.join)
    await p.click('#join')
    await f.host.waitForSelector('#start:enabled')
    const stopped = Promise.all(p.workers().map((w) => w.waitForEvent('close', { timeout: 2500 })))
    f.jump(90_100)
    await p.waitForSelector('#join')
    assert.equal(await p.locator('#hello').innerText(), 'Time’s up')
    await stopped
    assert.equal(p.workers().length, 0)
    await f.host.waitForSelector('#start:disabled')
    await p.click('#join')
    await f.host.waitForSelector('#start:enabled')
  },
)

test(
  'personal picture contains only acknowledged pixels and stays available after freeze',
  { timeout: 30_000 },
  async (t) => {
    const browser = await launch()
    t.after(() => browser.close())
    const f = await fixture(browser)
    t.after(() => f.close())
    const a = await f.page()
    await a.goto(f.join)
    await a.check('#light')
    await a.click('#join')
    await f.host.waitForSelector('#start:enabled')
    await a.waitForSelector('#map-toggle', { timeout: 2500 })
    await f.host.click('#start')
    await a.waitForFunction(() => Number(document.querySelector('#credited')?.textContent) > 2)
    await f.host.click('#freeze')
    await a.waitForSelector('#grid[data-view="pixels"]')
    const mine = await a.locator('#grid').evaluate((el: HTMLCanvasElement) => el.toDataURL())
    await a.click('#map-toggle')
    await a.waitForSelector('#grid[data-view="map"]')
    const map = await a.locator('#grid').evaluate((el: HTMLCanvasElement) => el.toDataURL())
    assert.notEqual(mine, map)
    await a.click('#map-toggle')
    await a.waitForSelector('#grid[data-view="pixels"]')
    const again = await a.locator('#grid').evaluate((el: HTMLCanvasElement) => el.toDataURL())
    assert.equal(mine, again)
    assert.equal(Number(await a.locator('#credited').innerText()), f.room.stats.count)
  },
)

test(
  'presenter reload closes a live room as interrupted and stops everyone',
  { timeout: 35_000 },
  async (t) => {
    const browser = await launch()
    t.after(() => browser.close())
    const f = await fixture(browser)
    t.after(() => f.close())
    const phone = await f.page(),
      viewer = await f.page()
    await phone.goto(f.join)
    await viewer.goto(f.screen)
    await viewer.waitForSelector('#audience-code')
    await phone.click('#join')
    await f.host.click('#start')
    await phone.waitForFunction(() => Number(document.querySelector('#credited')?.textContent) > 0)
    const rendering = phone.workers()
    assert.ok(rendering.length > 0, 'The contributor must have a live worker before the interruption')
    // The DOM notice and the browser's worker-close events travel on separate channels.
    // Listen before reloading, and require termination independently of the notice.
    const stopped = rendering.map((worker) => worker.waitForEvent('close', { timeout: 2500 }))
    await Promise.all([...stopped, f.host.reload()])
    const next = await f.host.innerText('#code:not(:empty)')
    assert.notEqual(next, f.room.code)
    for (const page of [phone, viewer]) {
      await page.waitForSelector('#issue', { timeout: 3000 })
      assert.match(await page.innerText('#issue'), /host|presenter/i)
      assert.equal(page.workers().length, 0)
    }
    assert.equal(f.app.results.size, 0)
    assert.equal(f.app.rooms.has(f.room.code), false)
  },
)

test(
  'the Wi-Fi result keeps guests on a working download and gives the presenter a new room',
  { timeout: 35_000 },
  async (t) => {
    const browser = await launch()
    const app = createApp({ wifiAddress: '127.0.0.1' })
    app.server.listen(0, '127.0.0.1')
    await once(app.server, 'listening')
    t.after(async () => {
      await browser.close()
      app.close()
    })
    const addr = app.server.address()
    assert(addr && typeof addr !== 'string')
    const url = 'http://127.0.0.1:' + addr.port
    const host = await browser.newPage()
    const guest = await browser.newPage()
    await host.goto(url + '/studio')
    await host.click('#wifi')
    await host.click('#wifi-start')
    await host.waitForSelector('#wifi-stop:visible')
    const invite = await readQR(host)
    await guest.goto(invite)
    await guest.click('#join')
    await host.click('#start')
    await guest.waitForFunction(() => Number(document.querySelector('#credited')?.textContent) > 1)
    await host.click('#end')
    await guest.click('#guest-result')
    await guest.waitForSelector('#save[href]')
    assert.equal(await guest.getByRole('link', { name: 'New room' }).count(), 0)
    const res = await guest.request.get(await guest.locator('#save').evaluate((a: HTMLAnchorElement) => a.href))
    assert.equal(res.headers()['content-type'], 'image/png')
    const link = await host.getAttribute('#results-link[href]', 'href')
    assert.equal(new URL(link!).origin, url)
    await host.goto(link!)
    await host.getByRole('link', { name: 'New room' }).click({ timeout: 3000 })
    await host.waitForSelector('#code:not(:empty)', { timeout: 3000 })
  },
)

test(
  'changing models or starting another trial invalidates a previous baseline',
  { timeout: 75_000 },
  async (t) => {
    const browser = await launch()
    t.after(() => browser.close())
    const f = await fixture(browser)
    t.after(() => f.close())
    const p = f.host
    await p.selectOption('#mode', 'trial')
    await p.click('#solo-open')
    await p.click('#solo-start')
    await p.waitForSelector('#solo-done', { timeout: 45_000 })
    await p.click('#solo-done')
    assert.match(await p.innerText('#run-help'), /Solo saved/)
    await p.selectOption('#model-select', 'knot')
    assert.doesNotMatch(await p.innerText('#run-help'), /Solo saved/)
    await p.click('#solo-open')
    for (const selector of ['#solo-art', '#solo-stats', '#solo-save', '#solo-done'])
      assert.equal(await p.isVisible(selector), false, selector)
    assert.equal(await p.innerText('#solo-start'), 'Run 15s solo')
    await p.click('#solo-start')
    await p.waitForFunction(() => document.querySelector('#solo-start')?.textContent === 'Cancel')
    await p.click('#solo-start')
    await p.waitForFunction(() => document.querySelector('#solo-start')?.textContent === 'Run again')
    assert.equal(await p.isVisible('#solo-done'), false)
    await p.click('#solo-close')
    assert.doesNotMatch(await p.innerText('#run-help'), /Solo saved/)
  },
)

test('desktop launcher reopens the existing loopback server at a valid URL', async (t) => {
  const app = createApp()
  t.after(() => app.close())
  app.server.listen(0, '127.0.0.1')
  await once(app.server, 'listening')
  const addr = app.server.address()
  if (!addr || typeof addr === 'string') throw Error('Missing server address')
  const origin = 'http://127.0.0.1:' + addr.port
  const windows = process.platform === 'win32'
  const { stdout } = await promisify(execFile)(
    windows ? process.env.ComSpec || 'cmd.exe' : process.execPath,
    windows
      ? ['/d', '/c', '.\\Start-CrowdCompute.cmd']
      : ['--experimental-strip-types', 'server/start.ts', '--desktop'],
    {
      windowsHide: true,
      timeout: 6000,
      env: {
        ...process.env,
        PORT: windows ? '' : String(addr.port),
        CROWD_LOCAL_PORT: String(addr.port),
        HOST: '127.0.0.1',
        TLS_KEY: '',
        TLS_CERT: '',
        CROWD_ORIGIN: '',
        CROWD_NO_OPEN: '1',
      },
    },
  )
  assert.equal(stdout.trim(), 'CrowdCompute is already running at ' + origin)
  assert.ok((await fetch(origin + '/api/health')).ok)
})

test(
  'a failed PNG request is retried on both the projector and the shared result',
  { timeout: 35000 },
  async (t) => {
    const browser = await launch()
    t.after(() => browser.close())
    const f = await fixture(browser)
    t.after(() => f.close())
    await f.host.selectOption('#size', '256')
    const a = await f.page()
    await a.goto(f.join)
    await a.click('#join')
    await f.host.click('#start')
    await f.host.waitForSelector('#picture[data-coverage="1"]')
    await f.host.click('#end')
    const link = await f.host.locator('#results-link[href]').getAttribute('href')
    assert.ok(link)
    const checks = await Promise.all(
      [f.screen, link].map(async (url) => {
        const p = await f.page()
        let requests = 0
        await p.route('**/api/result/*/image', async (route) => {
          if (++requests === 1) return route.fulfill({ status: 503, headers: { 'Cache-Control': 'no-store' } })
          return route.continue()
        })
        await p.goto(url)
        await p.waitForFunction(
          (isResult) => {
            if (isResult) return !!document.querySelector<HTMLImageElement>('#result-image')?.naturalWidth
            const c = document.querySelector<HTMLCanvasElement>('#picture')
            return c && c.width === 256 && c.getContext('2d')!.getImageData(0, 0, 1, 1).data[3] === 255
          },
          url === link,
          { timeout: 5500 },
        )
        return requests
      }),
    )
    assert.deepEqual(checks, [2, 2])
  },
)

test('a frozen volunteer can release a close-up without fetching a new worker', async (t) => {
  const browser = await launch()
  t.after(() => browser.close())
  const f = await fixture(browser)
  t.after(() => f.close())
  await f.host.selectOption('#size', '256')
  const phone = await f.page()
  await phone.goto(f.join)
  await phone.click('#join')
  await f.host.click('#start')
  await f.host.waitForSelector('#picture[data-coverage="1"]')
  // Simulate a slow resource load after calibration. Keep the live socket up.
  await phone.route('**/assets/*.js', (route) => route.abort())
  // Advance at the next refill request, when the previous batch is settled.
  // Jumping mid-batch would expire its lease and test reassignment instead.
  const receive = f.room.guestMessage.bind(f.room)
  f.room.guestMessage = (socket, message, now) => {
    if (message.t === 'pull') {
      f.room.guestMessage = receive
      f.jump(60_000)
    }
    receive(socket, message, now)
  }
  await f.host.waitForSelector('#phase.drain')
  await f.host.click('#freeze')
  await f.host.click('#zoom')
  await phone.waitForSelector('#release:visible', { timeout: 3500 })
  await phone.click('#release')
  await f.host.waitForSelector('#detail-ready:visible')
  const stopped = phone.workers().map((worker) => worker.waitForEvent('close', { timeout: 2500 }))
  await f.host.click('#end')
  await Promise.all(stopped)
  assert.equal(phone.workers().length, 0)
})

test(
  'an unanswered invitation retries once, before consent and without starting a worker',
  { timeout: 28_000 },
  async (t) => {
    const browser = await launch()
    t.after(() => browser.close())
    const f = await fixture(browser)
    t.after(() => f.close())
    const phone = await f.page()
    let connections = 0
    phone.on('websocket', () => connections++)
    // Lose only the first enter message, while keeping its transport open.
    await phone.addInitScript(() => {
      const Socket = WebSocket
      let drop = true
      window.WebSocket = class extends Socket {
        override send(data: Parameters<WebSocket['send']>[0]) {
          if (drop && typeof data === 'string' && JSON.parse(data).t === 'enter') {
            drop = false
            return
          }
          super.send(data)
        }
      }
    })
    await phone.goto(f.join)
    await phone.waitForSelector('#join:visible', { timeout: 13_000 })
    assert.equal(connections, 2)
    assert.equal(phone.workers().length, 0)
    assert.equal(f.room.audience, 1)
    await phone.click('#join')
    await f.host.waitForSelector('#start:enabled')
    await phone.click('#stop')
    await phone.waitForSelector('#join')
    assert.equal(connections, 2)
  },
)
