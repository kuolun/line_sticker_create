/**
 * 在背景執行轉檔，網頁畫面才不會卡住
 */
import { convertGif } from './convertGif.js'
import { ConvertError } from './convertError.js'

self.onmessage = ({ data }) => {
  try {
    let shown = -1
    const result = convertGif(data, (value) => {
      const percent = Math.floor(value)
      if (percent === shown) return
      shown = percent
      self.postMessage({ type: 'progress', percent })
    })
    self.postMessage({ type: 'done', result }, [result.file.buffer])
  } catch (error) {
    const message = error instanceof ConvertError
      ? error.message
      : `轉檔時發生沒預料到的錯誤，請換一個 GIF 試試。（${error.message}）`
    self.postMessage({ type: 'failed', message })
  }
}
