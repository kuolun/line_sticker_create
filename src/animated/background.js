/**
 * 找背景：背景是不是單一顏色、是什麼顏色、畫面上每個位置的背景有多亮
 *
 * 做法是把畫面切成小方格，從最外圈往內走。同一個顏色、亮度慢慢變化的都算背景，
 * 所以白牆的光影、角色腳下的淡影子也算。顏色突然改變的地方（角色的邊緣）就停下來
 */
import { colorDistance } from './color.js'

const SEED_RANGE = 16 // 最外圈的方格和背景色差這麼多以內，就從那裡開始往內走
const STEP_RANGE = 12 // 和旁邊每一格都差這麼多以內，才走得過去
const CLOSE_RANGE = 5 // 角色和背景的顏色很接近時，差這麼多以上就當作是角色
const TINT_RANGE = 10 // 扣掉明暗變化之後，顏色最多可以差多少
const SHADE_STEP = 24 // 影子越靠近角色變得越快。已經在影子裡、顏色又完全沒偏時，放寬到這麼多
const SHADE_TINT = 4
const DARKEST = 0.35 // 影子最暗可以到背景色的幾成
const BRIGHTEST = 1.35
const MIN_PAINT = 0.03 // 同樣深的灰平平一片，占畫面這麼多以上，就是角色而不是影子
const MIN_SHARE = 0.7 // 上、左、右三邊有七成走得到，才算純色背景
const EXACT_RANGE = 3
const MIN_EXACT_SHARE = 0.45 // 顏色幾乎分毫不差時不用到七成，因為大頭特寫會擋住很多邊緣
const MAX_CLOSE = 18 // 和背景差這麼多以內，一般會當成背景去掉
const MIN_CLOSE_SHARE = 0.01 // 其中有一個顏色占了畫面 1% 以上，就不是雜訊或影子，是角色的一部分

/** 看過幾個畫面後，判斷背景是不是單一顏色 */
export class BackgroundFinder {
  constructor(width, height) {
    this.grid = createGrid(width, height)
    this.found = []
  }

  add(canvas) {
    const { grid } = this
    measure(grid, canvas)
    const color = commonColor(grid)
    if (!color) return
    walk(grid, color)
    const reached = grid.sides.filter((at) => grid.known[at])
    const exact = reached.filter((at) => difference(grid.color, at, color) <= EXACT_RANGE)
    this.found.push({
      color,
      share: reached.length / grid.sides.length,
      exact: exact.length / grid.sides.length,
      close: measureClose(grid, canvas, color)
    })
  }

  /**
   * @returns {{color: number[], isSolid: boolean, isClose: boolean}|null} 整張都透明時回傳 null
   *   isSolid 是 false 時，color 只是畫面邊緣最常出現的顏色，去背效果不會好。
   *   isClose 是角色有一大片顏色和背景只差一點點，例如米白色的角色、淺灰背景上的白邊貼紙
   */
  find() {
    const { found } = this
    if (found.length === 0) return null
    const average = (key) => found.reduce((sum, frame) => sum + frame[key], 0) / found.length
    // 每個畫面看到的背景色取中間值，少數被角色擋住邊緣的畫面不會影響結果
    const color = [0, 1, 2].map((c) => found.map((frame) => frame.color[c]).sort((a, b) => a - b)[found.length >> 1])
    return {
      color,
      isSolid: average('share') >= MIN_SHARE || average('exact') >= MIN_EXACT_SHARE,
      isClose: average('close') >= MIN_CLOSE_SHARE
    }
  }
}

/**
 * 準備一個函式，估計每個像素位置的背景色。
 * 被角色擋住的地方看不到背景，用旁邊的背景推估
 * @param {number[]} color - 背景色
 * @param {object} [options]
 * @param {boolean} [options.followLight] - 亮度慢慢變化的地方要不要也當成背景
 * @param {boolean} [options.isClose] - 角色和背景的顏色很接近，見 BackgroundFinder
 * @returns {(canvas: Uint32Array) => Uint32Array} 回傳的陣列每次共用同一塊記憶體
 */
export function createBackgroundTracer(width, height, color, options) {
  const grid = createGrid(width, height)
  const output = new Uint32Array(width * height)
  return (canvas) => {
    measure(grid, canvas)
    walk(grid, color, options)
    fillUnknown(grid, color)
    enlarge(grid, output)
    return output
  }
}

function createGrid(width, height) {
  const step = Math.max(2, Math.round(Math.min(width, height) / 256))
  const cols = Math.ceil(width / step)
  const rows = Math.ceil(height / step)
  const outer = []
  for (let at = 0; at < cols * rows; at++) {
    if (at < cols || at >= cols * (rows - 1) || at % cols === 0 || at % cols === cols - 1) outer.push(at)
  }
  return {
    width,
    height,
    step,
    cols,
    rows,
    outer, // 最外圈有哪些方格
    sides: outer.filter((at) => at < cols * (rows - 1)), // 最外圈扣掉下緣。半身和特寫的角色會把下緣整條擋住，不能拿來判斷背景
    color: new Float32Array(cols * rows * 3), // 每個方格的平均顏色
    count: new Uint32Array(cols * rows), // 方格裡有幾個看得到的像素，0 = 整格透明
    known: new Uint8Array(cols * rows), // 1 = 知道那裡的背景色
    paint: new Uint8Array(cols * rows), // 1 = 那裡是角色身上平塗的顏色，不要走進去
    queue: new Uint32Array(cols * rows)
  }
}

function measure({ width, height, step, cols, color, count }, canvas) {
  color.fill(0)
  count.fill(0)
  for (let y = 0, i = 0; y < height; y++) {
    const row = Math.floor(y / step) * cols
    for (let x = 0; x < width; x++, i++) {
      const pixel = canvas[i]
      if (pixel >>> 24 === 0) continue
      const at = row + Math.floor(x / step)
      color[at * 3] += pixel & 255
      color[at * 3 + 1] += (pixel >>> 8) & 255
      color[at * 3 + 2] += (pixel >>> 16) & 255
      count[at]++
    }
  }
  for (let i = 0; i < color.length; i++) color[i] /= count[Math.floor(i / 3)] || 1
}

/** 和背景只差一點點的顏色裡，平平一片、占畫面最多的那一個占幾成。每個方格看一個像素就好 */
function measureClose({ width, height, step }, canvas, background) {
  const [red, green, blue] = background.map(Math.round)
  const behind = (blue << 16) | (green << 8) | red
  const amount = new Map()
  let most = 0
  let total = 0
  for (let y = step; y < height; y += step) {
    for (let x = step; x < width; x += step) {
      const i = y * width + x
      const pixel = canvas[i]
      total++
      if (pixel >>> 24 === 0 || pixel !== canvas[i - 1] || pixel !== canvas[i - width]) continue
      const away = colorDistance(pixel, behind)
      if (away <= EXACT_RANGE || away > MAX_CLOSE) continue
      const count = (amount.get(pixel) || 0) + 1
      amount.set(pixel, count)
      most = Math.max(most, count)
    }
  }
  return most / total
}

/** 上、左、右三邊出現最多次的顏色 */
function commonColor({ sides, color, count }) {
  const visible = sides.filter((at) => count[at] > 0)
  const times = new Map()
  let common = -1
  let most = 0
  for (const at of visible) {
    const key = [0, 1, 2].map((c) => Math.round(color[at * 3 + c] / 8)).join()
    const time = (times.get(key) || 0) + 1
    times.set(key, time)
    if (time > most) [common, most] = [at, time]
  }
  if (common < 0) return null
  const similar = visible.filter((at) => difference(color, at, color.subarray(common * 3, common * 3 + 3)) <= SEED_RANGE)
  return [0, 1, 2].map((c) => similar.reduce((sum, at) => sum + color[at * 3 + c], 0) / similar.length)
}

/** 從最外圈往內走，走得到的方格記在 known。整格透明的地方也走得過去 */
function walk(grid, background, { followLight = true, isClose = false } = {}) {
  const { outer, color, count, known, paint, queue, cols, rows } = grid
  const isBackground = (at) => {
    if (!followLight) return difference(color, at, background) <= SEED_RANGE
    const light = lightOf(color, at, background)
    return light >= DARKEST && light <= BRIGHTEST && difference(color, at, background, light) <= TINT_RANGE
  }
  const stepLimit = (at) => {
    const light = lightOf(color, at, background)
    if (isClose && light > 1.01) return CLOSE_RANGE // 比背景亮的不會是影子，多半是貼紙外圍的白邊
    return followLight && light < 0.95 && difference(color, at, background, light) <= SHADE_TINT ? SHADE_STEP : STEP_RANGE
  }
  // 影子的明暗是慢慢變的，角色的邊緣是突然變的。旁邊只要有一格差很多，就是碰到邊緣了
  const isSmooth = (at) => {
    const limit = stepLimit(at)
    for (let side = 0; side < 4; side++) {
      const next = neighbour(at, side, cols, rows)
      if (next >= 0 && count[next] > 0 && differenceBetween(color, at, next) > limit) return false
    }
    return true
  }
  const start = () => {
    let size = 0
    known.fill(0)
    for (const at of outer) {
      if (count[at] > 0 && !(difference(color, at, background) <= SEED_RANGE && isSmooth(at))) continue
      known[at] = 1
      queue[size++] = at
    }
    for (let head = 0; head < size; head++) {
      for (let side = 0; side < 4; side++) {
        const at = neighbour(queue[head], side, cols, rows)
        if (at < 0 || known[at] || paint[at] || (count[at] > 0 && !(isBackground(at) && isSmooth(at)))) continue
        known[at] = 1
        queue[size++] = at
      }
    }
  }

  paint.fill(0)
  start()
  if (followLight && findPaint(grid, background, isClose ? CLOSE_RANGE : SEED_RANGE)) start()
}

/**
 * 影子和灰色角色一樣深的地方，中間沒有邊緣，會一路走進角色身上。
 * 分得出來的線索是影子的深淺一直在變，平塗的角色則是一大片同樣深。
 * 找到的記在 paint。和背景差 minRange 以上的才看
 */
function findPaint({ sides, color, count, known, paint, cols, rows }, background, minRange) {
  const levelOf = (at) => (known[at] && count[at] > 0 ? Math.round(lightOf(color, at, background) * 255) : -1)
  const isFlat = (at) => {
    const x = at % cols
    if (x < 2 || x >= cols - 2 || at < cols * 2 || at >= cols * (rows - 2)) return false
    return [at - 2, at + 2, at - cols * 2, at + cols * 2].every((near) => known[near] && differenceBetween(color, at, near) <= 2)
  }

  // 每種深淺各有幾個平坦的方格
  const flat = []
  const amount = new Uint32Array(400)
  for (let at = 0; at < known.length; at++) {
    if (!known[at] || count[at] === 0 || difference(color, at, background) <= minRange || !isFlat(at)) continue
    flat.push(at)
    amount[levelOf(at)]++
  }
  if (flat.length < known.length * MIN_PAINT) return false
  const sum = (from, to) => amount.subarray(from, to + 1).reduce((total, value) => total + value, 0)

  let found = false
  for (let level = 8; level < amount.length - 8; level++) {
    const inside = sum(level - 2, level + 2)
    if (inside < known.length * MIN_PAINT || inside < sum(level - 7, level + 7) * 0.8) continue
    // 畫面上緣和左右兩邊也看得到同樣的深淺，那就真的是背景，例如地板
    const atEdge = sides.filter((at) => Math.abs(levelOf(at) - level) <= 2)
    if (atEdge.length > sides.length * 0.02) continue
    for (const at of flat) {
      if (Math.abs(levelOf(at) - level) > 2) continue
      found = true
      // 平坦的範圍往外補兩格，剛好到角色的邊緣
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const near = at + dy * cols + dx
          if (Math.abs(levelOf(near) - level) <= 2) paint[near] = 1
        }
      }
    }
  }
  return found
}

/** 走不到的方格，從旁邊一圈一圈往內補 */
function fillUnknown({ color, count, known, paint, queue, cols, rows }, background) {
  let size = 0
  for (let at = 0; at < known.length; at++) {
    if (known[at] && count[at] === 0) known[at] = 0 // 透明的地方沒有顏色，也要補
    if (paint[at]) {
      // 旁邊的影子和角色一樣深，拿來補的話角色會被當成背景，所以直接用背景色
      for (let c = 0; c < 3; c++) color[at * 3 + c] = background[c]
      known[at] = 1
    }
    if (known[at]) queue[size++] = at
  }
  if (size === 0) {
    for (let i = 0; i < color.length; i++) color[i] = background[i % 3]
    return
  }
  for (let head = 0; head < size; head++) {
    const from = queue[head]
    for (let side = 0; side < 4; side++) {
      const at = neighbour(from, side, cols, rows)
      if (at < 0 || known[at]) continue
      // 取周圍已經知道的平均
      const sum = [0, 0, 0]
      let found = 0
      for (let other = 0; other < 4; other++) {
        const near = neighbour(at, other, cols, rows)
        if (near < 0 || !known[near]) continue
        for (let c = 0; c < 3; c++) sum[c] += color[near * 3 + c]
        found++
      }
      for (let c = 0; c < 3; c++) color[at * 3 + c] = sum[c] / found
      known[at] = 1
      queue[size++] = at
    }
  }
}

/** 方格的顏色放大回每個像素，方格之間平滑過渡 */
function enlarge({ width, height, step, cols, rows, color }, output) {
  const position = (pixel, count) => {
    const exact = Math.min(count - 1, Math.max(0, (pixel + 0.5) / step - 0.5))
    const low = Math.floor(exact)
    return [low, Math.min(count - 1, low + 1), exact - low]
  }
  const line = new Float32Array(cols * 3)
  const across = Array.from({ length: width }, (_, x) => position(x, cols))
  const left = Uint32Array.from(across, ([low]) => low * 3)
  const right = Uint32Array.from(across, ([, high]) => high * 3)
  const mix = Float32Array.from(across, ([, , part]) => part)

  for (let y = 0, i = 0; y < height; y++) {
    const [top, bottom, part] = position(y, rows)
    for (let c = 0; c < line.length; c++) {
      line[c] = color[top * cols * 3 + c] * (1 - part) + color[bottom * cols * 3 + c] * part
    }
    for (let x = 0; x < width; x++, i++) {
      const a = left[x]
      const b = right[x]
      const m = mix[x]
      const red = line[a] + (line[b] - line[a]) * m
      const green = line[a + 1] + (line[b + 1] - line[a + 1]) * m
      const blue = line[a + 2] + (line[b + 2] - line[a + 2]) * m
      output[i] = (red + 0.5) | ((green + 0.5) << 8) | ((blue + 0.5) << 16)
    }
  }
}

/** 左、右、上、下的方格編號，超出畫面回傳 -1 */
function neighbour(at, side, cols, rows) {
  if (side === 0) return at % cols > 0 ? at - 1 : -1
  if (side === 1) return at % cols < cols - 1 ? at + 1 : -1
  if (side === 2) return at - cols
  return at + cols < cols * rows ? at + cols : -1
}

/** 方格的亮度是背景色的幾倍。背景接近黑色時沒有明暗可言，一律當成一樣亮 */
function lightOf(color, at, background) {
  const [red, green, blue] = background
  const strength = red * red + green * green + blue * blue
  if (strength <= 3000) return 1
  return (color[at * 3] * red + color[at * 3 + 1] * green + color[at * 3 + 2] * blue) / strength
}

/** 方格的顏色和 target（可以先乘上亮度 light）差多少，紅綠藍取差最多的 */
function difference(color, at, target, light = 1) {
  return Math.max(
    Math.abs(color[at * 3] - target[0] * light),
    Math.abs(color[at * 3 + 1] - target[1] * light),
    Math.abs(color[at * 3 + 2] - target[2] * light)
  )
}

/** 兩個方格的顏色差多少 */
function differenceBetween(color, a, b) {
  return Math.max(
    Math.abs(color[a * 3] - color[b * 3]),
    Math.abs(color[a * 3 + 1] - color[b * 3 + 1]),
    Math.abs(color[a * 3 + 2] - color[b * 3 + 2])
  )
}
