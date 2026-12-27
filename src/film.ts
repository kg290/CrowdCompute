import { SPP, TILE, type Stats, type Tile } from './shared.ts'
import { decodeRGBE, displayByte } from './render/pixels.ts'

type Check = { tile: Tile; pixels: Uint8Array<ArrayBuffer>; badge: string }

// One film per run. All timestamps use the stage's monotonic clock.
export class Film {
  readonly rgba: Uint8ClampedArray<ArrayBuffer>
  readonly footprints = new Map<string, Set<number>>()
  readonly checks: Check[] = []
  readonly width: number
  readonly height: number
  private readonly columns: number
  private readonly passes: Uint32Array
  private readonly sums: Float64Array
  private readonly previous = new Float64Array(TILE * TILE * 3)
  private readonly seen = new Set<number>()
  private readonly last = new Map<string, number>()
  private readonly random = new Uint32Array(1)
  private checkSlot = 0
  private recent: { at: number; samples: number }[] = []
  private cursor = 0
  private liveSamples = 0
  private acceptedSamples = 0
  private coveredPixels = 0
  lastAcceptedMs = 0

  constructor(width: number, height: number) {
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
      throw new RangeError('Invalid film dimensions')
    }
    this.width = width
    this.height = height
    this.columns = Math.ceil(width / TILE)
    this.passes = new Uint32Array(this.columns * Math.ceil(height / TILE))
    this.sums = new Float64Array(width * height * 3)
    this.rgba = new Uint8ClampedArray(width * height * 4)
    for (let i = 3; i < this.rgba.length; i += 4) this.rgba[i] = 255
  }

  get samples() {
    return this.acceptedSamples
  }
  get covered() {
    return this.coveredPixels
  }
  get count() {
    return this.seen.size
  }
  hasRegion(index: number) {
    return this.passes[index] > 0
  }

  add(
    tile: Tile,
    pixels: Uint8Array,
    badge: string,
    elapsedMs: number,
    deadline?: number,
    start?: number,
  ): boolean {
    const { x, y, w, h, pass } = tile
    if (
      typeof badge !== 'string' ||
      !badge ||
      !Number.isFinite(elapsedMs) ||
      elapsedMs < 0 ||
      !Number.isInteger(pass) ||
      pass < 0 ||
      pass > 0xffffffff ||
      !Number.isInteger(x) ||
      x < 0 ||
      x >= this.width ||
      x % TILE !== 0 ||
      !Number.isInteger(y) ||
      y < 0 ||
      y >= this.height ||
      y % TILE !== 0 ||
      w !== Math.min(TILE, this.width - x) ||
      h !== Math.min(TILE, this.height - y) ||
      !(pixels instanceof Uint8Array) ||
      pixels.length !== w * h * 4
    )
      return false

    const index = (y / TILE) * this.columns + x / TILE
    const key = pass * this.passes.length + index
    if (this.seen.has(key)) return false
    if (deadline !== undefined && !(performance.now() < deadline)) return false
    const n = this.passes[index] + 1

    const rgb = new Float32Array(3)
    let offset = 0
    let saved = 0
    for (let row = y; row < y + h; row++) {
      let pixel = row * this.width + x
      for (let col = 0; col < w; col++, pixel++, offset += 4) {
        decodeRGBE(pixels, offset, rgb, 0)
        for (let c = 0; c < 3; c++) {
          if (deadline !== undefined) this.previous[saved++] = this.sums[pixel * 3 + c]
          const sum = (this.sums[pixel * 3 + c] += rgb[c])
          this.rgba[pixel * 4 + c] = displayByte(sum / n)
        }
      }
    }

    // Restore the previous linear values exactly if composition crossed the trial cutoff.
    const completedAt = deadline === undefined ? undefined : performance.now()
    if (deadline !== undefined && completedAt !== undefined && completedAt >= deadline) {
      let source = 0
      for (let row = y; row < y + h; row++) {
        for (let pixel = row * this.width + x; pixel < row * this.width + x + w; pixel++) {
          for (let c = 0; c < 3; c++) {
            const prior = this.previous[source++]
            this.sums[pixel * 3 + c] = prior
            this.rgba[pixel * 4 + c] = displayByte(prior / Math.max(1, n - 1))
          }
        }
      }
      return false
    }

    if (completedAt !== undefined && start !== undefined) elapsedMs = completedAt - start
    this.lastAcceptedMs = elapsedMs
    this.seen.add(key)
    this.passes[index] = n
    if (n === 1) this.coveredPixels += w * h
    const first = !this.footprints.has(badge)
    if (first) this.footprints.set(badge, new Set())
    const marks = this.footprints.get(badge)!
    marks.delete(index)
    marks.add(index)
    this.last.set(badge, elapsedMs)
    this.saveCheck(tile, pixels, badge, first)

    const samples = w * h * SPP
    this.acceptedSamples += samples
    this.liveSamples += samples
    this.recent.push({ at: elapsedMs, samples })
    return true
  }

  // Keep each badge's first tile, then a reservoir sample from every 100 other returns.
  private saveCheck(tile: Tile, pixels: Uint8Array, badge: string, first: boolean) {
    const n = this.count - this.footprints.size
    const groupSize = ((n - 1) % 100) + 1
    if (!first && groupSize > 1 && crypto.getRandomValues(this.random)[0] * groupSize >= 2 ** 32) return

    const copy = { tile: { ...tile }, pixels: new Uint8Array(pixels), badge }
    if (first) {
      this.checks.push(copy)
    } else {
      if (groupSize === 1) this.checkSlot = this.checks.length
      this.checks[this.checkSlot] = copy
    }
  }

  stats(elapsedMs: number): Stats {
    const cutoff = elapsedMs - 5000
    while (this.cursor < this.recent.length && this.recent[this.cursor].at <= cutoff) {
      this.liveSamples -= this.recent[this.cursor++].samples
    }
    if (this.cursor && this.cursor * 2 >= this.recent.length) {
      this.recent = this.recent.slice(this.cursor)
      this.cursor = 0
    }

    let active = 0
    for (const at of this.last.values()) if (at > cutoff) active++
    const area = this.width * this.height
    return {
      active,
      total: this.footprints.size,
      rate: this.liveSamples / 5,
      coverage: this.covered / area,
      spp: this.samples / area,
    }
  }
}
