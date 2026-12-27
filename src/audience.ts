import { waitForResult } from './recovery.ts'
import { decode, type RoomState, type Summary, type Verdict } from './shared.ts'
import {
  $,
  brand,
  button,
  canvas,
  compact,
  format,
  guardOpening,
  icon,
  percent,
  problem,
  send,
  set,
  setCanvas,
  show,
  socket,
  verdictText,
} from './ui.ts'
import {
  displayState,
  focusDetail,
  localOnly,
  projection,
  qr,
  showDetail,
  waitingRoom,
  wireScreen,
} from './screen.ts'

// A successful metadata response does not guarantee that the separate PNG
// request succeeded. Retry it independently, including after the last room event.
async function loadImage(img: HTMLImageElement, url: string) {
  for (const wait of [0, 600, 1500, 3200]) {
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait))
    img.src = url
    try {
      await img.decode()
      return true
    } catch {
      img.removeAttribute('src')
    }
  }
  return false
}

export function audience(route: 'screen' | 'watch' | 'result', code: string) {
  if (route === 'result') return result(code)
  const screen = route === 'screen'
  document.title = (screen ? 'Projector' : 'Watch') + ' · CrowdCompute'
  $('#app').innerHTML = `<section class="spectator">${waitingRoom}${projection}
    <footer class="row spread watching" ${screen ? 'hidden' : ''}>
      <span class="meta">${icon('eye')} Watching only</span>
      <a id="switch" class="btn primary" href="/r/${code}">Join the render</a>
    </footer>
    <div id="finished" hidden><span id="status"></span><a class="btn primary" id="result-page" hidden>View result</a></div>
  </section>`
  let ws = socket('guest')
  let closed = false,
    failure = '',
    serial = 0
  let latest: RoomState | undefined
  let finalImage = false,
    width = 0
  set('#audience-code', code)
  function invite(base: string) {
    const url = base + '/r/' + code
    wireScreen(code, url)
    set('#audience-url', new URL(base).host)
    show($('#projector-local'), localOnly(base))
    qr(canvas('projector-qr'), url)
  }
  function update(s: RoomState) {
    latest = s
    const lobby = s.phase === 'lobby'
    closed = s.phase === 'ended'
    width = s.config.scene.width
    if (closed) show($('#zoom-window'), false)
    show($('.audience-lobby'), lobby)
    show($('.projection'), !lobby)
    show($('#switch'), lobby || s.phase === 'render')
    set('#ready-count', s.ready + ' ready')
    displayState(s)
    show($('#finished'), closed || s.phase === 'frozen')
    if (s.result && !finalImage) {
      finalImage = true
      serial++
      const img = new Image()
      void loadImage(img, '/api/result/' + s.result + '/image').then((loaded) => {
        if (loaded) setCanvas(canvas('picture'), img.naturalWidth, img.naturalHeight).drawImage(img, 0, 0)
        else finalImage = false
      })
      $<HTMLAnchorElement>('#result-page').href = '/result/' + s.result
      show($('#result-page'), true)
    }
  }
  ws.onopen = () => send(ws, { t: 'enter', code, role: 'screen' })
  ws.onmessage = (event) => {
    if (event.data instanceof ArrayBuffer) {
      const msg = decode(new Uint8Array(event.data))
      if (msg?.header.t === 'closeup' && !closed && msg.data.length === 64 * 64 * 4) {
        focusDetail(msg.header, width)
        showDetail(msg.header, new Uint8ClampedArray(msg.data))
        return
      }
      if (msg?.header.t !== 'preview' || finalImage) return
      const n = ++serial
      const img = new Image()
      img.onload = () => {
        if (serial === n) setCanvas(canvas('picture'), img.width, img.height).drawImage(img, 0, 0)
        URL.revokeObjectURL(img.src)
      }
      img.onerror = () => URL.revokeObjectURL(img.src)
      img.src = URL.createObjectURL(new Blob([new Uint8Array(msg.data)], { type: 'image/jpeg' }))
      return
    }
    const m = JSON.parse(event.data)
    if (m.t === 'welcome' || m.t === 'invite') invite(m.base)
    if (m.t === 'welcome' || m.t === 'state') update(m.state)
    if (m.t === 'focus') {
      show($('#spot'), false)
      focusDetail(m, width)
    }
    if (m.t === 'holding') set('#hold-note', 'Waiting for Release…')
    if (m.t === 'unavailable') set('#hold-note', 'No contributor available')
    if (m.t === 'error') failure = m.message
  }
  ws.onclose = () => {
    if (latest?.reserved && !latest.result) {
      const frozen = latest
      const id = latest.reserved
      update({ ...frozen, phase: 'ended' })
      set('#status', 'Waiting for the shared result…')
      void waitForResult(id).then((result) => {
        if (result) update({ ...frozen, ...result, phase: 'ended', result: id })
        else set('#status', 'Ask the presenter for the result link.')
      })
      return
    }
    if (!closed) problem(failure || 'The host has left the room.')
  }
  guardOpening(ws, (next) => {
    ws = next
  })
  window.addEventListener('pagehide', () => ws.close())
}

function result(id: string) {
  document.title = 'Room result · CrowdCompute'
  const url = '/api/result/' + id
  $('#app').innerHTML = `<section class="published">
    <header class="top">${brand}<a id="new-room" class="btn" href="/studio" hidden>New room</a></header>
    <div id="public-data" hidden>
      <div class="row spread"><h1>Our render</h1><span class="chip" id="status"></span></div>
      <img id="result-image" alt="Image rendered by this room">
      <div id="published-stats" class="row spread">
        <span><b id="sessions"></b><span id="sessions-label">Contributors</span></span>
        <span><b id="percent"></b>Coverage</span>
        <span><b id="samples"></b>Pixel samples</span>
        <span><b id="mean"></b>Samples/pixel</span>
      </div>
      <div class="result-actions row spread"><p id="lifetime"></p>
        <a class="btn primary" id="save" download="CrowdCompute.png">${icon('download')}Save PNG</a>
      </div>
      <p id="result-note" class="meta"></p>
    </div>
    <p id="loading" role="status">Loading result…</p>
  </section>`
  let received = false
  async function poll() {
    try {
      const res = await fetch(url, { cache: 'no-store' })
      if (res.status === 404) {
        show($('#public-data'), false)
        show($('#loading'), true)
        set(
          '#loading',
          'This result expired or the host’s relay went offline. Results are available for 15 minutes.',
        )
        return
      }
      if (!res.ok) throw Error()
      const data: { stats: Summary; verdict: Verdict; remaining: number; mode: string } = await res.json()
      const { stats, verdict, remaining } = data
      const guestOnly = res.headers.get('X-CrowdCompute-Access') === 'guest'
      show($('#new-room'), !guestOnly)
      if (guestOnly) $('.brand').removeAttribute('href')
      set('#status', verdictText(verdict))
      $('#status').dataset.verdict = verdict
      const incomplete = stats.coverage < 1 || (data.mode === 'finite' && stats.spp < 32)
      set('#sessions', stats.total)
      set('#sessions-label', stats.total === 1 ? 'Contributor' : 'Contributors')
      set('#percent', percent(stats.coverage))
      set('#samples', compact(stats.samples))
      $('#samples').title = format(stats.samples)
      set('#mean', stats.spp.toFixed(1))
      set(
        '#result-note',
        (stats.interrupted ? 'Interrupted. ' : '') +
          (incomplete ? 'Incomplete render. ' : '') +
          (verdict === 'passed'
            ? 'Selected tiles matched an independent CPU render.'
            : verdict === 'withdrawn'
              ? 'Image verification failed. Performance comparisons have been withdrawn.'
              : 'Independent checks are pending. This result is provisional.') +
          ' Contributors are browser sessions.',
      )
      set('#lifetime', 'Link expires in ' + Math.ceil(remaining / 60_000) + ' min')
      if (!received) {
        const img = $<HTMLImageElement>('#result-image')
        if (!(await loadImage(img, url + '/image'))) throw Error('Could not load this image')
        $<HTMLAnchorElement>('#save').href = img.src
        received = true
      }
      show($('#public-data'), true)
      show($('#loading'), false)
      setTimeout(poll, Math.max(200, Math.min(remaining, verdict === 'provisional' ? 1400 : 15_000)))
    } catch {
      show($('#loading'), true)
      set('#loading', 'Lost contact with the relay. Retrying…')
      setTimeout(poll, 4000)
    }
  }
  void poll()
}
