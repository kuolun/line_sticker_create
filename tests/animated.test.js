import test from 'node:test'
import assert from 'node:assert/strict'
import { parseGif, forEachFrame } from '../src/animated/gifDecoder.js'
import { planTimeline } from '../src/animated/timeline.js'
import { fitSize, smallestSize } from '../src/animated/resize.js'
import { reduceColors } from '../src/animated/palette.js'
import { encodeApng, inspectApng, makeEndlessCopy } from '../src/animated/apng.js'
import { convertGif } from '../src/animated/convertGif.js'
import { ConvertError } from '../src/animated/convertError.js'
import { makeGif, decodeApng, makeRandom } from './helpers.js'

const COLORS = [[255, 255, 255], [220, 40, 40], [40, 90, 220], [20, 20, 20]]
const CLEAR = 9 // 測試圖裡代表「透明」

/** 把 GIF 每一幀疊出來，換回色盤編號方便比對 */
function framesOf(gifBytes) {
  const lookup = new Map(COLORS.map(([r, g, b], i) => [((255 << 24) | (b << 16) | (g << 8) | r) >>> 0, i]))
  const result = []
  forEachFrame(parseGif(gifBytes), (canvas) => {
    result.push(Array.from(canvas, (color) => (color === 0 ? CLEAR : lookup.get(color))))
  })
  return result
}

/** 在 w×h 的底色上畫一個方塊 */
function square(w, h, left, top, size, color = 1, background = 0) {
  return Array.from({ length: w * h }, (_, i) => {
    const x = i % w
    const y = Math.floor(i / w)
    return x >= left && x < left + size && y >= top && y < top + size ? color : background
  })
}

const movingSquare = (count, options = {}) => makeGif(300, 200, COLORS,
  Array.from({ length: count }, (_, i) => ({ pixels: square(300, 200, 10 + i * 5, 50, 60), ...options })))

test('GIF 解碼：局部更新、還原背景、還原前一幀', () => {
  const base = { pixels: [1, 1, 1, 1, 1, 1, 1, 1, 1] }
  const dot = (disposal) => ({ pixels: [2], rect: [1, 1, 1, 1], disposal })
  const last = { pixels: [3], rect: [0, 0, 1, 1] }
  assert.deepEqual(framesOf(makeGif(3, 3, COLORS, [base, dot(1), last]))[2], [3, 1, 1, 1, 2, 1, 1, 1, 1])
  assert.deepEqual(framesOf(makeGif(3, 3, COLORS, [base, dot(2), last]))[2], [3, 1, 1, 1, CLEAR, 1, 1, 1, 1])
  assert.deepEqual(framesOf(makeGif(3, 3, COLORS, [base, dot(3), last]))[2], [3, 1, 1, 1, 1, 1, 1, 1, 1])
})

test('GIF 解碼：透明色不覆蓋、超出畫布的部分裁掉', () => {
  const base = { pixels: [1, 1, 1, 1] }
  assert.deepEqual(framesOf(makeGif(2, 2, COLORS, [base, { pixels: [0, 2, 2, 0], transparent: 0 }]))[1], [1, 2, 2, 1])
  assert.deepEqual(framesOf(makeGif(2, 2, COLORS, [base, { pixels: [2, 3, 3, 3], rect: [1, 1, 2, 2] }]))[1], [1, 1, 1, 2])
})

test('GIF 解碼：交錯式，各種高度都要對', () => {
  for (let height = 1; height <= 20; height++) {
    const pixels = Array.from({ length: 5 * height }, (_, i) => (i * 7 + Math.floor(i / 5)) % 4)
    assert.deepEqual(framesOf(makeGif(5, height, COLORS, [{ pixels, interlaced: true }]))[0], pixels, `高度 ${height}`)
  }
})

test('GIF 解碼：檔案被截斷時，保留前面完整的幀', () => {
  const whole = movingSquare(8)
  const gif = parseGif(whole.subarray(0, Math.floor(whole.length * 0.6)))
  assert.equal(gif.damaged, true)
  assert.equal(gif.frames.length, 4)
  assert.equal(parseGif(whole.subarray(0, whole.length - 1)).damaged, false, '只少了檔尾標記不算壞')
})

test('時間安排：任何 GIF 都會排成 5–20 幀、整數秒、總長 4 秒以內', () => {
  const random = makeRandom(1)
  for (let round = 0; round < 3000; round++) {
    const count = 2 + Math.floor(random() ** 2 * 120)
    const durations = Array.from({ length: count }, () => 20 + Math.floor(random() ** 4 * 300) * 10)
    const { seconds, loops, slots } = planTimeline(durations)
    const total = slots.reduce((sum, slot) => sum + slot.delayMs, 0)
    assert.ok(slots.length >= 5 && slots.length <= 20, `${slots.length} 幀`)
    assert.ok([1, 2, 3, 4].includes(seconds))
    assert.equal(total, seconds * 1000)
    assert.ok(loops >= 1 && loops <= 4 && loops * seconds <= 4)
    assert.equal(slots[0].frame, 0, '第一幀要保留，LINE 會拿它當靜止圖')
    assert.ok(slots.every((slot) => slot.delayMs >= 20))
  }
})

test('時間安排：速度盡量接近原本', () => {
  const repeat = (count, ms) => Array(count).fill(ms)
  assert.equal(planTimeline(repeat(10, 100)).speed, 1)
  assert.equal(planTimeline(repeat(2, 100)).speed, 1) // 0.2 秒的抖動：重複 5 次，不會變慢動作
  assert.equal(planTimeline(repeat(2, 100)).repeats, 5)
  assert.equal(planTimeline(repeat(4, 375)).speed, 1) // 1.5 秒：重複 2 次湊成 3 秒
  assert.equal(planTimeline(repeat(100, 100)).speed, 2.5) // 10 秒：LINE 最多 4 秒，只能加速
})

test('時間安排：幀數太多時平均抽掉，停很久的畫面一定留著', () => {
  const durations = Array(40).fill(50)
  durations[25] = 1000
  const { slots, speed } = planTimeline(durations)
  assert.equal(slots.length, 20)
  const held = slots.find((slot) => slot.frame === 25)
  assert.ok(Math.abs(held.delayMs * speed - 1000) < 60, `停留 ${held.delayMs} 毫秒`)
})

test('尺寸：永遠在 320×270 以內、至少一邊 270、寬高是偶數；本來就合規的不動', () => {
  for (let width = 1; width <= 1200; width += 7) {
    for (let height = 1; height <= 1200; height += 11) {
      const size = fitSize(width, height)
      assert.ok(size.width <= 320 && size.height <= 270 && (size.width >= 270 || size.height >= 270), `${width}×${height}`)
      assert.ok(size.width % 2 === 0 && size.height % 2 === 0)

      const small = smallestSize(size)
      assert.equal(Math.max(small.width, small.height), 270)
      assert.ok(small.width <= size.width && small.height <= size.height, `${width}×${height}`)
      assert.ok(small.width % 2 === 0 && small.height % 2 === 0)
    }
  }
  assert.deepEqual(fitSize(300, 200), { width: 300, height: 200 })
})

test('轉檔：不用縮放的 GIF，成品每個像素都和原圖一樣', () => {
  const gif = movingSquare(8, { delay: 12 })
  const { file, checks, changes } = convertGif(gif)
  assert.ok(checks.every((check) => check.ok))
  assert.equal(changes.colors, null)

  const apng = decodeApng(file)
  assert.equal(apng.frames.length, 8)
  let i = 0
  forEachFrame(parseGif(gif), (canvas) => {
    assert.deepEqual(apng.frames[i++].rgba, new Uint8Array(canvas.slice().buffer))
  })
})

test('轉檔：四周的透明空白會裁掉，圖案不會晃動', () => {
  const frames = Array.from({ length: 6 }, (_, i) => ({
    pixels: square(120, 120, 40 + i * 2, 50, 20), transparent: 0, disposal: 2
  }))
  const { apng, changes } = convertGif(makeGif(120, 120, COLORS, frames))
  assert.equal(changes.opaque, false)
  assert.deepEqual([apng.width, apng.height], [320, 214]) // 圖案移動範圍是 30×20
})

test('轉檔：幀數不夠會補，而且補的幀在檔案裡真的算一幀', () => {
  const gif = makeGif(300, 200, COLORS, [
    { pixels: square(300, 200, 10, 10, 50), delay: 100 },
    { pixels: square(300, 200, 90, 10, 50), delay: 100 }
  ])
  const { file, apng } = convertGif(gif)
  assert.equal(apng.frameCount, 5)
  assert.equal(apng.loopMs, 2000)
  assert.equal(decodeApng(file).frames.length, 5)
})

test('轉檔：減色還是超過 1MB，就再縮小尺寸', () => {
  const random = makeRandom(3)
  const byte = () => Math.floor(random() * 256)
  const colors = Array.from({ length: 256 }, () => [byte(), byte(), byte()])
  const noise = Array.from({ length: 20 }, () => ({ pixels: Array.from({ length: 320 * 270 }, byte) }))
  const { file, apng, checks, changes } = convertGif(makeGif(320, 270, colors, noise))
  assert.ok(file.length <= 1000000 && checks.every((check) => check.ok))
  assert.ok(changes.colors && changes.shrunk)
  assert.deepEqual([apng.width, apng.height], [270, 228])
})

test('轉檔：不會動的 GIF 要擋下來並說明原因', () => {
  const still = { pixels: square(300, 200, 10, 10, 50) }
  assert.throws(() => convertGif(makeGif(300, 200, COLORS, [still])), /只有一個畫面/)
  assert.throws(() => convertGif(makeGif(300, 200, COLORS, Array(10).fill(still))), /每一幀都一樣/)
})

test('轉檔：不是 GIF 或壞掉的檔案要有看得懂的說明', () => {
  const cases = [new Uint8Array(0), new Uint8Array(500), Uint8Array.from(Buffer.from('RIFF....WEBP')), movingSquare(3).subarray(0, 30)]
  for (const bytes of cases) assert.throws(() => convertGif(bytes), ConvertError)
})

test('轉檔：檔案內容被改壞時，只會成功或給出說明，不會當掉', () => {
  const random = makeRandom(2)
  const original = movingSquare(5)
  for (let round = 0; round < 60; round++) {
    const broken = original.slice()
    for (let i = 0; i < 20; i++) broken[13 + Math.floor(random() * (broken.length - 13))] = Math.floor(random() * 256)
    try {
      assert.ok(convertGif(broken).checks.every((check) => check.ok))
    } catch (error) {
      assert.ok(error instanceof ConvertError, error.stack)
    }
  }
})

test('降色：顏色數不超過上限，透明和不透明的地方不變', () => {
  const random = makeRandom(3)
  const frame = Uint32Array.from({ length: 40000 }, (_, i) => {
    if (i % 5 === 0) return 0
    const alpha = i % 5 === 1 ? 100 : 255
    return ((alpha << 24) | (Math.floor(random() * 0x1000000))) >>> 0
  })
  for (const limit of [256, 64, 8]) {
    const { palette, frames } = reduceColors([frame], limit)
    assert.ok(palette.length / 4 <= limit)
    frame.forEach((color, i) => {
      const alpha = palette[frames[0][i] * 4 + 3]
      if (color === 0) assert.equal(alpha, 0)
      else assert.equal(alpha === 255, color >>> 24 === 255)
    })
  }
})

test('APNG 編碼：半透明、變透明、重複的幀，讀回來都要一模一樣', () => {
  const random = makeRandom(4)
  const [width, height] = [23, 17]
  const values = [0, 0xff0000ff, 0x800000ff, 0xffffffff, 0x4000ff00]
  const frames = [Uint32Array.from({ length: width * height }, () => values[Math.floor(random() * 5)])]
  for (let i = 1; i < 12; i++) {
    const next = frames[i - 1].slice()
    const changes = i % 4 === 0 ? 0 : i * 5 // 每四幀放一個和前一幀完全相同的
    for (let c = 0; c < changes; c++) next[Math.floor(random() * next.length)] = values[Math.floor(random() * 5)]
    frames.push(next)
  }
  const file = encodeApng({ width, height, frames, delays: frames.map(() => 250), loops: 1 })
  const apng = decodeApng(file)
  assert.equal(apng.frames.length, 12)
  frames.forEach((frame, i) => assert.deepEqual(apng.frames[i].rgba, new Uint8Array(frame.buffer), `第 ${i} 幀`))

  const preview = makeEndlessCopy(file)
  assert.equal(inspectApng(preview).loops, 0)
  assert.equal(inspectApng(file).loops, 1, '預覽用的版本不能動到要下載的檔案')
})
