/**
 * 裁邊與縮放
 */
import { LINE_SPEC } from './lineSpec.js'

/**
 * 算出放進 LINE 尺寸後的寬高，保持比例，並且至少一邊碰到上限
 * 原本就合規的尺寸不動，免得白白變模糊
 */
export function fitSize(width, height) {
  const { maxWidth, maxHeight, minOneSide } = LINE_SPEC
  const isEven = width % 2 === 0 && height % 2 === 0
  const fits = width <= maxWidth && height <= maxHeight
  if (isEven && fits && (width >= minOneSide || height >= minOneSide)) return { width, height }

  return scaleToEven(width, height, Math.min(maxWidth / width, maxHeight / height))
}

/** 檔案太大時用：縮到 LINE 允許的最小尺寸（長邊 270）。已經是最小時尺寸不變 */
export function smallestSize({ width, height }) {
  return scaleToEven(width, height, LINE_SPEC.minOneSide / Math.max(width, height))
}

/** LINE 顯示時會再縮小，寬高用偶數才不會糊 */
function scaleToEven(width, height, scale) {
  const toEven = (value) => Math.max(2, Math.round(value / 2) * 2)
  return { width: toEven(width * scale), height: toEven(height * scale) }
}

/**
 * 準備一個縮放函式，把 box 範圍內的畫面縮成 width×height
 * 半透明邊緣用「先乘透明度」的方式計算，去背的圖才不會有黑邊
 */
export function createResizer(sourceWidth, box, width, height) {
  if (box.width === width && box.height === height) {
    return (canvas) => crop(canvas, sourceWidth, box)
  }

  const columns = buildWeights(box.width, width)
  const rows = buildWeights(box.height, height)
  const temp = new Float32Array(width * box.height * 4)

  return (canvas) => {
    const source = new Uint8Array(canvas.buffer, canvas.byteOffset, canvas.byteLength)

    // 先縮橫向
    for (let y = 0; y < box.height; y++) {
      const rowStart = ((box.y + y) * sourceWidth + box.x) * 4
      for (let x = 0; x < width; x++) {
        const { start, weights } = columns[x]
        let r = 0, g = 0, b = 0, a = 0
        for (let i = 0; i < weights.length; i++) {
          const at = rowStart + (start + i) * 4
          const alpha = weights[i] * source[at + 3]
          r += alpha * source[at]
          g += alpha * source[at + 1]
          b += alpha * source[at + 2]
          a += alpha
        }
        const to = (y * width + x) * 4
        temp[to] = r / 255
        temp[to + 1] = g / 255
        temp[to + 2] = b / 255
        temp[to + 3] = a
      }
    }

    // 再縮直向
    const output = new Uint8ClampedArray(width * height * 4)
    for (let y = 0; y < height; y++) {
      const { start, weights } = rows[y]
      for (let x = 0; x < width; x++) {
        let r = 0, g = 0, b = 0, a = 0
        for (let i = 0; i < weights.length; i++) {
          const at = ((start + i) * width + x) * 4
          r += weights[i] * temp[at]
          g += weights[i] * temp[at + 1]
          b += weights[i] * temp[at + 2]
          a += weights[i] * temp[at + 3]
        }
        // 幾乎全透明或全不透明的，直接當成全透明或不透明，邊緣比較乾淨
        if (a < 8) continue
        const to = (y * width + x) * 4
        output[to] = (r * 255) / a
        output[to + 1] = (g * 255) / a
        output[to + 2] = (b * 255) / a
        output[to + 3] = a > 247 ? 255 : a
      }
    }
    return new Uint32Array(output.buffer)
  }
}

function crop(canvas, sourceWidth, box) {
  const output = new Uint32Array(box.width * box.height)
  for (let y = 0; y < box.height; y++) {
    const from = (box.y + y) * sourceWidth + box.x
    output.set(canvas.subarray(from, from + box.width), y * box.width)
  }
  return output
}

/** 每個輸出像素要參考哪幾個來源像素、各佔多少比例（Catmull-Rom，縮小時會自動擴大參考範圍） */
function buildWeights(sourceSize, targetSize) {
  const ratio = sourceSize / targetSize
  const filterScale = Math.max(1, ratio)
  const radius = 2 * filterScale

  return Array.from({ length: targetSize }, (_, i) => {
    const center = (i + 0.5) * ratio
    const start = Math.max(0, Math.ceil(center - radius - 0.5))
    const end = Math.min(sourceSize - 1, Math.floor(center + radius - 0.5))
    const weights = new Float32Array(end - start + 1)
    let total = 0
    for (let s = start; s <= end; s++) {
      const weight = catmullRom((s + 0.5 - center) / filterScale)
      weights[s - start] = weight
      total += weight
    }
    return { start, weights: weights.map((weight) => weight / total) }
  })
}

function catmullRom(distance) {
  const d = Math.abs(distance)
  if (d < 1) return 1.5 * d * d * d - 2.5 * d * d + 1
  if (d < 2) return -0.5 * d * d * d + 2.5 * d * d - 4 * d + 2
  return 0
}
