import { LINE_SPEC } from './lineSpec.js'

const { minFrames, maxFrames, maxSeconds } = LINE_SPEC

/**
 * 把轉檔時動過的地方寫成白話說明
 * @param {object} result - convert() 的結果
 * @returns {string[]}
 */
export function describeChanges({ source, apng, cutout, changes }) {
  const { area, repeats, speed, pictures, ms, isCycle } = changes
  const isVideo = source.kind === 'video'
  const notes = []

  // 尺寸
  if (changes.trimmed) {
    notes.push(`${cutout.state === 'removed' ? '去背後' : ''}裁掉四周的透明空白：LINE 動態貼圖不要留白。`)
  }
  // 角色被去掉一大半時，會有另外的提醒。這時候叫人換大一點的檔案沒有用
  if (Math.min(apng.width / area.width, apng.height / area.height) > 1.05 && !changes.almostGone) {
    notes.push(`圖案從 ${area.width}×${area.height} 放大到 ${apng.width}×${apng.height}，會變糊。想要清楚一點，請用圖案大一點的${isVideo ? '影片' : ' GIF'}。`)
  }

  // 時間
  if (isCycle) {
    const kept = repeats > 1 ? `在一圈裡重複 ${repeats} 次` : '只取一段'
    notes.push(`原本是同一段 ${formatSeconds(ms)}的動作一直重複，成品${kept}。`)
  } else if (repeats > 1) {
    const reason = pictures < minFrames
      ? `只有 ${pictures} 個畫面，LINE 至少要 ${minFrames} 幀`
      : `一圈 ${formatSeconds(ms)}，LINE 只收整數秒`
    notes.push(`動作在一圈裡重複 ${repeats} 次：原本${reason}。`)
  }
  if (Math.abs(speed - 1) >= 0.05) {
    const change = `播放${speed > 1 ? '變快' : '變慢'}，是原本的 ${speed.toFixed(1)} 倍`
    const lap = isCycle ? '一段' : '一圈'
    const before = `${repeats > 1 ? '重複後一圈' : `原本${lap}`} ${formatSeconds(ms * repeats)}`
    notes.push(ms > maxSeconds * 1000
      ? `${change}：${before}，LINE 最多 ${maxSeconds} 秒。想保留原速，請先把${isVideo ? '影片' : ' GIF '}剪短。`
      : `${change}：${before}，LINE 只收整數秒，所以調成 ${formatSeconds(apng.loopMs)}。`)
  }

  // 幀數
  const planned = pictures * repeats
  if (isVideo && pictures === source.frameCount) { // 取到重複的畫面，代表影片本來就沒幾張，已經全部用上
    notes.push(`從影片裡平均取 ${pictures} 個畫面：LINE 最多收 ${maxFrames} 幀。影片原本的畫面比較多的話，動作會跳一點。`)
  }
  if (planned > maxFrames) {
    notes.push(repeats > 1
      ? `重複後共 ${planned} 幀，平均抽掉 ${planned - apng.frameCount} 幀：LINE 最多收 ${maxFrames} 幀。`
      : `${planned} 個畫面平均抽成 ${apng.frameCount} 個：LINE 最多收 ${maxFrames} 幀。`)
  } else if (planned < apng.frameCount) {
    notes.push(`補了 ${apng.frameCount - planned} 幀，畫面和節奏不變：LINE 至少要 ${minFrames} 幀，所以把停留較久的畫面拆開來算。`)
  }

  // 檔案大小
  if (changes.colors) {
    notes.push(`顏色減少到 ${changes.colors} 色：不減的話檔案會超過 1MB。`)
  }
  if (changes.shrunk) {
    notes.push(`尺寸縮小到 ${apng.width}×${apng.height}：只減少顏色還是超過 1MB，所以改用 LINE 允許的最小尺寸。`)
  }

  if (source.damaged) {
    notes.push('這個 GIF 檔有損壞，只轉了讀得到的部分。如果畫面怪怪的，或動作少了一段，請重新下載原檔再轉一次。')
  }
  return notes
}

export function formatSeconds(ms) {
  return `${Number((ms / 1000).toFixed(2))} 秒`
}
