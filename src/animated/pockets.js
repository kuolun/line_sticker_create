/**
 * 把每一幀裡圍起來的背景色連起來看，決定哪些要去掉
 *
 * 手碰到頭的時候，中間會圍出一塊白色。只看那一幀，它和白肚子分不出來，都是外框包著的白色。
 * 但是手一放下，空隙就和外面連成一片，肚子不會。使用者點一個空隙，也是靠這裡找出它在其他幀的位置
 */
export const CHARACTER = 0
export const OUTSIDE = 1
export const FIRST_POCKET = 2 // 每一幀的標示圖：0 是角色，1 是外面的背景，2 以上是第幾個空隙

const MAX_MOVE = 0.12 // 同一個空隙，在相鄰兩幀之間最多移動畫面的幾成。小空隙沒有大小可以比對，要更近才算同一個
const MAX_GROWTH = 3 // 大小最多差幾倍
const MIN_OPEN = 0.4 // 原本的位置有四成變成外面的背景，才算打開了。其他部分可能剛好被放下來的手遮住
const MIN_WALL = 0.4 // 旁邊的角色要有四成還在原地。整個不見的是跳出來的對話框，不是空隙
const WALL_WIDTH = 0.02 // 離空隙多近算旁邊（畫面的幾成）
const MIN_WIDTH = 0.4 // 開口有空隙本身的四成寬才算。外框斷了一小截，白肚子也會通到外面，那種不算
const MAX_FRAMES_AWAY = 6 // 手慢慢張開時，往前後看幾幀

/**
 * @param {object[]} scans - 每一幀的 createCutter().scan() 結果
 * @param {Array<{frame: number, x: number, y: number, width: number, height: number}>} spots
 *   使用者在第幾幀點了哪裡，或框了哪裡（像素）。用點的時候寬高是 0
 * @param {boolean} auto - 要不要自動去掉「有時候會打開」的空隙
 * @returns {{chosen: Array<Set<number>>, hits: Array<'pocket'|'gone'|null>}}
 *   chosen 是每一幀要去掉的空隙編號；hits 是每個點找到了什麼，'gone' 是本來就已經去掉，null 代表那裡是角色
 */
export function choosePockets(scans, spots, auto) {
  const tracks = follow(scans)
  const removed = new Set(auto ? tracks.filter((track) => opensUp(track, scans)) : [])
  addRemnants(removed, tracks, scans)
  const hits = spots.map((spot) => {
    const { pockets, isOutside } = pick(spot, scans[spot.frame])
    const fresh = pockets.filter((pocket) => !removed.has(pocket.track))
    if (fresh.length === 0) return pockets.length > 0 || isOutside ? 'gone' : null
    fresh.forEach((pocket) => removed.add(pocket.track))
    addRemnants(removed, tracks, scans)
    return 'pocket'
  })

  const chosen = scans.map(() => new Set())
  for (const track of removed) for (const pocket of track) chosen[pocket.frame].add(pocket.region)
  return { chosen, hits }
}

/** 一幀一幀往後找，把同一個空隙串成一條。中間有幾幀不見（手放下了）再出現，也算同一個 */
function follow(scans) {
  const tracks = []
  scans.forEach((scan, frame) => {
    const join = (pocket, track) => {
      Object.assign(pocket, { frame, track })
      track.push(pocket)
      return track
    }
    const pairs = []
    for (const track of tracks) {
      const last = track.at(-1)
      for (const pocket of scan.pockets) {
        const cost = differ(last, scans[last.frame], pocket, scan)
        if (cost !== null) pairs.push({ track, pocket, cost })
      }
    }
    // 最像的先配對，每個空隙只能屬於一條
    for (const { track, pocket } of pairs.sort((a, b) => a.cost - b.cost)) {
      if (!pocket.track && track.at(-1).frame !== frame) join(pocket, track)
    }
    for (const pocket of scan.pockets) if (!pocket.track) tracks.push(join(pocket, []))
  })
  return tracks
}

/** 兩幀裡的空隙差多少，差太多回傳 null。角色整個在移動時，看的是相對於角色的位置 */
function differ(a, scanA, b, scanB) {
  const size = Math.abs(Math.log(a.area / b.area)) / Math.log(MAX_GROWTH)
  if (size > 1) return null
  const away = Math.min(...movesBetween(scanA, scanB).map((move) => Math.hypot(b.x - a.x - move.x, b.y - a.y - move.y)))
  const scale = Math.min(scanA.width, scanA.height)
  const far = away / Math.min(scale * MAX_MOVE, scale * 0.02 + Math.sqrt(a.area) * 2)
  return far > 1 ? null : far + size
}

/** 從一幀到另一幀，東西可能停在原地，也可能跟著角色一起移動 */
function movesBetween(from, to) {
  return [
    { x: 0, y: 0 },
    { x: Math.round(to.center.x - from.center.x), y: Math.round(to.center.y - from.center.y) }
  ]
}

/** 這個空隙在它不見的那幾幀裡，是不是和外面連成一片 */
function opensUp(track, scans) {
  const frames = new Set(track.map((pocket) => pocket.frame))
  const outside = new Set([OUTSIDE])
  return track.some((pocket) => [-1, 1].some((step) => {
    for (let away = 1; away <= MAX_FRAMES_AWAY; away++) {
      const frame = pocket.frame + step * away
      if (!scans[frame] || frames.has(frame)) return false
      const place = findPlace(pocket, scans[pocket.frame], scans[frame], outside)
      if (!place || place.open < MIN_OPEN || (away === 1 && place.wall < MIN_WALL)) return false
      if (isWideOpen(pocket, scans[frame], place.move)) return true
    }
    return false
  }))
}

/**
 * 手快碰到頭的時候，空隙一幀就縮成一小塊，大小差太多，會被當成另一個空隙而留下來。
 * 它在前一幀或後一幀的位置如果是已經去掉的空隙，就一起去掉
 */
function addRemnants(removed, tracks, scans) {
  const isRemnant = (track) => track.some((pocket) => [-1, 1].some((step) => {
    const next = scans[pocket.frame + step]
    if (!next || track.some((other) => other.frame === pocket.frame + step)) return false
    const gone = new Set(next.pockets.filter((other) => removed.has(other.track)).map((other) => other.label))
    const place = gone.size > 0 && findPlace(pocket, scans[pocket.frame], next, gone)
    return place && place.open >= MIN_OPEN && place.wall >= MIN_WALL
  }))
  let before
  do {
    before = removed.size
    for (const track of tracks) if (!removed.has(track) && isRemnant(track)) removed.add(track)
  } while (removed.size > before)
}

/**
 * 空隙原本的位置，在另一幀變成什麼
 * @param {Set<number>} gone - 標示圖上哪些編號算是已經去掉
 * @returns {{move, open: number, wall: number}|null} open 是已經去掉的比例，wall 是旁邊的角色還在的比例。
 *   太靠近畫面邊緣時看不出來，回傳 null
 */
function findPlace(pocket, from, to, gone) {
  const { width, height } = from
  const reach = Math.max(2, Math.round(Math.min(width, height) * WALL_WIDTH))
  const around = [-reach, -Math.ceil(reach / 2), 0, Math.ceil(reach / 2), reach]
  const isBeside = (x, y) => around.some((dy) => around.some((dx) => from.labels[(y + dy) * width + x + dx] === pocket.label))
  const isInside = (x, y, margin) => x >= margin && y >= margin && x < width - margin && y < height - margin

  let best = null
  for (const move of movesBetween(from, to)) {
    const [left, top, right, bottom] = [pocket.left - reach, pocket.top - reach, pocket.right + reach, pocket.bottom + reach]
    if (![[left, top], [right, bottom]].every(([x, y]) => isInside(x, y, reach) && isInside(x + move.x, y + move.y, 0))) continue
    let open = 0
    let walls = 0
    let kept = 0
    for (let y = top; y <= bottom; y++) {
      for (let x = left; x <= right; x++) {
        const label = from.labels[y * width + x]
        const now = to.labels[(y + move.y) * width + x + move.x]
        if (label === pocket.label) {
          if (gone.has(now)) open++
        } else if (label === CHARACTER && isBeside(x, y)) {
          walls++
          if (now === CHARACTER) kept++
        }
      }
    }
    const place = { move, open: open / pocket.area, wall: kept / walls }
    if (!best || Math.min(place.open, place.wall) > Math.min(best.open, best.wall)) best = place
  }
  return best
}

/** 從空隙的位置，能不能一路走寬的地方走出去 */
function isWideOpen(pocket, { labels, depths, width, height }, move) {
  const need = Math.max(2, pocket.depth * MIN_WIDTH)
  const margin = Math.round(pocket.depth * 2)
  const left = Math.max(0, pocket.left + move.x - margin)
  const right = Math.min(width - 1, pocket.right + move.x + margin)
  const top = Math.max(0, pocket.top + move.y - margin)
  const bottom = Math.min(height - 1, pocket.bottom + move.y + margin)
  const seen = new Set()
  const queue = []
  const visit = (x, y) => {
    const at = y * width + x
    if (x < left || x > right || y < top || y > bottom || seen.has(at) || labels[at] !== OUTSIDE || depths[at] < need) return
    seen.add(at)
    queue.push([x, y])
  }
  for (let y = pocket.top; y <= pocket.bottom; y++) {
    for (let x = pocket.left; x <= pocket.right; x++) visit(x + move.x, y + move.y)
  }
  for (const [x, y] of queue) {
    if (x === left || x === right || y === top || y === bottom) return true
    visit(x - 1, y)
    visit(x + 1, y)
    visit(x, y - 1)
    visit(x, y + 1)
  }
  return false
}

/** 使用者點到或框到哪些空隙。點得不夠準也沒關係，附近最近的一個就算 */
function pick(spot, { labels, pockets, width, height }) {
  const isBox = spot.width > 0 && spot.height > 0
  const reach = isBox ? 0 : Math.max(1, Math.round(Math.min(width, height) / 60))
  const inside = new Map()
  let nearest = null
  let best = Infinity
  let outside = 0
  let total = 0
  for (let y = Math.max(0, spot.y - reach); y <= Math.min(height - 1, spot.y + spot.height + reach); y++) {
    for (let x = Math.max(0, spot.x - reach); x <= Math.min(width - 1, spot.x + spot.width + reach); x++) {
      const label = labels[y * width + x]
      total++
      if (label === OUTSIDE) outside++
      if (label < FIRST_POCKET) continue
      const pocket = pockets[label - FIRST_POCKET]
      inside.set(pocket, (inside.get(pocket) || 0) + 1)
      const away = Math.hypot(x - spot.x, y - spot.y)
      if (away < best) [nearest, best] = [pocket, away]
    }
  }
  if (isBox) {
    // 框到一半以上才算，旁邊的白肚子被掃到一角不會一起不見
    const pocketsInside = [...inside].filter(([pocket, count]) => count > pocket.area / 2).map(([pocket]) => pocket)
    return { pockets: pocketsInside, isOutside: outside === total }
  }
  return { pockets: nearest ? [nearest] : [], isOutside: labels[spot.y * width + spot.x] === OUTSIDE }
}
