import { LINE_SPEC } from './lineSpec.js'

/**
 * 把轉檔時動過的地方寫成白話說明
 * @param {object} result - convertGif() 的結果
 * @returns {string[]}
 */
export function describeChanges({ source, apng, changes }) {
  const notes = []
  const before = formatSeconds(source.ms)
  const after = formatSeconds(apng.loopMs)

  if (changes.repeats > 1) {
    notes.push(`動作在一圈裡重複 ${changes.repeats} 次：原本一圈 ${before}，LINE 只收整數秒，所以湊成 ${after}。`)
  }
  if (changes.speed >= 1.05) {
    notes.push(`播放變快，是原本的 ${changes.speed.toFixed(1)} 倍：${reasonForSpeed(source, before, after)}`)
  } else if (changes.speed <= 0.95) {
    notes.push(`播放變慢，是原本的 ${changes.speed.toFixed(1)} 倍：${reasonForSpeed(source, before, after)}`)
  }
  if (changes.usedPictures < changes.pictures) {
    notes.push(`${changes.pictures} 個畫面平均抽成 ${changes.usedPictures} 個：LINE 最多收 ${LINE_SPEC.maxFrames} 幀。`)
  }
  const added = apng.frameCount - changes.usedPictures * changes.repeats
  if (added > 0) {
    notes.push(`補了 ${added} 幀，畫面和節奏不變：LINE 至少要 ${LINE_SPEC.minFrames} 幀，所以把停留較久的畫面拆開來算。`)
  }
  if (changes.colors) {
    notes.push(`顏色減少到 ${changes.colors} 色：不減的話檔案會超過 1MB。`)
  }
  if (changes.shrunk) {
    notes.push(`尺寸縮小到 ${apng.width}×${apng.height}：只減少顏色還是超過 1MB，所以改用 LINE 允許的最小尺寸。`)
  }
  if (source.damaged) {
    notes.push('這個 GIF 檔不完整，只轉了讀得到的部分。如果動作少了一段，請重新下載原檔再轉一次。')
  }
  return notes
}

function reasonForSpeed(source, before, after) {
  const maxMs = LINE_SPEC.maxSeconds * 1000
  if (source.ms > maxMs) return `原本一圈 ${before}，LINE 最多 ${LINE_SPEC.maxSeconds} 秒。想保留原速，請先把 GIF 剪短。`
  return `原本一圈 ${before}，LINE 只收整數秒，所以調成 ${after}。`
}

export function formatSeconds(ms) {
  return `${Number((ms / 1000).toFixed(2))} 秒`
}
