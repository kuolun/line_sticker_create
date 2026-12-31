/**
 * 在背景執行轉檔，網頁畫面才不會卡住
 */
import { convert } from './convert.js'
import { ConvertError } from './convertError.js'

self.onmessage = ({ data: { source, options } }) => {
  try {
    let shown = -1
    const result = convert(source, options, (value) => {
      const percent = Math.floor(value)
      if (percent === shown) return
      shown = percent
      self.postMessage({ type: 'progress', percent })
    })
    const pictures = new Set(result.frames.map((frame) => frame.pixels.buffer)) // 同一個畫面會用在好幾幀
    self.postMessage({ type: 'done', result }, [result.file.buffer, ...pictures])
  } catch (error) {
    const message = error instanceof ConvertError
      ? error.message
      : `轉檔時發生沒預料到的錯誤，請換一個檔案試試。（${error.message}）`
    self.postMessage({ type: 'failed', message })
  }
}
