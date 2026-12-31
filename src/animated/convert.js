/**
 * GIF 或影片的畫面 → LINE 動態貼圖 APNG
 * 全部在瀏覽器裡計算，沒有任何網路連線
 */
import { LINE_SPEC, checkSpec } from './lineSpec.js'
import { ConvertError } from './convertError.js'
import { parseGif, forEachFrame } from './gifDecoder.js'
import { planTimeline, takeOneCycle } from './timeline.js'
import { BackgroundFinder } from './background.js'
import { createCutter } from './cutout.js'
import { choosePockets } from './pockets.js'
import { fitSize, smallestSize, createResizer } from './resize.js'
import { exactPalette, reduceColors, toColors } from './palette.js'
import { encodeApng, inspectApng } from './apng.js'

/** 畫面超過 100 萬像素就先縮小。成品最大才 320×270，留更多細節也看不出來，只會變慢 */
export const MAX_STAGE_PIXELS = 1000000
const COLOR_STEPS = [256, 128, 64] // 不失真版超過 1MB 時，依序嘗試的顏色數
const MIN_CLEAR_RATIO = 0.02 // 透明的地方不到 2%，就當成背景還在（白底圖切了圓角也算）
const MIN_LEFT_RATIO = 0.001 // 去背後剩不到 0.1%，就是整個角色都被去掉了
const LITTLE_LEFT_RATIO = 0.02 // 剩不到 2%，可能只剩眼睛和嘴巴，要提醒使用者看一下
const MIN_MOVING_RATIO = 0.0005 // 和第一幀比，明顯不同的地方不到萬分之五，看起來就是不會動
const NOISE_RANGE = 24 // 影片壓縮會讓靜止的畫面也有小變化，差這麼多以上才算不同
const SKETCH_POINTS = 4096 // 比較兩個畫面差多少時，只看這麼多個點

/**
 * @param {object} source - GIF 是 { kind: 'gif', bytes }；影片是 readVideo() 的結果
 * @param {object} [options]
 * @param {'auto'|'on'|'off'} [options.cutout] - 要不要去背。auto 是背景為單一顏色才去
 * @param {'weak'|'normal'|'strong'} [options.strength] - 去背力道
 * @param {Array<{frame: number, x: number, y: number, width?: number, height?: number}>} [options.spots]
 *   使用者點過或框過的位置，那裡的空隙或影子也要去掉。frame 是上次結果裡 frames 的 picture，其他用原圖寬高的比例表示（0 到 1）
 * @param {(percent: number) => void} [onProgress]
 */
export function convert(source, options = {}, onProgress = () => {}) {
  const clip = openClip(source)

  // 第一趟：找出哪些幀真的有變化、每個畫面的圖案在哪裡
  const all = scan(clip, (ratio) => onProgress(ratio * 25))
  if (all.length === 1) throw new ConvertError(clip.explainStill())
  const pictures = source.kind === 'gif' ? takeOneCycle(all) : all
  const durations = pictures.map((picture) => picture.duration)
  const plan = planTimeline(durations, (a, b) => countChanged(pictures[a].sketch, pictures[b].sketch))

  // 第二趟：只留下選中的畫面，之後都用這一份
  const stage = collect(clip, pictures, plan, (ratio) => onProgress(25 + ratio * 10))
  const cutout = removeBackground(stage, source.kind, options, (ratio) => onProgress(35 + ratio * 25))

  // 四周的透明空白裁掉（LINE 動態貼圖準則：不要留白）。範圍取所有畫面的聯集，圖案才不會晃動
  const area = unionBox(stage.frames.map((frame) => findPattern(frame, stage.width, stage.height)))
  const pictureOf = (slot) => stage.order.indexOf(slot.frame)
  const makeFile = (size, from, to) => {
    const resize = createResizer(stage.width, area, size.width, size.height)
    const small = stage.frames.map(resize)
    const frames = plan.slots.map((slot) => small[pictureOf(slot)])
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

  const { file, frames, colors, opaque, barelyMoves } = output
  const apng = inspectApng(file)
  const view = stage.toView(area)

  return {
    file,
    frames: plan.slots.map((slot, i) => ({ pixels: frames[i], delayMs: slot.delayMs, picture: pictureOf(slot) })), // 預覽用，和檔案裡的一樣
    apng,
    checks: checkSpec(apng),
    source: { kind: source.kind, ...clip.describe() },
    cutout,
    view, // 成品是原圖的哪一塊，使用者點預覽時才知道點到原圖的哪裡
    changes: {
      speed: plan.speed,
      repeats: plan.repeats,
      pictures: pictures.length,
      ms: durations.reduce((total, duration) => total + duration, 0),
      isCycle: pictures.length < all.length, // 原本就是同一段動作一直重複，pictures 和 ms 只算其中一段
      trimmed: view.width < 0.999 || view.height < 0.999,
      area: { width: area.width, height: area.height }, // 裁掉空白後，縮放之前的大小
      colors, // null 代表沒有降色
      shrunk,
      opaque,
      barelyMoves,
      almostGone: cutout.left < LITTLE_LEFT_RATIO // 沒有去背時 left 是 undefined，比出來是 false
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
      explainStill: () => `從影片裡平均取了 ${frames.length} 個畫面，每個都一樣，轉出來不會動，LINE 會直接擋下。${original.ms > LINE_SPEC.maxSeconds * 1000 ? '請先剪出有動作的那幾秒再轉。' : '請換一段有動作的影片。'}`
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
    explainStill: () => { // 畫面資料有沒有缺，讀完才知道
      if (gif.damaged) return '這個 GIF 檔不完整，讀得到的部分只有一個畫面，不會動。請重新下載或重新匯出一次。'
      if (frames.length === 1) return '這個 GIF 只有一個畫面，不會動。LINE 動態貼圖至少要有兩個不同的畫面。'
      return '這個 GIF 的每一幀都一樣，不會動。LINE 會直接擋下這種檔案，請換一個有動作的 GIF。'
    }
  }
}

/** 連續幾幀一樣就合併成一個畫面，並記下每個畫面的編號（一樣的畫面編號一樣）、圖案範圍、縮小的樣子 */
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
    pictures.push({
      index,
      duration: delayMs,
      id: hash(canvas),
      box: findPattern(canvas, clip.width, clip.height),
      sketch: takeSketch(canvas, clip.width, clip.height)
    })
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
    locate: ({ frame, x, y, width: w = 0, height: h = 0 }) => ({
      frame,
      x: Math.min(width - 1, Math.max(0, Math.floor((x * clip.width - box.x) * scale))),
      y: Math.min(height - 1, Math.max(0, Math.floor((y * clip.height - box.y) * scale))),
      width: Math.round(w * clip.width * scale),
      height: Math.round(h * clip.height * scale)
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
 * @returns {{state: 'removed'|'off'|'transparent'|'complex'|'erased', color?: number[], isSolid?: boolean, left?: number, hits?: string[]}}
 *   left 是去背後剩下的圖案占畫面幾成。hits 是 options.spots 的每個位置找到了什麼：
 *   'pocket' 空隙、'shade' 影子、'gone' 本來就已經去掉、'nothing' 是角色，所以沒有動
 */
function removeBackground(stage, kind, { cutout = 'auto', strength = 'normal', spots = [] }, onProgress) {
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

  const isClose = background.isClose && kind === 'gif' // 影片壓縮後的雜訊就差這麼多，分不了那麼細
  const cutter = createCutter(width, height, background.color, { strength, isClose })
  const scans = frames.map((frame, i) => {
    onProgress(i / frames.length / 2)
    return cutter.scan(frame)
  })
  const places = spots.map(stage.locate)
  const { chosen, hits } = choosePockets(scans, places, strength !== 'weak')
  const visible = scans.reduce((sum, scan, i) => {
    const pockets = scan.pockets.filter((pocket) => chosen[i].has(pocket.region))
    return sum + scan.visible - pockets.reduce((area, pocket) => area + pocket.area, 0)
  }, 0)
  const left = visible / (width * height * frames.length)
  if (left < MIN_LEFT_RATIO) return { state: 'erased', color, isSolid }

  // 點的地方不是空隙，就當作是影子（用框的看正中央）。影子會跟著角色移動，其他幀要到對應的位置找
  const shades = []
  places.forEach((place, k) => {
    if (hits[k]) return
    const { frame } = place
    const x = place.x + place.width / 2
    const y = place.y + place.height / 2
    const [area] = cutter.cut(frames[frame], chosen[frame], [{ x: Math.round(x), y: Math.round(y) }]).shadeAreas
    hits[k] = area > 0 ? 'shade' : 'nothing'
    if (area > 0) shades.push({ x: x - scans[frame].center.x, y: y - scans[frame].center.y, maxArea: area * 3 })
  })
  frames.forEach((frame, i) => {
    onProgress((1 + i / frames.length) / 2)
    const { center } = scans[i]
    const here = shades.map(({ x, y, maxArea }) => ({ x: Math.round(x + center.x), y: Math.round(y + center.y), maxArea }))
    frames[i] = cutter.cut(frame, chosen[i], here).pixels
  })
  return { state: 'removed', color, isSolid, left, hits }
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
  return frames.every((frame) => countChanged(frame, frames[0]) < frame.length * MIN_MOVING_RATIO)
}

/** 兩個畫面有幾個像素明顯不同 */
function countChanged(a, b) {
  let changed = 0
  for (let i = 0; i < a.length; i++) {
    for (let shift = 0; shift < 32; shift += 8) {
      if (Math.abs(((a[i] >>> shift) & 255) - ((b[i] >>> shift) & 255)) <= NOISE_RANGE) continue
      changed++
      break
    }
  }
  return changed
}

/** 平均抽一些點，當成縮小的畫面。點的位置不排成格子（R2 數列），角色只移動一點點也看得出來 */
function takeSketch(canvas, width, height) {
  return Uint32Array.from({ length: SKETCH_POINTS }, (_, i) => {
    const x = Math.floor(((i * 0.7548776662466927) % 1) * width)
    const y = Math.floor(((i * 0.5698402909980532) % 1) * height)
    return canvas[y * width + x]
  })
}

/** 把整個畫面算成一個數字，畫面一樣數字就一樣 */
function hash(canvas) {
  let value = 0
  for (let i = 0; i < canvas.length; i++) {
    value = Math.imul(value ^ canvas[i], 0x9e3779b1)
    value ^= value >>> 15
  }
  return value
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
  if (file) return { file, frames, colors: null }

  // 超過 1MB 才降色。最後一次不設上限，讓使用者看到超標多少
  for (let i = 0; i < COLOR_STEPS.length; i++) {
    onProgress((i + 1) / (COLOR_STEPS.length + 1))
    const isLast = i === COLOR_STEPS.length - 1
    const reduced = reduceColors(frames, COLOR_STEPS[i])
    checkMoving(reduced.frames)
    file = encodeApng({ ...options, ...reduced, maxBytes: isLast ? Infinity : LINE_SPEC.maxBytes })
    if (file) return { file, frames: toColors(reduced), colors: COLOR_STEPS[i] }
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
