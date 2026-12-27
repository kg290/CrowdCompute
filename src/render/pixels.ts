// Tile averages are linear. A shared power-of-two exponent preserves HDR in 4 bytes.
export function encodeRGBE(out: Uint8Array, at: number, r: number, g: number, b: number) {
  const peak = Math.max(r, g, b)
  if (peak < 1e-32) {
    out.fill(0, at, at + 4)
    return
  }
  const exponent = Math.floor(Math.log2(peak)) + 1
  const scale = 2 ** (8 - exponent)
  out[at] = Math.min(255, r * scale + 0.5)
  out[at + 1] = Math.min(255, g * scale + 0.5)
  out[at + 2] = Math.min(255, b * scale + 0.5)
  out[at + 3] = exponent + 128
}

const scales = Float32Array.from({ length: 256 }, (_, i) => (i === 0 ? 0 : 2 ** (i - 136)))

export function decodeRGBE(src: Uint8Array, offset: number, out: Float32Array, at: number) {
  const scale = scales[src[offset + 3]]
  out[at] = src[offset] * scale
  out[at + 1] = src[offset + 1] * scale
  out[at + 2] = src[offset + 2] * scale
}

// Apply the filmic shoulder and display gamma once, after combining passes.
export function displayByte(linear: number): number {
  const x = Math.max(0, linear)
  const mapped = (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14)
  return Math.round(255 * Math.sqrt(Math.min(1, mapped)))
}

export function toRGBA(src: Uint8Array): Uint8ClampedArray<ArrayBuffer> {
  const dst = new Uint8ClampedArray(src.length)
  const rgb = new Float32Array(3)
  for (let i = 0; i < src.length; i += 4) {
    decodeRGBE(src, i, rgb, 0)
    dst[i] = displayByte(rgb[0])
    dst[i + 1] = displayByte(rgb[1])
    dst[i + 2] = displayByte(rgb[2])
    dst[i + 3] = 255
  }
  return dst
}
