/**
 * 單張 GIF → LINE 動態貼圖 APNG
 * 全部在瀏覽器裡計算，沒有任何網路連線
 */
import { LINE_SPEC, checkSpec } from './lineSpec.js'
import { ConvertError } from './convertError.js'
import { parseGif, forEachFrame } from './gifDecoder.js'
import { planTimeline } from './timeline.js'
import { fitSize, smallestSize, createResizer } from './resize.js'
import { exactPalette, reduceColors } from './palette.js'
import { encodeApng, inspectApng } from './apng.js'

const COLOR_STEPS = [256, 128, 64] // 不失真版超過 1MB 時，依序嘗試的顏色數

/**
 * @param {Uint8Array} bytes - GIF 檔內容
 * @param {(percent: number) => void} [onProgress]
 */
export function convertGif(bytes, onProgress = () => {}) {
  const gif = parseGif(bytes)

  // 第一趟：找出哪些幀真的有變化、圖案實際佔多大
  const { pictures, box, opaque } = scan(gif, (ratio) => onProgress(ratio * 35))
  if (pictures.length === 1) {
    throw new ConvertError(gif.frames.length === 1
      ? '這個 GIF 只有一個畫面，不會動。LINE 動態貼圖至少要有兩個不同的畫面。'
      : '這個 GIF 的每一幀都一樣，不會動。LINE 會直接擋下這種檔案，請換一個有動作的 GIF。')
  }

  const plan = planTimeline(pictures.map((picture) => picture.duration))

  // 第二趟：只把選中的幀縮成 LINE 尺寸，再寫成檔案
  const makeFile = (size, from, to) => {
    const report = (ratio) => onProgress(from + ratio * (to - from))
    const frames = render(gif, pictures, plan, box, size, (ratio) => report(ratio * 0.4))
    return encode(frames, plan, size, (ratio) => report(0.4 + ratio * 0.6))
  }
  const largest = fitSize(box.width, box.height)
  const smallest = smallestSize(largest)
  let output = makeFile(largest, 35, 85)
  // 顏色降到最少還是超過 1MB，才犧牲尺寸
  const shrunk = output.file.length > LINE_SPEC.maxBytes && smallest.width < largest.width
  if (shrunk) output = makeFile(smallest, 85, 100)

  const { file, colors } = output
  const apng = inspectApng(file)

  return {
    file,
    apng,
    checks: checkSpec(apng),
    source: {
      width: gif.width,
      height: gif.height,
      frameCount: gif.frames.length,
      ms: pictures.reduce((total, picture) => total + picture.duration, 0),
      bytes: bytes.length,
      damaged: gif.damaged
    },
    changes: {
      speed: plan.speed,
      repeats: plan.repeats,
      usedPictures: new Set(plan.slots.map((slot) => slot.frame)).size,
      pictures: pictures.length,
      colors, // null 代表沒有降色
      shrunk,
      opaque
    }
  }
}

function scan(gif, onProgress) {
  const { width, height, frames } = gif
  const pictures = [] // 連續幾幀一樣就合併成一個畫面
  const shown = new Uint32Array(width * height)
  let left = width, right = -1, top = height, bottom = -1
  let opaque = true

  forEachFrame(gif, (canvas, index) => {
    onProgress(index / frames.length)
    const { delayMs } = frames[index]
    if (index > 0 && isSame(canvas, shown)) {
      pictures[pictures.length - 1].duration += delayMs
      return
    }
    pictures.push({ index, duration: delayMs })
    shown.set(canvas)

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (canvas[y * width + x] === 0) {
          opaque = false
          continue
        }
        if (x < left) left = x
        if (x > right) right = x
        if (y < top) top = y
        if (y > bottom) bottom = y
      }
    }
  })

  if (right < 0) throw new ConvertError('這個 GIF 整張都是透明的，看不到圖案。請換一個檔案。')
  return {
    pictures,
    opaque,
    // 四周的透明空白裁掉（LINE 動態貼圖準則：不要留白）。範圍取所有幀的聯集，圖案才不會晃動
    box: { x: left, y: top, width: right - left + 1, height: bottom - top + 1 }
  }
}

function render(gif, pictures, plan, box, size, onProgress) {
  const wanted = new Set(plan.slots.map((slot) => pictures[slot.frame].index))
  const last = Math.max(...wanted)
  const resize = createResizer(gif.width, box, size.width, size.height)
  const rendered = new Map()

  forEachFrame(gif, (canvas, index) => {
    if (!wanted.has(index)) return true
    rendered.set(index, resize(canvas))
    onProgress(rendered.size / wanted.size)
    return index < last
  })
  return plan.slots.map((slot) => rendered.get(pictures[slot.frame].index))
}

function encode(frames, plan, size, onProgress) {
  checkMoving(frames)
  const options = {
    ...size,
    delays: plan.slots.map((slot) => slot.delayMs),
    loops: plan.loops
  }

  // 先試不失真
  const exact = exactPalette(frames)
  let file = encodeApng({ ...options, ...(exact || { frames }), maxBytes: LINE_SPEC.maxBytes })
  if (file) return { file, colors: null }

  // 超過 1MB 才降色。最後一次不設上限，讓使用者看到超標多少
  for (let i = 0; i < COLOR_STEPS.length; i++) {
    onProgress((i + 1) / (COLOR_STEPS.length + 1))
    const isLast = i === COLOR_STEPS.length - 1
    const reduced = reduceColors(frames, COLOR_STEPS[i])
    checkMoving(reduced.frames)
    file = encodeApng({ ...options, ...reduced, maxBytes: isLast ? Infinity : LINE_SPEC.maxBytes })
    if (file) return { file, colors: COLOR_STEPS[i] }
  }
}

function checkMoving(frames) {
  if (frames.some((frame) => !isSame(frame, frames[0]))) return
  throw new ConvertError('縮到貼圖尺寸後，每一幀看起來都一樣。LINE 會直接擋下這種檔案，請換一個動作大一點的 GIF。')
}

function isSame(a, b) {
  if (a === b) return true
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}
