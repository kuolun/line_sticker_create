/**
 * 有些地方和背景同色，只看一幀分不出是背景還是角色身上的花紋。把每一幀連起來看，決定哪些要去掉
 *
 * - 圍起來的：手碰到頭的時候，中間會圍出一塊白色，看起來和白肚子一樣。但是手一放下，空隙就和外面連成一片，肚子不會
 * - 碰到畫面邊緣的：角色跳出畫面時，額頭的白紋會碰到邊緣，看起來和被手臂隔開的背景一樣。但是其他幀的白紋是圍起來的
 *
 * 使用者點一個空隙，也是靠這裡找出它在其他幀的位置
 */
import { colorDistance } from './color.js'

export const CHARACTER = 0
export const OUTSIDE = 1
export const FIRST_POCKET = 2 // 每一幀的標示圖：0 是角色，1 是外面的背景，2 以上是第幾個空隙

const MIN_CONTACT = 0.2 // 每一幀都碰到畫面邊緣，而且碰到的長度有那一邊的兩成，就當作是被角色隔開的背景
const MAX_MOVE = 0.12 // 同一個空隙，在相鄰兩幀之間最多移動畫面的幾成。小空隙沒有大小可以比對，要更近才算同一個
const MAX_GROWTH = 3 // 大小最多差幾倍
const MIN_OPEN = 0.4 // 原本的位置有四成變成外面的背景，才算打開了。其他部分可能剛好被放下來的手遮住
const MIN_WALL = 0.4 // 旁邊的角色要有四成還在原地。整個不見的是跳出來的對話框，不是空隙
const WALL_WIDTH = 0.02 // 離空隙多近算旁邊（畫面的幾成）
const MIN_WIDTH = 0.4 // 開口有空隙本身的四成寬才算。外框斷了一小截，白肚子也會通到外面，那種不算
const MAX_FRAMES_AWAY = 6 // 手慢慢張開時，往前後看幾幀
const SAME_COLOR = 48 // 顏色差這麼多以內，才算還在原地
const MIN_INSIDE = 0.7 // 原本的位置有七成還在畫面裡，才看得出來
const MIN_VOTES = 3 // 有這麼多個花紋往同一個方向移動一樣遠，就是整個角色在移動

/**
 * @param {object[]} scans - 每一幀的 createCutter().scan() 結果。pockets 裡的 contact 是碰到畫面邊緣的長度占那一邊幾成，0 是圍起來的。
 *   只碰到下緣也算圍起來的，因為半身的角色都會被下緣切到。isCorner 是落在畫面左下角或右下角
 * @param {Array<{frame: number, x: number, y: number, width: number, height: number}>} spots
 *   使用者在第幾幀點了哪裡，或框了哪裡（像素）。用點的時候寬高是 0
 * @param {boolean} auto - 要不要自動去掉「有時候會打開」的空隙
 * @returns {{chosen: Array<Set<number>>, hits: Array<'pocket'|'gone'|null>}}
 *   chosen 是每一幀要去掉的空隙編號；hits 是每個點找到了什麼，'gone' 是那裡本來就已經去掉，null 代表那裡沒有空隙
 */
export function choosePockets(scans, spots, auto) {
  scans.forEach((scan, frame) => { scan.frame = frame })
  const movesBetween = createMoves()
  const tracks = follow(scans, movesBetween)
  const isBackground = (track) => {
    const isAtEdge = track.every((pocket) => pocket.contact > 0)
    if ((auto || isAtEdge) && (opensUp(track, scans, movesBetween) || slipsOut(track, scans.length))) return true
    return isAtEdge && track.some((pocket) => pocket.contact >= MIN_CONTACT || pocket.isCorner)
  }
  const removed = new Set(tracks.filter(isBackground))
  if (auto) addRemnants(removed, tracks, scans, movesBetween)
  const hits = spots.map((spot) => {
    const { pockets, isGone } = pick(spot, scans[spot.frame], removed)
    if (pockets.length === 0) return isGone ? 'gone' : null
    pockets.forEach((pocket) => removed.add(pocket.track))
    addRemnants(removed, tracks, scans, movesBetween)
    return 'pocket'
  })

  const chosen = scans.map(() => new Set())
  for (const track of removed) for (const pocket of track) chosen[pocket.frame].add(pocket.region)
  return { chosen, hits }
}

/** 一幀一幀往後找，把同一個空隙串成一條。中間有幾幀不見（手放下了）再出現，也算同一個 */
function follow(scans, movesBetween) {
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
        const cost = differ(last, pocket, scan, movesBetween(scans[last.frame], scan))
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
function differ(a, b, { width, height }, moves) {
  const size = Math.abs(Math.log(a.area / b.area)) / Math.log(MAX_GROWTH)
  if (size > 1) return null
  const away = Math.min(...moves.map((move) => Math.hypot(b.x - a.x - move.x, b.y - a.y - move.y)))
  const scale = Math.min(width, height)
  const far = away / Math.min(scale * MAX_MOVE, scale * 0.02 + Math.sqrt(a.area) * 2)
  return far > 1 ? null : far + size
}

/** 從一幀到另一幀，東西可能停在原地，也可能跟著角色一起移動。同樣兩幀只算一次 */
function createMoves() {
  const known = new Map()
  return (from, to) => {
    const key = `${from.frame}-${to.frame}`
    if (!known.has(key)) known.set(key, [{ x: 0, y: 0 }, findMove(from, to)])
    return known.get(key)
  }
}

/**
 * 角色移動了多少。條紋、眼睛亮點、肚子這些花紋，大多往同一個方向移動一樣遠，就照它們的。
 * 花紋太少就看重心，不過角色有一部分在畫面外時，重心會不準
 */
function findMove(from, to) {
  const near = Math.max(2, Math.min(from.width, from.height) * 0.01)
  const moves = from.pockets.slice(0, 15).flatMap((a) => to.pockets.slice(0, 15)
    .filter((b) => Math.max(a.area / b.area, b.area / a.area) < 1.2)
    .map((b) => ({ pocket: a, x: b.x - a.x, y: b.y - a.y })))
  let best = { x: to.center.x - from.center.x, y: to.center.y - from.center.y }
  let most = MIN_VOTES - 1
  for (const move of moves) {
    const similar = moves.filter((other) => Math.hypot(other.x - move.x, other.y - move.y) <= near)
    const votes = new Set(similar.map((other) => other.pocket)).size
    if (votes > most) [best, most] = [move, votes]
  }
  return { x: Math.round(best.x), y: Math.round(best.y) }
}

/** 這個空隙在它不見的那幾幀裡，是不是和外面連成一片 */
function opensUp(track, scans, movesBetween) {
  const frames = new Set(track.map((pocket) => pocket.frame))
  const outside = new Set([OUTSIDE])
  return track.some((pocket) => [-1, 1].some((step) => {
    for (let away = 1; away <= MAX_FRAMES_AWAY; away++) {
      const frame = pocket.frame + step * away
      if (!scans[frame] || frames.has(frame)) return false
      const from = scans[pocket.frame]
      const place = findPlace(pocket, from, scans[frame], outside, movesBetween(from, scans[frame]))
      if (!place || place.open < MIN_OPEN || (away === 1 && place.wall < MIN_WALL)) return false
      if (isWideOpen(pocket, scans[frame], place.move)) return true
    }
    return false
  }))
}

/**
 * 有細縫通到外面，而且只出現在少數幾幀，或大小變很多：手舉到鬍鬚旁邊時圍出來的就是這樣。
 * 外框有小缺口的白肚子也通到外面，但是每一幀都在，也都差不多大
 */
function slipsOut(track, frameCount) {
  if (!track.some((pocket) => pocket.leaks)) return false
  const areas = track.map((pocket) => pocket.area)
  return track.length <= frameCount / 2 || Math.max(...areas) > Math.min(...areas) * 2
}

/**
 * 手快碰到頭的時候，空隙一幀就縮成一小塊，大小差太多，會被當成另一個空隙而留下來。
 * 它在前一幀或後一幀的位置如果是已經去掉的空隙，就一起去掉
 */
function addRemnants(removed, tracks, scans, movesBetween) {
  const isRemnant = (track) => track.some((pocket) => [-1, 1].some((step) => {
    const from = scans[pocket.frame]
    const next = scans[pocket.frame + step]
    if (!next || track.some((other) => other.frame === pocket.frame + step)) return false
    const gone = new Set(next.pockets.filter((other) => removed.has(other.track)).map((other) => other.label))
    const place = gone.size > 0 && findPlace(pocket, from, next, gone, movesBetween(from, next))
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
 * @returns {{move, open: number, wall: number}|null} open 是已經去掉的比例，wall 是旁邊的角色還在原地的比例。
 *   移到畫面外的話看不出來，回傳 null
 */
function findPlace(pocket, from, to, gone, moves) {
  const { width, height } = from
  const reach = Math.max(2, Math.round(Math.min(width, height) * WALL_WIDTH))
  const around = [-reach, -Math.ceil(reach / 2), 0, Math.ceil(reach / 2), reach]
  const isInside = (x, y) => x >= 0 && y >= 0 && x < width && y < height
  const isBeside = (x, y) => around.some((dy) => around.some((dx) => isInside(x + dx, y + dy) && from.labels[(y + dy) * width + x + dx] === pocket.label))

  let best = null
  for (const move of moves) {
    let inside = 0
    let open = 0
    let walls = 0
    let kept = 0
    for (let y = Math.max(0, pocket.top - reach); y <= Math.min(height - 1, pocket.bottom + reach); y++) {
      for (let x = Math.max(0, pocket.left - reach); x <= Math.min(width - 1, pocket.right + reach); x++) {
        if (!isInside(x + move.x, y + move.y)) continue
        const here = y * width + x
        const there = (y + move.y) * width + x + move.x
        const label = from.labels[here]
        if (label === pocket.label) {
          inside++
          if (gone.has(to.labels[there])) open++
        } else if (label === CHARACTER && isBeside(x, y)) {
          walls++
          if (to.labels[there] === CHARACTER && colorDistance(from.pixels[here], to.pixels[there]) <= SAME_COLOR) kept++
        }
      }
    }
    if (inside < pocket.area * MIN_INSIDE || walls === 0) continue
    const place = { move, open: open / inside, wall: kept / walls }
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

/**
 * 使用者點到或框到哪些還沒去掉的空隙。點得不夠準也沒關係，附近最近的一個就算
 * @returns {{pockets: object[], isGone: boolean}} isGone 是點的那個位置（或整個框）已經透明了
 */
function pick(spot, { labels, pockets, width, height }, removed) {
  const isBox = spot.width > 0 && spot.height > 0
  const reach = isBox ? 0 : Math.max(1, Math.round(Math.min(width, height) / 60))
  const inside = new Map()
  let nearest = null
  let best = Infinity
  let isGone = true
  for (let y = Math.max(0, spot.y - reach); y <= Math.min(height - 1, spot.y + spot.height + reach); y++) {
    for (let x = Math.max(0, spot.x - reach); x <= Math.min(width - 1, spot.x + spot.width + reach); x++) {
      const label = labels[y * width + x]
      const pocket = pockets[label - FIRST_POCKET]
      const away = Math.hypot(x - spot.x, y - spot.y)
      if (label === OUTSIDE || (pocket && removed.has(pocket.track))) continue
      if (isBox || away === 0) isGone = false
      if (!pocket) continue
      inside.set(pocket, (inside.get(pocket) || 0) + 1)
      if (away < best) [nearest, best] = [pocket, away]
    }
  }
  // 框到一半以上才算，旁邊的白肚子被掃到一角不會一起不見
  if (isBox) return { pockets: [...inside].filter(([pocket, count]) => count > pocket.area / 2).map(([pocket]) => pocket), isGone }
  return { pockets: nearest ? [nearest] : [], isGone }
}
