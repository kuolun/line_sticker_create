import test from 'node:test'
import assert from 'node:assert/strict'
import { BackgroundFinder } from '../src/animated/background.js'
import { createCutter } from '../src/animated/cutout.js'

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

const cut = (canvas, color, options) => createCutter(SIZE, SIZE, color, options)(canvas)
const alphaAt = (pixels, x, y) => pixels[y * SIZE + x] >>> 24
const colorAt = (pixels, x, y) => [0, 8, 16].map((shift) => (pixels[y * SIZE + x] >>> shift) & 255)
const countVisible = (pixels) => pixels.reduce((sum, pixel) => sum + (pixel >>> 24 > 0 ? 1 : 0), 0)

// 有深色外框的角色，肚子是白的
const outlined = [[120, 120, 70, BROWN], [120, 120, 64, ORANGE], [120, 140, 30, WHITE]]

test('去背：白背景去掉，角色身上的白色留著，邊緣不留白邊', () => {
  const canvas = draw(WHITE, outlined)
  const background = findBackground(canvas)
  assert.deepEqual(background, { color: WHITE, isSolid: true })

  const before = canvas.slice()
  const { pixels } = cut(canvas, background.color)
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
  assert.equal(alphaAt(cut(canvas, color).pixels, 60, 200), 0)
  assert.equal(alphaAt(cut(canvas, color, { strength: 'weak' }).pixels, 60, 200), 255)
})

test('去背：背景有漸層也走得到底', () => {
  const canvas = draw((x, y) => [235, 230, 220].map((value) => value - x * 0.12 - y * 0.06), outlined)
  const { color, isSolid } = findBackground(canvas)
  assert.ok(isSolid)
  const { pixels } = cut(canvas, color)
  for (const [x, y] of [[3, 3], [236, 3], [3, 236], [236, 236]]) assert.equal(alphaAt(pixels, x, y), 0)
  assert.equal(alphaAt(pixels, 120, 140), 255)
})

test('去背：沒有描邊的灰色角色，不會被當成影子去掉', () => {
  const canvas = draw(softShadow, [[120, 130, 70, GREY], [100, 110, 8, BROWN], [140, 110, 8, BROWN]])
  const { pixels } = cut(canvas, findBackground(canvas).color)
  assert.ok(countVisible(pixels) > Math.PI * 70 * 70 * 0.95)
  assert.equal(alphaAt(pixels, 5, 5), 0)
})

test('去背：角色中間圍起來的空隙先留著，點一下才去掉', () => {
  const canvas = draw(WHITE, [[120, 120, 70, BROWN], [120, 120, 40, WHITE]])
  const kept = cut(canvas, WHITE)
  assert.equal(alphaAt(kept.pixels, 120, 120), 255)
  assert.deepEqual(kept.hits, [])

  const clicked = cut(canvas, WHITE, { spots: [{ x: 110, y: 125 }, { x: 5, y: 5 }] })
  assert.equal(alphaAt(clicked.pixels, 120, 120), 0)
  assert.deepEqual(clicked.hits, [true, false], '點在已經透明的地方，要說沒有去掉東西')
})

test('去背：邊緣很清楚的影子先留著，點一下整片去掉，外框和角色不受影響', () => {
  const shadow = [120, 190, 40, [200, 200, 200]]
  const canvas = draw(WHITE, [shadow, ...outlined])
  assert.equal(alphaAt(cut(canvas, WHITE).pixels, 120, 215), 255)

  const clicked = cut(canvas, WHITE, { spots: [{ x: 120, y: 215 }] })
  assert.deepEqual(clicked.hits, [true])
  assert.ok(countVisible(clicked.pixels) < countVisible(cut(draw(WHITE, outlined), WHITE).pixels) * 1.02)
  assert.equal(alphaAt(clicked.pixels, 120, 140), 255, '白肚子要留著')

  const onBody = cut(canvas, WHITE, { spots: [{ x: 120, y: 80 }] })
  assert.deepEqual(onBody.hits, [false], '點在角色的顏色上，不會去掉角色')
  assert.equal(alphaAt(onBody.pixels, 120, 80), 255)
})

test('去背：綠幕中間的空隙直接去掉，邊緣不留綠色', () => {
  const canvas = draw(GREEN, [[120, 120, 70, ORANGE], [120, 120, 40, GREEN]])
  const { color, isSolid } = findBackground(canvas)
  assert.ok(isSolid)
  const { pixels } = cut(canvas, color)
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
  assert.equal(alphaAt(cut(canvas, WHITE).pixels, 120, 120), 255)
})

test('去背：半身的角色，被畫面下緣切到的白衣服要留著', () => {
  const canvas = draw(WHITE, [[120, 240, 90, BROWN], [120, 240, 84, WHITE], [120, 100, 60, BROWN], [120, 100, 54, ORANGE]])
  const { color, isSolid } = findBackground(canvas)
  assert.ok(isSolid)
  const { pixels } = cut(canvas, color)
  assert.equal(alphaAt(pixels, 120, 230), 255)
  assert.equal(alphaAt(pixels, 10, 230), 0)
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
