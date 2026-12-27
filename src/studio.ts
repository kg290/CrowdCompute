import {
  $,
  button,
  canvas,
  download,
  draw,
  icon,
  lights,
  brand,
  compact,
  format,
  input,
  percent,
  set,
  show,
  toast,
} from './ui.ts'
import { models, type Config, type Scene, type Summary } from './shared.ts'
import type { Evidence } from './evidence.ts'
import { projection } from './screen.ts'
import { library } from './models.ts'
import { solo } from './solo.ts'

export const studio = (color: Scene['color']) => `
<section id="setup">
  <header class="top">${brand}<nav>
    <a id="project" class="text btn" target="_blank" rel="noopener">${icon('screen')}Projector view ${icon('pop')}</a>
  </nav></header>
  <div class="lobby">
    <div class="invite-block">
      <h1>Invite the room</h1>
      <div id="pair">
        <canvas class="qr" id="room-qr" aria-label="Scan to join the room"></canvas>
        <div>
          <small>Room code</small>
          <div id="code" aria-label="Room code"></div>
          <a class="address" id="address" target="_blank" rel="noopener"></a>
          <button id="copy-room" disabled>${icon('copy')}Copy invite</button>
        </div>
      </div>
      <div id="local-notice" class="callout" hidden>${icon('info')}<span id="network-hint"></span></div>
      <div id="wifi-controls" class="row" hidden>
        <button id="wifi">${icon('cell')}Share on Wi-Fi</button>
        <button id="wifi-stop" hidden>Turn off sharing</button>
      </div>
      <div class="row ready-panel">
        ${icon('users')}<div><b id="ready">Opening the room…</b>
          <p class="meta" id="watching">Preparing the invite link.</p></div>
      </div>
      <a id="join-tab" target="_blank" rel="noopener">Open contributor window ${icon('pop')}</a>
    </div>
    <section class="settings">
      <h2>Render settings</h2>
      <div class="model-row">
        <img id="setup-model" width="120" height="80" alt="">
        <label>3D model<select id="model-select">${models.map((m) => `<option value="${m}">${library[m].name}</option>`).join('')}</select></label>
      </div>
      <div class="row setting-row">
        <label><span id="seed-label">Digits</span><input id="digits" value="42" inputmode="numeric" pattern="[0-9]{2}" maxlength="2" required autocomplete="off"></label>
        <fieldset><legend id="finish-label">Finish</legend>${lights(color)}</fieldset>
      </div>
      <label>Image size<select id="size">
        <option value="256">256 × 144 · Small</option>
        <option value="512" selected>512 × 288 · Medium</option>
        <option value="1024">1024 × 576 · Large</option>
        <option value="1920">1920 × 1080 · Full HD</option>
      </select></label>
      <label>Run type<select id="mode">
        <option value="live">Live show · 60s + close-up</option>
        <option value="finite">Four passes · Fixed workload</option>
        <option value="trial">15s comparison · Rehearsal</option>
      </select></label>
      <div id="benchmark" hidden>
        <label class="row"><input type="checkbox" id="fixed">Assign one tile at a time</label>
      </div>
      <button id="solo-open" class="full" hidden>${icon('clock')}Run laptop baseline</button>
      <p class="meta" id="run-help">The scene locks when you start. Others can join while the image renders.</p>
      <button class="full large primary" disabled id="start">${icon('play')}Start render</button>
    </section>
  </div>
</section>
<div class="operator">
  ${projection}
  <div class="control-dock" hidden>
    <div class="row dock-main">
      <select id="members" aria-label="Select a volunteer"></select>
      <button id="highlight">${icon('focus')}Spotlight</button>
      <button id="freeze">${icon('pause')}Freeze</button>
      <button id="zoom" hidden>${icon('grid')}Request close-up</button>
      <button id="end" class="primary">Finish</button>
      <button id="present" class="text icon-btn" title="Hide controls (P)" aria-label="Present without controls">${icon('screen')}</button>
    </div>
    <div id="pick-help" class="meta" hidden>Pick a detail on the picture, then choose a volunteer. Arrow keys move the selection.</div>
  </div>
  <button class="text" id="restore" hidden>Show controls</button>
  <div id="wrap" hidden>
    <div class="row spread summary-head"><strong id="final-title">Room result</strong><span id="status" class="chip"></span></div>
    <p class="meta" id="breakdown"></p>
    <p class="meta" id="publication" role="status" hidden></p>
    <p id="compare" hidden></p>
    <div class="row download-row">
      <a class="btn primary" id="results-link" hidden target="_blank" rel="noopener">View result ${icon('pop')}</a>
      <button id="share" hidden>${icon('copy')}Copy result</button>
      <button id="save-png">${icon('download')}Save PNG</button>
      <button id="evidence">${icon('download')}Evidence JSON</button>
      <a href="/studio" class="text btn">New room</a>
    </div>
  </div>
</div>
<dialog id="wifi-dialog" aria-labelledby="wifi-heading">
  <h2 id="wifi-heading">Share on trusted Wi-Fi?</h2>
  <p>People on your network can open this room until the result expires. The local link uses unencrypted HTTP and CPU rendering. Use a trusted network.</p>
  <div class="row spread"><button id="cancel-wifi">Keep local</button><button id="wifi-start" class="primary">Enable Wi-Fi</button></div>
</dialog>
<dialog id="solo" aria-labelledby="solo-heading">
  <button class="text close" id="solo-close" aria-label="Close">${icon('close')}</button>
  <h2 id="solo-heading">Solo rehearsal</h2>
  <p id="solo-message">For 15 seconds, this browser will render the same scene using its faster tested CPU or GPU setup. This may use significant power. Keep this tab visible.</p>
  <label id="model-label">Laptop model (optional)<input id="model" placeholder="Record your hardware" maxlength="100"></label>
  <canvas id="solo-art" hidden></canvas>
  <div id="solo-stats" hidden></div>
  <button id="solo-start" class="full primary">${icon('clock')}Run 15s solo</button>
  <button id="solo-save" class="full" hidden>${icon('download')}Save solo PNG</button>
  <button id="solo-done" class="full" hidden>Use this baseline</button>
</dialog>`

export type Baseline = NonNullable<Evidence['solo']>
export function soloDialog(settings: () => Config, done: (b: Baseline | undefined) => void) {
  const modal = $<HTMLDialogElement>('#solo')
  let ctrl: AbortController | undefined
  let pending: Omit<Baseline, 'model'> | undefined
  const intro = $('#solo-message').textContent!
  const initialButton = button('solo-start').innerHTML
  button('solo-open').onclick = () => {
    if (!input('digits').reportValidity()) return
    modal.showModal()
  }
  modal.onclose = () => {
    ctrl?.abort()
  }
  button('solo-close').onclick = () => modal.close()
  button('solo-done').onclick = () => {
    if (!pending) return
    done({ ...pending, model: input('model').value.trim() || 'Unspecified laptop' })
    modal.close()
  }
  button('solo-save').onclick = () =>
    download(canvas('solo-art').toDataURL('image/png'), 'CrowdCompute-solo.png')
  button('solo-start').onclick = async () => {
    if (ctrl) {
      ctrl.abort()
      return
    }
    done(undefined)
    pending = undefined
    ctrl = new AbortController()
    const config = settings()
    const { width, height } = config.scene
    show($('#solo-stats'), true)
    show($('#solo-art'), true)
    show($('#solo-done'), false)
    show($('#solo-save'), false)
    show($('#model-label'), false)
    set('#solo-start', 'Cancel')
    try {
      const run = await solo(config, ctrl.signal, (pixels, stats, status) => {
        draw(canvas('solo-art'), width, height, pixels)
        set('#solo-message', status)
        set(
          '#solo-stats',
          (stats.ms / 1000).toFixed(1) +
            's / 15s · ' +
            compact(stats.samples) +
            ' samples · ' +
            percent(stats.coverage),
        )
      })
      const { rgba, ...log } = run
      draw(canvas('solo-art'), width, height, rgba)
      const ok = run.checks === 'passed' && !run.summary.interrupted && run.summary.ms === 15_000
      set(
        '#solo-message',
        ok
          ? 'Solo only · ' + run.backend + ' · Spot checks passed'
          : 'Solo trial interrupted or checks failed. Run it again to compare.',
      )
      set(
        '#solo-stats',
        format(run.summary.samples) +
          ' samples in ' +
          (run.summary.ms / 1000).toFixed(1) +
          's · ' +
          percent(run.summary.coverage) +
          ' coverage',
      )
      if (ok) {
        pending = log
        show($('#solo-done'), true)
        show($('#solo-save'), true)
      }
    } catch {
      set(
        '#solo-message',
        ctrl.signal.aborted
          ? 'Solo rehearsal cancelled.'
          : 'Couldn’t complete the laptop trial. Try another browser.',
      )
    } finally {
      ctrl = undefined
      set('#solo-start', 'Run again')
      show($('#model-label'), true)
    }
  }
  return () => {
    ctrl?.abort()
    pending = undefined
    set('#solo-message', intro)
    button('solo-start').innerHTML = initialButton
    for (const id of ['solo-stats', 'solo-art', 'solo-save', 'solo-done']) show($('#' + id), false)
  }
}
export function compareResult(s: Summary, base: Baseline | undefined, passed: boolean) {
  const ok =
    base &&
    base.checks === 'passed' &&
    !base.summary.interrupted &&
    base.summary.samples > 0 &&
    !s.interrupted &&
    passed &&
    base.summary.ms === 15_000 &&
    s.ms === 15_000
  show($('#compare'), !!ok)
  if (ok)
    set(
      '#compare',
      '15s rehearsal · ' +
        (s.samples / base.summary.samples).toFixed(2) +
        '× room/solo · Room ' +
        compact(s.samples / 15) +
        ' samples/s at ' +
        percent(s.coverage) +
        ' · ' +
        base.model +
        ' (' +
        base.backend +
        ') ' +
        compact(base.summary.samples / 15) +
        ' samples/s at ' +
        percent(base.summary.coverage),
    )
}
