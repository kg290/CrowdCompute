import {
  $,
  brand,
  button,
  canvas,
  draw,
  guardOpening,
  icon,
  input,
  problem,
  seconds,
  send,
  set,
  setCanvas,
  show,
  socket,
  toast,
} from './ui.ts'
import {
  CONSENT,
  MAX_QUEUE,
  TILE,
  VERSION,
  frame,
  type Assignment,
  type Backend,
  type RoomState,
  type Scene,
  type Tile,
} from './shared.ts'
import { library, thumbnail } from './models.ts'
import { toRGBA } from './render/pixels.ts'
import { calibrate } from './calibrate.ts'
import { waitForResult } from './recovery.ts'
import { compute, makeWorker } from './compute.ts'

type Job = Assignment & { pixels?: Uint8Array }
const tileName = (tile: Tile) =>
  'Row ' + (1 + tile.y / TILE) + ' · Column ' + (1 + tile.x / TILE) + ' · Pass ' + (tile.pass + 1)

export function guest(code: string) {
  document.title = 'Contribute · CrowdCompute'
  $('#app').innerHTML = `<div class="handset">
    <header class="top">${brand}<span class="room-code">${code}</span></header>
    <p id="joining" role="status">Opening the room…</p>
    <section id="consent" hidden>
      <div id="preview-model"><img alt="" width="96" height="54"><span></span></div>
      <h1 id="hello">Join the render</h1>
      <p id="join-copy">Your phone can help render one 3D picture for up to 90 seconds. This uses battery and data and may warm your phone. Keep this tab visible. Stop anytime.</p>
      <fieldset id="power"><legend>Contribution level</legend>
        <label class="choice"><input type="radio" name="power" id="normal" checked>
          <span><b>Normal</b><small>Work continuously in small batches.</small></span></label>
        <label class="choice"><input type="radio" name="power" id="light">
          <span><b>Light</b><small>Rest after every tile to reduce load.</small></span></label>
      </fieldset>
      <button id="join" class="primary full large">${icon('bolt')}Join</button>
      <a class="btn text full" id="watch" href="/watch/${code}">${icon('eye')}Watch only</a>
      <small class="privacy">No account, name or camera access. The host sees your temporary badge and the tiles you send.</small>
    </section>
    <section id="contributing" hidden>
      <div class="row spread"><h1 id="badge"></h1><span class="chip" id="backend">Checking</span></div>
      <div class="row spread activity"><span id="activity" role="status"></span><span id="time"></span></div>
      <section id="reveal" hidden>
        <h2 id="reveal-label">Rendering close-up</h2>
        <canvas id="private-patch" width="64" height="64"></canvas>
        <button id="release" class="primary full" hidden>Release to projector ${icon('arrow')}</button>
      </section>
      <section id="map-panel">
        <canvas id="grid" aria-label="Your assigned and credited tile locations"></canvas>
        <div class="row spread map-key">
          <span>Assigned</span><span id="accepted-key">My pixels</span>
          <button type="button" id="map-toggle" class="text" aria-controls="grid">Tile map</button></div>
        <div id="assignment" class="meta">Waiting for work</div>
        <div class="row last-job">
          <canvas id="patch" width="32" height="32" aria-label="Actual pixels from your last accepted tile"></canvas>
          <div><small>Last accepted tile</small><strong id="patch-name">None yet</strong></div>
        </div>
        <div class="row contributions">
          <div><strong id="credited">0</strong><small>Tiles credited</small></div>
          <div><strong id="payload">0 KB</strong><small>Pixel data sent</small></div>
        </div>
        <button id="request" class="full" disabled>${icon('focus')}Show my work</button>
        <p id="spot-note" class="meta">The host can spotlight your tiles on the projector.</p>
      </section>
      <div class="row stop-row">
        <button id="pause" class="full">${icon('pause')}Pause</button>
        <button id="stop" class="full danger">${icon('stop')}Stop</button>
      </div>
    </section>
    <a class="btn full primary" id="guest-result" hidden>View group result ${icon('arrow')}</a>
  </div>`
  let ws = socket('guest')
  let badge = '',
    run = 0,
    state: RoomState
  let deadline = 0,
    wallDeadline = 0,
    paused = false,
    active = false,
    ended = false,
    failed = '',
    cpuOnly = false
  let controller = new AbortController(),
    worker: Worker | undefined,
    backend: Backend = 'CPU'
  let bytes = 0,
    count = 0,
    pending = false,
    drawPending = 0
  let held: { run: number; pixels: Uint8Array } | undefined
  let heldUntil = 0
  const jobs = new Map<number, Job>()
  const submitted = new Map<number, Job>()
  const mine = new Map<number, Tile>()
  const mosaic = document.createElement('canvas')
  let pixelView = true
  const say = (s: string) => set('#activity', s)
  const remaining = () => Math.min(deadline - performance.now(), wallDeadline - Date.now())
  const canWork = () =>
    active && !paused && !ended && remaining() > 0 && !document.hidden && ws.readyState === 1
  const limitClosed = () => state.phase !== 'lobby' && state.phase !== 'render'

  function refreshMap() {
    if (drawPending || !state) return
    drawPending = requestAnimationFrame(() => {
      drawPending = 0
      const { width, height } = state.config.scene
      const grid = canvas('grid')
      const scale = width >= 1024 ? 1 : 2
      const ctx = setCanvas(grid, width * scale, height * scale)
      ctx.fillStyle = '#e1ddd3'
      ctx.fillRect(0, 0, grid.width, grid.height)
      ctx.save()
      ctx.scale(scale, scale)
      ctx.beginPath()
      for (let x = 0; x < width; x += TILE) {
        ctx.moveTo(x, 0)
        ctx.lineTo(x, height)
      }
      for (let y = 0; y < height; y += TILE) {
        ctx.moveTo(0, y)
        ctx.lineTo(width, y)
      }
      ctx.strokeStyle = '#f8f6f1'
      ctx.lineWidth = width / 670
      ctx.stroke()
      if (pixelView && mine.size) {
        ctx.imageSmoothingEnabled = false
        ctx.drawImage(mosaic, 0, 0, width, height)
      } else {
        ctx.fillStyle = '#598870'
        for (const { x, y, w, h } of mine.values()) ctx.fillRect(x + 1, y + 1, w - 2, h - 2)
      }
      ctx.strokeStyle = '#b44620'
      ctx.fillStyle = '#e6875452'
      ctx.lineWidth = Math.min(4, width / 245)
      for (const {
        tile: { x, y, w, h },
      } of jobs.values()) {
        ctx.fillRect(x, y, w, h)
        ctx.strokeRect(x + 1, y + 1, w - 2, h - 2)
      }
      ctx.restore()
      grid.dataset.view = pixelView ? 'pixels' : 'map'
      grid.setAttribute(
        'aria-label',
        pixelView ? 'Pixels from your accepted tiles' : 'Your assigned and accepted tile locations',
      )
      set('#accepted-key', pixelView ? 'My pixels' : 'Accepted')
      set('#map-toggle', pixelView ? 'Tile map' : 'My pixels')
    })
  }

  function halt(keepIdleRenderer = false) {
    controller.abort()
    if (!keepIdleRenderer || pending) {
      worker?.terminate()
      worker = undefined
    }
    controller = new AbortController()
    for (const id of jobs.keys()) if (submitted.has(id)) setTimeout(() => submitted.delete(id), 5000)
    jobs.clear()
    held = undefined
    pending = false
    refreshMap()
  }

  function consent(message: string) {
    show($('#joining'), false)
    show($('#consent'), true)
    show($('#contributing'), false)
    const closed = limitClosed()
    set('#hello', closed ? 'Rendering closed' : message)
    for (const id of ['join', 'join-copy', 'power']) show($('#' + id), !closed)
    button('join').disabled = closed
  }

  function stop(expired = false) {
    if (!active) return
    active = false
    halt()
    send(ws, { t: 'stop' })
    consent(expired ? 'Time’s up' : 'You stopped')
  }
  function pause() {
    if (!active || paused) return
    paused = true
    halt()
    send(ws, { t: 'pause' })
    show($('#reveal'), false)
    show($('#map-panel'), true)
    set('#assignment', 'No tiles assigned')
    say('Paused · tap Resume to continue')
    set('#pause', 'Resume')
  }

  function failedWork() {
    if (!canWork()) return
    if (backend === 'GPU') {
      cpuOnly = true
      halt()
      say('Switching to CPU…')
      send(ws, { t: 'pause' })
      send(ws, { t: 'resume' })
    } else {
      stop()
      set('#hello', 'Can’t render here')
      toast('Device check failed. You can still watch the room.')
    }
  }

  async function prepare() {
    if (!canWork()) return
    const { signal } = controller
    say('Testing a small sample…')
    try {
      const selected = await calibrate(signal, cpuOnly, state.config.scene.model)
      if (!canWork() || signal.aborted) {
        selected.worker.terminate()
        return
      }
      worker = selected.worker
      backend = selected.backend
      set('#backend', backend + ' · ' + (input('light').checked ? 'Light' : 'Normal'))
      say(state.phase === 'lobby' ? 'Ready · waiting for the host' : 'Ready for tiles')
      send(ws, { t: 'ready', backend })
    } catch {
      if (signal.aborted) return
      stop()
      set('#hello', 'Couldn’t start rendering')
      toast('Try again or choose Watch only.')
    }
  }

  function pull() {
    if (!canWork() || jobs.size || pending || state.phase === 'frozen') return
    send(ws, { t: 'pull' })
  }
  async function batch(incoming: Assignment[]) {
    if (!canWork() || !worker || pending || state.phase === 'frozen') return
    const { signal } = controller
    pending = true
    for (const job of incoming) jobs.set(job.id, job)
    say('Rendering ' + (incoming.length === 1 ? 'one tile' : incoming.length + ' tiles'))
    refreshMap()
    try {
      for (const job of incoming as Job[]) {
        if (!canWork() || signal.aborted || !jobs.has(job.id)) return
        set('#assignment', tileName(job.tile))
        job.pixels = await compute(worker, backend, state.config.scene, job.tile, signal)
        while (ws.bufferedAmount >= MAX_QUEUE && !signal.aborted && canWork())
          await new Promise((r) => setTimeout(r, 35))
        if (!canWork() || signal.aborted || !jobs.has(job.id)) return
        submitted.set(job.id, job)
        ws.send(frame({ t: 'tile', run, id: job.id, v: VERSION }, job.pixels))
        bytes += job.pixels.byteLength
      }
    } catch {
      if (!signal.aborted) failedWork()
    } finally {
      if (!signal.aborted) {
        pending = false
        pull()
      }
    }
  }

  function accept(id: number) {
    const job = submitted.get(id)
    if (!job?.pixels) return
    submitted.delete(id)
    const inBatch = jobs.delete(id)
    const { tile } = job
    mine.set(tile.y * state.config.scene.width + tile.x, tile)
    count++
    const rgba = toRGBA(job.pixels)
    draw(canvas('patch'), tile.w, tile.h, rgba)
    const { width, height } = state.config.scene
    setCanvas(mosaic, width, height).putImageData(new ImageData(rgba, tile.w, tile.h), tile.x, tile.y)
    set('#patch-name', tileName(tile))
    set('#credited', count)
    set('#payload', bytes > 1048576 ? (bytes / 1048576).toFixed(1) + ' MB' : (bytes / 1024).toFixed(0) + ' KB')
    button('request').disabled = false
    if (inBatch && !jobs.size) {
      set('#assignment', 'Waiting for the next assignment')
      say('Connected · ' + (input('light').checked ? 'resting' : 'ready'))
      pull()
    }
    refreshMap()
  }

  function release() {
    if (!canWork() || !held || performance.now() >= heldUntil) return
    ws.send(frame({ t: 'detail', run: held.run, v: VERSION }, held.pixels))
    bytes += held.pixels.length
    held = undefined
    show(button('release'), false)
    set('#reveal-label', 'Sent to the projector')
  }

  async function magnify(m: { scene: Scene; tile: Tile; run: number; automatic: boolean }) {
    if (!canWork()) return
    const { signal } = controller
    show($('#reveal'), true)
    show($('#map-panel'), false)
    worker ??= makeWorker()
    set('#reveal-label', m.automatic ? 'Taking over the close-up' : 'Rendering the close-up')
    try {
      const pixels = await compute(worker, backend, m.scene, m.tile, signal, 4000)
      if (signal.aborted || !canWork()) return
      draw(canvas('private-patch'), 64, 64, toRGBA(pixels))
      held = { run: m.run, pixels }
      heldUntil = performance.now() + 5000
      if (m.automatic) return release()
      set('#reveal-label', 'Only you can see this')
      send(ws, { t: 'held', run: m.run })
      show(button('release'), true)
    } catch {
      if (!signal.aborted) pause()
    }
  }

  function sync(next: RoomState) {
    const previous = state?.config.scene
    state = next
    const { model = 'orbit', color } = state.config.scene
    if (!previous || previous.model !== model || previous.color !== color) {
      $<HTMLImageElement>('#preview-model img').src = thumbnail(model, color)
      set('#preview-model span', library[model].name)
    }
    if (state.phase === 'lobby' && previous && canWork()) {
      if (previous.width !== state.config.scene.width) refreshMap()
      if (previous.model !== state.config.scene.model) {
        halt()
        send(ws, { t: 'pause' })
        send(ws, { t: 'resume' })
      }
    }
    if (!active && !ended && limitClosed()) consent('')
    if (state.result) {
      const link = $<HTMLAnchorElement>('#guest-result')
      link.href = '/result/' + state.result
      link.hidden = false
      if (!count) show($('#consent'), false)
    }
  }
  function finish() {
    active = false
    ended = true
    halt()
    say('Session ended')
    set('#time', '')
    set('#assignment', 'Your contribution map')
    show($('#reveal'), false)
    show($('#map-panel'), true)
    show($('.stop-row'), false)
    show($('#request'), false)
    show($('#spot-note'), false)
    show($('#consent'), false)
    show($('#contributing'), true)
    show($('#backend'), count > 0)
  }

  ws.onopen = () => send(ws, { t: 'enter', code, role: 'guest' })
  ws.onmessage = (event) => {
    const m = JSON.parse(event.data)
    switch (m.t) {
      case 'welcome':
        badge = m.badge
        run = m.run
        set('#badge', badge)
        sync(m.state)
        consent('Join the render')
        break
      case 'state':
        sync(m.state)
        break
      case 'error':
        failed = m.message
        if (active) stop()
        toast(m.message)
        break
      case 'admitted':
        deadline = Math.min(deadline, performance.now() + m.remaining)
        wallDeadline = Math.min(wallDeadline, Date.now() + m.remaining)
        void prepare()
        break
      case 'started':
        state.phase = 'render'
        state.config = m.config
        if (active && !paused) {
          say('Rendering started')
          refreshMap()
        }
        break
      case 'work':
        if (m.run === run) void batch(m.jobs)
        break
      case 'accepted':
        accept(m.id)
        break
      case 'abandon':
        for (const id of m.ids) {
          jobs.delete(id)
          submitted.delete(id)
        }
        refreshMap()
        say('Tile reassigned · waiting for new work')
        pull()
        break
      case 'rejected':
        submitted.delete(m.id)
        if (jobs.delete(m.id)) {
          refreshMap()
          pull()
        }
        break
      case 'expired':
        stop(true)
        break
      case 'spotlight':
        if (m.badge === badge) {
          set('#spot-note', 'Your tiles are highlighted on the projector.')
          resetSpotlightLater()
        }
        break
      case 'frozen':
        state.phase = 'frozen'
        // The close-up has only four seconds. Reuse the idle, calibrated renderer
        // so the guest doesn't have to fetch the worker or rebuild the scene.
        halt(canWork() && state.config.mode === 'live')
        set('#assignment', 'Your contribution map')
        if (active) say('Picture frozen · ready for close-up')
        else consent('')
        break
      case 'magnify':
        void magnify(m)
        break
      case 'cancel':
        halt()
        show($('#reveal'), false)
        show($('#map-panel'), true)
        say('Close-up reassigned')
        break
      case 'released':
        if (m.badge === badge) say('Your close-up is on screen')
        break
      case 'ended':
        finish()
        break
    }
  }
  function resetSpotlightLater() {
    setTimeout(() => {
      if (!ended) {
        set('#spot-note', 'The host can spotlight your tiles on the projector.')
        set('#request', 'Show my work')
        button('request').disabled = false
      }
    }, 5000)
  }
  button('join').onclick = () => {
    if (active || !state || document.hidden || limitClosed()) return
    active = true
    paused = false
    deadline = performance.now() + CONSENT
    wallDeadline = Date.now() + CONSENT
    show($('#consent'), false)
    show($('#contributing'), true)
    show($('#reveal'), false)
    show($('#map-panel'), true)
    set('#pause', 'Pause')
    set('#backend', 'Checking')
    say('Connecting…')
    refreshMap()
    send(ws, { t: 'join', light: input('light').checked, v: VERSION })
  }
  button('stop').onclick = () => stop()
  button('pause').onclick = () => {
    if (!paused) return pause()
    if (remaining() <= 0) return stop(true)
    if (!document.hidden) {
      paused = false
      set('#pause', 'Pause')
      send(ws, { t: 'resume' })
    }
  }
  button('request').onclick = () => {
    send(ws, { t: 'request' })
    set('#request', 'Spotlight requested')
    button('request').disabled = true
    set('#spot-note', 'The host can now select your badge.')
  }
  button('map-toggle').onclick = () => {
    pixelView = !pixelView
    refreshMap()
  }
  button('release').onclick = release
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) pause()
  })
  window.addEventListener('pagehide', () => {
    stop()
    ws.close()
  })
  const timer = setInterval(() => {
    if (!active) return
    if (remaining() <= 0) return stop(true)
    set('#time', seconds(remaining()))
    if (held) set('#release', 'Release to projector · ' + seconds(heldUntil - performance.now()))
  }, 150)
  ws.onclose = () => {
    clearInterval(timer)
    halt()
    active = false
    cancelAnimationFrame(drawPending)
    if (state?.reserved && !state.result) {
      if (!ended) finish()
      const id = state.reserved
      say('Waiting for the shared result…')
      void waitForResult(id).then((result) => {
        if (!result) return say('Couldn’t load the result. Ask the presenter for a link.')
        sync({ ...state, ...result, phase: 'ended', result: id })
        say('Session ended')
      })
      return
    }
    if (!ended) {
      ended = true
      problem(failed || 'The host or relay disconnected. Your phone has stopped rendering.')
    }
  }
  guardOpening(ws, (next) => {
    ws = next
  })
}
