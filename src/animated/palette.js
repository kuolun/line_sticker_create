/**
 * 降色：把所有幀的顏色歸納成一份共用色盤（最多 256 色）
 * 共用同一份色盤，沒在動的地方每一幀顏色都一樣，不會閃爍
 */

const REFINE_ROUNDS = 4
const OPAQUE = 0xff000000

/**
 * 整組畫面本來就不超過 maxColors 色時，直接照原色做色盤，完全不失真
 * @returns {{palette: Uint8Array, frames: Uint8Array[]}|null} 顏色太多時回傳 null
 */
export function exactPalette(frames, maxColors = 256) {
  const indexOf = new Map([[0, 0]]) // 第 0 色固定是全透明
  const indexed = []
  for (const frame of frames) {
    const indices = new Uint8Array(frame.length)
    for (let i = 0; i < frame.length; i++) {
      let index = indexOf.get(frame[i])
      if (index === undefined) {
        if (indexOf.size >= maxColors) return null
        index = indexOf.size
        indexOf.set(frame[i], index)
      }
      indices[i] = index
    }
    indexed.push(indices)
  }
  return { palette: new Uint8Array(new Uint32Array(indexOf.keys()).buffer), frames: indexed }
}

/**
 * 歸納出最多 maxColors 色的色盤，並把每個像素換成色盤編號
 * @param {Uint32Array[]} frames - 每個像素是 32 位元顏色（記憶體順序 R、G、B、A）
 */
export function reduceColors(frames, maxColors) {
  // 不透明和半透明的顏色分開處理，不透明的地方才不會混進半透明
  const solid = new ColorBins(18, solidBin)
  const soft = new ColorBins(19, softBin)
  for (const frame of frames) {
    for (let i = 0; i < frame.length; i++) {
      const color = frame[i]
      if (color >>> 24 === 0) continue
      if (color >= OPAQUE) solid.add(color)
      else soft.add(color)
    }
  }

  const groups = splitColors([solid.toPoints(), soft.toPoints()], maxColors - 1)
  const centers = [refine(groups[0]), refine(groups[1])]

  // 色盤順序：全透明、半透明、不透明（PNG 只需要記錄前面有透明度的顏色）
  const softStart = 1
  const solidStart = softStart + centers[1].length
  const palette = new Uint8Array((solidStart + centers[0].length) * 4)
  centers[1].forEach((center, i) => palette.set(toRgba(center), (softStart + i) * 4))
  centers[0].forEach((center, i) => palette.set(toRgba(center), (solidStart + i) * 4))

  const solidIndex = solid.mapTo(centers[0], solidStart)
  const softIndex = soft.mapTo(centers[1], softStart)
  const indexed = frames.map((frame) => {
    const indices = new Uint8Array(frame.length)
    for (let i = 0; i < frame.length; i++) {
      const color = frame[i]
      if (color >>> 24 === 0) continue
      indices[i] = color >= OPAQUE ? solidIndex[solidBin(color)] : softIndex[softBin(color)]
    }
    return indices
  })
  return { palette, frames: indexed }
}

/** 把色盤編號換回顏色 */
export function toColors({ palette, frames }) {
  const colors = new Uint32Array(palette.buffer)
  return frames.map((indices) => Uint32Array.from(indices, (index) => colors[index]))
}

/** 不透明：紅綠藍各取 6 位元 */
function solidBin(color) {
  return ((color & 0xfc) << 10) | ((color & 0xfc00) >>> 4) | ((color & 0xfc0000) >>> 18)
}

/** 半透明：紅綠藍各取 5 位元、透明度取 4 位元 */
function softBin(color) {
  return ((color >>> 28) << 15) | ((color & 0xf8) << 7) | ((color & 0xf800) >>> 6) | ((color & 0xf80000) >>> 19)
}

/** 把相近的顏色先歸成一格，記下每格的平均顏色和像素數 */
class ColorBins {
  constructor(bits, binOf) {
    this.binOf = binOf
    this.count = new Uint32Array(1 << bits)
    this.sums = new Float64Array(4 << bits)
  }

  add(color) {
    const bin = this.binOf(color)
    this.count[bin]++
    this.sums[bin * 4] += color & 255
    this.sums[bin * 4 + 1] += (color >>> 8) & 255
    this.sums[bin * 4 + 2] += (color >>> 16) & 255
    this.sums[bin * 4 + 3] += color >>> 24
  }

  toPoints() {
    this.points = []
    for (let bin = 0; bin < this.count.length; bin++) {
      const count = this.count[bin]
      if (count === 0) continue
      const alpha = this.sums[bin * 4 + 3] / count
      const color = [0, 1, 2].map((c) => (this.sums[bin * 4 + c] / count) * (alpha / 255))
      // 用開根號當權重，眼睛、嘴巴這種小面積的顏色才不會被大片背景擠掉
      this.points.push({ bin, color: [...color, alpha], weight: Math.sqrt(count) })
    }
    this.sums = null
    return this.points
  }

  mapTo(centers, offset) {
    const table = new Uint8Array(this.count.length)
    for (const point of this.points) table[point.bin] = offset + nearest(centers, point.color)
    return table
  }
}

/** 一直把「顏色差最多的那一堆」切成兩半，直到用完名額（中位切割法） */
function splitColors(pointLists, maxGroups) {
  const lists = pointLists.map((points) => (points.length > 0 ? [makeGroup(points)] : []))
  let total = lists[0].length + lists[1].length

  while (total < maxGroups) {
    let from = null
    let at = -1
    for (const list of lists) {
      list.forEach((group, i) => {
        if (group.error > 1e-6 && (!from || group.error > from[at].error)) {
          from = list
          at = i
        }
      })
    }
    if (!from) break

    const { points, center, axis } = from[at]
    const low = points.filter((p) => p.color[axis] <= center[axis])
    const high = points.filter((p) => p.color[axis] > center[axis])
    if (low.length === 0 || high.length === 0) {
      from[at].error = 0 // 只剩小數誤差，切不開了
      continue
    }
    from.splice(at, 1, makeGroup(low), makeGroup(high))
    total++
  }
  return lists
}

function makeGroup(points) {
  const center = average(points)
  const spread = [0, 0, 0, 0]
  for (const { color, weight } of points) {
    for (let c = 0; c < 4; c++) spread[c] += weight * (color[c] - center[c]) ** 2
  }
  const axis = spread.indexOf(Math.max(...spread))
  return { points, center, axis, error: spread[0] + spread[1] + spread[2] + spread[3] }
}

/** 重新把每個顏色分給最近的代表色，再更新代表色，重複幾輪讓色盤更準 */
function refine(groups) {
  const points = groups.flatMap((group) => group.points)
  let centers = groups.map((group) => group.center)
  for (let round = 0; round < REFINE_ROUNDS && centers.length > 1; round++) {
    const members = centers.map(() => [])
    for (const point of points) members[nearest(centers, point.color)].push(point)
    centers = members.filter((list) => list.length > 0).map(average)
  }
  return centers
}

function average(points) {
  const sums = [0, 0, 0, 0]
  let total = 0
  for (const { color, weight } of points) {
    for (let c = 0; c < 4; c++) sums[c] += weight * color[c]
    total += weight
  }
  return sums.map((sum) => sum / total)
}

function nearest(centers, color) {
  let best = 0
  let bestDistance = Infinity
  for (let i = 0; i < centers.length; i++) {
    const center = centers[i]
    const dr = center[0] - color[0]
    const dg = center[1] - color[1]
    const db = center[2] - color[2]
    const da = center[3] - color[3]
    const distance = dr * dr + dg * dg + db * db + da * da
    if (distance < bestDistance) {
      bestDistance = distance
      best = i
    }
  }
  return best
}

/** 代表色存的是「乘過透明度」的顏色，寫進色盤前要還原 */
function toRgba([r, g, b, a]) {
  const alpha = Math.max(1, Math.round(a))
  const restore = (value) => Math.min(255, Math.round((value * 255) / a))
  return [restore(r), restore(g), restore(b), alpha]
}
