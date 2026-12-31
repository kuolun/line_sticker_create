import test from 'node:test'
import assert from 'node:assert/strict'
import { BackgroundFinder } from '../src/animated/background.js'
import { createCutter } from '../src/animated/cutout.js'
import { choosePockets } from '../src/animated/pockets.js'

const SIZE = 240
const WHITE = [255, 255, 255]
const GREEN = [0, 220, 60]
const BROWN = [80, 45, 20]
const ORANGE = [222, 170, 95]
const GREY = [214, 214, 216]

/** 依序把圓形疊到背景上，邊緣有反鋸齒，和真的插圖一樣。背景可以是函式，用來畫光影 */
function draw(background, circles) {
  const canvas = new Uint32Array(SIZE * SIZE)
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      let color = typeof background === 'function' ? background(x, y) : background
      for (const [cx, cy, radius, paint] of circles) {
        const cover = Math.min(1, Math.max(0, radius - Math.hypot(x - cx, y - cy) + 0.5))
        color = color.map((value, c) => value + (paint[c] - value) * cover)
      }
      canvas[y * SIZE + x] = (0xff000000 | (Math.round(color[2]) << 16) | (Math.round(color[1]) << 8) | Math.round(color[0])) >>> 0
    }
  }
  return canvas
}

/** 腳下一圈往外慢慢變淡的影子 */
function softShadow(x, y) {
  const away = Math.hypot((x - 120) / 90, (y - 200) / 25)
  const light = 1 - 0.35 * Math.max(0, 1 - away)
  return WHITE.map((value) => value * light)
}

function findBackground(...canvases) {
  const finder = new BackgroundFinder(SIZE, SIZE)
  canvases.forEach((canvas) => finder.add(canvas))
  return finder.find()
}

/** 一組畫面一起去背。先看過每一幀，再決定要去掉哪些空隙 */
function cutAll(canvases, color, { spots = [], ...options } = {}) {
  const cutter = createCutter(SIZE, SIZE, color, options)
  const places = spots.map((spot) => ({ frame: 0, width: 0, height: 0, ...spot }))
  const { chosen, hits } = choosePockets(canvases.map(cutter.scan), places, options.strength !== 'weak')
  return { frames: canvases.map((canvas, i) => cutter.cut(canvas, chosen[i]).pixels), hits }
}

const cut = (canvas, color, options) => cutAll([canvas], color, options).frames[0]
const alphaAt = (pixels, x, y) => pixels[y * SIZE + x] >>> 24
const colorAt = (pixels, x, y) => [0, 8, 16].map((shift) => (pixels[y * SIZE + x] >>> shift) & 255)
const countVisible = (pixels) => pixels.reduce((sum, pixel) => sum + (pixel >>> 24 > 0 ? 1 : 0), 0)

// 有深色外框的角色，肚子是白的
const outlined = [[120, 120, 70, BROWN], [120, 120, 64, ORANGE], [120, 140, 30, WHITE]]

test('去背：白背景去掉，角色身上的白色留著，邊緣不留白邊', () => {
  const canvas = draw(WHITE, outlined)
  const background = findBackground(canvas)
  assert.deepEqual(background, { color: WHITE, isSolid: true, isClose: false })

  const before = canvas.slice()
  const pixels = cut(canvas, background.color)
  assert.deepEqual(canvas, before, '原本的畫面不能被改掉')
  assert.equal(alphaAt(pixels, 5, 5), 0)
  assert.equal(alphaAt(pixels, 120, 44), 0, '外框外面一點就要乾淨')
  assert.equal(alphaAt(pixels, 120, 140), 255, '白肚子要留著')
  // 邊緣的像素要變成半透明的外框色，不能是混了白色的淺褐色
  for (let i = 0; i < pixels.length; i++) {
    const alpha = pixels[i] >>> 24
    if (alpha === 0 || alpha === 255) continue
    const color = colorAt(pixels, i % SIZE, Math.floor(i / SIZE))
    assert.ok(Math.max(...color.map((value, c) => Math.abs(value - BROWN[c]))) <= 3, `邊緣混到背景：${color}`)
  }
  // 面積和真正的圓差不到 1%
  const area = pixels.reduce((sum, pixel) => sum + (pixel >>> 24) / 255, 0)
  assert.ok(Math.abs(area / (Math.PI * 70 * 70) - 1) < 0.01)
})

test('去背：腳下的淡影子一起去掉；力道選弱就留著', () => {
  const canvas = draw(softShadow, outlined)
  const { color, isSolid } = findBackground(canvas)
  assert.ok(isSolid)
  assert.equal(alphaAt(cut(canvas, color), 60, 200), 0)
  assert.equal(alphaAt(cut(canvas, color, { strength: 'weak' }), 60, 200), 255)
})

test('去背：背景有漸層也走得到底', () => {
  const canvas = draw((x, y) => [235, 230, 220].map((value) => value - x * 0.12 - y * 0.06), outlined)
  const { color, isSolid } = findBackground(canvas)
  assert.ok(isSolid)
  const pixels = cut(canvas, color)
  for (const [x, y] of [[3, 3], [236, 3], [3, 236], [236, 236]]) assert.equal(alphaAt(pixels, x, y), 0)
  assert.equal(alphaAt(pixels, 120, 140), 255)
})

test('去背：沒有描邊的灰色角色，不會被當成影子去掉', () => {
  const canvas = draw(softShadow, [[120, 130, 70, GREY], [100, 110, 8, BROWN], [140, 110, 8, BROWN]])
  const pixels = cut(canvas, findBackground(canvas).color)
  assert.ok(countVisible(pixels) > Math.PI * 70 * 70 * 0.95)
  assert.equal(alphaAt(pixels, 5, 5), 0)
})

test('去背：米白色的角色沒有描邊，背景沒有雜訊時留得住', () => {
  const cream = [245, 245, 240]
  const canvas = draw(WHITE, [[120, 120, 70, cream], [100, 110, 8, BROWN], [140, 110, 8, BROWN]])
  const { color, isClose } = findBackground(canvas)
  assert.ok(isClose)
  const pixels = cut(canvas, color, { isClose })
  assert.ok(countVisible(pixels) > Math.PI * 70 * 70 * 0.97)
  assert.equal(alphaAt(pixels, 5, 5), 0)
})

test('去背：角色中間圍起來的空隙先留著，點一下才去掉', () => {
  const canvas = draw(WHITE, [[120, 120, 70, BROWN], [120, 120, 40, WHITE]])
  const kept = cutAll([canvas], WHITE)
  assert.equal(alphaAt(kept.frames[0], 120, 120), 255)
  assert.deepEqual(kept.hits, [])

  const spots = [{ x: 110, y: 125 }, { x: 110, y: 125 }, { x: 5, y: 5 }, { x: 120, y: 65 }, { x: 120, y: 78 }]
  const clicked = cutAll([canvas], WHITE, { spots })
  assert.equal(alphaAt(clicked.frames[0], 120, 120), 0)
  assert.deepEqual(clicked.hits, ['pocket', 'gone', 'gone', null, null], '連點兩下、點背景、點角色、點空隙旁邊，要分得出來')
})

test('去背：空隙有細長的尖角時，點到尖角也是整塊去掉', () => {
  const canvas = draw(WHITE, [[120, 120, 70, BROWN], [120, 120, 20, WHITE]])
  for (let x = 138; x < 158; x++) for (const y of [120, 121]) canvas[y * SIZE + x] = 0xffffffff
  const { frames: [pixels], hits } = cutAll([canvas], WHITE, { spots: [{ x: 150, y: 120 }] })
  assert.deepEqual(hits, ['pocket'])
  assert.deepEqual([120, 142, 148, 155].map((x) => alphaAt(pixels, x, 120)), [0, 0, 0, 0])
})

test('去背：小空隙不會因為中間窄一點就分成兩塊；只有一條裂縫相連的，還是兩塊', () => {
  const side = 900 // 畫面大，才會發生
  const canvas = new Uint32Array(side * side).fill(0xff142d50)
  const paint = (left, top, isHole) => {
    for (let y = 0; y < 60; y++) for (let x = 0; x < 60; x++) if (isHole(x, y)) canvas[(top + y) * side + left + x] = 0xffffffff
  }
  const triangles = [
    [[7.9, 23.7], [22.7, 27.6], [26.7, 0.8]], [[3, 0.3], [5.5, 26.3], [16.3, 22.7]], [[6, 1.4], [16, 27.1], [25.9, 17.9]],
    [[3.3, 27.5], [18.2, 3.9], [25.9, 16.1]], [[27.9, 3.5], [10.8, 7], [14.2, 25.7]]
  ]
  triangles.forEach((corners, k) => paint(100 + k * 100, 100, (x, y) => {
    const sides = corners.map(([ax, ay], i) => {
      const [bx, by] = corners[(i + 1) % 3]
      return (bx - ax) * (y - ay) - (by - ay) * (x - ax)
    })
    return sides.every((value) => value >= 0) || sides.every((value) => value <= 0)
  }))
  paint(100, 300, (x, y) => x !== y || (x > 27 && x < 32)) // 一條很細的斜線隔開兩邊，線上有裂縫

  const { pockets } = createCutter(side, side, WHITE).scan(canvas)
  const areasAt = (left, top) => pockets.filter(({ x, y }) => x >= left && x < left + 60 && y >= top && y < top + 60).map(({ area }) => area)
  assert.deepEqual(triangles.map((_, k) => areasAt(100 + k * 100, 100).length), [1, 1, 1, 1, 1])
  assert.equal(areasAt(100, 300).filter((area) => area > 1000).length, 2)
})

/**
 * 身體左邊伸出一隻手，圍出一個空隙。dx 是整個角色往右移，bob 是手往下移，
 * gap 是空隙 [往右偏多少, 半徑]，cuts 是手上的缺口 [離空隙中心多遠, 半徑]
 */
const withArm = ({ dx = 0, bob = 0, gap = [0, 18], cuts = [] } = {}) => draw(WHITE, [
  [60 + dx, 120 + bob, 30, BROWN], [60 + dx + gap[0], 120 + bob, gap[1], WHITE],
  ...cuts.map(([away, radius]) => [60 + dx - away, 120 + bob, radius, WHITE]),
  [140 + dx, 120, 55, BROWN], [140 + dx, 120, 50, ORANGE], [140 + dx, 130, 20, WHITE]
])

test('去背：手圍出來的空隙，只要有一幀打開過，每一幀都自動去掉；白肚子留著', () => {
  const canvases = [withArm(), withArm({ cuts: [[28, 16]] }), withArm()]
  const { frames } = cutAll(canvases, WHITE)
  assert.deepEqual(frames.map((pixels) => alphaAt(pixels, 60, 120)), [0, 0, 0])
  assert.deepEqual(frames.map((pixels) => alphaAt(pixels, 140, 130)), [255, 255, 255])
  assert.equal(alphaAt(cutAll(canvases, WHITE, { strength: 'weak' }).frames[0], 60, 120), 255, '力道選弱就不自動去')

  const crack = withArm({ cuts: [18, 22, 26, 30].map((away) => [away, 3]) })
  const cracked = cutAll([withArm(), crack], WHITE).frames
  assert.equal(alphaAt(cracked[1], 60, 120), 0, '裂縫那一幀，背景真的通到裡面')
  assert.equal(alphaAt(cracked[0], 60, 120), 255, '只裂開一條縫，不算打開')
})

test('去背：手快貼緊時，剩下的一小塊空隙也去掉；空隙中間和身上冒出來的白色留著', () => {
  const almostShut = withArm({ gap: [16, 5] })
  const { frames } = cutAll([withArm({ cuts: [[28, 16]] }), withArm(), almostShut], WHITE)
  assert.equal(alphaAt(frames[2], 76, 120), 0)
  assert.equal(alphaAt(cut(almostShut, WHITE), 76, 120), 255, '沒有別的畫面可以比對時，分不出來，先留著')

  const sparkles = draw(WHITE, [
    [60, 120, 30, BROWN], [60, 120, 18, WHITE], [60, 120, 13, ORANGE], [60, 120, 6, WHITE],
    [140, 120, 55, BROWN], [140, 120, 50, ORANGE], [140, 90, 6, WHITE]
  ])
  const popped = cutAll([withArm({ cuts: [[28, 16]] }), withArm(), sparkles], WHITE).frames
  assert.equal(alphaAt(popped[2], 60, 120), 255)
  assert.equal(alphaAt(popped[2], 140, 90), 255)
})

test('去背：手甩過去時和身體圍出一小塊空隙，旁邊還有縫通到外面，自動去掉；外框本來就有裂縫的白肚子留著', () => {
  const crack = (from) => Array.from({ length: 16 }, (_, i) => [from + i, 1]) // 兩個像素寬的縫
  const covered = withArm({ gap: [-100, 0] }) // 其他幀的同一個位置都被手遮住，看不出來有沒有打開
  const { frames } = cutAll([covered, covered, withArm({ gap: [-8, 14], cuts: crack(20) })], WHITE)
  assert.equal(alphaAt(frames[2], 52, 120), 0)

  const belly = (dx) => draw(WHITE, [[120 + dx, 120, 60, BROWN], [120 + dx, 120, 50, WHITE], ...crack(48).map(([away, radius]) => [120 + dx - away, 120, radius, WHITE])])
  cutAll([0, 6, 12].map(belly), WHITE).frames.forEach((pixels, i) => assert.equal(alphaAt(pixels, 120 + i * 6, 120), 255, `第 ${i} 幀的肚子`))
})

test('去背：角色和手都在動時，點一幀的空隙，每一幀的同一個空隙都去掉，不會去掉白肚子', () => {
  const moves = [{ dx: 0, bob: 0 }, { dx: 15, bob: 10 }, { dx: 44, bob: 0 }, { dx: 0, bob: -10 }, { dx: 25, bob: 0 }]
  const { frames, hits } = cutAll(moves.map(withArm), WHITE, { spots: [{ frame: 2, x: 104, y: 120 }] })
  assert.deepEqual(hits, ['pocket'])
  frames.forEach((pixels, i) => {
    const { dx, bob } = moves[i]
    assert.equal(alphaAt(pixels, 60 + dx, 120 + bob), 0, `第 ${i} 幀的空隙`)
    assert.equal(alphaAt(pixels, 140 + dx, 130), 255, `第 ${i} 幀的肚子`)
  })
})

test('去背：角色從畫面下面跳出來時，額頭的花紋留著；點一幀的空隙，另一幀也找得到', () => {
  // 露出來的部分越來越多，重心移動的距離和角色真正移動的不一樣
  const jump = (y, marks) => draw(WHITE, [
    [70, y - 42, 16, BROWN], [70, y - 42, 8, WHITE], [120, y, 60, BROWN], [120, y, 54, ORANGE], ...marks.map(([dx, dy, radius]) => [120 + dx, y + dy, radius, WHITE])
  ])
  for (const [low, dy] of [[250, -30], [256, -28], [256, -26], [262, -24]]) {
    const oneMark = [[0, dy, 5]]
    const kept = cutAll([jump(low, oneMark), jump(140, oneMark)], WHITE).frames
    assert.deepEqual([alphaAt(kept[0], 120, low + dy), alphaAt(kept[1], 120, 140 + dy)], [255, 255], `${low} ${dy}`)
  }

  const stripes = [[-18, -40, 5], [0, -42, 5], [18, -40, 5]]
  const { frames, hits } = cutAll([jump(262, stripes), jump(140, stripes)], WHITE, { spots: [{ frame: 1, x: 70, y: 98 }] })
  assert.deepEqual(hits, ['pocket'])
  assert.deepEqual([alphaAt(frames[0], 70, 220), alphaAt(frames[1], 70, 98)], [0, 0])
  assert.deepEqual([alphaAt(frames[0], 120, 220), alphaAt(frames[1], 120, 98)], [255, 255])
})

test('去背：框一次可以去掉好幾個空隙，只掃到一角的不算', () => {
  const holes = [60, 110, 160].flatMap((x) => [[x, 180, 20, BROWN], [x, 180, 8, WHITE]])
  const canvas = draw(WHITE, [[120, 90, 60, BROWN], [120, 90, 50, WHITE], ...holes])
  const { frames: [pixels], hits } = cutAll([canvas], WHITE, { spots: [{ x: 30, y: 120, width: 160, height: 90 }] })
  assert.deepEqual(hits, ['pocket'])
  assert.deepEqual([60, 110, 160].map((x) => alphaAt(pixels, x, 180)), [0, 0, 0])
  assert.equal(alphaAt(pixels, 120, 90), 255)
})

test('去背：跳出來的對話框不是空隙，裡面的白色要留著', () => {
  const bubble = [[60, 60, 40, BROWN], [60, 60, 36, WHITE]]
  const body = [[160, 160, 50, BROWN], [160, 160, 45, ORANGE]]
  const { frames } = cutAll([draw(WHITE, [...body, ...bubble]), draw(WHITE, body)], WHITE)
  assert.equal(alphaAt(frames[0], 60, 60), 255)
})

test('去背：邊緣很清楚的影子先留著，點一下整片去掉，外框和角色不受影響', () => {
  const shadow = [120, 190, 40, [200, 200, 200]]
  const canvas = draw(WHITE, [shadow, ...outlined])
  assert.equal(alphaAt(cut(canvas, WHITE), 120, 215), 255)

  const { cut: cutFrame } = createCutter(SIZE, SIZE, WHITE)
  const clicked = cutFrame(canvas, new Set(), [{ x: 120, y: 215 }])
  assert.ok(clicked.shadeAreas[0] > 0)
  assert.ok(countVisible(clicked.pixels) < countVisible(cut(draw(WHITE, outlined), WHITE)) * 1.02)
  assert.equal(alphaAt(clicked.pixels, 120, 140), 255, '白肚子要留著')

  const onBody = cutFrame(canvas, new Set(), [{ x: 120, y: 80 }])
  assert.deepEqual(onBody.shadeAreas, [0], '點在角色的顏色上，不會去掉角色')
  assert.equal(alphaAt(onBody.pixels, 120, 80), 255)
})

test('去背：綠幕中間的空隙直接去掉，邊緣不留綠色', () => {
  const canvas = draw(GREEN, [[120, 120, 70, ORANGE], [120, 120, 40, GREEN]])
  const { color, isSolid } = findBackground(canvas)
  assert.ok(isSolid)
  const pixels = cut(canvas, color)
  assert.equal(alphaAt(pixels, 120, 120), 0)
  for (let i = 0; i < pixels.length; i++) {
    if (pixels[i] >>> 24 === 0) continue
    const [red, green] = colorAt(pixels, i % SIZE, Math.floor(i / SIZE))
    assert.ok(green <= red, '邊緣還有綠色')
  }
})

test('去背：外框有小缺口時，背景不會漏進白色的角色裡', () => {
  const canvas = draw(WHITE, [[120, 120, 70, BROWN], [120, 120, 66, WHITE]])
  for (let y = 45; y < 60; y++) for (let x = 119; x <= 120; x++) canvas[y * SIZE + x] = 0xffffffff
  assert.equal(alphaAt(cut(canvas, WHITE), 120, 120), 255)
})

test('去背：半身的角色，被畫面下緣切到的白衣服要留著', () => {
  const canvas = draw(WHITE, [[120, 240, 90, BROWN], [120, 240, 84, WHITE], [120, 100, 60, BROWN], [120, 100, 54, ORANGE]])
  const { color, isSolid } = findBackground(canvas)
  assert.ok(isSolid)
  const pixels = cut(canvas, color)
  assert.equal(alphaAt(pixels, 120, 230), 255)
  assert.equal(alphaAt(pixels, 10, 230), 0)
})

test('去背：角色超出畫面時，被上面和左右切到的白色花紋要留著；手臂在角落圍出來的背景還是去掉', () => {
  const stripeOnTop = draw(WHITE, [[120, 10, 90, BROWN], [120, 10, 84, ORANGE], [120, 0, 16, WHITE]])
  assert.equal(alphaAt(cut(stripeOnTop, WHITE), 120, 3), 255)
  const stripeOnLeft = draw(WHITE, [[10, 120, 90, BROWN], [10, 120, 84, ORANGE], [0, 120, 16, WHITE]])
  assert.equal(alphaAt(cut(stripeOnLeft, WHITE), 3, 120), 255)

  for (const y of [150, 195]) { // 圍出來的角落一大一小
    const arm = Array.from({ length: 12 }, (_, i) => [i * 8, y, 12, BROWN])
    const pixels = cut(draw(WHITE, [...arm, [150, 180, 110, BROWN], [150, 180, 102, ORANGE], [150, 190, 20, WHITE]]), WHITE)
    assert.equal(alphaAt(pixels, 10, 228), 0, `手臂在 ${y}，左下角`)
    assert.equal(alphaAt(pixels, 150, 190), 255, '肚子')
  }
})

test('去背：土黃、膚色這種和角色很像的背景，身上的線條旁邊不會破洞', () => {
  for (const background of [[229, 187, 127], [250, 200, 140]]) {
    const canvas = draw(background, outlined)
    const { color, isSolid } = findBackground(canvas)
    assert.ok(isSolid)
    const pixels = cut(canvas, color)
    assert.equal(alphaAt(pixels, 5, 5), 0)
    let holes = 0
    for (let i = 0; i < pixels.length; i++) if (Math.hypot(i % SIZE - 120, Math.floor(i / SIZE) - 120) < 66 && pixels[i] >>> 24 < 255) holes++
    assert.equal(holes, 0, `背景 ${background}`)
  }
})

test('找背景：複雜的背景要說不是純色，整張透明就沒有背景', () => {
  const patches = (x, y) => [0, 1, 2].map((c) => ((Math.floor(x / 12) * 73 + Math.floor(y / 12) * 151 + c * 59) * 37) % 256)
  assert.equal(findBackground(draw(patches, outlined)).isSolid, false)
  assert.equal(findBackground(new Uint32Array(SIZE * SIZE)), null)
})

test('找背景：大頭特寫擋住大半的邊緣，背景還是純色', () => {
  const closeUp = draw(WHITE, [[120, 170, 150, BROWN], [120, 170, 144, ORANGE]])
  const { color, isSolid } = findBackground(closeUp)
  assert.ok(isSolid)
  assert.deepEqual(color.map(Math.round), WHITE, '角色占的邊緣比背景多，也不能把角色當成背景')
})
