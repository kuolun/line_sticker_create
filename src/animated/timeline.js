/**
 * 安排時間：GIF 的節奏 → LINE 要的「整數秒、5–20 幀」
 */
import { LINE_SPEC } from './lineSpec.js'

const UNIT_MS = 10 // 每幀時間以 10 毫秒為單位，總和才會剛好是整數秒，沒有小數誤差
const MIN_UNITS = 2 // 每幀至少 20 毫秒，再短的話播放器會自己改成別的速度

/**
 * @param {number[]} durations - 每個畫面原本停留幾毫秒
 * @returns {{seconds: number, loops: number, repeats: number, speed: number, slots: Array<{frame: number, delayMs: number}>}}
 *   slots 是成品的每一幀：用原本第幾個畫面、停留多久。
 *   speed 大於 1 是變快；repeats 是一圈裡把原本的動作重複幾次
 */
export function planTimeline(durations) {
  const total = sum(durations)
  const { seconds, repeats } = chooseSeconds(total, durations.length)

  let slots = []
  for (let r = 0; r < repeats; r++) {
    durations.forEach((duration, frame) => slots.push({ frame, duration }))
  }
  if (slots.length > LINE_SPEC.maxFrames) {
    const last = slots.pop() // 最後一幀常常是動作的定格，一定要留著
    slots = [...thinOut(slots, LINE_SPEC.maxFrames - 1), last]
  }
  while (slots.length < LINE_SPEC.minFrames) splitLongest(slots)

  const delays = fitDelays(slots.map((slot) => slot.duration), seconds * 1000)
  return {
    seconds,
    loops: Math.min(LINE_SPEC.maxLoops, Math.floor(LINE_SPEC.maxSeconds / seconds)),
    repeats,
    speed: (total * repeats) / (seconds * 1000),
    slots: slots.map((slot, i) => ({ frame: slot.frame, delayMs: delays[i] }))
  }
}

/**
 * 選一圈幾秒，讓播放速度最接近原本的 GIF
 * 太短的 GIF（例如 0.3 秒的抖動）會重複幾次湊成整數秒，不會被拉成慢動作
 */
function chooseSeconds(total, frameCount) {
  let best = null
  for (let seconds = 1; seconds <= LINE_SPEC.maxSeconds; seconds++) {
    for (let repeats = 1; repeats <= LINE_SPEC.maxFrames; repeats++) {
      const speedChange = Math.abs(Math.log((total * repeats) / (seconds * 1000)))
      const droppedFrames = Math.max(0, Math.log((frameCount * repeats) / LINE_SPEC.maxFrames))
      const addedFrames = Math.max(0, LINE_SPEC.minFrames - frameCount * repeats) // 寧可多重複一次，也不要用一樣的畫面湊幀數
      const cost = speedChange + droppedFrames + addedFrames * 0.05 + repeats * 0.02 // 一樣好的時候，重複次數少的優先
      if (!best || cost < best.cost - 1e-9) best = { seconds, repeats, cost }
    }
  }
  return best
}

/**
 * 幀數太多時平均抽掉一些，被抽掉的時間算給前一幀，整體節奏不變
 * 停留很久的畫面只佔一個名額，名額留給真正在動的地方
 */
function thinOut(slots, count) {
  // 找出每個名額代表多少時間：讓 sum(min(停留時間, perSlot)) 剛好等於 count × perSlot
  const sorted = slots.map((slot) => slot.duration).sort((a, b) => b - a)
  let rest = sum(sorted)
  let perSlot = rest / count
  for (let held = 0; held < count && sorted[held] > perSlot; held++) {
    rest -= sorted[held]
    perSlot = rest / (count - held - 1)
  }

  const result = []
  let elapsed = -perSlot * 1e-6 // 避開剛好落在邊界時的小數誤差，第一幀也一定會選到
  for (const slot of slots) {
    const before = Math.floor(elapsed / perSlot)
    elapsed += Math.min(slot.duration, perSlot)
    if (Math.floor(elapsed / perSlot) > before) result.push({ ...slot })
    else result[result.length - 1].duration += slot.duration
  }
  return result
}

/** 幀數不足時，把停留最久的那一幀拆成兩幀，畫面和節奏都不變 */
function splitLongest(slots) {
  let longest = 0
  slots.forEach((slot, i) => {
    if (slot.duration > slots[longest].duration) longest = i
  })
  const half = { ...slots[longest], duration: slots[longest].duration / 2 }
  slots.splice(longest, 1, half, { ...half })
}

/** 等比例換算每幀時間，總和一定剛好等於 totalMs */
function fitDelays(durations, totalMs) {
  const scale = totalMs / UNIT_MS / sum(durations)
  let elapsed = 0
  let used = 0
  const units = durations.map((duration) => {
    elapsed += duration
    const end = Math.round(elapsed * scale)
    const unit = end - used
    used = end
    return unit
  })

  for (let i = 0; i < units.length; i++) {
    while (units[i] < MIN_UNITS) {
      units[units.indexOf(Math.max(...units))]--
      units[i]++
    }
  }
  return units.map((unit) => unit * UNIT_MS)
}

function sum(numbers) {
  return numbers.reduce((a, b) => a + b, 0)
}
