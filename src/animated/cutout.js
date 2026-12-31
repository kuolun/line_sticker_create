/**
 * 純色背景去背
 *
 * 只去掉「連到畫面外面」的背景色。角色身上一樣顏色的地方（白肚子、額頭的白紋、眼睛的亮點）
 * 和外面隔著外框，不會動到。代價是角色中間圍起來的空隙、太深的影子也會留著，使用者可以自己點掉
 */
import { createBackgroundTracer } from './background.js'

const TOLERANCE = { weak: 8, normal: 18, strong: 36 } // 去背力道：和背景色差多少以內算背景。weak 連淡影子都不碰
const VIVID = 100 // 背景夠鮮豔（例如綠幕）時，角色身上不會剛好有同樣的顏色，中間的空隙也直接去掉
const CLEAREST = 0.96 // 角色色佔這個比例以上，就當成沒有混到背景
const DARKEST_SHADE = 0.3 // 使用者點的影子，最暗可以到背景色的幾成
const SHADE_TINT = 28 // 影子的顏色最多可以比背景偏多少

/**
 * @param {number[]} color - 背景色
 * @param {object} [options]
 * @param {'weak'|'normal'|'strong'} [options.strength]
 * @param {Array<{x: number, y: number}>} [options.spots] - 使用者點過的位置（像素），那裡的背景色或影子也要去掉
 * @returns {(canvas: Uint32Array) => {pixels: Uint32Array, hits: boolean[]}}
 *   pixels 是去好背的新畫面，原本的不會改。hits 是每個點有沒有去掉東西
 */
export function createCutter(width, height, color, { strength = 'normal', spots = [] } = {}) {
  const scale = Math.min(width, height)
  const tolerance = TOLERANCE[strength]
  const isVivid = Math.max(...color) - Math.min(...color) > VIVID
  const gap = Math.round(scale / 300) // 外框的缺口在 2 × gap 個像素以內，就不算連到外面，背景不會漏進角色裡
  const softness = Math.max(2, Math.round(scale / 200)) // 邊緣最多往內修幾個像素
  const speck = Math.ceil((width * height) / 72900) // 縮成貼圖後不到一個像素大的碎點
  const traceBackground = createBackgroundTracer(width, height, color, strength !== 'weak')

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
  const OUTSIDE = 1 // 畫面外固定是第 1 塊

  return (canvas) => {
    load(canvas)
    measureDepth()
    const { regions, found } = findRegions()
    for (let i = 0; i < size; i++) gone[i] = regions[owner[i]].removed ? 1 : 0
    const hits = spots.map((spot, k) => found[k] || removeShade(spot))
    removeSpecks()
    soften()
    return { pixels: unload(), hits }
  }

  function load(canvas) {
    const background = traceBackground(canvas)
    for (let y = 0, from = 0; y < height; y++) {
      for (let x = 0, i = (y + 1) * stride + 1; x < width; x++, i++, from++) {
        const pixel = canvas[from]
        const behind = background[from]
        front[i] = pixel
        back[i] = behind
        far[i] = pixel >>> 24 === 0 ? 0 : Math.max(
          Math.abs((pixel & 255) - (behind & 255)),
          Math.abs(((pixel >>> 8) & 255) - ((behind >>> 8) & 255)),
          Math.abs(((pixel >>> 16) & 255) - ((behind >>> 16) & 255))
        )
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

  /** 把背景色的地方分成一塊一塊，並決定每一塊要不要去掉 */
  function findRegions() {
    const regions = [{ removed: false }, { removed: true }] // 第 0 塊是角色，第 1 塊是畫面外
    owner.fill(0)
    for (let i = 0; i < stride; i++) owner[i] = OUTSIDE
    for (let i = 0; i < size; i += stride) owner[i] = owner[i + stride - 1] = OUTSIDE
    // 畫面下方不算外面：半身的角色，白衣服常常被畫面下緣切到
    for (let i = size - stride; i < size; i++) owner[i] = 0
    for (let i = size - stride; i < size; i++) depth[i] = 0

    // 1. 寬的地方先各自連成一塊，碰到畫面外的就是背景
    for (let i = 0; i < size; i++) {
      if (owner[i] !== 0 || depth[i] <= gap) continue
      const region = collect(i, gap, regions)
      region.removed = isVivid || region.meetsRemoved
    }
    const found = spots.map((spot) => removeAt(spot, regions))

    // 2. 往旁邊窄的地方長回 gap 格
    let edge = []
    for (let i = 0; i < size; i++) if (depth[i] === gap + 1 && owner[i] !== OUTSIDE) edge.push(i)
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
      region.removed = isVivid || (region.meetsRemoved && !region.meetsKept)
    }
    return { regions, found: spots.map((spot, k) => found[k] || removeAt(spot, regions)) }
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

  /** 去掉使用者點的那一塊背景色。點得不夠準也沒關係，附近最近的一塊就算 */
  function removeAt(spot, regions) {
    const at = findNear(spot, (i) => owner[i] !== 0 && !regions[owner[i]].removed)
    if (at < 0) return false
    regions[owner[at]].removed = true
    return true
  }

  /** 點的地方不是背景色，但看起來是影子（背景色變暗，顏色只偏一點），就把那片影子去掉 */
  function removeShade(spot) {
    const shadeAt = (i) => {
      if (gone[i] || owner[i] !== 0 || front[i] >>> 24 === 0) return null
      const pixel = [0, 8, 16].map((shift) => (front[i] >>> shift) & 255)
      const light = dot(pixel, color) / dot(color, color)
      const tint = pixel.map((value, c) => value - color[c] * light)
      return light >= DARKEST_SHADE && light < 1 && Math.max(...tint.map(Math.abs)) <= SHADE_TINT ? pixel : null
    }
    const start = findNear(spot, (i) => shadeAt(i) !== null)
    if (start < 0) return false

    // 同一片影子只有深淺不同，顏色都落在「背景色到點的那個顏色」這條線上
    const toShade = shadeAt(start).map((value, c) => value - color[c])
    const isSame = (i) => {
      const pixel = shadeAt(i)
      if (!pixel) return false
      const away = pixel.map((value, c) => value - color[c])
      const depth = dot(away, toShade) / dot(toShade, toShade)
      return away.every((value, c) => Math.abs(value - toShade[c] * depth) <= tolerance)
    }
    // 黑色外框的邊緣也是灰的，但只有一兩個像素寬。四周都是影子或背景的像素才往外走，就不會沿著外框一路去掉
    const checked = owner.map((id) => (id === 0 ? 0 : 2)) // 1 = 同一片影子，2 = 不是
    const isShade = (i) => {
      if (checked[i] === 0) checked[i] = isSame(i) ? 1 : 2
      return checked[i] === 1
    }
    const isInside = (i) => around.every((offset) => gone[i + offset] || isShade(i + offset))
    const first = findNear(spot, (i) => isShade(i) && isInside(i))
    if (first < 0) return false

    const taken = [first]
    const seen = new Set(taken)
    for (const from of taken) {
      if (!isInside(from)) continue
      for (const offset of around) {
        const at = from + offset
        if (seen.has(at) || !isShade(at)) continue
        seen.add(at)
        taken.push(at)
      }
    }
    for (const at of taken) gone[at] = 1
    return true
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

  /** 背景上零星的雜點也去掉，不然裁掉四周空白時會被它們撐大 */
  function removeSpecks() {
    const seen = owner // 分塊用完了，借來記錄看過的像素
    seen.fill(0)
    for (let y = 1; y <= height; y++) {
      for (let i = y * stride + 1; i <= y * stride + width; i++) {
        if (gone[i] || seen[i] || !(gone[i - 1] || gone[i - stride])) continue
        let count = 1
        queue[0] = i
        seen[i] = 1
        for (let head = 0; head < count && count <= speck; head++) {
          for (const offset of around) {
            const at = queue[head] + offset
            if (gone[at] || seen[at]) continue
            seen[at] = 1
            queue[count++] = at
          }
        }
        if (count <= speck) for (let k = 0; k < count; k++) gone[queue[k]] = 1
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
      let farthest = far[here] + 6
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

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
