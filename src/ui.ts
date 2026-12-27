import type { RoomState, Scene, Verdict } from './shared.ts'

export const $ = <E extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<E>(selector)!
export const button = (id: string) => $<HTMLButtonElement>('#' + id)
export const input = (id: string) => $<HTMLInputElement>('#' + id)
export const canvas = (id: string) => $<HTMLCanvasElement>('#' + id)
export const show = (el: HTMLElement, open: boolean) => {
  el.hidden = !open
}
export const set = (selector: string, value: string | number) => {
  const element = $(selector)
  if (element && element.textContent !== String(value)) element.textContent = String(value)
}
export const format = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 0 })
export const compact = (n: number) =>
  new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(n)
export const percent = (fraction: number) => (fraction === 1 ? '100%' : Math.floor(1000 * fraction) / 10 + '%')
export const seconds = (ms: number) => Math.max(0, Math.ceil(ms / 1000)) + 's'
export const verdictText = (v: Verdict) =>
  ({ provisional: 'Provisional', passed: 'Spot checks passed', withdrawn: 'Withdrawn' })[v]
export const icons = {
  mesh: 'M12 2 3 7v10l9 5 9-5V7ZM3 7l9 5 9-5m-9 5v10M7.5 4.5l9 5v10m0-15-9 5v10M3 12l9 5 9-5',
  sphere: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Zm-6-5c4 4 2 10-3 11m6-7-7 7',
  plus: 'M12 5v14M5 12h14',
  enter: 'M20 4v9H4m5-5-5 5 5 5',
  close: 'M6 6l12 12M6 18 18 6',
  info: 'M12 17v-5m0-4h.01M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Z',
  play: 'M6 3l14 9-14 9z',
  stop: 'M5 5h14v14H5z',
  pause: 'M7 5v14m10-14v14',
  users:
    'M15 20v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M12 7.5a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0ZM16 4a3.6 3.6 0 0 1 0 7m2 3a4 4 0 0 1 4 4v2',
  copy: 'M8 8h12v13H8zM4 16H3V3h12v1',
  screen: 'M3 4h18v13H3ZM12 17v4m-4 0h8',
  clock: 'M20 14a8 8 0 1 1-16 0 8 8 0 1 1 16 0ZM12 14l3-4m-5-8h4m4 6 2-2',
  cell: 'M7 2h10a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1zm4 16h2',
  grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  expand: 'M8 3H3v5M16 3h5v5M8 21H3v-5m13 5h5v-5',
  pop: 'M10 5H4v15h15v-6M14 4h6v6m0-6L9 15',
  back: 'M20 12H4m7 7-7-7 7-7',
  arrow: 'M4 12h16m-7-7 7 7-7 7',
  check: 'M4 12l5 5L20 6',
  download: 'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5',
  eye: 'M2 12q10-16 20 0-10 16-20 0Zm13 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  focus: 'M3 8V3h5m8 0h5v5m0 8v5h-5m-8 0H3v-5m13-4a4 4 0 1 1-8 0 4 4 0 1 1 8 0Z',
  bolt: 'M13 2 4 14h7l-1 8 10-13h-7z',
  warn: 'M12 3 2 21h20ZM12 10v4m0 3h.01',
  layers: 'm2 7 10-5 10 5-10 5ZM2 12l10 5 10-5M2 17l10 5 10-5',
}
export const icon = (key: keyof typeof icons) =>
  `<svg aria-hidden="true" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linejoin="round" stroke-linecap="round"><path d="${icons[key]}"/></svg>`
export const brand = `<a class="brand" href="/" aria-label="CrowdCompute home"><img src="/cube.svg" alt="" width="32" height="34">CrowdCompute</a>`
export const lights = (color: Scene['color']) =>
  `<div class="lights" role="group" aria-label="Scene lighting">${(['amber', 'cyan', 'violet'] as const).map((c) => `<button type="button" class="swatch" title="${c}" data-color="${c}" aria-label="${c} lighting" aria-pressed="${color === c}"><span></span></button>`).join('')}</div>`
export function bindLights(change: (color: Scene['color']) => void) {
  const options = document.querySelectorAll<HTMLButtonElement>('.swatch')
  options.forEach(
    (btn) =>
      (btn.onclick = () => {
        options.forEach((other) => other.setAttribute('aria-pressed', String(other === btn)))
        change(btn.dataset.color as Scene['color'])
      }),
  )
}
let timeout = 0
export function toast(message: string) {
  const bar = $('.toast')
  bar.textContent = message
  bar.hidden = false
  clearTimeout(timeout)
  timeout = window.setTimeout(() => {
    bar.hidden = true
  }, 4200)
}
export function problem(message: string) {
  $('#app').innerHTML =
    `<section class="centered">${brand}<h1>Connection closed</h1><p id="issue"></p><div class="actions"><a class="btn" href="/">Back home</a><button id="retry" class="primary">Try again</button></div></section>`
  set('#issue', message)
  button('retry').onclick = () => location.reload()
}
export function download(href: string, name: string) {
  const a = document.createElement('a')
  a.href = href
  a.download = name
  a.click()
}
export async function copy(value: string) {
  try {
    await navigator.clipboard.writeText(value)
    toast('Link copied')
  } catch {
    window.prompt('Copy this link', value)
  }
}
export function socket(path: 'guest' | 'host') {
  const w = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/' + path)
  w.binaryType = 'arraybuffer'
  return w
}
// A network can silently lose an opening handshake. Replace it only before
// the first server message. Never repeat an admitted guest's Join or a live job.
export function guardOpening(ws: WebSocket, replace: (next: WebSocket) => void, retry = true) {
  const { onopen, onmessage, onclose } = ws
  const timer = window.setTimeout(reopen, 8500)
  function settle() {
    clearTimeout(timer)
    ws.removeEventListener('message', settle, true)
    window.removeEventListener('pagehide', settle)
    ws.onclose = onclose
  }
  function reopen() {
    settle()
    ws.onopen = ws.onmessage = ws.onclose = null
    ws.close()
    if (!retry) return onclose?.call(ws, new CloseEvent('close'))
    const next = new WebSocket(ws.url)
    next.binaryType = ws.binaryType
    next.onopen = onopen
    next.onmessage = onmessage
    next.onclose = onclose
    replace(next)
    guardOpening(next, replace, false)
  }
  ws.onclose = (event) => {
    if (event.code === 1006 && retry) return reopen()
    settle()
    onclose?.call(ws, event)
  }
  ws.addEventListener('message', settle, true)
  window.addEventListener('pagehide', settle)
}
export function send(ws: WebSocket, msg: object) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg))
}
export function setCanvas(c: HTMLCanvasElement, width: number, height: number) {
  if (c.width !== width) c.width = width
  if (c.height !== height) c.height = height
  return c.getContext('2d')!
}
export function draw(
  c: HTMLCanvasElement,
  width: number,
  height: number,
  data: Uint8ClampedArray<ArrayBuffer>,
) {
  setCanvas(c, width, height).putImageData(new ImageData(data, width, height), 0, 0)
}
export function applyStats(state: RoomState) {
  const { stats, phase } = state
  const settled = phase === 'ended' || phase === 'frozen'
  set('#active', settled ? stats.total : stats.active)
  set('#active-title', settled ? (stats.total === 1 ? 'Contributor' : 'Contributors') : 'Active now')
  set('#total', stats.total)
  set('#total-label', stats.total === 1 ? 'contributing session' : 'contributing sessions')
  set(
    '#rate',
    settled
      ? compact(stats.samples / Math.max(0.001, stats.ms / 1000))
      : stats.ms < 5000
        ? 'Warming up'
        : compact(stats.rate),
  )
  set('#rate-title', settled ? 'Avg. samples/s' : 'Samples/s · 5s')
  set('#coverage', percent(stats.coverage))
  set('#coverage-title', stats.coverage === 1 ? stats.spp.toFixed(1) + ' samples/pixel' : 'Coverage')
  set('#work', format(stats.samples))
  set('#status', verdictText(state.verdict))
  if ($('#status')) $('#status').dataset.verdict = state.verdict
  if ($('#picture')) $('#picture').dataset.coverage = String(stats.coverage)
}
export const meters = `<div class="meters">
  <div><strong id="active">0</strong><small id="active-title">Active now</small></div>
  <div><strong id="rate">Warming up</strong><small id="rate-title">Samples/s · 5s</small></div>
  <div><strong id="coverage">0%</strong><small id="coverage-title">Coverage</small></div>
</div>`

export function fullscreen() {
  if (document.fullscreenElement) void document.exitFullscreen()
  else if (document.documentElement.requestFullscreen)
    void document.documentElement
      .requestFullscreen()
      .catch(() => toast('Use your browser’s full screen command.'))
  else toast('Use your browser’s full screen command.')
}
