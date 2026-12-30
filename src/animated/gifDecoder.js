/**
 * GIF 解碼：純 JavaScript，不靠瀏覽器的圖片功能，所以每個瀏覽器的結果都一樣
 * 壞檔的處理方式比照瀏覽器：讀得到幾幀就用幾幀
 */
import { ConvertError } from './convertError.js'

const MAX_PIXELS = 50000000 // 畫布上限，避免壞檔宣稱超大尺寸把記憶體吃光

/**
 * 讀出 GIF 的結構，還不解壓縮畫面
 * @param {Uint8Array} bytes
 */
export function parseGif(bytes) {
  const header = String.fromCharCode(...bytes.subarray(0, 6))
  if (header !== 'GIF87a' && header !== 'GIF89a') {
    throw new ConvertError('這不是 GIF 檔。目前只能轉 GIF，影片和一般圖片還不行。如果檔名結尾是 .gif，可能只是改過副檔名，請重新下載原檔。')
  }

  const u16 = (at) => bytes[at] | (bytes[at + 1] << 8)
  let width = u16(6)
  let height = u16(8)
  let pos = 13

  const readPalette = (packed) => {
    if (!(packed & 0x80)) return null
    const start = pos
    pos += 3 * (2 << (packed & 7))
    return bytes.subarray(start, pos)
  }

  // 跳過一串子區塊，回傳有沒有正常結束
  const skipSubBlocks = () => {
    while (pos < bytes.length) {
      const size = bytes[pos++]
      if (size === 0) return true
      pos += size
    }
    return false
  }

  const globalPalette = readPalette(bytes[10])
  const frames = []
  let control = { delayMs: 100, disposal: 0, transparentIndex: -1 }
  let damaged = false // 有沒有讀不到的內容。畫面資料夠不夠，要到 forEachFrame() 才知道

  while (pos < bytes.length) {
    const block = bytes[pos++]
    if (block === 0x3b) break // 檔尾

    if (block === 0x21) { // 延伸區塊，只需要其中的「播放控制」
      const type = bytes[pos++]
      if (type === 0xf9 && bytes[pos] >= 4) {
        const packed = bytes[pos + 1]
        const delayMs = u16(pos + 2) * 10
        const disposal = (packed >> 2) & 7
        control = {
          // 瀏覽器會把 10 毫秒以下當成 100 毫秒，照做，速度才會和使用者看到的一樣
          delayMs: delayMs <= 10 ? 100 : delayMs,
          disposal: disposal === 4 ? 3 : disposal, // 有些舊工具把 3 寫成 4
          transparentIndex: packed & 1 ? bytes[pos + 4] : -1
        }
      }
      if (!skipSubBlocks()) {
        damaged = true
        break
      }
      continue
    }

    if (block === 0x2c) { // 一幀畫面
      const frame = {
        ...control,
        x: u16(pos),
        y: u16(pos + 2),
        width: u16(pos + 4) || width,
        height: u16(pos + 6) || height
      }
      const packed = bytes[pos + 8]
      pos += 9
      frame.interlaced = (packed & 0x40) !== 0
      frame.palette = readPalette(packed) || globalPalette
      frame.dataStart = pos
      pos++ // LZW 起始位元數
      const finished = skipSubBlocks()
      if (!finished) {
        damaged = true
        if (frames.length > 0) break // 檔案在這一幀中間斷掉，前面有完整的幀就不要這半張
      }

      if (frames.length === 0) {
        // 第一幀比畫布大時，瀏覽器會放大畫布
        width = Math.max(width, frame.x + frame.width)
        height = Math.max(height, frame.y + frame.height)
      }
      if (frame.palette) frames.push(frame)
      control = { delayMs: 100, disposal: 0, transparentIndex: -1 }
      if (!finished) break
      continue
    }

    if (block !== 0) { // 認不得的區塊，後面的內容不可靠
      damaged = true
      break
    }
  }

  if (frames.length === 0 || width === 0 || height === 0) {
    throw new ConvertError('這個 GIF 檔壞了，讀不到任何畫面。請重新下載或重新匯出一次。')
  }
  if (width * height > MAX_PIXELS) {
    throw new ConvertError(`這個 GIF 的尺寸太大（${width}×${height}），請先縮小再轉。`)
  }

  return { bytes, width, height, frames, damaged }
}

/**
 * 依序疊出每一幀的完整畫面
 * @param {object} gif - parseGif() 的結果
 * @param {(canvas: Uint32Array, index: number) => boolean|void} visit - 回傳 false 就提早結束。
 *   canvas 每幀共用同一塊記憶體，要留著用請自己複製
 */
export function forEachFrame(gif, visit) {
  const { bytes, width, height, frames } = gif
  const canvas = new Uint32Array(width * height)

  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i]
    const before = frame.disposal === 3 ? canvas.slice() : null
    const complete = drawFrame(bytes, canvas, width, height, frame)
    if (!complete) gif.damaged = true
    if (visit(canvas, i) === false) return

    if (frame.disposal === 2) clearFrame(canvas, width, height, frame)
    if (before) canvas.set(before)
  }
}

/** @returns {boolean} 畫面資料是否完整 */
function drawFrame(bytes, canvas, width, height, frame) {
  const { x, y, palette, transparentIndex } = frame
  const { indices, count } = decodeLzw(bytes, frame.dataStart, frame.width * frame.height)
  const colors = toCanvasColors(palette)
  const visibleWidth = Math.min(frame.width, width - x)

  for (let row = 0; row < frame.height; row++) {
    const start = row * frame.width
    if (start >= count) break
    const canvasY = y + (frame.interlaced ? interlacedRow(row, frame.height) : row)
    if (canvasY >= height) continue

    const end = Math.min(start + visibleWidth, count)
    let target = canvasY * width + x
    for (let i = start; i < end; i++, target++) {
      const index = indices[i]
      if (index !== transparentIndex && index < colors.length) canvas[target] = colors[index]
    }
  }
  return count === indices.length
}

function clearFrame(canvas, width, height, frame) {
  const right = Math.min(frame.x + frame.width, width)
  const bottom = Math.min(frame.y + frame.height, height)
  for (let y = frame.y; y < bottom; y++) {
    if (right > frame.x) canvas.fill(0, y * width + frame.x, y * width + right)
  }
}

/** 色盤轉成可以直接寫進畫布的 32 位元顏色（記憶體順序是 R、G、B、A） */
function toCanvasColors(palette) {
  const count = Math.floor(palette.length / 3)
  const rgba = new Uint8Array(count * 4)
  for (let i = 0; i < count; i++) {
    rgba.set(palette.subarray(i * 3, i * 3 + 3), i * 4)
    rgba[i * 4 + 3] = 255
  }
  return new Uint32Array(rgba.buffer)
}

/** 交錯式 GIF 分四輪存：第 0、8、16… 列，第 4、12… 列，第 2、6… 列，第 1、3… 列 */
function interlacedRow(row, height) {
  for (const [start, step] of [[0, 8], [4, 8], [2, 4], [1, 2]]) {
    const rows = Math.ceil((height - start) / step)
    if (rows > 0) {
      if (row < rows) return start + row * step
      row -= rows
    }
  }
  return height
}

/**
 * GIF 的 LZW 解壓縮。資料不完整時，count 會小於 pixelCount
 */
function decodeLzw(bytes, start, pixelCount) {
  const indices = new Uint8Array(pixelCount)
  const minCodeSize = bytes[start]
  if (!(minCodeSize >= 1 && minCodeSize <= 8)) return { indices, count: 0 }

  const clearCode = 1 << minCodeSize
  const endCode = clearCode + 1
  const prefix = new Uint16Array(4096)
  const suffix = new Uint8Array(4096)
  const stack = new Uint8Array(4097)
  for (let i = 0; i < clearCode; i++) suffix[i] = i

  let codeSize = minCodeSize + 1
  let nextCode = endCode + 1
  let previous = -1
  let firstByte = 0

  let pos = start + 1
  let blockLeft = 0
  let bits = 0
  let bitCount = 0
  let count = 0

  while (count < pixelCount) {
    while (bitCount < codeSize) {
      if (blockLeft === 0) {
        blockLeft = bytes[pos++]
        if (!blockLeft) return { indices, count }
      }
      if (pos >= bytes.length) return { indices, count }
      bits |= bytes[pos++] << bitCount
      bitCount += 8
      blockLeft--
    }
    const code = bits & ((1 << codeSize) - 1)
    bits >>>= codeSize
    bitCount -= codeSize

    if (code === clearCode) {
      codeSize = minCodeSize + 1
      nextCode = endCode + 1
      previous = -1
      continue
    }
    if (code === endCode) break

    // 只有「剛好是下一個要新增的代碼」可以超出目前的表，其他情況是壞資料
    if (code > nextCode || (code === nextCode && previous === -1)) break
    if (previous === -1 && code >= clearCode) break

    let depth = 0
    let current = code
    if (code === nextCode) {
      stack[depth++] = firstByte
      current = previous
    }
    while (current >= clearCode) {
      stack[depth++] = suffix[current]
      current = prefix[current]
    }
    firstByte = suffix[current]
    stack[depth++] = firstByte

    if (previous !== -1 && nextCode < 4096) {
      prefix[nextCode] = previous
      suffix[nextCode] = firstByte
      nextCode++
      if (nextCode === 1 << codeSize && codeSize < 12) codeSize++
    }
    previous = code

    while (depth > 0 && count < pixelCount) indices[count++] = stack[--depth]
  }

  return { indices, count }
}
