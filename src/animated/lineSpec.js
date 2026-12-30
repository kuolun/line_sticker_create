/**
 * LINE 動態貼圖規格，數字以專案的規格檔為準
 * 官方頁面：https://creator.line.me/ja/guideline/animationsticker/
 * 單張上限調高到 1MB 的公告：https://creator-mag-tw.weblog.to/archives/28515632.html
 */
export const LINE_SPEC = {
  maxWidth: 320,
  maxHeight: 270,
  minOneSide: 270, // 寬或高至少一邊要達到
  minFrames: 5,
  maxFrames: 20,
  maxSeconds: 4, // 一圈只能是 1、2、3、4 秒，而且「一圈秒數 × 循環次數」也不能超過
  maxLoops: 4,
  // 1MB 有 1,000,000 和 1,048,576 位元組兩種算法，取小的那個，兩種都會過
  maxBytes: 1000000
}

/**
 * 逐項檢查成品是否合規
 * @param {object} apng - inspectApng() 從成品讀回來的資料
 * @returns {Array<{label: string, value: string, rule: string, ok: boolean}>}
 */
export function checkSpec(apng) {
  const { width, height, frameCount, loopMs, loops, bytes } = apng
  const s = LINE_SPEC
  const seconds = loopMs / 1000

  return [
    {
      label: '尺寸',
      value: `${width}×${height}`,
      rule: `${s.maxWidth}×${s.maxHeight} 以內，至少一邊 ${s.minOneSide} 以上`,
      ok: width <= s.maxWidth && height <= s.maxHeight && (width >= s.minOneSide || height >= s.minOneSide)
    },
    {
      label: '幀數',
      value: `${frameCount} 幀`,
      rule: `${s.minFrames}–${s.maxFrames} 幀`,
      ok: frameCount >= s.minFrames && frameCount <= s.maxFrames
    },
    {
      label: '一圈秒數',
      value: `${seconds} 秒`,
      rule: '剛好 1、2、3 或 4 秒',
      ok: Number.isInteger(seconds) && seconds >= 1 && seconds <= s.maxSeconds
    },
    {
      label: '循環次數',
      value: loops === 0 ? '無限次' : `${loops} 次，共 ${seconds * loops} 秒`,
      rule: `1–${s.maxLoops} 次，總長 ${s.maxSeconds} 秒以內`,
      ok: loops >= 1 && loops <= s.maxLoops && seconds * loops <= s.maxSeconds
    },
    {
      label: '檔案大小',
      value: formatBytes(bytes),
      rule: '1MB 以內',
      ok: bytes <= s.maxBytes
    }
  ]
}

/** 和上面的上限用同一種算法（1MB = 1,000,000 位元組），才不會出現「997 KB 卻超過 1MB」 */
export function formatBytes(bytes) {
  if (bytes < 1000000) return `${Math.ceil(bytes / 1000)} KB`
  return `${(Math.ceil(bytes / 10000) / 100).toFixed(2)} MB`
}
