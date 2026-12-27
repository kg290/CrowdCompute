import { compare } from './check.ts'
import { compute, makeWorker } from './compute.ts'
import { rendererSettings, type Evidence } from './evidence.ts'
import { Film } from './film.ts'
import { toRGBA } from './render/pixels.ts'
import {
  durations,
  frame,
  MAX_QUEUE,
  SPP,
  TILE,
  VERSION,
  type Config,
  type Summary,
  type Tile,
  type Verdict,
} from './shared.ts'
import { focusDetail, showDetail } from './screen.ts'
import { canvas, send, setCanvas } from './ui.ts'

type Receipt = Evidence['accepted'][number]
type Relay = Evidence['relay']
const picture = () => canvas('picture')
export class Show {
  readonly film: Film
  readonly run: number
  readonly config: Config
  readonly ws: WebSocket
  readonly start: number
  readonly date: string
  readonly cutoff: number
  readonly accepted: Receipt[] = []
  readonly refused: Evidence['rejected'] = []
  readonly checks: Evidence['checks'] = []
  readonly attempts = new Set<number>()
  readonly firstJoinMs: number | null
  stopped: Summary | null = null
  verdict: Verdict = 'provisional'
  reason = ''
  interrupted = false
  selection: { x: number; y: number } | null = null
  selected = ''
  spotUntil = 0
  reveal = ''
  private pixels: ImageData
  private fresh = new Map<number, { tile: Tile; at: number }>()
  private dirty = false
  private paintId = 0
  private reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
  private preview = document.createElement('canvas')
  private encoding = false
  private previousSend = -Infinity

  constructor(ws: WebSocket, run: number, config: Config, joinedAt: number | null) {
    this.run = run
    this.config = config
    this.ws = ws
    this.cutoff = durations[config.mode] + (config.mode === 'live' ? 5000 : 0)
    const { width, height } = config.scene
    this.film = new Film(width, height)
    this.pixels = new ImageData(this.film.rgba, width, height)
    setCanvas(picture(), width, height).putImageData(this.pixels, 0, 0)
    const scale = width >= 1920 ? 1 : 2
    setCanvas(canvas('highlights'), width * scale, height * scale).setTransform(scale, 0, 0, scale, 0, 0)
    setCanvas(this.preview, Math.min(1024, width), Math.min(576, height))
    this.paint()
    this.date = new Date().toISOString()
    this.start = performance.now()
    this.firstJoinMs = joinedAt === null ? null : joinedAt - this.start
  }

  get elapsed() {
    if (this.stopped) return this.stopped.ms
    if (this.config.mode === 'finite' && this.complete) return this.film.lastAcceptedMs
    return Math.min(this.cutoff, performance.now() - this.start)
  }
  get stats(): Summary {
    if (this.stopped) return this.stopped
    const ms = this.elapsed
    return {
      ...this.film.stats(ms),
      samples: this.film.samples,
      count: this.film.count,
      ms,
      interrupted: this.interrupted,
    }
  }
  get complete() {
    const { width, height } = this.config.scene
    return (
      this.film.covered === width * height &&
      (this.config.mode !== 'finite' || this.film.samples === width * height * SPP * 4)
    )
  }
  get resultImage() {
    return picture().toDataURL('image/png')
  }

  tile(h: any, data: Uint8Array) {
    if (h.v !== VERSION || h.run !== this.run || !Number.isSafeInteger(h.id)) return
    const ack = { t: 'ack', run: this.run, id: h.id }
    if (this.attempts.has(h.id)) {
      send(this.ws, ack)
      return
    }
    if (this.stopped) return
    const tile: Tile = h.tile
    if (!this.film.add(tile, data, h.badge, this.elapsed, this.start + this.cutoff, this.start)) return
    const ms = this.film.lastAcceptedMs
    this.attempts.add(h.id)
    this.accepted.push({
      id: h.id,
      badge: h.badge,
      backend: h.backend,
      light: h.light,
      tile,
      ms,
      latency: h.latency,
      bytes: data.length,
    })
    send(this.ws, ack)
    this.dirty = true
    if (!this.reduced) this.fresh.set(tile.y * this.film.width + tile.x, { tile, at: performance.now() })
    this.redraw()
  }

  spotlight(badge: string) {
    this.selected = badge
    this.spotUntil = performance.now() + 5000
    this.redraw()
  }
  redraw() {
    if (this.paintId) return
    this.paintId = requestAnimationFrame(() => this.paint())
  }
  paint() {
    if (this.paintId) cancelAnimationFrame(this.paintId)
    this.paintId = 0
    const { width, height } = this.film
    if (this.dirty) {
      picture().getContext('2d')!.putImageData(this.pixels, 0, 0)
      this.dirty = false
    }
    const ctx = canvas('highlights').getContext('2d')!
    ctx.clearRect(0, 0, width, height)
    const now = performance.now()
    if (this.selected && now >= this.spotUntil) this.selected = ''
    // Show unfilled cells on a separate overlay. They stay black in the exported film.
    const columns = width / TILE,
      regions = columns * Math.ceil(height / TILE)
    if (this.film.covered < width * height) {
      ctx.fillStyle = '#e5e1d8'
      ctx.strokeStyle = '#f8f6f2'
      ctx.lineWidth = width / 1024
      for (let i = 0; i < regions; i++) {
        if (this.film.hasRegion(i)) continue
        const x = (i % columns) * TILE,
          y = Math.floor(i / columns) * TILE
        ctx.fillRect(x, y, TILE, TILE)
        ctx.strokeRect(x, y, TILE, TILE)
      }
    }
    if (this.selected) {
      const tiles = this.film.footprints.get(this.selected)
      const total = tiles?.size ?? 0
      const bright = total > regions * 0.4 ? Math.ceil(regions * 0.12) : total
      ctx.fillStyle = '#29272166'
      ctx.fillRect(0, 0, width, height)
      let index = 0
      for (const i of tiles ?? []) {
        const x = (i % columns) * TILE,
          y = Math.floor(i / columns) * TILE
        const recent = index++ >= total - bright
        ctx.clearRect(x, y, TILE, TILE)
        if (!recent) {
          ctx.fillStyle = '#1b373022'
          ctx.fillRect(x, y, TILE, TILE)
        }
        const inset = width / 1050
        ctx.strokeStyle = recent ? '#1e9e73' : '#d2f6e866'
        ctx.lineWidth = recent ? width / 660 : width / 1700
        ctx.strokeRect(x + inset, y + inset, TILE - inset * 2, Math.min(TILE, height - y) - inset * 2)
      }
    }
    ctx.lineWidth = width / 1100
    for (const [i, { tile, at }] of this.fresh) {
      const age = now - at
      if (age >= 200) {
        this.fresh.delete(i)
        continue
      }
      if (this.selected) continue
      ctx.strokeStyle =
        (this.config.scene.model === 'orbit' ? 'rgba(255,222,171,' : 'rgba(185,78,36,') +
        0.66 * (1 - age / 200) +
        ')'
      ctx.strokeRect(tile.x, tile.y, tile.w, tile.h)
    }
    if (this.selection) {
      const { x, y } = this.selection
      ctx.strokeStyle = '#020411'
      ctx.lineWidth = Math.min(5, width / 250)
      ctx.strokeRect(x, y, 16, 16)
      ctx.strokeStyle = '#ffedbd'
      ctx.lineWidth = width / 590
      ctx.strokeRect(x, y, 16, 16)
    }
    if (this.fresh.size) this.redraw()
  }

  // No host pixels are used for computation. This is just the display stream for spectators.
  sharePreview() {
    if (this.encoding || this.ws.bufferedAmount >= MAX_QUEUE || performance.now() - this.previousSend < 450)
      return
    // A host displayed on a second monitor may have a throttled animation clock.
    if (this.dirty || this.paintId) this.paint()
    this.previousSend = performance.now()
    const { width: w, height: h } = this.preview
    const ctx = this.preview.getContext('2d')!
    ctx.drawImage(picture(), 0, 0, w, h)
    ctx.drawImage(canvas('highlights'), 0, 0, w, h)
    this.encoding = true
    this.preview.toBlob(
      async (blob) => {
        try {
          if (!blob || this.ws.readyState !== 1) return
          const pixels = new Uint8Array(await blob.arrayBuffer())
          if (this.ws.readyState === 1 && this.ws.bufferedAmount < MAX_QUEUE)
            this.ws.send(frame({ t: 'preview' }, pixels))
        } finally {
          this.encoding = false
        }
      },
      'image/jpeg',
      0.86,
    )
  }

  focus(m: { badge: string; x: number; y: number; automatic: boolean }) {
    this.selection = { x: m.x, y: m.y }
    this.reveal = m.badge
    this.selected = ''
    this.redraw()
    focusDetail(m, this.film.width)
  }
  release(h: { badge: string; automatic: boolean; run: number }, data: Uint8Array) {
    const rgba = toRGBA(data)
    showDetail(h, rgba)
    if (this.ws.readyState === 1) this.ws.send(frame({ t: 'closeup', run: h.run }, new Uint8Array(rgba.buffer)))
  }

  freeze(reason: string) {
    if (this.stopped) return
    const ms = this.elapsed
    if (this.config.mode === 'trial' && ms < this.cutoff) this.interrupted = true
    this.stopped = {
      ...this.film.stats(ms),
      ms,
      count: this.film.count,
      samples: this.film.samples,
      interrupted: this.interrupted,
    }
    this.reason = reason
    this.fresh.clear()
    this.paint()
    send(this.ws, { t: 'stats', stats: this.stopped })
  }

  async verify() {
    if (!this.film.count) return
    const verifier = makeWorker()
    const controller = new AbortController()
    try {
      for (const { tile, badge, pixels } of this.film.checks) {
        const reference = await compute(verifier, 'CPU', this.config.scene, tile, controller.signal)
        this.checks.push({ tile, badge, ...compare(reference, pixels) })
      }
      this.verdict = this.checks.every((v) => v.pass) ? 'passed' : 'withdrawn'
    } catch {
      this.reason += ' · Verification interrupted'
      this.verdict = 'withdrawn'
    } finally {
      verifier.terminate()
    }
    send(this.ws, { t: 'verdict', verdict: this.verdict })
  }

  evidence(relay: Relay, solo?: Evidence['solo']): Evidence {
    const evidence = {
      version: VERSION,
      run: this.run,
      config: this.config,
      summary: this.stats,
      verdict: this.verdict,
      reason: this.reason,
      generated: new Date().toISOString(),
      image: this.resultImage,
      clock: {
        started: this.date,
        firstJoinMs: this.firstJoinMs,
        firstResultMs: this.accepted[0]?.ms ?? null,
        cutoffMs: this.cutoff,
      },
      renderer: rendererSettings(this.config.scene),
      order: solo ? ['solo', 'room'] : ['room'],
      accepted: this.accepted,
      rejected: this.refused,
      relay,
      checks: this.checks,
      solo,
    }
    return evidence
  }
}
