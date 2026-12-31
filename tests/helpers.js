import pako from 'pako'

/**
 * 組出測試用的 GIF（不壓縮的 LZW，結構簡單、方便對答案）。colors 最多 4 色，或剛好 256 色
 * frames: [{ pixels: 色盤編號陣列, rect: [x, y, 寬, 高], delay: 百分之一秒, disposal, transparent, interlaced }]
 */
export function makeGif(width, height, colors, frames) {
  const u16 = (value) => [value & 255, value >> 8]
  const depth = colors.length > 4 ? 8 : 2 // 色盤編號用幾位元
  const palette = Array.from({ length: 2 ** depth }, (_, i) => colors[i] || [0, 0, 0]).flat()
  const bytes = [...Buffer.from('GIF89a'), ...u16(width), ...u16(height), 0x80 | (depth - 1), 0, 0, ...palette]

  for (const frame of frames) {
    const [x, y, w, h] = frame.rect || [0, 0, width, height]
    const hasTransparent = frame.transparent !== undefined
    bytes.push(
      0x21, 0xf9, 4, ((frame.disposal || 0) << 2) | (hasTransparent ? 1 : 0),
      ...u16(frame.delay ?? 10), hasTransparent ? frame.transparent : 0, 0,
      0x2c, ...u16(x), ...u16(y), ...u16(w), ...u16(h), frame.interlaced ? 0x40 : 0
    )
    const rows = Array.from({ length: h }, (_, row) => frame.pixels.slice(row * w, (row + 1) * w))
    const order = frame.interlaced ? interlacedOrder(h) : rows.map((_, row) => row)
    const data = plainLzw(order.flatMap((row) => rows[row]), depth)
    bytes.push(depth)
    for (let i = 0; i < data.length; i += 255) bytes.push(Math.min(255, data.length - i), ...data.slice(i, i + 255))
    bytes.push(0)
  }
  return Uint8Array.from([...bytes, 0x3b])
}

function interlacedOrder(height) {
  const order = []
  for (const [start, step] of [[0, 8], [4, 8], [2, 4], [1, 2]]) {
    for (let y = start; y < height; y += step) order.push(y)
  }
  return order
}

function plainLzw(pixels, depth) {
  const clear = 2 ** depth
  const bytes = []
  let bits = 0
  let bitCount = 0
  const put = (code) => {
    bits |= code << bitCount
    bitCount += depth + 1
    while (bitCount >= 8) {
      bytes.push(bits & 255)
      bits >>= 8
      bitCount -= 8
    }
  }
  put(clear)
  pixels.forEach((pixel, i) => {
    put(pixel)
    if (i % 2 === 1) put(clear) // 一直清空字典，代碼長度就不會變
  })
  put(clear + 1)
  if (bitCount > 0) bytes.push(bits & 255)
  return bytes
}

/** 獨立寫的 APNG 解碼，用來驗證成品畫面。只支援本工具會產生的格式 */
export function decodeApng(file) {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength)
  const chunks = []
  for (let pos = 8; pos < file.length;) {
    const length = view.getUint32(pos)
    const type = String.fromCharCode(...file.subarray(pos + 4, pos + 8))
    chunks.push({ type, data: file.slice(pos + 8, pos + 8 + length) })
    pos += length + 12
  }
  const find = (type) => chunks.find((chunk) => chunk.type === type)?.data
  const u32 = (data, at) => new DataView(data.buffer).getUint32(at)
  const header = find('IHDR')
  const width = u32(header, 0)
  const height = u32(header, 4)
  const indexed = header[9] === 3
  const canvas = new Uint8Array(width * height * 4)
  const frames = []
  let control

  for (const { type, data } of chunks) {
    if (type === 'fcTL') {
      const dv = new DataView(data.buffer)
      control = {
        w: u32(data, 4), h: u32(data, 8), x: u32(data, 12), y: u32(data, 16),
        delayMs: (dv.getUint16(20) * 1000) / dv.getUint16(22), over: data[25] === 1
      }
    }
    if (type !== 'IDAT' && type !== 'fdAT') continue
    const pixels = unfilter(pako.inflate(type === 'IDAT' ? data : data.subarray(4)), control.w, control.h, indexed ? 1 : 4)
    for (let i = 0; i < control.w * control.h; i++) {
      const rgba = indexed
        ? [...find('PLTE').subarray(pixels[i] * 3, pixels[i] * 3 + 3), find('tRNS')[pixels[i]] ?? 255]
        : pixels.subarray(i * 4, i * 4 + 4)
      if (control.over && rgba[3] === 0) continue
      canvas.set(rgba, ((control.y + Math.floor(i / control.w)) * width + control.x + (i % control.w)) * 4)
    }
    frames.push({ delayMs: control.delayMs, rgba: canvas.slice() })
  }
  return { width, height, indexed, colorCount: indexed ? find('PLTE').length / 3 : null, loops: u32(find('acTL'), 4), frames }
}

function unfilter(data, width, height, bpp) {
  const stride = width * bpp
  const out = new Uint8Array(stride * height)
  for (let y = 0; y < height; y++) {
    const filter = data[y * (stride + 1)]
    for (let i = 0; i < stride; i++) {
      const at = y * stride + i
      const a = i >= bpp ? out[at - bpp] : 0
      const b = y > 0 ? out[at - stride] : 0
      const c = i >= bpp && y > 0 ? out[at - stride - bpp] : 0
      const p = a + b - c
      const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)]
      const guess = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter]
      out[at] = data[y * (stride + 1) + 1 + i] + guess
    }
  }
  return out
}

/** 固定種子的亂數，測試結果每次都一樣 */
export function makeRandom(seed) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed / 4294967296
  }
}
