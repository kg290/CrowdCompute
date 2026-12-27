import {
  $,
  bindLights,
  button,
  canvas,
  compact,
  copy,
  download,
  format,
  fullscreen,
  guardOpening,
  input,
  percent,
  problem,
  send,
  set,
  show,
  socket,
  toast,
  verdictText,
} from './ui.ts'
import {
  configFor,
  decode,
  frame,
  VERSION,
  type Mode,
  type Model,
  type RoomState,
  type Scene,
} from './shared.ts'
import { displayState, localOnly, qr, wireScreen } from './screen.ts'
import { bestDetail, windows } from './presentation.ts'
import { finishes, library, thumbnail } from './models.ts'
import { Show } from './show.ts'
import { restoreUpload } from './recovery.ts'
import { compareResult, soloDialog, studio, type Baseline } from './studio.ts'

export function stage(color: Scene['color'], model: Model) {
  document.title = 'Studio · CrowdCompute'
  $('#app').innerHTML = studio(color)
  const size = $<HTMLSelectElement>('#size'),
    mode = $<HTMLSelectElement>('#mode'),
    members = $<HTMLSelectElement>('#members')
  const modelPicker = $<HTMLSelectElement>('#model-select')
  modelPicker.value = model
  const wantsSolo = new URLSearchParams(location.search).has('solo')
  if (wantsSolo) mode.value = 'trial'
  const settings = () =>
    configFor(
      input('digits').value,
      color,
      Number(size.value),
      mode.value as Mode,
      mode.value === 'finite' && input('fixed').checked,
      model,
    )
  let ws = socket('host')
  let code = '',
    run = 0,
    base = '',
    failure = '',
    finished = false,
    presenting = false
  let state: RoomState, screen: Show | undefined, baseline: Baseline | undefined
  let firstJoined: number | null = null,
    lobbyDeadline = 0,
    endedAt = 0,
    lastReport = 0
  let relay = { rejected: 0, retried: 0, stalled: 0 }
  let restoreKey = '',
    restoring = false,
    leaving = false
  let verification: Promise<void> | undefined

  function displayModel() {
    const orbit = model === 'orbit'
    set('#seed-label', orbit ? 'Digits' : 'Pattern seed')
    set('#finish-label', orbit ? 'Lighting' : 'Finish')
    const image = $<HTMLImageElement>('#setup-model')
    image.src = thumbnail(model, color)
    image.alt = library[model].description
    document.querySelectorAll<HTMLButtonElement>('.swatch').forEach((b) => {
      const c = b.dataset.color as Scene['color']
      b.setAttribute('aria-pressed', String(c === color))
      b.title = orbit ? c : finishes[c]
      b.setAttribute('aria-label', b.title)
    })
  }
  modelPicker.onchange = () => {
    model = modelPicker.value as Model
    color = library[model].light
    displayModel()
    configure()
  }
  displayModel()

  function setup() {
    const finite = mode.value === 'finite',
      trial = mode.value === 'trial'
    show($('#benchmark'), finite)
    show($('#solo-open'), trial)
    set(
      '#run-help',
      trial
        ? baseline
          ? 'Solo saved · ' + compact(baseline.summary.samples / 15) + ' samples/s. Keep settings unchanged.'
          : 'Run solo first for a comparison. Both trials use the same scene and size.'
        : finite
          ? 'Four passes at eight samples each. Time starts at dispatch and ends with the last accepted tile.'
          : 'Settings lock when you start. Others can join while the image renders.',
    )
    if (size.value === '1920' && !trial)
      set('#run-help', 'Full HD needs 2,040 tiles for one pass. Choose a smaller size for a small group.')
    button('start').disabled = !state?.ready || !input('digits').validity.valid || !!screen
  }
  function configure() {
    baseline = undefined
    resetSolo()
    setup()
    if (code && input('digits').validity.valid && !screen) send(ws, { t: 'configure', config: settings() })
  }
  input('digits').oninput = configure
  size.onchange = mode.onchange = input('fixed').onchange = configure
  bindLights((c) => {
    color = c
    displayModel()
    configure()
  })
  const resetSolo = soloDialog(settings, (b) => {
    baseline = b
    setup()
  })
  setup()

  const wifiDialog = $<HTMLDialogElement>('#wifi-dialog')
  button('wifi').onclick = () => wifiDialog.showModal()
  button('cancel-wifi').onclick = () => wifiDialog.close()
  button('wifi-start').onclick = () => {
    wifiDialog.close()
    send(ws, { t: 'wifi', enabled: true })
  }
  button('wifi-stop').onclick = () => send(ws, { t: 'wifi', enabled: false })

  function invite() {
    const link = base + '/r/' + code
    const host = new URL(base)
    set('#code', code)
    set('#address', host.host)
    $<HTMLAnchorElement>('#address').href = link
    $<HTMLAnchorElement>('#project').href = '/screen/' + code
    $<HTMLAnchorElement>('#join-tab').href = '/r/' + code
    $('#join-tab').onclick = (e) => {
      e.preventDefault()
      window.open('/r/' + code, '_blank', 'popup,noopener,width=430,height=850')
    }
    qr(canvas('room-qr'), link)
    wireScreen(code, link)
    button('copy-room').disabled = false
    button('copy-room').onclick = () => copy(link)
    if (localOnly(link)) {
      show($('#local-notice'), true)
      set(
        '#network-hint',
        $('#wifi-controls').hidden
          ? 'Local preview only. Keep both windows visible for a test.'
          : 'This QR code works only on this computer. Turn on Wi-Fi sharing before inviting phones.',
      )
    } else if (host.protocol === 'http:') {
      show($('#local-notice'), true)
      set('#network-hint', 'Same Wi-Fi only. Phones use CPU on this HTTP link. Use HTTPS for a public event.')
    }
  }

  function onlineNotice() {
    const seconds = Math.max(0, Math.ceil((lobbyDeadline - performance.now()) / 1000))
    const time = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
    set('#network-hint', 'Anyone with this link can join online. Start the render within ' + time + '.')
  }

  function lobby() {
    if (screen) return
    setup()
    set('#ready', state.ready ? state.ready + ' ready to render' : 'Waiting for volunteers')
    set(
      '#watching',
      state.watching
        ? state.watching + ' watching'
        : state.ready
          ? 'Start when everyone is ready.'
          : 'Share the code before you start.',
    )
  }

  function updateMembers() {
    if (!state?.members) return
    const rows = state.members.filter((m) => screen?.film.footprints.has(m.badge))
    const prev = members.value
    const signature = JSON.stringify(rows)
    if (members.dataset.signature !== signature) {
      members.dataset.signature = signature
      if (rows.length) {
        members.replaceChildren(
          ...rows.map((m) => new Option(m.badge + (m.requested ? ' · requested' : ''), m.badge)),
        )
        const request = rows.find((m) => m.requested)
        members.value = rows.some((m) => m.badge === prev) ? prev : (request?.badge ?? rows[0].badge)
      } else members.replaceChildren(new Option('No volunteers', ''))
    }
    members.disabled = !rows.length
    button('highlight').disabled = !members.value
    button('zoom').disabled = !rows.some((m) => m.badge === members.value && m.available) || !!screen?.reveal
  }

  function controls() {
    if (!screen) return
    show($('#setup'), false)
    show($('.projection'), true)
    show($('.control-dock'), !finished && !presenting)
    show($('#restore'), presenting && !finished)
    show($('#wrap'), finished && !presenting)
    $('.operator').classList.toggle('clean', presenting)
    if (screen.stopped) {
      show($('#freeze'), false)
      const offer =
        screen.complete &&
        !screen.reveal &&
        screen.config.mode === 'live' &&
        performance.now() - screen.start < 81_000
      show($('#zoom'), offer)
      show($('#pick-help'), offer)
    }
    updateMembers()
  }

  function drawState() {
    if (!screen) return
    const phase = finished ? 'ended' : screen.stopped ? 'frozen' : state.phase === 'drain' ? 'drain' : 'render'
    displayState({
      ...state,
      phase,
      stats: screen.stats,
      verdict: screen.verdict,
      spotlight: performance.now() < screen.spotUntil ? screen.selected : '',
    })
    if (screen.selected && performance.now() >= screen.spotUntil) screen.redraw()
    if (screen.stopped) {
      const s = screen.stats
      set(
        '#final-title',
        s.interrupted ? 'Interrupted run' : screen.complete ? 'Room result' : 'Incomplete render',
      )
      set(
        '#breakdown',
        format(s.count) +
          (s.count === 1 ? ' accepted tile · ' : ' accepted tiles · ') +
          s.total +
          (s.total === 1 ? ' contributing session · ' : ' contributing sessions · ') +
          percent(s.coverage) +
          ' coverage · ' +
          screen.checks.length +
          (screen.checks.length === 1 ? ' spot check' : ' spot checks') +
          (state.result ? ' · Link available for 15 min' : ''),
      )
      set('#status', verdictText(screen.verdict))
      $('#status').dataset.verdict = screen.verdict
      const valid = screen.verdict === 'passed' && relay.rejected === screen.refused.length && !s.interrupted
      if (screen.config.mode === 'trial') compareResult(s, baseline, valid)
      if (screen.config.mode === 'live') show($('#compare'), valid && !!$('#compare').textContent)
    }
    if (state.result) {
      show($('#publication'), false)
      const url = base + '/result/' + state.result
      $<HTMLAnchorElement>('#results-link').href = location.origin + '/result/' + state.result
      show($('#results-link'), true)
      show($('#share'), true)
      button('share').onclick = () => copy(url)
    }
  }

  function freeze(reason: string, tell: boolean) {
    if (!screen || screen.stopped) return
    screen.freeze(reason)
    if (screen.config.mode === 'live' && !screen.interrupted) {
      const rates = windows(screen.accepted, screen.stats.ms)
      if (rates) {
        const label = (r: { rate: number; workers: number }) =>
          compact(r.rate) + ' samples/s from ' + r.workers + (r.workers === 1 ? ' session' : ' sessions')
        set(
          '#compare',
          'First 5s · ' + label(rates.first) + '   /   Last 5s before settling · ' + label(rates.last),
        )
      }
    }
    if (tell) send(ws, { t: 'freeze' })
    if (screen.complete && screen.config.mode === 'live') {
      screen.selection = bestDetail(screen.film)
      picture.tabIndex = 0
      picture.classList.add('picking')
      picture.setAttribute('aria-label', 'Pick a 16 pixel detail by clicking or using arrow keys')
      screen.redraw()
    }
    controls()
    drawState()
    verification = screen
      .verify()
      .then(drawState)
      .catch(() => toast('Checks were interrupted. Result is provisional.'))
  }

  function finish() {
    if (!screen || finished) return
    freeze('Host finished', false)
    send(ws, { t: 'end' })
    button('end').disabled = true
    setTimeout(() => {
      if (!finished && restoreKey) {
        ws.close()
        closed()
      }
    }, 4500)
  }

  function noLink() {
    set('#publication', 'Couldn’t share this result. You can still save the PNG and evidence here.')
    show($('#publication'), true)
  }

  async function recover() {
    if (leaving || restoring || state.result) return
    const id = state.reserved
    if (!restoreKey || !id || !screen?.stopped?.count || screen.stopped.interrupted) return noLink()
    restoring = true
    show($('#publication'), true)
    set('#publication', 'Reconnecting to share the finished image… Keep this tab open.')
    try {
      await verification
      if (leaving || state.result) return
      const bytes = await new Promise<Blob | null>((resolve) => picture.toBlob(resolve, 'image/png'))
      if (!bytes) return noLink()
      const { config, stats, verdict } = screen
      const packet = frame(
        { t: 'recover', key: restoreKey, config, stats, verdict },
        new Uint8Array(await bytes.arrayBuffer()),
      )
      if (await restoreUpload(id, packet)) {
        state.result = id
        drawState()
        ws.close()
        return
      }
    } catch {
      // The presenter can still save evidence and the final image locally.
    }
    if (!state.result) noLink()
  }

  function closed() {
    if (!screen || finished) return
    freeze('Room deadline', false)
    finished = true
    presenting = false
    endedAt = performance.now()
    screen.selection = null
    screen.selected = ''
    screen.reveal = ''
    screen.redraw()
    show($('#zoom-window'), false)
    controls()
    drawState()
    if (screen.film.count) {
      if (ws.readyState !== WebSocket.OPEN) return void recover()
      setTimeout(() => {
        if (!state.result && restoreKey) void recover()
      }, 12_000)
      show($('#publication'), true)
      set('#publication', 'Sharing the image… Keep this tab open until the result link appears.')
      picture.toBlob(async (blob) => {
        if (!blob) return noLink()
        try {
          const bytes = new Uint8Array(await blob.arrayBuffer())
          if (ws.readyState !== WebSocket.OPEN) return void recover()
          ws.send(frame({ t: 'publish' }, bytes))
        } catch {
          noLink()
        }
      }, 'image/png')
    }
  }

  const picture = canvas('picture')
  button('start').onclick = () => {
    if (!state?.ready || screen || !input('digits').reportValidity()) return
    const config = settings()
    send(ws, { t: 'configure', config })
    screen = new Show(ws, run, config, firstJoined)
    button('start').disabled = true
    send(ws, { t: 'start' })
  }
  button('freeze').onclick = () => {
    freeze('Host froze the picture', true)
  }
  button('end').onclick = finish
  members.onchange = updateMembers
  button('highlight').onclick = () => send(ws, { t: 'spotlight', badge: members.value })
  button('zoom').onclick = () => {
    if (screen?.selection) send(ws, { t: 'zoom', badge: members.value, ...screen.selection })
  }
  function present() {
    if (!screen || finished) return
    presenting = !presenting
    controls()
  }
  button('present').onclick = button('restore').onclick = present
  function select(x: number, y: number) {
    if (!screen?.selection || screen.reveal) return
    screen.selection = {
      x: Math.min(screen.film.width - 16, Math.max(0, Math.round(x))),
      y: Math.min(screen.film.height - 16, Math.max(0, Math.round(y))),
    }
    screen.redraw()
  }
  picture.onclick = (e) => {
    const rect = picture.getBoundingClientRect()
    select(
      ((e.clientX - rect.left) * picture.width) / rect.width - 8,
      ((e.clientY - rect.top) * picture.height) / rect.height - 8,
    )
  }
  window.addEventListener('keydown', (e) => {
    if (
      e.altKey ||
      e.ctrlKey ||
      e.metaKey ||
      e.repeat ||
      document.querySelector('dialog[open]') ||
      (e.target as Element).matches('select,input,textarea')
    )
      return
    const key = e.key.toLowerCase()
    if (key === 'f') fullscreen()
    if (key === 'p' || (key === 'escape' && presenting)) present()
    if (!screen || finished) return
    if (key === 's') button('highlight').click()
    if (key === 'z' && !button('zoom').hidden) button('zoom').click()
    if (key === 'x') button('freeze').click()
    if (key === 'e') finish()
    if (screen.selection && key.startsWith('arrow')) {
      e.preventDefault()
      select(
        screen.selection.x + (key === 'arrowright' ? 2 : key === 'arrowleft' ? -2 : 0),
        screen.selection.y + (key === 'arrowdown' ? 2 : key === 'arrowup' ? -2 : 0),
      )
    }
  })
  button('save-png').onclick = () => {
    if (screen) download(screen.resultImage, 'CrowdCompute-' + code + '.png')
  }
  button('evidence').onclick = () => {
    if (!screen) return
    const blob = new Blob([JSON.stringify(screen.evidence(relay, baseline))], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    download(url, 'CrowdCompute-' + code + '.json')
    setTimeout(() => URL.revokeObjectURL(url), 5000)
  }

  ws.onopen = () => send(ws, { t: 'create', config: settings() })
  ws.onmessage = (event) => {
    if (event.data instanceof ArrayBuffer) {
      const msg = decode(new Uint8Array(event.data))
      if (!msg || !screen) return
      if (msg.header.t === 'tile') screen.tile(msg.header, msg.data)
      if (msg.header.t === 'detail') screen.release(msg.header, msg.data)
      return
    }
    const m = JSON.parse(event.data)
    switch (m.t) {
      case 'created':
        if (m.v !== VERSION) {
          failure = 'Renderer updated. Refresh to start a fresh room.'
          ws.close()
          return
        }
        code = m.code
        run = m.run
        base = m.base
        show($('#wifi-controls'), m.canShare)
        invite()
        if (m.lobbyMs) {
          lobbyDeadline = performance.now() + m.lobbyMs
          show($('#local-notice'), true)
          onlineNotice()
        }
        if (wantsSolo) button('solo-open').click()
        break
      case 'invite':
        base = m.base
        invite()
        show($('#wifi'), !m.wifi)
        show($('#wifi-stop'), m.wifi)
        break
      case 'joined':
        firstJoined ??= performance.now()
        break
      case 'error':
        failure = m.message
        if (finished && !state?.result) noLink()
        if (state?.phase === 'lobby' && screen) {
          screen = undefined
          setup()
        }
        toast(failure)
        break
      case 'state':
        if (restoring && state?.result && !m.state.result) break
        state = m.state
        if (m.restoreKey) restoreKey = m.restoreKey
        relay = { rejected: m.rejected, retried: m.retried, stalled: m.stalled }
        if (!screen) {
          lobby()
          break
        }
        updateMembers()
        drawState()
        break
      case 'started':
        state.phase = 'render'
        controls()
        drawState()
        break
      case 'rejected':
      case 'truncated':
        relay.rejected = m.total
        if (m.t === 'rejected')
          screen?.refused.push({ id: m.id, badge: m.badge, reason: m.reason, ms: screen.elapsed })
        if (screen?.stopped) drawState()
        break
      case 'spotlight':
        screen?.spotlight(m.badge)
        drawState()
        break
      case 'focus':
        screen?.focus(m)
        controls()
        break
      case 'holding':
        set('#hold-note', 'Waiting for Release…')
        break
      case 'unavailable':
        set('#hold-note', 'No contributor available')
        break
      case 'frozen':
        freeze(
          screen?.config.mode === 'finite' && screen.complete ? 'Four passes completed' : 'Room cutoff',
          false,
        )
        break
      case 'ended':
        if (!screen) {
          failure = 'The lobby expired. Open a new room.'
          ws.close()
          return
        }
        closed()
        break
    }
  }
  const timer = setInterval(() => {
    if (!screen && lobbyDeadline) onlineNotice()
    if (!screen) return
    const now = performance.now()
    if (!screen.stopped && screen.elapsed >= screen.cutoff) freeze('Time limit reached', true)
    if (!finished && restoreKey && now - screen.start >= 93_000) {
      ws.close()
      closed()
    }
    if (finished && now - endedAt > 900_000) {
      show($('#results-link'), false)
      show($('#share'), false)
      if (state.result) {
        show($('#join-badge'), false)
        $<HTMLDialogElement>('#invite-dialog').close()
        set('#breakdown', 'The share link expired. You can still save local files.')
      }
      clearInterval(timer)
      return
    }
    if (!screen.stopped && now - lastReport >= 240) {
      send(ws, { t: 'stats', stats: screen.stats })
      lastReport = now
    }
    if (screen.stopped && !finished && now - screen.start >= 81_000) {
      show($('#zoom'), false)
      show($('#pick-help'), false)
    }
    if (state.watching && (!finished || now - endedAt < 2000)) screen.sharePreview()
    if (!finished) drawState()
  }, 100)
  ws.onclose = () => {
    if (leaving) return
    if (finished) {
      if (!state.result && screen?.film.count) void recover()
      return
    }
    if (screen?.stopped && restoreKey) {
      closed()
      return
    }
    clearInterval(timer)
    if (screen) {
      screen.interrupted = true
      freeze('Connection lost', false)
      closed()
      toast('Relay disconnected. You can still save this local, interrupted run.')
    } else problem(failure || 'The relay disconnected. Open a new room.')
  }
  guardOpening(ws, (next) => {
    ws = next
  })
  window.addEventListener('pagehide', () => {
    leaving = true
    ws.close()
  })
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && screen && !screen.stopped && screen.config.mode !== 'live') screen.interrupted = true
  })
}
