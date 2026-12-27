import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Browser, Page } from 'playwright'
import { PNG } from 'pngjs'
import jsQR from 'jsqr'

export async function launch(engine = 'chrome'): Promise<Browser> {
  if (!process.env.PLAYWRIGHT_BROWSERS_PATH && existsSync('artifacts/browsers'))
    process.env.PLAYWRIGHT_BROWSERS_PATH = resolve('artifacts', 'browsers')
  const { chromium, firefox, webkit } = await import('playwright')
  if (engine === 'webkit') return webkit.launch()
  if (engine === 'firefox') return firefox.launch()
  return chromium.launch({
    channel: engine === 'chromium' ? undefined : engine === 'edge' ? 'msedge' : 'chrome',
  })
}

export async function readQR(page: Page, selector = '#room-qr') {
  await page.waitForFunction((s) => document.querySelector<HTMLCanvasElement>(s)?.width === 400, selector)
  const { data, width, height } = PNG.sync.read(await page.locator(selector).screenshot())
  const result = jsQR(new Uint8ClampedArray(data), width, height)
  if (!result) throw Error('Unreadable QR code')
  return result.data
}
