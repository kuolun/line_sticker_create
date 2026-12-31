import test from 'node:test'
import assert from 'node:assert/strict'
import { parseGif, forEachFrame } from '../src/animated/gifDecoder.js'
import { planTimeline } from '../src/animated/timeline.js'
import { fitSize, smallestSize } from '../src/animated/resize.js'
import { reduceColors } from '../src/animated/palette.js'
import { encodeApng } from '../src/animated/apng.js'
import { convert } from '../src/animated/convert.js'
import { ConvertError } from '../src/animated/convertError.js'
import { describeChanges } from '../src/animated/describeChanges.js'
import { recognize } from '../src/animated/openFile.js'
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

/** 轉檔但不去背。去背另外測 */
const convertGif = (bytes, options = { cutout: 'off' }) => convert({ kind: 'gif', bytes }, options)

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
    assert.equal(slots.at(-1).frame, count - 1, '最後一幀要保留，常常是動作的定格')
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

test('時間安排：畫面太少時多重複幾次，不夠時間重複才補一樣的畫面', () => {
  const four = planTimeline(Array(4).fill(250)) // 1 秒播 4 次，改成 2 秒播 2 次，看起來一樣
  assert.deepEqual([four.repeats, four.seconds, four.loops, four.slots.length], [2, 2, 2, 8])
  const slow = planTimeline(Array(4).fill(1000)) // 已經 4 秒，不能再重複
  assert.deepEqual([slow.repeats, slow.seconds, slow.loops, slow.slots.length], [1, 4, 1, 5])
})

test('時間安排：幀數太多時平均抽掉，停很久的畫面一定留著', () => {
  const durations = Array(40).fill(50)
  durations[25] = 1000
  const { slots, speed } = planTimeline(durations)
  assert.equal(slots.length, 20)
  const held = slots.find((slot) => slot.frame === 25)
  assert.ok(Math.abs(held.delayMs * speed - 1000) < 60, `停留 ${held.delayMs} 毫秒`)
})

test('時間安排：來回抖動的動作，抽掉畫面以後還是會抖；一般的動作照樣平均抽', () => {
  const durations = Array(40).fill(50)
  const place = (i) => i + (i % 2) * 12 // 一邊左右抖，一邊慢慢往右
  const shaking = planTimeline(durations, (a, b) => Math.abs(place(a) - place(b))).slots.map((slot) => slot.frame % 2)
  assert.ok(shaking.filter((side, i) => side !== shaking[i + 1]).length >= 18, shaking.join(' '))

  const moving = planTimeline(durations, (a, b) => Math.abs(a - b))
  assert.deepEqual(moving, planTimeline(durations))
})

test('時間安排：同一段動作一直重複的 GIF，只拿一段來轉，速度和原本一樣', () => {
  const shake = (delays) => convertGif(makeGif(120, 120, COLORS, delays.map((delay, i) => ({
    pixels: square(120, 120, 40 + (i % 2) * 10, 40, 40), delay
  }))))
  const result = shake(Array.from({ length: 40 }, (_, i) => (i % 4 === 3 ? 6 : 5))) // 每格的時間差一點點也算
  assert.deepEqual([result.apng.loopMs, result.apng.frameCount, result.changes.repeats], [1000, 18, 9])
  assert.ok(Math.abs(result.changes.speed - 1) < 0.06)
  assert.match(describeChanges(result).join(''), /同一段 0.1.*重複 9 次/)

  const held = shake([...Array(39).fill(5), 60]) // 最後停一下，就不是整段重複，但還是要抖
  assert.equal(held.changes.isCycle, false)
  const still = held.frames.filter(({ pixels }, i) => i > 0 && Buffer.compare(Buffer.from(pixels.buffer), Buffer.from(held.frames[i - 1].pixels.buffer)) === 0)
  assert.ok(still.length <= 1, `有 ${still.length} 幀沒動`)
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

test('轉檔：被抽掉的畫面不影響裁切範圍，成品四周不會留白', () => {
  const durations = Array(24).fill(100)
  const used = new Set(planTimeline(durations).slots.map((slot) => slot.frame))
  const dropped = durations.findIndex((_, i) => !used.has(i))
  const frames = durations.map((_, i) => ({
    // 只有被抽掉的那個畫面，圖案會碰到最上面一列
    pixels: square(120, 120, 40 + i, 60, 20).map((color, at) => (i === dropped && at === 60 ? 2 : color)),
    transparent: 0,
    disposal: 2
  }))
  assert.deepEqual(convertGif(makeGif(120, 120, COLORS, frames)).changes.area, { width: 43, height: 20 })
})

test('轉檔：背景還在就要提醒，就算透明邊框或圓角讓它不是百分之百不透明', () => {
  const opaqueOf = (isClear) => convertGif(makeGif(200, 200, COLORS, Array.from({ length: 6 }, (_, i) => ({
    pixels: square(200, 200, 60 + i * 5, 80, 40).map((color, at) => (isClear(at % 200, Math.floor(at / 200)) ? 3 : color)),
    transparent: 3,
    disposal: 2
  })))).changes.opaque
  assert.equal(opaqueOf(() => false), true)
  assert.equal(opaqueOf((x, y) => y < 30 || y >= 170), true) // 上下有透明邊，裁掉後就是整片白底
  assert.equal(opaqueOf((x, y) => Math.min(x, 199 - x) + Math.min(y, 199 - y) < 10), true) // 切掉四個角
  assert.equal(opaqueOf((x, y) => Math.hypot(x - 100, y - 100) > 100), false) // 圓形圖案，四個角本來就該透明
})

test('調整說明：講的內容要和實際做的一致', () => {
  const notesOf = (count, ms) => describeChanges(convertGif(movingSquare(count, { delay: ms / 10 })))
  assert.deepEqual(notesOf(10, 100), [])
  assert.deepEqual(notesOf(12, 40), [
    '動作在一圈裡重複 2 次：原本一圈 0.48 秒，LINE 只收整數秒。',
    '重複後共 24 幀，平均抽掉 4 幀：LINE 最多收 20 幀。'
  ])
  assert.deepEqual(notesOf(14, 40), [
    '動作在一圈裡重複 2 次：原本一圈 0.56 秒，LINE 只收整數秒。',
    '播放變快，是原本的 1.1 倍：重複後一圈 1.12 秒，LINE 只收整數秒，所以調成 1 秒。',
    '重複後共 28 幀，平均抽掉 8 幀：LINE 最多收 20 幀。'
  ])
  assert.deepEqual(notesOf(24, 100), [
    '播放變快，是原本的 1.2 倍：原本一圈 2.4 秒，LINE 只收整數秒，所以調成 2 秒。',
    '24 個畫面平均抽成 20 個：LINE 最多收 20 幀。'
  ])
  assert.deepEqual(notesOf(2, 1000), [
    '動作在一圈裡重複 2 次：原本只有 2 個畫面，LINE 至少要 5 幀。',
    '補了 1 幀，畫面和節奏不變：LINE 至少要 5 幀，所以把停留較久的畫面拆開來算。'
  ])
})

test('轉檔：幀數不夠會補，而且補的幀在檔案裡真的算一幀', () => {
  const gif = makeGif(300, 200, COLORS, [
    { pixels: square(300, 200, 10, 10, 50), delay: 100 },
    { pixels: square(300, 200, 90, 10, 50), delay: 100 }
  ])
  const { file, apng } = convertGif(gif)
  assert.equal(apng.frameCount, 5)
  assert.equal(apng.loopMs, 4000)
  assert.equal(decodeApng(file).frames.length, 5)
})

test('轉檔：給預覽用的畫面，和檔案裡的一模一樣；減色過的也是', () => {
  const random = makeRandom(6)
  const colors = Array.from({ length: 256 }, (_, i) => [i, 255 - i, Math.floor(random() * 256)])
  const noise = Array.from({ length: 8 }, () => ({ pixels: Array.from({ length: 320 * 270 }, () => Math.floor(random() * 256)) }))
  for (const [gif, isReduced] of [[movingSquare(3), false], [makeGif(320, 270, colors, noise), true]]) {
    const { file, frames, changes } = convertGif(gif)
    assert.equal(changes.colors !== null, isReduced)
    const saved = decodeApng(file).frames
    assert.equal(frames.length, saved.length)
    frames.forEach(({ pixels, delayMs }, i) => {
      assert.deepEqual(new Uint8Array(pixels.buffer), saved[i].rgba, `第 ${i} 幀`)
      assert.equal(delayMs, saved[i].delayMs)
    })
  }
  assert.deepEqual(convertGif(movingSquare(3)).frames.map((frame) => frame.picture), [0, 1, 2, 0, 1, 2, 0, 1, 2], '重複播的幀要指向同一個畫面')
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

  // 檔案沒下載完的，不能說成「只有一個畫面」
  const whole = movingSquare(3)
  assert.throws(() => convertGif(whole.subarray(0, Math.floor(whole.length * 0.5))), /檔不完整/)
  const cutShort = { pixels: still.pixels.slice(0, 300 * 20) }
  assert.throws(() => convertGif(makeGif(300, 200, COLORS, [still, cutShort])), /檔不完整/)
})

test('轉檔：不是 GIF 或壞掉的檔案要有看得懂的說明', () => {
  const cases = [new Uint8Array(0), new Uint8Array(500), Uint8Array.from(Buffer.from('RIFF....WEBP')), movingSquare(3).subarray(0, 30)]
  for (const bytes of cases) assert.throws(() => convertGif(bytes), ConvertError)
})

test('轉檔：某一幀的畫面資料不完整，要提醒檔案有損壞', () => {
  const frames = Array.from({ length: 6 }, (_, i) => ({ pixels: square(300, 200, 10 + i * 5, 50, 60) }))
  assert.equal(convertGif(makeGif(300, 200, COLORS, frames)).source.damaged, false)
  frames[3].pixels = frames[3].pixels.slice(0, 300 * 90)
  assert.equal(convertGif(makeGif(300, 200, COLORS, frames)).source.damaged, true)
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

/** 白底上一個會移動的深色空心圓環，中間也是白的 */
const movingRing = (count = 8) => makeGif(300, 200, COLORS, Array.from({ length: count }, (_, i) => ({
  pixels: Array.from({ length: 300 * 200 }, (_, at) => {
    const away = Math.hypot((at % 300) - 120 - i * 2, Math.floor(at / 300) - 100)
    return away < 60 && away > 25 ? 3 : 0
  })
})))

test('去背：純色背景自動去掉，再裁掉四周的空白', () => {
  const { file, cutout: { left, ...cutout }, checks, changes, view } = convert({ kind: 'gif', bytes: movingRing() })
  assert.deepEqual(cutout, { state: 'removed', color: [255, 255, 255], isSolid: true, hits: [] })
  assert.ok(Math.abs(left - (Math.PI * 60 * 60) / (300 * 200)) < 0.005)
  assert.ok(checks.every((check) => check.ok))
  assert.equal(changes.opaque, false)
  assert.ok(changes.trimmed)

  // 圓環從 x=60 移動到 x=194，y 從 40 到 160
  assert.ok(Math.abs(view.x * 300 - 61) <= 1 && Math.abs(view.width * 300 - 133) <= 2, JSON.stringify(view))
  assert.ok(Math.abs(view.y * 200 - 41) <= 1 && Math.abs(view.height * 200 - 119) <= 2, JSON.stringify(view))

  const { width, frames } = decodeApng(file)
  const alphaAt = (x, y) => frames[0].rgba[(y * width + x) * 4 + 3]
  assert.equal(alphaAt(2, 2), 0)
  assert.equal(alphaAt(Math.round(((120 / 300 - view.x) / view.width) * width), 135), 255, '圓環中間是白的，但沒有連到外面，先留著')
})

test('去背：點過的地方，每個畫面都一起去掉', () => {
  const spots = [{ frame: 0, x: 125 / 300, y: 0.5 }, { frame: 3, x: 0.01, y: 0.01 }]
  const { file, cutout, view } = convert({ kind: 'gif', bytes: movingRing() }, { spots })
  assert.deepEqual(cutout.hits, ['pocket', 'gone'])
  const { width, frames } = decodeApng(file)
  frames.forEach(({ rgba }, i) => {
    const x = Math.round((((120 + i * 2) / 300 - view.x) / view.width) * width)
    assert.equal(rgba[(135 * width + x) * 4 + 3], 0, `第 ${i + 1} 幀`)
  })
})

test('去背：點一下影子，影子跟著角色移動，每一幀也都去掉', () => {
  const colors = [[255, 255, 255], [196, 196, 196], [222, 170, 95], [60, 35, 20]]
  const bytes = makeGif(300, 200, colors, Array.from({ length: 8 }, (_, i) => ({
    pixels: Array.from({ length: 300 * 200 }, (_, at) => {
      const x = (at % 300) - 80 - i * 15
      const y = Math.floor(at / 300)
      const away = Math.hypot(x, y - 90)
      if (away < 60) return away > 55 ? 3 : 2
      return Math.hypot(x / 50, (y - 155) / 20) < 1 ? 1 : 0
    })
  })))
  const greyIn = (result) => result.frames.map(({ pixels }) => pixels.filter((color) => color === 0xffc4c4c4).length)
  const before = convert({ kind: 'gif', bytes })
  assert.ok(greyIn(before).every((count) => count > 500), '邊緣清楚的影子先留著')

  const after = convert({ kind: 'gif', bytes }, { spots: [{ frame: 2, x: (80 + 30 + 20) / 300, y: 163 / 200 }] })
  assert.deepEqual(after.cutout.hits, ['shade'])
  assert.deepEqual(greyIn(after), Array(8).fill(0))
  const onBody = convert({ kind: 'gif', bytes }, { spots: [{ frame: 0, x: 80 / 300, y: 0.45 }] })
  assert.deepEqual(onBody.cutout.hits, ['nothing'])
})

test('去背：角色太白，去背後只剩眼睛，要提醒使用者，不要叫人換大一點的檔案', () => {
  const colors = [[255, 255, 255], [251, 251, 251], [222, 170, 95], [20, 20, 20]]
  const frames = Array.from({ length: 6 }, (_, i) => ({
    pixels: square(300, 200, 50 + i * 9, 50, 100).map((color, at) => {
      const isEye = [80, 110].some((left) => Math.abs((at % 300) - left - i * 9) < 6) && Math.abs(Math.floor(at / 300) - 90) < 6
      return isEye ? 3 : color
    })
  }))
  const result = convert({ kind: 'gif', bytes: makeGif(300, 200, colors, frames) })
  assert.equal(result.cutout.state, 'removed')
  assert.equal(result.changes.almostGone, true)
  assert.doesNotMatch(describeChanges(result).join(''), /放大/)
  assert.equal(convert({ kind: 'gif', bytes: movingRing() }).changes.almostGone, false)
})

test('去背：本來就透明、背景複雜、關掉去背，都維持原樣並說明原因', () => {
  const stateOf = (bytes, options) => convert({ kind: 'gif', bytes }, options).cutout.state
  assert.equal(stateOf(movingRing(), { cutout: 'off' }), 'off')

  const clear = Array.from({ length: 6 }, (_, i) => ({ pixels: square(300, 200, 40 + i * 9, 50, 60), transparent: 0, disposal: 2 }))
  assert.equal(stateOf(makeGif(300, 200, COLORS, clear)), 'transparent')

  const tiles = (_, at) => (Math.floor((at % 300) / 20) * 7 + Math.floor(at / 6000) * 5) % 4
  const complex = Array.from({ length: 6 }, (_, i) => ({
    pixels: square(300, 200, 40 + i * 9, 50, 60, 1, CLEAR).map((color, at) => (color === CLEAR ? tiles(color, at) : color))
  }))
  assert.equal(stateOf(makeGif(300, 200, COLORS, complex)), 'complex')
  assert.equal(stateOf(makeGif(300, 200, COLORS, complex), { cutout: 'on' }), 'removed', '使用者堅持要去就照做')
})

test('去背：整個角色都會被去掉時就不去，也不會當掉', () => {
  const nearlyWhite = [[255, 255, 255], [250, 250, 250]]
  const frames = Array.from({ length: 6 }, (_, i) => ({ pixels: square(300, 200, 40 + i * 9, 50, 60) }))
  const { cutout, checks } = convert({ kind: 'gif', bytes: makeGif(300, 200, nearlyWhite, frames) })
  assert.equal(cutout.state, 'erased')
  assert.ok(checks.every((check) => check.ok))
})

test('影片：畫面轉成合規的貼圖，說明文字講的是影片', () => {
  const frames = Array.from({ length: 20 }, (_, i) => ({
    delayMs: 400,
    pixels: Uint32Array.from(square(640, 360, 100 + i * 5, 100, 150), (color) => (color ? 0xff2828dc : 0xffffffff))
  }))
  const original = { width: 1920, height: 1080, ms: 8000, bytes: 5000000 }
  const result = convert({ kind: 'video', width: 640, height: 360, frames, original })
  assert.ok(result.checks.every((check) => check.ok))
  assert.equal(result.cutout.state, 'removed')
  assert.deepEqual(result.source, { kind: 'video', ...original, frameCount: 20 })
  assert.deepEqual([result.apng.frameCount, result.apng.loopMs, result.changes.speed], [20, 4000, 2])
  const notes = describeChanges(result).join('')
  assert.match(notes, /請先把影片剪短/)
  assert.match(notes, /從影片裡平均取 20 個畫面/)
  assert.doesNotMatch(notes, /GIF/)

  frames.forEach((frame) => { frame.pixels = frames[0].pixels })
  assert.throws(() => convert({ kind: 'video', width: 640, height: 360, frames, original }), /平均取了 20 個畫面，每個都一樣.*剪出有動作的那幾秒/)
})

test('影片：靜止的畫面加上壓縮雜訊，要提醒幾乎沒有在動；眨眼這種小動作不算', () => {
  const random = makeRandom(5)
  const movesLittle = (eyeSize) => convert({
    kind: 'video',
    width: 640,
    height: 360,
    original: { width: 640, height: 360, ms: 2000, bytes: 1000 },
    frames: Array.from({ length: 10 }, (_, i) => ({
      delayMs: 200,
      pixels: Uint32Array.from({ length: 640 * 360 }, (_, at) => {
        const isEye = Math.abs((at % 640) - 320) < eyeSize && Math.abs(Math.floor(at / 640) - 180) < eyeSize
        const grey = (isEye && i % 2 ? 60 : 180) + Math.floor(random() * 10)
        return (0xff000000 | (grey << 16) | (grey << 8) | grey) >>> 0
      })
    }))
  }, { cutout: 'off' }).changes.barelyMoves
  assert.equal(movesLittle(0), true)
  assert.equal(movesLittle(8), false)
})

test('認檔案：看內容，不看副檔名', () => {
  const kindOf = (start, type = '') => recognize(Uint8Array.from(Buffer.from(start.padEnd(16, '\0'), 'latin1')), type)
  assert.equal(kindOf('GIF89a'), 'gif')
  assert.equal(kindOf('GIF87a'), 'gif')
  assert.equal(kindOf('\0\0\0\x20ftypisom'), 'video')
  assert.equal(kindOf('\0\0\0\x14ftypqt  '), 'video')
  assert.equal(kindOf('\0\0\0\x08wide\0\0\0\0mdat'), 'video') // 舊的 MOV
  assert.equal(kindOf('\x1a\x45\xdf\xa3'), 'video')
  assert.equal(kindOf('\0\0\0\x18ftypheic', 'image/heic'), null) // iPhone 照片
  assert.equal(kindOf('\x89PNG\r\n', 'image/png'), null)
  assert.equal(kindOf('RIFF\0\0\0\0WEBP', 'image/webp'), null)
  assert.equal(kindOf('G@\0', 'video/mp2t'), 'video') // 不認得但瀏覽器說是影片，就讓播放器試試看
  assert.equal(kindOf(''), null)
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
})
