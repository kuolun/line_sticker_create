/**
 * APNG 編碼，以及把成品讀回來檢查
 * 格式說明：https://www.w3.org/TR/png-3/
 */
import { deflate } from 'pako/lib/deflate.js'

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const COLOR_RGBA = 6
const COLOR_PALETTE = 3
const BLEND_REPLACE = 0 // 直接取代
const BLEND_OVER = 1 // 疊上去，全透明的像素代表「和前一幀一樣」
const DEFLATE = { level: 7 } // 實測比最高的 9 快三倍以上，檔案只大約 2%

/**
 * @param {object} options
 * @param {number} options.width
 * @param {number} options.height
 * @param {Array<Uint32Array|Uint8Array>} options.frames - 有 palette 時是色盤編號，沒有時是 32 位元顏色
 * @param {Uint8Array} [options.palette] - RGBA 色盤，第 0 色必須是全透明
 * @param {number[]} options.delays - 每幀幾毫秒
 * @param {number} options.loops - 播幾次
 * @param {number} [options.maxBytes] - 超過就提早放棄
 * @returns {Uint8Array|null} 超過 maxBytes 時回傳 null
 */
export function encodeApng({ width, height, frames, palette, delays, loops, maxBytes = Infinity }) {
  const alphaOf = palette
    ? (index) => palette[index * 4 + 3]
    : (color) => color >>> 24
  const chunks = [Uint8Array.from(SIGNATURE)]
  let size = SIGNATURE.length
  const add = (type, ...parts) => {
    const chunk = makeChunk(type, parts)
    chunks.push(chunk)
    size += chunk.length
  }

  add('IHDR', u32(width), u32(height), [8, palette ? COLOR_PALETTE : COLOR_RGBA, 0, 0, 0])
  add('acTL', u32(frames.length), u32(loops))
  if (palette) addPalette(add, palette)

  let sequence = 0
  for (let i = 0; i < frames.length; i++) {
    const picture = i === 0
      ? { x: 0, y: 0, width, height, blend: BLEND_REPLACE, data: compress(frames[0], width, height) }
      : encodeChanges(frames[i], frames[i - 1], width, height, alphaOf)

    add(
      'fcTL',
      u32(sequence++), u32(picture.width), u32(picture.height), u32(picture.x), u32(picture.y),
      u16(delays[i]), u16(1000), [0, picture.blend] // 0：播完後畫面留著給下一幀疊
    )
    if (i === 0) add('IDAT', picture.data)
    else add('fdAT', u32(sequence++), picture.data)

    if (size > maxBytes) return null
  }
  add('IEND')
  if (size > maxBytes) return null

  const file = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    file.set(chunk, offset)
    offset += chunk.length
  }
  return file
}

function addPalette(add, palette) {
  const count = palette.length / 4
  const colors = new Uint8Array(count * 3)
  const alphas = new Uint8Array(count)
  for (let i = 0; i < count; i++) {
    colors.set(palette.subarray(i * 4, i * 4 + 3), i * 3)
    alphas[i] = palette[i * 4 + 3]
  }
  const lastTransparent = alphas.findLastIndex((alpha) => alpha < 255)
  add('PLTE', colors)
  add('tRNS', alphas.subarray(0, lastTransparent + 1))
}

/** 只存和前一幀不同的那個範圍，檔案會小很多 */
function encodeChanges(current, previous, width, height, alphaOf) {
  const box = findChanges(current, previous, width, height)
  // 和前一幀完全一樣：仍然要算一幀（LINE 會數幀數），存 1 個像素就好
  if (!box) return { x: 0, y: 0, width: 1, height: 1, blend: BLEND_REPLACE, data: compress(current.slice(0, 1), 1, 1) }

  const replace = new current.constructor(box.width * box.height)
  const over = new current.constructor(box.width * box.height)
  let canOverlay = true
  let i = 0
  for (let y = 0; y < box.height; y++) {
    let at = (box.y + y) * width + box.x
    for (let x = 0; x < box.width; x++, at++, i++) {
      const pixel = current[at]
      replace[i] = pixel
      if (pixel !== previous[at]) {
        over[i] = pixel
        // 半透明疊在有東西的地方，顏色會混在一起，這種畫面就不能用疊的
        if (alphaOf(pixel) < 255 && (alphaOf(pixel) === 0 || alphaOf(previous[at]) > 0)) canOverlay = false
      }
    }
  }

  const data = compress(replace, box.width, box.height)
  if (canOverlay) {
    const overData = compress(over, box.width, box.height)
    if (overData.length < data.length) return { ...box, blend: BLEND_OVER, data: overData }
  }
  return { ...box, blend: BLEND_REPLACE, data }
}

function findChanges(current, previous, width, height) {
  let left = width, right = -1, top = height, bottom = -1
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (current[y * width + x] === previous[y * width + x]) continue
      if (x < left) left = x
      if (x > right) right = x
      if (y < top) top = y
      bottom = y
    }
  }
  return right < 0 ? null : { x: left, y: top, width: right - left + 1, height: bottom - top + 1 }
}

/** 兩種存法都試，留小的。色盤圖通常是「原樣存」較小，全彩圖通常是「存差值」較小 */
function compress(pixels, width, height) {
  const bytes = new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength)
  const bytesPerPixel = pixels.BYTES_PER_ELEMENT
  const plain = deflate(addPlainRows(bytes, width * bytesPerPixel, height), DEFLATE)
  if (bytesPerPixel === 1) return plain
  const filtered = deflate(addFilteredRows(bytes, width * bytesPerPixel, height, bytesPerPixel), DEFLATE)
  return filtered.length < plain.length ? filtered : plain
}

function addPlainRows(bytes, stride, height) {
  const rows = new Uint8Array((stride + 1) * height)
  for (let y = 0; y < height; y++) rows.set(bytes.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1)
  return rows
}

/** PNG 的五種濾波每列都算一次，選數值最小的（PNG 規格建議的做法） */
function addFilteredRows(bytes, stride, height, bpp) {
  const rows = new Uint8Array((stride + 1) * height)
  const candidates = Array.from({ length: 5 }, () => new Uint8Array(stride))
  const scores = new Float64Array(5)

  for (let y = 0; y < height; y++) {
    scores.fill(0)
    for (let i = 0; i < stride; i++) {
      const at = y * stride + i
      const value = bytes[at]
      const left = i >= bpp ? bytes[at - bpp] : 0
      const up = y > 0 ? bytes[at - stride] : 0
      const upLeft = i >= bpp && y > 0 ? bytes[at - stride - bpp] : 0
      candidates[0][i] = value
      candidates[1][i] = value - left
      candidates[2][i] = value - up
      candidates[3][i] = value - ((left + up) >> 1)
      candidates[4][i] = value - paeth(left, up, upLeft)
      for (let f = 0; f < 5; f++) {
        const result = candidates[f][i]
        scores[f] += result < 128 ? result : 256 - result
      }
    }
    const best = scores.indexOf(Math.min(...scores))
    rows[y * (stride + 1)] = best
    rows.set(candidates[best], y * (stride + 1) + 1)
  }
  return rows
}

function paeth(left, up, upLeft) {
  const estimate = left + up - upLeft
  const toLeft = Math.abs(estimate - left)
  const toUp = Math.abs(estimate - up)
  const toUpLeft = Math.abs(estimate - upLeft)
  if (toLeft <= toUp && toLeft <= toUpLeft) return left
  return toUp <= toUpLeft ? up : upLeft
}

/**
 * 把 APNG 檔讀回來，數出真正的幀數、秒數、循環次數
 * 合規檢查用的是這裡讀到的數字，不是轉檔時「打算」做成的數字
 */
export function inspectApng(file) {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength)
  const info = { width: 0, height: 0, frameCount: 0, loopMs: 0, loops: -1, bytes: file.length }

  for (let pos = 8; pos < file.length;) {
    const length = view.getUint32(pos)
    const type = String.fromCharCode(...file.subarray(pos + 4, pos + 8))
    const data = pos + 8
    if (type === 'IHDR') {
      info.width = view.getUint32(data)
      info.height = view.getUint32(data + 4)
    } else if (type === 'acTL') {
      info.loops = view.getUint32(data + 4)
    } else if (type === 'fcTL') {
      info.frameCount++
      info.loopMs += (view.getUint16(data + 20) * 1000) / view.getUint16(data + 22)
    }
    pos = data + length + 4
  }
  return info
}

/** 複製一份「無限循環」的版本，只給網頁預覽用，要下載的檔案不受影響 */
export function makeEndlessCopy(file) {
  const copy = file.slice()
  const start = SIGNATURE.length + 25 // acTL 緊接在 IHDR 後面
  copy.set(makeChunk('acTL', [copy.subarray(start + 8, start + 12), u32(0)]), start)
  return copy
}

function makeChunk(type, parts) {
  const length = parts.reduce((total, part) => total + part.length, 0)
  const chunk = new Uint8Array(length + 12)
  chunk.set(u32(length), 0)
  for (let i = 0; i < 4; i++) chunk[4 + i] = type.charCodeAt(i)
  let offset = 8
  for (const part of parts) {
    chunk.set(part, offset)
    offset += part.length
  }
  chunk.set(u32(crc32(chunk.subarray(4, offset))), offset)
  return chunk
}

function u32(value) {
  return [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255]
}

function u16(value) {
  return [(value >>> 8) & 255, value & 255]
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1
  return n
})

function crc32(bytes) {
  let crc = 0xffffffff
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 255] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}
