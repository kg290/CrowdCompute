import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import { PNG } from 'pngjs'
import { compareRGBA } from '../src/check.ts'
import { isDeepStrictEqual } from 'node:util'
import { rendererSettings, type Evidence } from '../src/evidence.ts'
import { Film } from '../src/film.ts'
import { renderCPU } from '../src/render/cpu.ts'
import {
  MAX_PNG,
  SPP,
  TILE,
  VERSION,
  durations,
  parseConfig,
  type Config,
  type Summary,
  type Tile,
} from '../src/shared.ts'

const MAX_EVENTS = 300_000
const MAX_FILE = 96 * 1024 * 1024
const PNG_PREFIX = 'data:image/png;base64,'

function requireValid(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message)
}

function nonnegative(n: number) {
  return Number.isFinite(n) && n >= 0
}
function count(n: number) {
  return Number.isSafeInteger(n) && n >= 0
}
function label(s: string) {
  return typeof s === 'string' && s.length > 0 && s.length <= 128
}
function cutoff(mode: Config['mode']) {
  return durations[mode] + (mode === 'live' ? 5000 : 0)
}

// Keep accounting independent of Film so a compositor counter bug cannot validate itself.
function recount(config: Config, summary: Summary, events: { tile: Tile; ms: number }[], solo = false) {
  const { width, height } = config.scene
  const columns = Math.ceil(width / TILE)
  const regions = columns * Math.ceil(height / TILE)
  const maxPass = config.mode === 'finite' ? 3 : Math.floor(events.length / regions) + 1
  const owners = new Map<number, string>()
  const attempts = new Set<number>()
  const touched = new Set<number>()
  const badges = new Set<string>()
  const active = new Set<string>()
  let covered = 0,
    samples = 0,
    recent = 0,
    bytes = 0,
    lastMs = 0

  function key({ x, y, w, h, pass }: Tile) {
    requireValid(
      count(x) &&
        count(y) &&
        x < width &&
        y < height &&
        x % TILE === 0 &&
        y % TILE === 0 &&
        w === Math.min(TILE, width - x) &&
        h === Math.min(TILE, height - y) &&
        count(pass) &&
        pass <= maxPass,
      'Invalid tile bounds or pass',
    )
    return pass * regions + (y / TILE) * columns + x / TILE
  }

  requireValid(Array.isArray(events) && events.length <= MAX_EVENTS, 'Invalid event list')
  requireValid(
    nonnegative(summary.ms) &&
      summary.ms <= cutoff(config.mode) + 1 &&
      typeof summary.interrupted === 'boolean',
    'Invalid summary time or interruption flag',
  )
  for (const event of events) {
    const { tile, ms } = event
    requireValid(
      nonnegative(ms) &&
        ms + 1 >= lastMs &&
        ms <= summary.ms + 1 &&
        (config.mode !== 'trial' || ms < durations.trial),
      'Invalid task timing',
    )
    lastMs = Math.max(lastMs, ms)
    const id = key(tile)
    const region = id % regions
    const pixels = tile.w * tile.h
    requireValid(!owners.has(id), 'Duplicate tile and pass')
    let badge = 'Solo'
    if (!solo) {
      const entry = event as Evidence['accepted'][number]
      requireValid(count(entry.id) && entry.id > 0 && !attempts.has(entry.id), 'Invalid or duplicate attempt')
      requireValid(
        label(entry.badge) &&
          (entry.backend === 'CPU' || entry.backend === 'GPU') &&
          typeof entry.light === 'boolean' &&
          nonnegative(entry.latency),
        'Invalid contributor details',
      )
      requireValid(entry.bytes === pixels * 4, 'Incorrect payload bytes')
      badge = entry.badge
      attempts.add(entry.id)
    }
    owners.set(id, badge)
    badges.add(badge)
    if (!touched.has(region)) covered += pixels
    touched.add(region)
    samples += pixels * SPP
    bytes += pixels * 4
    if (ms > summary.ms - 5000) {
      active.add(badge)
      recent += pixels * SPP
    }
  }
  const totals = {
    count: owners.size,
    samples,
    total: badges.size,
    active: active.size,
    rate: recent / 5,
    coverage: covered / (width * height),
    spp: samples / (width * height),
  }
  for (const field of Object.keys(totals) as (keyof typeof totals)[]) {
    requireValid(summary[field] === totals[field], (solo ? 'Solo' : 'Room') + ' summary mismatch for ' + field)
  }
  const complete = config.mode === 'finite' ? owners.size === 4 * regions : touched.size === regions
  return { key, owners, touched, totals, bytes, complete, lastMs }
}

function readImage(url: string, { width, height }: Config['scene']) {
  requireValid(
    typeof url === 'string' &&
      url.startsWith(PNG_PREFIX) &&
      url.length <= Math.ceil(MAX_PNG / 3) * 4 + PNG_PREFIX.length,
    'Invalid PNG data URL',
  )
  const base64 = url.slice(PNG_PREFIX.length)
  const bytes = Buffer.from(base64, 'base64')
  // Bound the decoder before inflation, including a malicious second IHDR or interlaced input.
  requireValid(
    bytes.length >= 45 &&
      bytes.toString('base64') === base64 &&
      bytes.readUInt32BE(8) === 13 &&
      bytes.toString('ascii', 12, 16) === 'IHDR' &&
      bytes.readUInt32BE(16) === width &&
      bytes.readUInt32BE(20) === height &&
      bytes[24] === 8 &&
      (bytes[25] === 2 || bytes[25] === 6) &&
      bytes[28] === 0,
    'Invalid PNG dimensions or format',
  )
  let i = 33
  for (;;) {
    requireValid(i + 12 <= bytes.length, 'Truncated PNG')
    const length = bytes.readUInt32BE(i)
    const kind = bytes.toString('ascii', i + 4, i + 8)
    i += 12 + length
    requireValid(i <= bytes.length && kind !== 'IHDR', 'Invalid PNG chunk')
    if (kind === 'IEND') {
      requireValid(i === bytes.length && length === 0, 'Invalid PNG ending')
      break
    }
  }
  return PNG.sync.read(bytes, { checkCRC: true }).data
}

function checkImage(e: Evidence, touched: Set<number>, pixels: boolean) {
  const scene = e.config.scene
  const { width, height } = scene
  const actual = readImage(e.image, scene)
  const film = pixels ? new Film(width, height) : null
  if (film) {
    for (const event of e.accepted) {
      const { tile, badge, ms } = event
      requireValid(film.add(tile, renderCPU(scene, tile), badge, ms), 'Could not replay tile')
    }
  }
  let index = 0
  const reference = new Uint8ClampedArray(TILE * TILE * 4)
  const patch = new Uint8Array(reference.length)
  for (let y = 0; y < height; y += TILE) {
    for (let x = 0; x < width; x += TILE) {
      const present = touched.has(index++)
      const span = Math.min(width - x, TILE) * 4
      let n = 0
      for (let row = y; row < Math.min(height, y + TILE); row++) {
        const start = (row * width + x) * 4
        for (let i = start; i < start + span; i += 4) {
          requireValid(actual[i + 3] === 255, 'Transparent stage pixels')
          if (!present) requireValid(!(actual[i] || actual[i + 1] || actual[i + 2]), 'Uncredited stage pixels')
        }
        if (film && present) {
          reference.set(film.rgba.subarray(start, start + span), n)
          patch.set(actual.subarray(start, start + span), n)
          n += span
        }
      }
      if (n)
        requireValid(
          compareRGBA(reference.subarray(0, n), patch.subarray(0, n)).pass,
          'Pixel mismatch in region ' + x + ', ' + y,
        )
    }
  }
  if (!film) return null
  const result = compareRGBA(film.rgba, actual)
  requireValid(result.pass, 'Full-frame pixel mismatch')
  return result
}

export function verify(input: unknown, pixels = false) {
  const e = input as Evidence
  requireValid(
    (e?.version === VERSION || (e?.version === 'studio-1' && !e.config?.scene?.model)) && count(e.run),
    'Unsupported renderer or run ID',
  )
  const config = parseConfig(e.config)
  requireValid(config, 'Invalid scene or mode')
  if (e.version === VERSION)
    requireValid(
      isDeepStrictEqual(e.renderer, rendererSettings(config.scene)),
      'Inconsistent renderer settings',
    )
  requireValid(
    ['passed', 'provisional', 'withdrawn'].includes(e.verdict) &&
      typeof e.reason === 'string' &&
      label(e.generated) &&
      Number.isFinite(Date.parse(e.generated)) &&
      label(e.clock?.started) &&
      Number.isFinite(Date.parse(e.clock.started)),
    'Invalid verdict or run timestamps',
  )
  const room = recount(config, e.summary, e.accepted)
  const first = e.accepted[0]?.ms ?? null
  const { firstResultMs, firstJoinMs, cutoffMs } = e.clock
  requireValid(
    cutoffMs === cutoff(config.mode) &&
      (firstJoinMs === null || Number.isFinite(firstJoinMs)) &&
      (first === null
        ? firstResultMs === null
        : firstResultMs !== null && nonnegative(firstResultMs) && Math.abs(first - firstResultMs) <= 1),
    'Incorrect clock boundaries',
  )
  requireValid(
    count(e.relay?.rejected) &&
      count(e.relay.retried) &&
      count(e.relay.stalled) &&
      Array.isArray(e.rejected) &&
      e.rejected.length <= MAX_EVENTS &&
      e.rejected.every(
        (r) => Number.isSafeInteger(r.id) && label(r.badge) && label(r.reason) && Number.isFinite(r.ms),
      ),
    'Invalid rejection log',
  )

  const checked = new Set<number>()
  const contributors = new Set<string>()
  requireValid(Array.isArray(e.checks) && e.checks.length <= e.accepted.length, 'Invalid check log')
  for (const check of e.checks) {
    const id = room.key(check.tile)
    requireValid(
      room.owners.has(id) && room.owners.get(id) === check.badge && !checked.has(id),
      'Check does not match a unique credited tile',
    )
    requireValid(
      nonnegative(check.mae) &&
        check.mae <= 255 &&
        count(check.p99) &&
        check.p99 <= 255 &&
        check.pass === (check.mae <= 1 && check.p99 <= 4) &&
        (check.pass || e.verdict !== 'passed'),
      'Inconsistent spot-check result',
    )
    checked.add(id)
    contributors.add(check.badge)
  }
  if (e.verdict === 'passed') {
    requireValid(
      checked.size > 0 &&
        checked.size >= Math.ceil(room.totals.count / 100) &&
        contributors.size === room.totals.total,
      'Missing required spot checks',
    )
  }

  let roomRatio: number | null = null
  if (e.solo) {
    const { backend, model, summary, calibration, checks, warmupMs, events } = e.solo
    const unstarted = backend === '' && summary.interrupted && checks === 'withdrawn' && events.length === 0
    requireValid(
      config.mode === 'trial' &&
        (label(backend) || unstarted) &&
        typeof model === 'string' &&
        nonnegative(calibration.cpu) &&
        nonnegative(calibration.gpu) &&
        nonnegative(warmupMs) &&
        (checks === 'passed' || checks === 'withdrawn'),
      'Invalid solo trial details',
    )
    recount(config, summary, events, true)
    const calibrated =
      backend === 'GPU'
        ? calibration.gpu > calibration.cpu
        : /^CPU × ([1-9]|1[0-6])$/.test(backend) && calibration.cpu >= calibration.gpu
    if (
      isDeepStrictEqual(e.order, ['solo', 'room']) &&
      e.relay.rejected === e.rejected.length &&
      calibrated &&
      calibration.cpu > 0 &&
      e.verdict === 'passed' &&
      checks === 'passed' &&
      summary.samples > 0 &&
      !e.summary.interrupted &&
      !summary.interrupted &&
      e.summary.ms === durations.trial &&
      summary.ms === durations.trial
    ) {
      roomRatio = room.totals.samples / summary.samples
    }
  }
  return {
    mode: config.mode,
    verdict: e.verdict,
    completion: room.complete ? 'complete' : 'incomplete',
    interrupted: e.summary.interrupted,
    ...room.totals,
    bytes: room.bytes,
    elapsedMs: e.summary.ms,
    firstJoinMs,
    firstResultMs,
    lastResultMs: first === null ? null : room.lastMs,
    checks: checked.size,
    rejectedEvents: e.rejected.length,
    relay: { rejected: e.relay.rejected, retried: e.relay.retried, stalled: e.relay.stalled },
    roomRatio,
    pixels: checkImage(e, room.touched, pixels),
  }
}

function readFile(path: string) {
  const fd = openSync(path, 'r')
  try {
    const stat = fstatSync(fd)
    requireValid(stat.isFile() && stat.size > 0 && stat.size <= MAX_FILE, 'Expected a JSON file up to 96 MiB')
    const buf = Buffer.alloc(stat.size)
    let offset = 0
    while (offset < buf.length) {
      const n = readSync(fd, buf, offset, buf.length - offset, null)
      requireValid(n > 0, 'Truncated evidence file')
      offset += n
    }
    return JSON.parse(buf.toString('utf8'))
  } finally {
    closeSync(fd)
  }
}

const usage = `npm run verify -- path/to/result.json [--pixels]
Recounts accepted tile events, validates recorded checks and decodes the stage PNG.
Use --pixels to rerender every accepted tile locally and compare the image.
Incomplete means fewer than four passes in finite mode or missing regions in live or trial mode.
Counts describe browser sessions. No speed extrapolation or device authentication is performed.`

if (import.meta.main) {
  const [file, option, ...extra] = process.argv.slice(2)
  if (!file || file === '--help' || extra.length || (option && option !== '--pixels')) {
    console.log(usage)
    if (file !== '--help') process.exitCode = 1
  } else {
    try {
      const report = verify(readFile(file), option === '--pixels')
      console.log(JSON.stringify(report, null, 2))
      if (report.verdict === 'withdrawn') process.exitCode = 2
    } catch (err) {
      console.error('Verification failed.', JSON.stringify(err instanceof Error ? err.message : String(err)))
      process.exitCode = 1
    }
  }
}
