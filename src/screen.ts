import QRCode from 'qrcode'
import {
  $,
  applyStats,
  brand,
  button,
  canvas,
  copy,
  draw,
  fullscreen,
  icon,
  meters,
  seconds,
  set,
  show,
  toast,
} from './ui.ts'
import { durations, type RoomState } from './shared.ts'

export function qr(target: HTMLCanvasElement, url: string) {
  QRCode.toCanvas(target, url, {
    width: 400,
    margin: 4,
    errorCorrectionLevel: 'M',
    color: { dark: '#0a0c10', light: '#ffffff' },
  }).catch(() => {
    show(target, false)
    toast('QR unavailable. Use the link below.')
  })
}

export const projection = `<section class="projection" hidden>
  <header class="stage-head">
    <div class="phase-block"><b id="phase">Waiting</b><span id="timer"></span></div>
    ${meters}
    <button id="join-badge" title="Show invite link"><span id="invite-label">Room</span><b id="join-code"></b></button>
    <button class="text icon-btn" id="full" aria-label="Full screen" title="Full screen">${icon('expand')}</button>
  </header>
  <div id="frame">
    <div id="glass">
      <canvas id="picture" aria-label="Shared rendering canvas"></canvas>
      <canvas id="highlights" aria-hidden="true"></canvas>
      <div id="spot" hidden></div>
      <div id="waiting" hidden>Waiting for the first tile</div>
      <div id="zoom-window" hidden>
        <strong id="zoom-title"></strong>
        <div class="detail-box"><canvas id="detail" width="64" height="64" hidden></canvas><span id="hold-note"></span></div>
        <small id="detail-ready" hidden>Released by volunteer</small>
      </div>
    </div>
  </div>
  <div id="footnote"><span><b id="total">0</b> <span id="total-label">contributing sessions</span></span><span id="quality"></span><span><b id="work">0</b> pixel samples</span></div>
</section>
<dialog id="invite-dialog" aria-labelledby="invitation">
  <button id="invite-close" class="text close" aria-label="Close">${icon('close')}</button>
  <h2 id="invitation">Join this room</h2>
  <p class="meta" id="invite-local" hidden>This link only works on the presenter’s computer.</p>
  <canvas id="invite-qr" class="qr"></canvas><a id="invite-url" class="mono" target="_blank" rel="noopener"></a>
  <button id="invite-copy" class="full">${icon('copy')}Copy link</button>
</dialog>`

export const localOnly = (url: string) => ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)
export function wireScreen(code: string, invite: string) {
  set('#join-code', code)
  button('full').onclick = fullscreen
  const dialog = $<HTMLDialogElement>('#invite-dialog')
  button('invite-close').onclick = () => dialog.close()
  const link = $<HTMLAnchorElement>('#invite-url')
  link.href = invite
  set('#invite-url', invite)
  show($('#invite-local'), localOnly(invite))
  button('join-badge').onclick = () => {
    qr(canvas('invite-qr'), link.href)
    dialog.showModal()
  }
  button('invite-copy').onclick = () => copy(link.href)
}
export function displayState(state: RoomState) {
  applyStats(state)
  const { phase, config, stats } = state
  const mode = config.mode
  const phaseName = {
    lobby: 'Lobby',
    render: mode === 'finite' ? 'Four passes' : mode === 'trial' ? 'Room trial' : 'Live',
    drain: 'Settling',
    frozen: 'Frozen',
    ended: 'Finished',
  }
  set('#phase', phaseName[phase])
  $('#phase').className = phase
  set(
    '#timer',
    phase === 'render'
      ? seconds(durations[mode] - stats.ms)
      : phase === 'drain'
        ? seconds(65_000 - stats.ms)
        : phase === 'lobby'
          ? ''
          : (stats.ms / 1000).toFixed(1) + 's',
  )
  set(
    '#quality',
    stats.interrupted
      ? 'Interrupted'
      : stats.coverage === 1
        ? (mode === 'finite' && stats.spp < 32 ? 'Incomplete · ' : '') + stats.spp.toFixed(1) + ' samples/pixel'
        : (phase === 'ended' || phase === 'frozen' ? 'Incomplete · ' : '') +
          config.scene.width +
          ' × ' +
          config.scene.height,
  )
  const closed = phase !== 'render' && phase !== 'lobby'
  set('#invite-label', state.result ? 'Result' : closed ? 'Room' : 'Join')
  const link = $<HTMLAnchorElement>('#invite-url')
  if (state.result && link.pathname !== '/result/' + state.result) {
    link.pathname = '/result/' + state.result
    set('#invite-url', link.href)
    set('#invitation', 'Share the render')
    set('#join-code', 'View QR')
    button('join-badge').title = 'Show result link'
    if ($<HTMLDialogElement>('#invite-dialog').open) qr(canvas('invite-qr'), link.href)
  }
  show($('#waiting'), !stats.count)
  set('#waiting', closed ? 'No tiles received' : 'Waiting for the first tile')
  if ($('#spot')) {
    set('#spot', state.spotlight ? 'Contributed by ' + state.spotlight : '')
    show($('#spot'), !!state.spotlight)
  }
}
type Focus = { badge: string; x: number; y: number; automatic: boolean }
export function focusDetail(m: Focus, width: number) {
  $('#zoom-window').classList.toggle('on-left', m.x > width * 0.6)
  show($('#zoom-window'), true)
  show($('#hold-note'), true)
  show($('#detail-ready'), false)
  show(canvas('detail'), false)
  set('#zoom-title', (m.automatic ? 'Reassigned to ' : 'Close-up by ') + m.badge)
  set('#hold-note', 'Rendering 4× detail…')
}
export function showDetail(h: Pick<Focus, 'badge' | 'automatic'>, rgba: Uint8ClampedArray<ArrayBuffer>) {
  draw(canvas('detail'), 64, 64, rgba)
  show(canvas('detail'), true)
  show($('#hold-note'), false)
  show($('#detail-ready'), true)
  set('#detail-ready', (h.automatic ? 'Automatic handoff · ' : 'Released by ') + h.badge)
}

export const waitingRoom = `<div class="audience-lobby">
  ${brand}<h1>Join the render</h1>
  <canvas class="qr" id="projector-qr"></canvas>
  <div id="audience-code"></div>
  <p id="audience-url"></p>
  <p id="projector-local" hidden>Local preview. Enable sharing on the presenter’s computer to invite phones.</p>
  <b id="ready-count">Waiting for volunteers</b>
</div>`
