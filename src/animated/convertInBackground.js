// inline：把背景程式一起包進網頁，頁面打開後就算斷網也能轉檔
import ConvertWorker from './convert.worker.js?worker&inline'
import { ConvertError } from './convertError.js'

/**
 * @param {object} source - openFile() 的結果
 * @param {object} options - 去背的設定，見 convert()
 * @param {(percent: number) => void} onProgress
 * @param {AbortSignal} signal - 使用者換檔案或改設定時用來取消
 * @returns {Promise<object>} convert() 的結果
 */
export async function convertInBackground(source, options, onProgress, signal) {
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
      worker.postMessage({ source, options }) // 送複本過去，使用者改設定時才不用重讀檔案
    })
  } finally {
    worker.terminate()
  }
}
