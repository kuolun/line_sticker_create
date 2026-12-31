/**
 * 影片 → 一張一張的畫面
 * 用瀏覽器自己的播放器解碼，不用另外下載轉檔程式，影片也不會離開這台裝置
 */
import { ConvertError } from './convertError.js'
import { LINE_SPEC } from './lineSpec.js'
import { MAX_STAGE_PIXELS } from './convert.js'

const TIMEOUT_MS = 15000 // 等這麼久還讀不到下一個畫面，就當作讀不了
const PAINT_WAIT_MS = 250 // 瀏覽器回報「跳到了」之後，最多再等這麼久讓畫面真的換過去

/**
 * @param {File} file
 * @param {(percent: number) => void} onProgress
 * @param {AbortSignal} signal
 * @returns {Promise<object>} 給 convert() 用的 source
 */
export async function readVideo(file, onProgress, signal) {
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.preload = 'auto'
  const url = URL.createObjectURL(playable(video, file))

  try {
    await waitFor(video, 'loadedmetadata', signal, () => {
      video.src = url
      video.play().catch(() => {}) // iPhone 的 Safari 要播放過，才肯把畫面交出來
    })
    video.pause()
    if (!video.videoWidth || !video.videoHeight) throw new ConvertError(unsupportedMessage())
    const seconds = await findDuration(video, signal)

    // 平均取樣，每段取正中間的畫面。很短的影片少取幾個，之後重複播放時才不用再抽掉
    const count = seconds < 1 ? LINE_SPEC.maxFrames / 2 : LINE_SPEC.maxFrames
    const grab = createGrabber(video)
    const frames = []
    for (let i = 0; i < count; i++) {
      await seek(video, ((i + 0.5) / count) * seconds, signal)
      frames.push({ delayMs: (seconds * 1000) / count, pixels: grab.read() })
      onProgress(((i + 1) / count) * 100)
    }

    return {
      kind: 'video',
      width: grab.width,
      height: grab.height,
      frames,
      original: { width: video.videoWidth, height: video.videoHeight, ms: seconds * 1000, bytes: file.size }
    }
  } finally {
    URL.revokeObjectURL(url)
    video.removeAttribute('src')
    video.load() // 停止讀檔，釋放記憶體
  }
}

/** iPhone 的 .mov 和 .mp4 內容幾乎一樣，但有些瀏覽器看到 MOV 的類型就不肯播，改標成 MP4 就可以 */
function playable(video, file) {
  if (file.type && video.canPlayType(file.type)) return file
  return file.slice(0, file.size, 'video/mp4')
}

/** 有些工具存的 WebM 沒寫長度，跳到很後面，瀏覽器才會去找真正的結尾 */
async function findDuration(video, signal) {
  if (video.duration === Infinity) {
    await waitFor(video, 'durationchange', signal, () => {
      video.currentTime = Number.MAX_SAFE_INTEGER
    })
  }
  if (!(video.duration > 0) || video.duration === Infinity) {
    throw new ConvertError('讀不出這段影片有多長，檔案可能不完整。請重新下載或重新匯出一次。')
  }
  return video.duration
}

async function seek(video, time, signal) {
  // 有些瀏覽器回報「跳到了」的時候，畫面還停在前一個，要等到真的換過去再抓
  const before = video.currentTime
  const painted = new Promise((resolve) => {
    const check = (now, { mediaTime }) => {
      if (mediaTime > before) resolve()
      else video.requestVideoFrameCallback(check) // 這是前一個位置的畫面，只是晚到了
    }
    video.requestVideoFrameCallback?.(check)
  })
  await waitFor(video, 'seeked', signal, () => {
    video.currentTime = time
  })
  if (!video.requestVideoFrameCallback) return
  // 跳到的剛好是同一個畫面，或分頁在背景時，不會收到通知，等一下下就直接抓
  await Promise.race([painted, new Promise((resolve) => setTimeout(resolve, PAINT_WAIT_MS))])
}

/** 把目前的畫面抓成像素。太大的先縮小，不然記憶體會不夠 */
function createGrabber(video) {
  const { videoWidth, videoHeight } = video
  const scale = Math.min(1, Math.sqrt(MAX_STAGE_PIXELS / (videoWidth * videoHeight)))
  const width = Math.max(1, Math.round(videoWidth * scale))
  const height = Math.max(1, Math.round(videoHeight * scale))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d', { willReadFrequently: true })
  context.imageSmoothingQuality = 'high'

  return {
    width,
    height,
    read() {
      context.clearRect(0, 0, width, height) // 背景透明的影片，不清掉會疊到前一個畫面
      context.drawImage(video, 0, 0, width, height)
      return cleanAlpha(new Uint32Array(context.getImageData(0, 0, width, height).data.buffer))
    }
  }
}

/** 背景透明的影片，壓縮後透明的地方會變成「幾乎透明」。眼睛看不出來，但四周的空白就裁不掉 */
function cleanAlpha(pixels) {
  for (let i = 0; i < pixels.length; i++) {
    const alpha = pixels[i] >>> 24
    if (alpha < 16) pixels[i] = 0
    else if (alpha >= 240) pixels[i] |= 0xff000000
  }
  return pixels
}

/** 執行 start，等影片發出 event。讀取失敗、太久沒反應、使用者取消，都會丟出錯誤 */
function waitFor(video, event, signal, start) {
  return new Promise((resolve, reject) => {
    const finish = (settle) => (value) => {
      clearTimeout(timer)
      video.removeEventListener(event, succeed)
      video.removeEventListener('error', fail)
      signal.removeEventListener('abort', cancel)
      settle(value)
    }
    const succeed = finish(resolve)
    const fail = finish(() => reject(new ConvertError(
      video.error?.code === 3 ? '這段影片讀到一半就壞了。請重新下載或重新匯出一次。' : unsupportedMessage()
    )))
    const cancel = finish(() => reject(signal.reason))
    const giveUp = finish(() => reject(new ConvertError('這段影片讀不出畫面。請先用別的工具轉成 MP4（H.264）再試一次。')))

    const timer = setTimeout(giveUp, TIMEOUT_MS)
    video.addEventListener(event, succeed)
    video.addEventListener('error', fail)
    signal.addEventListener('abort', cancel)
    if (signal.aborted) cancel()
    else start()
  })
}

function unsupportedMessage() {
  return '這個瀏覽器打不開這段影片，可能是格式不支援，也可能是檔案壞了。' +
    '如果是 iPhone 錄的，請改用 Safari，或到 iPhone 的「設定 → 相機 → 格式」選「最相容」再錄一次。' +
    '其他影片請先轉成 MP4（H.264）。'
}
