import { randomInt } from 'node:crypto'
import {
  CONSENT,
  MAX_QUEUE,
  VERSION,
  decode,
  detail,
  durations,
  frame,
  initialStats,
  parseConfig,
  type Backend,
  type Config,
  type Member,
  type Phase,
  type RoomState,
  type Summary,
  type Verdict,
} from '../src/shared.ts'
import { Scheduler } from './scheduler.ts'

export interface Endpoint {
  bufferedAmount: number
  send(data: string | Uint8Array): void
  close?(): void
}
type Peer = {
  socket: Endpoint
  badge: string
  role: 'guest' | 'screen'
  backend?: Backend
  light: boolean
  consent: number
  ready: boolean
  paused: boolean
  requested: boolean
  issued: number
  rest: number
}
type Zoom = { who: Peer; x: number; y: number; run: number; automatic: boolean; expires: number; held: boolean }
type Pending = { packet: Uint8Array; peer: Peer; sent: number }
const names = [
  'Mint',
  'Amber',
  'Quartz',
  'Nova',
  'Pearl',
  'Indigo',
  'Peach',
  'Orbit',
  'Jade',
  'Ruby',
  'Gold',
  'Opal',
]

const send = (socket: Endpoint, m: object) => socket.send(JSON.stringify(m))
const error = (socket: Endpoint, message: string) => send(socket, { t: 'error', message })

export function cleanStats(m: Summary): Summary | null {
  const stats = initialStats()
  for (const field of ['active', 'total', 'rate', 'coverage', 'spp', 'samples', 'count', 'ms'] as const) {
    const n = m?.[field]
    if (!Number.isFinite(n) || n < 0 || n > Number.MAX_SAFE_INTEGER) return null
    stats[field] = n
  }
  if (stats.coverage > 1 || stats.active > stats.total) return null
  stats.interrupted = m.interrupted === true
  return stats
}

// Authority is the creating connection. Guest messages never reach the host command path.
export class Room {
  readonly host: Endpoint
  readonly code: string
  readonly createdAt: number
  invite: string
  readonly run = randomInt(1, 0x40000000)
  config: Config
  phase: Phase = 'lobby'
  stats = initialStats()
  verdict: Verdict = 'provisional'
  result = ''
  publication?: { id: string; key: string }
  endedAt = Infinity
  rejected = 0
  retried = 0
  stalled = 0
  private serial = 0
  private roster = new Map<Endpoint, Peer>()
  private waiting = new Set<Peer>()
  private pending = new Map<number, Pending>()
  private retryMs = 800
  private finalReceipts = new Map<number, Peer>()
  private receiptDeadline = Infinity
  private queue?: Scheduler
  private cutoff = Infinity
  private freezeAt = Infinity
  private finishAt = Infinity
  private nextReport = 0
  private spotlight = ''
  private spotlightUntil = 0
  private zoom?: Zoom
  private released?: {
    run: number
    badge: string
    x: number
    y: number
    automatic: boolean
    display?: Uint8Array
  }
  private attempted = false
  private completed = new Set<string>()

  constructor(host: Endpoint, code: string, config: Config, now: number, invite = '') {
    this.invite = invite
    this.host = host
    this.code = code
    this.config = config
    this.createdAt = now
  }
  setInvite(base: string, wifi: boolean) {
    this.invite = base
    this.notify({ t: 'invite', base, wifi })
  }

  get audience() {
    return this.roster.size
  }
  get awaiting() {
    return this.pending.size
  }
  get viewers() {
    let n = 0
    for (const p of this.roster.values()) if (p.role === 'screen') n++
    return n
  }

  enter(socket: Endpoint, role: 'guest' | 'screen', now: number) {
    const full = this.roster.size >= 256 || this.serial >= 4096
    if (full || (this.phase === 'ended' && !this.result)) {
      error(socket, full ? 'This room is full.' : 'This session has ended.')
      socket.close?.()
      return
    }
    const i = this.serial++
    const badge = names[i % names.length] + ' ' + String(Math.floor(i / names.length) + 1).padStart(2, '0')
    this.roster.set(socket, {
      socket,
      badge,
      role,
      light: false,
      consent: 0,
      ready: false,
      paused: false,
      requested: false,
      issued: -Infinity,
      rest: 0,
    })
    send(socket, {
      t: 'welcome',
      badge,
      code: this.code,
      run: this.run,
      base: this.invite,
      state: this.status(now, false),
    })
    if (role === 'screen') {
      if (this.released?.display) socket.send(this.released.display)
      else if (this.zoom) {
        const { x, y, who, automatic, run, held } = this.zoom
        send(socket, { t: 'focus', badge: who.badge, x, y, automatic, run })
        if (held) send(socket, { t: 'holding', badge: who.badge, run })
      }
    }
  }

  private status(now: number, operator: boolean): RoomState {
    const members: Member[] = []
    let ready = 0
    for (const p of this.roster.values()) {
      if (!p.ready || !p.backend || now >= p.consent) continue
      ready++
      if (operator)
        members.push({
          badge: p.badge,
          backend: p.backend,
          light: p.light,
          requested: p.requested,
          available: p.consent - now > 9000 && this.completed.has(p.badge),
        })
    }
    return {
      phase: this.phase,
      config: this.config,
      ready,
      watching: this.viewers,
      ...(operator ? { members } : {}),
      stats: this.stats,
      verdict: this.verdict,
      result: this.result,
      reserved:
        this.stats.count && (this.phase === 'frozen' || this.phase === 'ended')
          ? this.publication?.id
          : undefined,
      spotlight: this.spotlight,
    }
  }

  report(now: number) {
    const data = JSON.stringify({ t: 'state', state: this.status(now, false) })
    // Final state carries the result URL and verdict. There may be no later tick.
    const final = this.phase === 'ended'
    for (const p of this.roster.values()) if (final || p.socket.bufferedAmount < MAX_QUEUE) p.socket.send(data)
    if (final || this.host.bufferedAmount < MAX_QUEUE)
      send(this.host, {
        t: 'state',
        state: this.status(now, true),
        // The private upload key only goes to the original host after freeze.
        restoreKey: this.stats.count && (this.phase === 'frozen' || final) ? this.publication?.key : undefined,
        rejected: this.rejected,
        retried: this.retried,
        stalled: this.stalled,
      })
    this.nextReport = now + 300
  }

  private notify(m: object) {
    const msg = JSON.stringify(m)
    this.host.send(msg)
    for (const { socket } of this.roster.values()) socket.send(msg)
  }

  private abandon(p: Peer, now: number) {
    this.waiting.delete(p)
    this.queue?.release(p.badge)
    p.ready = false
    p.requested = false
    if (this.zoom?.who === p) this.handoff(now)
  }

  remove(socket: Endpoint, now: number) {
    const p = this.roster.get(socket)
    if (!p) return
    this.roster.delete(socket)
    this.abandon(p, now)
  }

  private expire(p: Peer, now: number) {
    if (!p.consent || now < p.consent) return
    p.consent = 0
    this.abandon(p, now)
    send(p.socket, { t: 'expired' })
  }

  guestMessage(socket: Endpoint, m: any, now: number) {
    const p = this.roster.get(socket)
    if (!p || p.role === 'screen' || this.phase === 'ended') return
    this.expire(p, now)
    if (m.t === 'join') {
      if ((this.phase !== 'lobby' && this.phase !== 'render') || now >= this.cutoff)
        return error(socket, 'The render has closed. You can still watch.')
      if (m.v !== VERSION) return error(socket, 'The renderer has changed. Refresh this page.')
      if (p.consent || typeof m.light !== 'boolean') return
      p.light = m.light
      p.consent = now + CONSENT
      p.paused = false
      send(this.host, { t: 'joined' })
      send(socket, { t: 'admitted', remaining: CONSENT })
      return
    }
    if (!p.consent) return
    switch (m.t) {
      case 'stop':
      case 'pause':
        this.abandon(p, now)
        p.paused = true
        if (m.t === 'stop') p.consent = 0
        break
      case 'resume':
        if (p.paused) {
          p.paused = false
          send(socket, { t: 'admitted', remaining: p.consent - now })
        }
        break
      case 'ready':
        if (p.paused || p.ready || (m.backend !== 'CPU' && m.backend !== 'GPU')) return
        p.backend = m.backend
        p.ready = true
        this.waiting.add(p)
        break
      case 'pull':
        if (p.ready) this.waiting.add(p)
        break
      case 'request':
        if (p.ready && this.completed.has(p.badge)) p.requested = true
        break
      case 'held': {
        const z = this.zoom
        if (!z || z.automatic || z.who !== p || z.held || m.run !== z.run || now >= z.expires) return
        z.held = true
        z.expires = Math.min(this.finishAt, p.consent, now + 5000)
        this.notify({ t: 'holding', badge: p.badge, run: z.run })
        break
      }
    }
  }

  private reject(p: Peer, reason: string, id?: number) {
    this.rejected++
    const event = {
      t: 'rejected',
      id: Number.isSafeInteger(id) ? id : 0,
      badge: p.badge,
      reason,
      total: this.rejected,
    }
    send(p.socket, event)
    if (this.rejected <= 1000 && this.host.bufferedAmount < MAX_QUEUE) send(this.host, event)
    else if (this.rejected === 1001) send(this.host, { t: 'truncated', total: this.rejected })
  }

  guestFrame(socket: Endpoint, bytes: Uint8Array, now: number) {
    const p = this.roster.get(socket)
    if (!p || p.role !== 'guest') return
    this.expire(p, now)
    const msg = decode(bytes)
    if (this.phase === 'ended') return this.reject(p, 'closed', msg?.header.id)
    if (!msg || !p.ready || msg.header.v !== VERSION)
      return this.reject(p, 'inactive or incompatible', msg?.header.id)
    const { header: h, data } = msg
    // The brightest supported lights fit in eight integer bits of linear radiance.
    for (let i = 3; i < data.length; i += 4) if (data[i] > 136) return this.reject(p, 'invalid radiance', h.id)
    if (h.t === 'detail') return this.receiveDetail(p, h.run, data, now)
    if (
      h.t !== 'tile' ||
      h.run !== this.run ||
      !Number.isSafeInteger(h.id) ||
      now >= this.freezeAt ||
      (this.phase !== 'render' && this.phase !== 'drain')
    )
      return this.reject(p, 'wrong run or closed', h.id)
    const tile = this.queue?.expected(p.badge, h.id)
    if (!tile) return this.reject(p, 'duplicate or stale', h.id)
    if (data.length !== tile.w * tile.h * 4) return this.reject(p, 'invalid length', h.id)
    if (!this.queue!.submit(p.badge, h.id, now)) return this.reject(p, 'lease expired', h.id)
    const latency = Math.round((now - p.issued) * 100) / 100
    if (p.light) p.rest = now + (now - p.issued)
    const packet = frame(
      {
        t: 'tile',
        v: VERSION,
        run: this.run,
        id: h.id,
        tile,
        badge: p.badge,
        backend: p.backend,
        light: p.light,
        latency,
      },
      data,
    )
    const item = { packet, peer: p, sent: -Infinity }
    this.pending.set(h.id, item)
    this.forward(item, now)
    return true
  }

  private forward(item: Pending, now: number) {
    if (this.host.bufferedAmount >= MAX_QUEUE || now - item.sent < this.retryMs) return
    if (item.sent !== -Infinity) this.retried++
    item.sent = now
    this.host.send(item.packet)
  }

  hostMessage(m: any, now: number) {
    switch (m.t) {
      case 'configure': {
        if (this.phase !== 'lobby') return
        const conf = parseConfig(m.config)
        if (!conf) return error(this.host, 'Choose a supported scene and size.')
        this.config = conf
        this.report(now)
        break
      }
      case 'start': {
        if (this.phase !== 'lobby') return
        if (![...this.roster.values()].some((p) => p.ready && p.consent > now))
          return error(this.host, 'Wait for a contributor to finish calibration.')
        const { scene, mode, fixed } = this.config
        this.queue = new Scheduler(
          scene.width,
          scene.height,
          scene.seed,
          mode === 'finite' ? 4 : Infinity,
          fixed,
        )
        this.phase = 'render'
        this.cutoff = now + durations[mode]
        this.freezeAt = this.cutoff + (mode === 'live' ? 5000 : 0)
        this.finishAt = now + CONSENT
        this.notify({ t: 'started', config: this.config, run: this.run })
        this.report(now)
        break
      }
      case 'ack': {
        if (m.run !== this.run) return
        // A pre-cutoff composition may arrive just before freeze and its ACK just after.
        // Never forward, render or score during this grace period. Only deliver the receipt.
        if (this.finalReceipts.size && now < this.receiptDeadline) {
          const peer = this.finalReceipts.get(m.id)
          if (peer && this.roster.has(peer.socket)) {
            if (this.phase === 'frozen') this.completed.add(peer.badge)
            send(peer.socket, { t: 'accepted', id: m.id })
          }
          this.finalReceipts.delete(m.id)
          return
        }
        const item = this.pending.get(m.id)
        if (!item || !this.queue?.ack(m.id, now)) return
        this.pending.delete(m.id)
        // Allow slow presenter uplinks to drain before sending a second copy.
        // A missing acknowledgement still triggers a retry within four seconds.
        this.retryMs = Math.max(800, this.retryMs * 0.99, Math.min(4000, (now - item.sent) * 2.5))
        this.completed.add(item.peer.badge)
        if (this.roster.has(item.peer.socket)) send(item.peer.socket, { t: 'accepted', id: m.id })
        if (this.queue.done) this.freeze(now)
        break
      }
      case 'stats': {
        const stats = cleanStats(m.stats)
        if (stats && !this.result) this.stats = stats
        break
      }
      case 'spotlight': {
        if (this.phase === 'ended' || !this.completed.has(m.badge)) return
        this.spotlight = m.badge
        this.spotlightUntil = now + 5000
        for (const p of this.roster.values()) if (p.badge === m.badge) p.requested = false
        this.notify({ t: 'spotlight', badge: m.badge })
        break
      }
      case 'freeze':
        this.freeze(now)
        break
      case 'zoom':
        this.beginDetail(m, now)
        break
      case 'end':
        this.end(now)
        break
      case 'verdict':
        if (
          (this.phase === 'frozen' || this.phase === 'ended') &&
          this.verdict === 'provisional' &&
          (m.verdict === 'passed' || m.verdict === 'withdrawn')
        ) {
          this.verdict = m.verdict
          this.report(now)
        }
    }
  }

  private beginDetail(m: any, now: number) {
    const { x, y, badge } = m
    const { scene } = this.config
    if (
      this.phase !== 'frozen' ||
      this.attempted ||
      this.stats.coverage !== 1 ||
      !Number.isInteger(x) ||
      !Number.isInteger(y) ||
      x < 0 ||
      y < 0 ||
      x + 16 > scene.width ||
      y + 16 > scene.height
    )
      return error(this.host, 'Pick a detail after the full picture is covered.')
    const who = [...this.roster.values()].find(
      (p) => p.badge === badge && p.ready && p.consent > now + 9000 && this.completed.has(p.badge),
    )
    if (!who || this.finishAt <= now + 9000)
      return error(this.host, 'No contributor available for a full release window.')
    this.attempted = true
    this.spotlight = ''
    this.offer(who, x, y, false, now)
  }

  private offer(who: Peer, x: number, y: number, automatic: boolean, now: number) {
    const run = this.run + (automatic ? 2 : 1)
    this.zoom = { who, x, y, automatic, expires: now + 4000, run, held: false }
    this.notify({ t: 'focus', badge: who.badge, x, y, automatic, run })
    send(who.socket, { t: 'magnify', ...detail(this.config.scene, x, y), run, automatic })
  }

  private handoff(now: number) {
    const z = this.zoom
    if (!z) return
    this.zoom = undefined
    send(z.who.socket, { t: 'cancel', run: z.run })
    if (!z.automatic && this.finishAt > now + 4000) {
      const other = [...this.roster.values()].find(
        (p) => p !== z.who && p.ready && p.consent > now + 4000 && this.completed.has(p.badge),
      )
      if (other) return this.offer(other, z.x, z.y, true, now)
    }
    this.notify({ t: 'unavailable' })
  }

  private receiveDetail(p: Peer, run: number, data: Uint8Array, now: number) {
    const z = this.zoom
    if (
      !z ||
      z.who !== p ||
      z.run !== run ||
      this.phase !== 'frozen' ||
      now >= z.expires ||
      !(z.held || z.automatic) ||
      data.length !== 64 * 64 * 4
    )
      return this.reject(p, 'invalid close-up')
    this.zoom = undefined
    this.released = { badge: p.badge, run, x: z.x, y: z.y, automatic: z.automatic }
    this.host.send(frame({ t: 'detail', ...this.released }, data))
    this.notify({ t: 'released', badge: p.badge })
  }

  // The stage sends one display-ready 64×64 copy after the owner releases the close-up.
  shareDetail(run: number, rgba: Uint8Array) {
    const detail = this.released
    if (
      this.phase !== 'frozen' ||
      !detail ||
      detail.run !== run ||
      detail.display ||
      rgba.length !== 64 * 64 * 4
    )
      return
    detail.display = frame({ t: 'closeup', ...detail }, rgba)
    this.preview(detail.display)
  }

  private freeze(now: number) {
    if (this.phase !== 'render' && this.phase !== 'drain') return
    this.phase = 'frozen'
    this.waiting.clear()
    this.receiptDeadline = now + 5000
    for (const [id, p] of this.pending) if (p.sent !== -Infinity) this.finalReceipts.set(id, p.peer)
    this.pending.clear()
    this.queue = undefined
    this.notify({ t: 'frozen' })
    this.report(now)
  }

  end(now: number) {
    if (this.phase === 'ended') return
    this.freeze(now)
    this.phase = 'ended'
    this.endedAt = now
    this.released = undefined
    this.zoom = undefined
    this.completed.clear()
    this.spotlight = ''
    this.waiting.clear()
    for (const p of this.roster.values()) {
      p.consent = 0
      p.ready = false
      p.requested = false
    }
    this.notify({ t: 'ended' })
    this.report(now)
  }

  // Pull requests and the housekeeping timer share this queue and its backpressure limits.
  tick(now: number) {
    if (this.finalReceipts.size && now >= this.receiptDeadline) this.finalReceipts.clear()
    if (this.phase === 'ended') return
    if (now >= this.finishAt || now - this.createdAt >= 30 * 60_000) return this.end(now)
    if (this.phase === 'render' && now >= this.cutoff) this.phase = 'drain'
    if (now >= this.freezeAt) this.freeze(now)
    if (this.zoom && now >= this.zoom.expires) this.handoff(now)
    if (now >= this.spotlightUntil) this.spotlight = ''
    for (const p of this.roster.values()) this.expire(p, now)
    for (const item of this.pending.values()) this.forward(item, now)
    const q = this.queue
    if (q) {
      for (const { worker, ids } of q.expire(now)) {
        const p = [...this.roster.values()].find((peer) => peer.badge === worker)
        if (p) send(p.socket, { t: 'abandon', ids })
      }
      if (this.phase === 'render') {
        if (this.host.bufferedAmount >= MAX_QUEUE || this.pending.size >= 256) {
          this.stalled++
        } else {
          // Preserve arrival order within each group. Initial one-tile offers precede refills.
          for (const first of [true, false]) {
            for (const p of this.waiting) {
              if ((p.issued === -Infinity) !== first) continue
              if (p.rest > now || p.socket.bufferedAmount >= MAX_QUEUE || !p.ready) continue
              // Count work still in phones as well as tiles waiting on the host.
              if (q.inFlight >= 256) break
              const jobs = q.take(p.badge, now, p.light, 256 - q.inFlight)
              if (!jobs.length) continue
              p.issued = now
              this.waiting.delete(p)
              send(p.socket, { t: 'work', run: this.run, jobs })
            }
          }
        }
      }
    }
    if (now >= this.nextReport) this.report(now)
  }

  disconnectGuests(reason?: string) {
    for (const peer of this.roster.values()) {
      if (reason) send(peer.socket, { t: 'error', message: reason })
      peer.socket.close?.()
    }
    this.roster.clear()
  }

  // Only operator-composed, downscaled previews go to viewers.
  preview(bytes: Uint8Array) {
    for (const p of this.roster.values())
      if (p.role === 'screen' && p.socket.bufferedAmount < MAX_QUEUE) p.socket.send(bytes)
  }
}
