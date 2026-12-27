import { mkdirSync, writeFileSync } from 'node:fs'
import { PNG } from 'pngjs'
import { orbitWire } from './preview-wire.ts'
import { renderSurface } from '../src/render/ceramic.ts'
import { renderReference } from '../src/render/cpu.ts'
import { displayByte } from '../src/render/pixels.ts'
import type { Scene } from '../src/shared.ts'

// Optional model and view arguments after the pass count select the studio covers.
// node scripts/preview.ts 42 amber 1920 artifacts/teapot.png 4 teapot shaded
// node scripts/preview.ts 42 amber 1920 artifacts/teapot-wire.png 4 teapot wire
// ffmpeg -i artifacts/teapot.png -c:v libwebp -lossless 1 -compression_level 5 public/teapot.webp
// node scripts/preview.ts 42 amber 1920 artifacts/cover.png 16 orbit shaded
// ffmpeg -i artifacts/cover.png -c:v libwebp -quality 93 -compression_level 6 public/studio.webp
const [
  ,
  ,
  digits = '42',
  light = 'amber',
  size = '512',
  path = 'artifacts/preview.png',
  count = '1',
  model = 'orbit',
  view = 'shaded',
] = process.argv
if (!/^\d\d$/.test(digits) || !['amber', 'cyan', 'violet'].includes(light))
  throw Error('Expected two digits and amber, cyan or violet')
const width = Number(size),
  height = (width * 9) / 16,
  passes = Number(count)
if (!(width >= 16 && width <= 4096 && Number.isInteger(height)))
  throw Error('Width must be a multiple of 16, up to 4096')
if (!(Number.isInteger(passes) && passes >= 1 && passes <= 128)) throw Error('Expected 1–128 passes')
if (model !== 'orbit' && model !== 'teapot' && model !== 'knot') throw Error('Choose orbit, teapot or knot')
if (view !== 'shaded' && view !== 'wire') throw Error('Choose shaded or wire')
const scene: Scene = { model, width, height, digits, color: light as Scene['color'], seed: Number(digits) }
console.time('CPU')
const png = new PNG({ width, height })
const sum = new Float64Array(width * height * 3)
for (let pass = 0; pass < passes; pass++) {
  const tile = { x: 0, y: 0, w: width, h: height, pass }
  const data =
    view !== 'wire'
      ? renderReference(scene, tile)
      : model === 'orbit'
        ? orbitWire(scene, tile)
        : renderSurface(scene, tile, true)
  for (let i = 0; i < sum.length; i++) sum[i] += data[i]
}
for (let i = 0, j = 0; i < sum.length; i += 3, j += 4) {
  png.data[j] = displayByte(sum[i] / passes)
  png.data[j + 1] = displayByte(sum[i + 1] / passes)
  png.data[j + 2] = displayByte(sum[i + 2] / passes)
  png.data[j + 3] = 255
}
console.timeEnd('CPU')
mkdirSync('artifacts', { recursive: true })
writeFileSync(path, PNG.sync.write(png))
