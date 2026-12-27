import { TILE, type Tile } from '../src/shared.ts'

interface Batch {
  worker: string
  start: number
  deadline: number
  outstanding: Set<number>
  size: number
  acknowledged: number
  firstReturn?: number
  lastReturn?: number
}

interface Pass {
  ready: Tile[]
  remaining: number
}

export class Scheduler {
  private readonly maxPasses: number
  private readonly fixed: boolean
  private readonly regions: Omit<Tile, 'pass'>[] = []
  private readonly passes = new Map<number, Pass>()
  private readonly batches = new Map<string, Batch>()
  private readonly attempts = new Map<number, { batch: Batch; tile: Tile }>()
  private readonly timings = new Map<string, { duration: number; perTile: number }>()
  private oldest = 0
  private nextId = 1

  constructor(width: number, height: number, seed: number, maxPasses = Infinity, fixed = false) {
    this.maxPasses = maxPasses
    this.fixed = fixed
    const regions = this.regions
    for (let y = 0; y < height; y += TILE) {
      for (let x = 0; x < width; x += TILE) {
        regions.push({ x, y, w: Math.min(TILE, width - x), h: Math.min(TILE, height - y) })
      }
    }
    // Seeded Fisher-Yates keeps dispatch order independent of the connected devices.
    for (let i = regions.length - 1; i > 0; i--) {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
      const j = Math.floor((seed / 2 ** 32) * (i + 1))
      const temp = regions[i]
      regions[i] = regions[j]
      regions[j] = temp
    }
  }

  get inFlight(): number {
    return this.attempts.size
  }

  get done(): boolean {
    return this.oldest >= this.maxPasses
  }

  private nextTile(): Tile | undefined {
    // Permit overlap with stragglers, always draining retries from the oldest pass first.
    const limit = Math.min(this.maxPasses, this.oldest + 2)
    for (let pass = this.oldest; pass < limit; pass++) {
      let state = this.passes.get(pass)
      if (!state) {
        const ready = this.regions.map((region) => ({ ...region, pass }))
        state = { ready, remaining: ready.length }
        this.passes.set(pass, state)
      }
      const tile = state.ready.pop()
      if (tile) return tile
    }
  }

  take(worker: string, now: number, light = false, limit = 8): { id: number; tile: Tile }[] {
    if (this.batches.has(worker) || this.done) return []
    const timing = this.timings.get(worker)
    const count =
      !timing || this.fixed || light ? 1 : Math.min(8, Math.max(1, Math.round(375 / timing.perTile)))
    const lease = Math.min(5000, Math.max(2000, 3 * (timing?.duration ?? 0)))
    const batch: Batch = {
      worker,
      start: now,
      deadline: now + lease,
      outstanding: new Set(),
      size: 0,
      acknowledged: 0,
    }
    const jobs = []
    while (jobs.length < Math.min(count, limit)) {
      const tile = this.nextTile()
      if (!tile) break
      const id = this.nextId++
      batch.outstanding.add(id)
      this.attempts.set(id, { batch, tile })
      jobs.push({ id, tile })
    }
    batch.size = jobs.length
    if (batch.size) this.batches.set(worker, batch)
    return jobs
  }

  expected(worker: string, id: number): Tile | null {
    return this.batches.get(worker)?.outstanding.has(id) ? this.attempts.get(id)!.tile : null
  }

  submit(worker: string, id: number, now: number): Tile | null {
    const batch = this.batches.get(worker)
    if (!batch || now >= batch.deadline || !batch.outstanding.delete(id)) return null
    batch.firstReturn ??= now
    batch.lastReturn = now
    // The relay now owns delivery. Worker disconnection cannot requeue these pixels.
    return this.attempts.get(id)!.tile
  }

  ack(id: number, now: number): boolean {
    const job = this.attempts.get(id)
    if (!job || job.batch.outstanding.has(id)) return false
    this.attempts.delete(id)
    this.passes.get(job.tile.pass)!.remaining--
    while (this.passes.get(this.oldest)?.remaining === 0) this.passes.delete(this.oldest++)

    const { batch } = job
    batch.acknowledged++
    if (batch.acknowledged === batch.size && this.batches.get(batch.worker) === batch) {
      this.batches.delete(batch.worker)
      const duration = Math.max(1, now - batch.start)
      const prev = this.timings.get(batch.worker)
      // A distant phone can spend more than 375 ms just waiting for the network.
      // Probe a pair after a successful first job. Their separation excludes the
      // round trip shared by the batch. Leases still use the entire elapsed time.
      const ms =
        batch.size > 1
          ? Math.max(1, (batch.lastReturn! - batch.firstReturn!) / (batch.size - 1))
          : !prev && duration < 1000
            ? Math.min(duration, 375 / 2)
            : duration
      this.timings.set(batch.worker, { duration, perTile: prev ? (ms + prev.perTile) / 2 : ms })
    }
    return true
  }

  release(worker: string): number[] {
    this.timings.delete(worker)
    const batch = this.batches.get(worker)
    if (!batch) return []
    this.batches.delete(worker)
    for (const id of batch.outstanding) {
      const { tile } = this.attempts.get(id)!
      this.attempts.delete(id)
      this.passes.get(tile.pass)!.ready.push(tile)
    }
    return [...batch.outstanding]
  }

  expire(now: number): { worker: string; ids: number[] }[] {
    const expired = []
    for (const [worker, batch] of this.batches) {
      if (!batch.outstanding.size || now < batch.deadline) continue
      expired.push({ worker, ids: this.release(worker) })
      // A timeout is a lower bound. Give slow phones a longer lease for one tile.
      const duration = now - batch.start
      this.timings.set(worker, { duration, perTile: duration })
    }
    return expired
  }
}
