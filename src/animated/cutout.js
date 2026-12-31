/**
 * 純色背景去背
 *
 * 只去掉「連到畫面外面」的背景色。角色身上一樣顏色的地方（白肚子、額頭的白紋、眼睛的亮點）
 * 和外面隔著外框，不會動到。圍起來的空隙要不要去掉，由 pockets.js 看過每一幀再決定
 */
import { createBackgroundTracer } from './background.js'
import { colorDistance } from './color.js'
import { OUTSIDE, FIRST_POCKET } from './pockets.js'

// 去背力道：和背景色差多少以內算背景。weak 連淡影子都不碰
const TOLERANCE = { weak: 8, normal: 18, strong: 36 }
const CLOSE_TOLERANCE = { weak: 4, normal: 8, strong: 18 } // 角色和背景的顏色很接近時要分得更細，米白色的角色才不會不見
const VIVID = 100 // 背景夠鮮豔（例如綠幕）時，角色身上不會剛好有同樣的顏色，中間的空隙也直接去掉
const CLEAREST = 0.96 // 角色色佔這個比例以上，就當成沒有混到背景
const DARKEST_SHADE = 0.3 // 使用者點的影子，最暗可以到背景色的幾成
const SHADE_TINT = 28 // 影子的顏色最多可以比背景偏多少
const SHADE_STEP = 32 // 影子裡相鄰的兩個像素，最多差這麼多
const PALE = 48 // 和背景差這麼多以內的小碎片，是沒去乾淨的影子，不是圖案
const MAX_POCKETS = 300 // 雜訊很多的影片，零碎的空隙會多到算不完，只看最大的這些

/**
 * @param {number[]} color - 背景色
 * @param {object} [options]
 * @param {'weak'|'normal'|'strong'} [options.strength]
 * @param {boolean} [options.isClose] - 角色和背景的顏色很接近，見 BackgroundFinder
 * @returns {{scan: Function, cut: Function}} 先用 scan 看過每一幀，決定要去掉哪些空隙，再用 cut 去背
 */
export function createCutter(width, height, color, { strength = 'normal', isClose = false } = {}) {
  const scale = Math.min(width, height)
  const tolerance = (isClose ? CLOSE_TOLERANCE : TOLERANCE)[strength]
  const isVivid = Math.max(...color) - Math.min(...color) > VIVID
  const backgroundPixel = (0xff000000 | (Math.round(color[2]) << 16) | (Math.round(color[1]) << 8) | Math.round(color[0])) >>> 0
  const gap = Math.round(scale / 300) // 外框的缺口在 2 × gap 個像素以內，就不算連到外面，背景不會漏進角色裡
  const softness = Math.max(2, Math.round(scale / 200)) // 邊緣最多往內修幾個像素
  const speck = Math.ceil((width * height) / 72900) // 縮成貼圖後不到一個像素大的碎點
  const crumb = Math.ceil((width * height) / 1000)
  const shadeRest = Math.ceil((width * height) / 150) // 自動去掉的影子最多這麼大，更大的可能是灰色的鞋子
  const traceBackground = createBackgroundTracer(width, height, color, { followLight: strength !== 'weak', isClose })

  // 下面的陣列四周都多一圈代表「畫面外」，找相鄰像素時就不用一直檢查有沒有超出去
  const stride = width + 2
  const size = stride * (height + 2)
  const sides = [-1, 1, -stride, stride]
  const around = [...sides, -stride - 1, -stride + 1, stride - 1, stride + 1]
  const nearby = [...around, ...around.map((offset) => offset * 2)]
  const front = new Uint32Array(size) // 畫面的顏色
  const back = new Uint32Array(size) // 那個位置的背景色
  const far = new Uint8Array(size) // 兩者差多少
  const depth = new Uint16Array(size) // 背景色的像素離角色幾格，0 = 不是背景色
  const owner = new Int32Array(size) // 屬於第幾塊背景色
  const gone = new Uint8Array(size) // 1 = 要去掉
  const queue = new Uint32Array(size)
  const BEYOND = 1 // 畫面外固定是第 1 塊

  return { scan, cut }

  /**
   * 看一幀裡哪裡是外面的背景、哪裡是圍起來的空隙
   * @returns {{width, height, labels: Uint16Array, depths: Uint8Array, pockets: object[], center: {x, y}, visible: number}}
   *   labels 是每個像素屬於誰（見 pockets.js），depths 是背景色的像素離角色幾格，
   *   center 是角色的重心，visible 是還沒去掉的像素有幾個
   */
  function scan(canvas) {
    load(canvas)
    measureDepth()
    const regions = findRegions()
    const labels = new Uint16Array(width * height)
    const depths = new Uint8Array(width * height)
    const center = { x: 0, y: 0 }
    let visible = 0

    for (const region of regions) Object.assign(region, { area: 0, x: 0, y: 0, left: width, right: 0, top: height, bottom: 0, depth: 0 })
    const eachPixel = (visit) => {
      for (let y = 0, at = 0; y < height; y++) {
        for (let x = 0, i = (y + 1) * stride + 1; x < width; x++, i++, at++) visit(regions[owner[i]], x, y, at, i)
      }
    }
    eachPixel((region, x, y, at, i) => {
      depths[at] = Math.min(255, depth[i])
      if (region.removed) return
      visible++
      center.x += x
      center.y += y
      if (owner[i] === 0) return
      region.area++
      region.x += x
      region.y += y
      region.left = Math.min(region.left, x)
      region.right = Math.max(region.right, x)
      region.top = Math.min(region.top, y)
      region.bottom = Math.max(region.bottom, y)
      region.depth = Math.max(region.depth, depths[at])
    })

    const pockets = regions
      .map((region, id) => ({ ...region, region: id, x: region.x / region.area, y: region.y / region.area }))
      .filter((pocket) => pocket.area > speck)
      .sort((a, b) => b.area - a.area)
      .slice(0, MAX_POCKETS)
    pockets.forEach((pocket, i) => {
      pocket.label = regions[pocket.region].label = i + FIRST_POCKET
    })
    eachPixel((region, x, y, at) => {
      labels[at] = region.removed ? OUTSIDE : region.label || 0
    })
    return { width, height, labels, depths, pockets, center: { x: center.x / visible, y: center.y / visible }, visible }
  }

  /**
   * 去背
   * @param {Set<number>} [chosen] - 要一起去掉的空隙（pocket.region）
   * @param {Array<{x: number, y: number, maxArea?: number}>} [shades] - 使用者點過的影子
   * @returns {{pixels: Uint32Array, shadeAreas: number[]}}
   *   pixels 是去好背的新畫面，原本的不會改。shadeAreas 是每個影子去掉了幾個像素
   */
  function cut(canvas, chosen, shades = []) {
    load(canvas)
    measureDepth()
    const regions = findRegions(chosen)
    for (let i = 0; i < size; i++) gone[i] = regions[owner[i]].removed ? 1 : 0
    if (strength !== 'weak') removeRestOfShade()
    const shadeAreas = shades.map(removeShade)
    removeScraps()
    soften()
    return { pixels: unload(), shadeAreas }
  }

  function load(canvas) {
    const background = traceBackground(canvas)
    for (let y = 0, from = 0; y < height; y++) {
      for (let x = 0, i = (y + 1) * stride + 1; x < width; x++, i++, from++) {
        const pixel = canvas[from]
        const behind = background[from]
        front[i] = pixel
        back[i] = behind
        far[i] = pixel >>> 24 === 0 ? 0 : colorDistance(pixel, behind)
      }
    }
  }

  function unload() {
    const pixels = new Uint32Array(width * height)
    for (let y = 0; y < height; y++) {
      const start = (y + 1) * stride + 1
      pixels.set(front.subarray(start, start + width), y * width)
    }
    return pixels
  }

  /** 每個背景色像素離角色幾格，斜的也算一格 */
  function measureDepth() {
    depth.fill(65535)
    for (let y = 1; y <= height; y++) {
      for (let i = y * stride + 1; i <= y * stride + width; i++) {
        depth[i] = far[i] > tolerance
          ? 0
          : Math.min(depth[i - 1], depth[i - stride - 1], depth[i - stride], depth[i - stride + 1], 65534) + 1
      }
    }
    for (let y = height; y >= 1; y--) {
      for (let i = y * stride + width; i > y * stride; i--) {
        if (depth[i] === 0) continue
        depth[i] = Math.min(depth[i] - 1, depth[i + 1], depth[i + stride - 1], depth[i + stride], depth[i + stride + 1]) + 1
      }
    }
  }

  /** 把背景色的地方分成一塊一塊，並決定每一塊要不要去掉。每次分出來的編號都一樣 */
  function findRegions(chosen = new Set()) {
    const regions = [{ removed: false }, { removed: true }] // 第 0 塊是角色，第 1 塊是畫面外
    owner.fill(0)
    for (let i = 0; i < stride; i++) owner[i] = BEYOND
    for (let i = 0; i < size; i += stride) owner[i] = owner[i + stride - 1] = BEYOND
    // 畫面下方不算外面：半身的角色，白衣服常常被畫面下緣切到
    for (let i = size - stride; i < size; i++) owner[i] = 0
    for (let i = size - stride; i < size; i++) depth[i] = 0

    // 1. 寬的地方先各自連成一塊，碰到畫面外的就是背景
    for (let i = 0; i < size; i++) {
      if (owner[i] !== 0 || depth[i] <= gap) continue
      const region = collect(i, gap, regions)
      region.removed = isVivid || region.meetsRemoved || chosen.has(owner[i])
    }

    // 2. 往旁邊窄的地方長回 gap 格
    let edge = []
    for (let i = 0; i < size; i++) if (depth[i] === gap + 1 && owner[i] !== BEYOND) edge.push(i)
    for (let round = 0; round < gap; round++) {
      const next = []
      for (const from of edge) {
        for (const offset of around) {
          const at = from + offset
          if (depth[at] === 0 || owner[at] !== 0) continue
          owner[at] = owner[from]
          next.push(at)
        }
      }
      edge = next
    }

    // 3. 剩下的窄縫。只通到外面的（例如手指之間）是背景；另一頭通到角色裡面的是外框的缺口，留著
    for (let i = 0; i < size; i++) {
      if (owner[i] !== 0 || depth[i] === 0) continue
      const region = collect(i, 0, regions)
      region.removed = isVivid || (region.meetsRemoved && !region.meetsKept) || chosen.has(owner[i])
    }
    return regions
  }

  /** 從 start 開始，把深度超過 minDepth、連在一起的像素收成一塊 */
  function collect(start, minDepth, regions) {
    const id = regions.length
    const region = { removed: false, meetsRemoved: false, meetsKept: false }
    regions.push(region)
    owner[start] = id
    queue[0] = start
    for (let head = 0, count = 1; head < count; head++) {
      for (const offset of sides) {
        const at = queue[head] + offset
        const other = owner[at]
        if (other === id) continue
        if (other !== 0) {
          if (regions[other].removed) region.meetsRemoved = true
          else region.meetsKept = true
        } else if (depth[at] > minDepth) {
          owner[at] = id
          queue[count++] = at
        }
      }
    }
    return region
  }

  /** 同一個像素只算一次 */
  function remember(test) {
    const answers = new Uint8Array(size) // 1 = 是，2 = 不是
    return (i) => {
      if (answers[i] === 0) answers[i] = test(i) ? 1 : 2
      return answers[i] === 1
    }
  }

  /** 像影子的顏色：背景色變暗，紅綠藍的比例只偏一點 */
  function isShade(i) {
    if (gone[i] || owner[i] !== 0 || front[i] >>> 24 === 0) return false
    const pixel = split(front[i])
    const light = dot(pixel, color) / dot(color, color)
    return light >= DARKEST_SHADE && light < 1 && pixel.every((value, c) => Math.abs(value - color[c] * light) <= SHADE_TINT)
  }

  /**
   * 去掉使用者點的那片影子
   * @returns {number} 去掉了幾個像素。超過 maxArea 就不是同一片影子，不去掉
   */
  function removeShade({ maxArea = Infinity, ...spot }) {
    const start = findNear(spot, isShade)
    if (start < 0) return 0

    // 同一片影子只有深淺不同，顏色都落在「背景色到點的那個顏色」這條線上
    const toShade = split(front[start]).map((value, c) => value - color[c])
    const isSame = remember((i) => {
      if (!isShade(i)) return false
      const away = split(front[i]).map((value, c) => value - color[c])
      const part = dot(away, toShade) / dot(toShade, toShade)
      return away.every((value, c) => Math.abs(value - toShade[c] * part) <= TOLERANCE.normal)
    })
    const taken = growShade(findNear(spot, (i) => isSame(i) && isSurrounded(i, isSame)), isSame, maxArea)
    for (const at of taken) gone[at] = 1
    return taken.length
  }

  /** 影子太深或夾在兩腳中間，去背景時會走不進去，留下一小塊。已經去掉的影子旁邊如果還有，就接著去掉 */
  function removeRestOfShade() {
    const isSame = remember(isShade)
    const seen = new Uint32Array(size)
    const isNextToShade = (i) => sides.some((offset) => {
      const near = i + offset
      return gone[near] && front[near] >>> 24 !== 0 && dot(split(back[near]), color) < dot(color, color) * 0.95 &&
        colorDistance(front[near], front[i]) <= SHADE_STEP
    })
    for (let i = stride; i < size - stride; i++) {
      if (gone[i] || seen[i] || !isNextToShade(i) || !isSame(i) || !isSurrounded(i, isSame)) continue
      const taken = growShade(i, isSame, shadeRest, seen)
      if (isCompact(taken)) for (const at of taken) gone[at] = 1
    }
  }

  /**
   * 從 start 往旁邊長，收集同一片影子。超過 maxArea 個像素就不是影子，回傳空的
   * @param {Uint32Array} [seen] - 之前試過的地方。碰到就是同一片，不用再試
   */
  function growShade(start, isSame, maxArea, seen = new Uint32Array(size)) {
    if (start < 0) return []
    const taken = [start]
    const mark = start
    seen[start] = mark
    for (const from of taken) {
      if (taken.length > maxArea) return []
      if (!isSurrounded(from, isSame)) continue
      for (const offset of around) {
        const at = from + offset
        if (seen[at] === mark || !isSame(at)) continue
        if (seen[at] !== 0) return []
        seen[at] = mark
        taken.push(at)
      }
    }
    return taken
  }

  /** 深色外框的邊緣也是灰的，但只有一兩個像素寬。四周都是影子或背景的才往外走，就不會沿著外框一路去掉 */
  function isSurrounded(i, isSame) {
    return around.every((offset) => gone[i + offset] || isSame(i + offset))
  }

  /** 是一團而不是細細長長的一圈。淺灰色的外框也像影子，不能去掉 */
  function isCompact(pixels) {
    if (pixels.length === 0) return false
    const xs = pixels.map((i) => i % stride)
    const ys = pixels.map((i) => Math.floor(i / stride))
    const range = (values) => values.reduce((most, value) => Math.max(most, value), -Infinity) - values.reduce((least, value) => Math.min(least, value), Infinity) + 1
    return pixels.length > range(xs) * range(ys) * 0.35
  }

  /** 離 spot 最近、符合條件的像素。附近找不到就回傳 -1 */
  function findNear({ x, y }, isWanted) {
    const reach = Math.max(1, Math.round(scale / 60))
    let nearest = -1
    let best = Infinity
    for (let py = Math.max(0, y - reach); py <= Math.min(height - 1, y + reach); py++) {
      for (let px = Math.max(0, x - reach); px <= Math.min(width - 1, x + reach); px++) {
        const away = Math.hypot(px - x, py - y)
        const at = (py + 1) * stride + px + 1
        if (away >= best || !isWanted(at)) continue
        nearest = at
        best = away
      }
    }
    return nearest
  }

  /** 背景上零星的雜點、沒去乾淨的影子碎片也去掉。留著會飄在角色旁邊，裁掉四周空白時也會被它們撐大 */
  function removeScraps() {
    const seen = owner // 分塊用完了，借來記錄看過的像素
    seen.fill(0)
    seen.fill(1, size - stride) // 畫面下緣外面那一圈不用看
    for (let y = 1; y <= height; y++) {
      for (let i = y * stride + 1; i <= y * stride + width; i++) {
        if (gone[i] || seen[i]) continue
        let count = 1
        let vivid = 0
        queue[0] = i
        seen[i] = 1
        for (let head = 0; head < count; head++) {
          if (Math.min(far[queue[head]], colorDistance(front[queue[head]], backgroundPixel)) > PALE) vivid++
          for (const offset of around) {
            const at = queue[head] + offset
            if (gone[at] || seen[at]) continue
            seen[at] = 1
            queue[count++] = at
          }
        }
        if (count <= speck || (count <= crumb && vivid < count * 0.2)) {
          for (let k = 0; k < count; k++) gone[queue[k]] = 1
        }
      }
    }
  }

  /** 清掉背景，再把邊緣「角色色混到背景色」的像素還原成半透明的角色色，才不會留一圈白邊 */
  function soften() {
    const seen = owner
    seen.fill(0)
    let layer = []
    const findNext = (i, list) => {
      for (const offset of around) {
        const at = i + offset
        if (gone[at] || seen[at]) continue
        seen[at] = 1
        list.push(at)
      }
    }
    for (let i = 0; i < size; i++) if (gone[i] && depth[i] <= 1) findNext(i, layer)

    const changes = []
    for (let round = 0; round < softness && layer.length > 0; round++) {
      const next = []
      for (const i of layer) {
        const color = unmix(i, findPure(i))
        if (color === null) continue // 已經是純粹的角色色，不用再往裡面修
        changes.push([i, color])
        findNext(i, next)
      }
      layer = next
    }
    for (const [i, color] of changes) front[i] = color
    for (let i = 0; i < size; i++) if (gone[i]) front[i] = 0
  }

  /** 從邊緣往角色裡面走，走到離背景色最遠的地方，那裡的顏色沒有混到背景 */
  function findPure(start) {
    let here = start
    for (let step = 0; step < softness; step++) {
      let best = here
      let farthest = Math.max(far[here] + 6, far[here] * 1.1) // 銳利化過的圖，外框裡會有一圈特別深，差不多深的不用再找
      for (const offset of nearby) {
        const at = here + offset
        if (gone[at] || !(far[at] > farthest)) continue
        best = at
        farthest = far[at]
      }
      if (best === here) break
      here = best
    }
    return here
  }

  /** 解出「角色色 × 透明度 + 背景色 ×（1 − 透明度）＝ 這個像素」的透明度。不是這兩色混出來的就回傳 null */
  function unmix(i, pure) {
    if (i === pure) return null
    let along = 0
    let length = 0
    for (let shift = 0; shift < 24; shift += 8) {
      const behind = (back[i] >>> shift) & 255
      const full = ((front[pure] >>> shift) & 255) - behind
      along += (((front[i] >>> shift) & 255) - behind) * full
      length += full * full
    }
    const alpha = Math.max(0, along / length)
    if (alpha >= CLEAREST) return null

    // 影片會把相鄰像素的顏色混在一起，越接近背景的地方誤差越大。綠幕的角色不會偏綠，偏綠就是混到背景
    const allowed = isVivid ? Infinity : 24 + (1 - alpha) * 36
    for (let shift = 0; shift < 24; shift += 8) {
      const behind = (back[i] >>> shift) & 255
      const expected = behind + alpha * (((front[pure] >>> shift) & 255) - behind)
      if (Math.abs(expected - ((front[i] >>> shift) & 255)) > allowed) return null
    }
    return ((Math.round(alpha * 255) << 24) | (front[pure] & 0xffffff)) >>> 0
  }
}

function split(pixel) {
  return [pixel & 255, (pixel >>> 8) & 255, (pixel >>> 16) & 255]
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
