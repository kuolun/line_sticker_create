/**
 * GIF 或影片的畫面 → LINE 動態貼圖 APNG
 * 全部在瀏覽器裡計算，沒有任何網路連線
 */
import { LINE_SPEC, checkSpec } from './lineSpec.js'
import { ConvertError } from './convertError.js'
import { parseGif, forEachFrame } from './gifDecoder.js'
import { planTimeline } from './timeline.js'
import { BackgroundFinder } from './background.js'
import { createCutter } from './cutout.js'
import { fitSize, smallestSize, createResizer } from './resize.js'
import { exactPalette, reduceColors } from './palette.js'
import { encodeApng, inspectApng } from './apng.js'

/** 畫面超過 100 萬像素就先縮小。成品最大才 320×270，留更多細節也看不出來，只會變慢 */
export const MAX_STAGE_PIXELS = 1000000
const COLOR_STEPS = [256, 128, 64] // 不失真版超過 1MB 時，依序嘗試的顏色數
const MIN_CLEAR_RATIO = 0.02 // 透明的地方不到 2%，就當成背景還在（白底圖切了圓角也算）
const MIN_LEFT_RATIO = 0.001 // 去背後剩不到 0.1%，就是整個角色都被去掉了
const MIN_MOVING_RATIO = 0.0005 // 和第一幀比，明顯不同的地方不到萬分之五，看起來就是不會動
const NOISE_RANGE = 24 // 影片壓縮會讓靜止的畫面也有小變化，差這麼多以上才算不同

/**
 * @param {object} source - GIF 是 { kind: 'gif', bytes }；影片是 readVideo() 的結果
 * @param {object} [options]
 * @param {'auto'|'on'|'off'} [options.cutout] - 要不要去背。auto 是背景為單一顏色才去
 * @param {'weak'|'normal'|'strong'} [options.strength] - 去背力道
 * @param {Array<{x: number, y: number}>} [options.spots] - 另外要去掉的位置，用原圖寬高的比例表示（0 到 1）
 * @param {(percent: number) => void} [onProgress]
 */
export function convert(source, options = {}, onProgress = () => {}) {
  const clip = openClip(source)

  // 第一趟：找出哪些幀真的有變化、每個畫面的圖案在哪裡
  const pictures = scan(clip, (ratio) => onProgress(ratio * 25))
  if (pictures.length === 1) throw new ConvertError(clip.stillMessage)
  const plan = planTimeline(pictures.map((picture) => picture.duration))

  // 第二趟：只留下選中的畫面，之後都用這一份
  const stage = collect(clip, pictures, plan, (ratio) => onProgress(25 + ratio * 10))
  const cutout = removeBackground(stage, options, (ratio) => onProgress(35 + ratio * 25))

  // 四周的透明空白裁掉（LINE 動態貼圖準則：不要留白）。範圍取所有畫面的聯集，圖案才不會晃動
  const area = unionBox(stage.frames.map((frame) => findPattern(frame, stage.width, stage.height)))
  const makeFile = (size, from, to) => {
    const resize = createResizer(stage.width, area, size.width, size.height)
    const small = stage.frames.map(resize)
    const frames = plan.slots.map((slot) => small[stage.order.indexOf(slot.frame)])
    return {
      ...encode(frames, plan, size, (ratio) => onProgress(from + ratio * (to - from))),
      opaque: isOpaque(small),
      barelyMoves: isBarelyMoving(small)
    }
  }
  const largest = fitSize(area.width, area.height)
  const smallest = smallestSize(largest)
  let output = makeFile(largest, 60, 90)
  // 顏色降到最少還是超過 1MB，才犧牲尺寸
  const shrunk = output.file.length > LINE_SPEC.maxBytes && smallest.width < largest.width
  if (shrunk) output = makeFile(smallest, 90, 100)

  const { file, colors, opaque, barelyMoves } = output
  const apng = inspectApng(file)
  const view = stage.toView(area)

  return {
    file,
    apng,
    checks: checkSpec(apng),
    source: { kind: source.kind, ...clip.describe() },
    cutout,
    view, // 成品是原圖的哪一塊，使用者點預覽時才知道點到原圖的哪裡
    changes: {
      speed: plan.speed,
      repeats: plan.repeats,
      pictures: pictures.length,
      trimmed: view.width < 0.999 || view.height < 0.999,
      area: { width: area.width, height: area.height }, // 裁掉空白後，縮放之前的大小
      colors, // null 代表沒有降色
      shrunk,
      opaque,
      barelyMoves
    }
  }
}

/** 讓 GIF 和影片用同一種方式讀：each() 依序給出每個畫面 */
function openClip(source) {
  if (source.kind === 'video') {
    const { width, height, frames, original } = source
    return {
      width,
      height,
      frames,
      each: (visit) => frames.every((frame, index) => visit(frame.pixels, index) !== false),
      describe: () => ({ ...original, frameCount: frames.length }), // 影片的幀數指的是取了幾個畫面
      stillMessage: '這段影片從頭到尾都是同一個畫面，不會動。LINE 會直接擋下這種檔案，請換一段有動作的影片。'
    }
  }

  const gif = parseGif(source.bytes)
  const { width, height, frames } = gif
  return {
    width,
    height,
    frames,
    each: (visit) => forEachFrame(gif, visit),
    describe: () => ({
      width,
      height,
      frameCount: frames.length,
      ms: frames.reduce((total, frame) => total + frame.delayMs, 0),
      bytes: source.bytes.length,
      damaged: gif.damaged
    }),
    stillMessage: frames.length === 1
      ? '這個 GIF 只有一個畫面，不會動。LINE 動態貼圖至少要有兩個不同的畫面。'
      : '這個 GIF 的每一幀都一樣，不會動。LINE 會直接擋下這種檔案，請換一個有動作的 GIF。'
  }
}

/** 連續幾幀一樣就合併成一個畫面，並記下每個畫面的圖案範圍 */
function scan(clip, onProgress) {
  const pictures = []
  const shown = new Uint32Array(clip.width * clip.height)

  clip.each((canvas, index) => {
    onProgress(index / clip.frames.length)
    const { delayMs } = clip.frames[index]
    if (index > 0 && isSame(canvas, shown)) {
      pictures[pictures.length - 1].duration += delayMs
      return
    }
    pictures.push({ index, duration: delayMs, box: findPattern(canvas, clip.width, clip.height) })
    shown.set(canvas)
  })
  return pictures
}

/**
 * 把選中的畫面收集起來。四周本來就透明的地方先裁掉，太大的先縮小
 * @returns {{width, height, order: number[], frames: Uint32Array[], locate, toView}}
 *   frames[i] 是第 order[i] 個畫面。locate 和 toView 負責換算原圖和這裡的位置，原圖一律用寬高的比例（0 到 1）
 */
function collect(clip, pictures, plan, onProgress) {
  const order = [...new Set(plan.slots.map((slot) => slot.frame))].sort((a, b) => a - b)
  const box = unionBox(order.map((frame) => pictures[frame].box))
  if (!box) throw new ConvertError('整張都是透明的，看不到圖案。請換一個檔案。')

  const scale = Math.min(1, Math.sqrt(MAX_STAGE_PIXELS / (box.width * box.height)))
  const width = Math.max(1, Math.round(box.width * scale))
  const height = Math.max(1, Math.round(box.height * scale))
  const resize = createResizer(clip.width, box, width, height)
  const frames = []

  clip.each((canvas, index) => {
    if (index !== pictures[order[frames.length]].index) return true
    frames.push(resize(canvas))
    onProgress(frames.length / order.length)
    return frames.length < order.length
  })
  return {
    width,
    height,
    order,
    frames,
    locate: ({ x, y }) => ({
      x: Math.floor((x * clip.width - box.x) * scale),
      y: Math.floor((y * clip.height - box.y) * scale)
    }),
    toView: (area) => ({
      x: (box.x + area.x / scale) / clip.width,
      y: (box.y + area.y / scale) / clip.height,
      width: area.width / scale / clip.width,
      height: area.height / scale / clip.height
    })
  }
}

/**
 * 去掉純色背景，直接改掉 stage.frames。沒有去的時候畫面不變，用 state 說明原因
 * @returns {{state: 'removed'|'off'|'transparent'|'complex'|'erased', color?: number[], isSolid?: boolean, hits?: boolean[]}}
 *   hits 是 options.spots 的每個位置，有沒有真的去掉東西
 */
function removeBackground(stage, { cutout = 'auto', strength, spots = [] }, onProgress) {
  if (cutout === 'off') return { state: 'off' }
  if (cutout === 'auto' && !isOpaque(stage.frames)) return { state: 'transparent' }

  const { width, height, frames } = stage
  const finder = new BackgroundFinder(width, height)
  frames.forEach((frame) => finder.add(frame))
  const background = finder.find()
  if (!background) return { state: 'transparent' }
  const { isSolid } = background
  const color = background.color.map(Math.round)
  if (cutout === 'auto' && !isSolid) return { state: 'complex', color, isSolid }

  const cut = createCutter(width, height, background.color, { strength, spots: spots.map(stage.locate) })
  const results = frames.map((frame, i) => {
    onProgress(i / frames.length)
    return cut(frame)
  })
  const left = results.reduce((sum, { pixels }) => sum + countVisible(pixels), 0)
  if (left < width * height * frames.length * MIN_LEFT_RATIO) return { state: 'erased', color, isSolid }

  stage.frames = results.map(({ pixels }) => pixels)
  return { state: 'removed', color, isSolid, hits: spots.map((_, i) => results.some(({ hits }) => hits[i])) }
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

function countVisible(frame) {
  let count = 0
  for (let i = 0; i < frame.length; i++) if (frame[i] >>> 24 !== 0) count++
  return count
}

function isOpaque(frames) {
  const total = frames.length * frames[0].length
  const visible = frames.reduce((sum, frame) => sum + countVisible(frame), 0)
  return total - visible < total * MIN_CLEAR_RATIO
}

function isBarelyMoving(frames) {
  const [first] = frames
  return frames.every((frame) => {
    let changed = 0
    for (let i = 0; i < frame.length; i++) {
      for (let shift = 0; shift < 32; shift += 8) {
        if (Math.abs(((frame[i] >>> shift) & 255) - ((first[i] >>> shift) & 255)) <= NOISE_RANGE) continue
        changed++
        break
      }
    }
    return changed < frame.length * MIN_MOVING_RATIO
  })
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
  throw new ConvertError('縮到貼圖尺寸後，每一幀看起來都一樣。LINE 會直接擋下這種檔案，請換一個動作大一點的檔案。')
}

function isSame(a, b) {
  if (a === b) return true
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}
