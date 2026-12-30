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
const MIN_CLEAR_RATIO = 0.02 // 透明的地方不到 2%，就當成背景還在（白底圖切了圓角也算）

/**
 * @param {Uint8Array} bytes - GIF 檔內容
 * @param {(percent: number) => void} [onProgress]
 */
export function convertGif(bytes, onProgress = () => {}) {
  const gif = parseGif(bytes)

  // 第一趟：找出哪些幀真的有變化、每個畫面的圖案在哪裡
  const pictures = scan(gif, (ratio) => onProgress(ratio * 35))
  if (pictures.length === 1) {
    throw new ConvertError(gif.frames.length === 1
      ? '這個 GIF 只有一個畫面，不會動。LINE 動態貼圖至少要有兩個不同的畫面。'
      : '這個 GIF 的每一幀都一樣，不會動。LINE 會直接擋下這種檔案，請換一個有動作的 GIF。')
  }

  const plan = planTimeline(pictures.map((picture) => picture.duration))

  // 四周的透明空白裁掉（LINE 動態貼圖準則：不要留白）。範圍取所有選中畫面的聯集，圖案才不會晃動
  const area = unionBox(plan.slots.map((slot) => pictures[slot.frame].box))
  if (!area) throw new ConvertError('這個 GIF 整張都是透明的，看不到圖案。請換一個檔案。')

  // 第二趟：只把選中的幀縮成 LINE 尺寸，再寫成檔案
  const makeFile = (size, from, to) => {
    const report = (ratio) => onProgress(from + ratio * (to - from))
    const frames = render(gif, pictures, plan, area, size, (ratio) => report(ratio * 0.4))
    return { ...encode(frames, plan, size, (ratio) => report(0.4 + ratio * 0.6)), opaque: isOpaque(frames) }
  }
  const largest = fitSize(area.width, area.height)
  const smallest = smallestSize(largest)
  let output = makeFile(largest, 35, 85)
  // 顏色降到最少還是超過 1MB，才犧牲尺寸
  const shrunk = output.file.length > LINE_SPEC.maxBytes && smallest.width < largest.width
  if (shrunk) output = makeFile(smallest, 85, 100)

  const { file, colors, opaque } = output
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
      pictures: pictures.length,
      area: { width: area.width, height: area.height }, // 裁掉空白後，圖案原本的大小
      colors, // null 代表沒有降色
      shrunk,
      opaque
    }
  }
}

/** 連續幾幀一樣就合併成一個畫面，並記下每個畫面的圖案範圍 */
function scan(gif, onProgress) {
  const pictures = []
  const shown = new Uint32Array(gif.width * gif.height)

  forEachFrame(gif, (canvas, index) => {
    onProgress(index / gif.frames.length)
    const { delayMs } = gif.frames[index]
    if (index > 0 && isSame(canvas, shown)) {
      pictures[pictures.length - 1].duration += delayMs
      return
    }
    pictures.push({ index, duration: delayMs, box: findPattern(canvas, gif.width, gif.height) })
    shown.set(canvas)
  })
  return pictures
}

/** 有圖案的範圍（不算四周的透明空白），整張透明時回傳 null */
function findPattern(canvas, width, height) {
  let left = width, right = -1, top = height, bottom = -1
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (canvas[y * width + x] === 0) continue
      if (x < left) left = x
      if (x > right) right = x
      if (y < top) top = y
      bottom = y
    }
  }
  return right < 0 ? null : { x: left, y: top, width: right - left + 1, height: bottom - top + 1 }
}

function unionBox(boxes) {
  const visible = boxes.filter(Boolean)
  if (visible.length === 0) return null
  const x = Math.min(...visible.map((box) => box.x))
  const y = Math.min(...visible.map((box) => box.y))
  return {
    x,
    y,
    width: Math.max(...visible.map((box) => box.x + box.width)) - x,
    height: Math.max(...visible.map((box) => box.y + box.height)) - y
  }
}

function isOpaque(frames) {
  let clear = 0
  for (const frame of frames) {
    for (let i = 0; i < frame.length; i++) {
      if (frame[i] >>> 24 === 0) clear++
    }
  }
  return clear < frames.length * frames[0].length * MIN_CLEAR_RATIO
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
