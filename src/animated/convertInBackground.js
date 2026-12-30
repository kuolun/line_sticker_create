// inline：把背景程式一起包進網頁，頁面打開後就算斷網也能轉檔
import ConvertWorker from './convert.worker.js?worker&inline'
import { ConvertError } from './convertError.js'

/**
 * @param {File} file
 * @param {(percent: number) => void} onProgress
 * @param {AbortSignal} signal - 使用者換檔案時用來取消
 * @returns {Promise<object>} convertGif() 的結果
 */
export async function convertInBackground(file, onProgress, signal) {
  let bytes
  try {
    bytes = new Uint8Array(await file.arrayBuffer())
  } catch {
    throw new ConvertError('讀不到這個檔案，可能已經被移動或刪除。請重新選一次。')
  }
  signal.throwIfAborted()

  const worker = new ConvertWorker()
  try {
    return await new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason))
      worker.onmessage = ({ data }) => {
        if (data.type === 'progress') onProgress(data.percent)
        else if (data.type === 'done') resolve(data.result)
        else reject(new ConvertError(data.message))
      }
      worker.onerror = () => reject(new ConvertError('這個瀏覽器沒辦法執行轉檔。請更新瀏覽器，或改用電腦版 Chrome 再試一次。'))
      worker.postMessage(bytes, [bytes.buffer])
    })
  } finally {
    worker.terminate()
  }
}
