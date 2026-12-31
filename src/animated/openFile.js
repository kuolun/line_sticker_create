/**
 * 讀進使用者選的檔案
 * 看內容判斷是 GIF 還是影片，不看副檔名，因為副檔名可能被改過
 */
import { ConvertError } from './convertError.js'
import { readVideo } from './readVideo.js'

const IMAGE_BRANDS = ['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'mif1', 'msf1', 'avif', 'avis']

/**
 * @param {File} file
 * @param {(percent: number) => void} onProgress - 只有影片要讀比較久才會用到
 * @param {AbortSignal} signal
 * @returns {Promise<object>} 給 convert() 用的 source
 */
export async function openFile(file, onProgress, signal) {
  if (file.size === 0) throw new ConvertError('這個檔案是空的，沒有內容。請重新下載一次。')
  const head = await readBytes(file.slice(0, 16))
  signal.throwIfAborted()

  const kind = recognize(head, file.type)
  if (kind === 'gif') return { kind, bytes: await readBytes(file) }
  if (kind === 'video') return readVideo(file, onProgress, signal)
  throw new ConvertError('這不是 GIF 也不是影片。可以轉的有 GIF 和短影片（MP4、MOV、WebM）。如果檔名看起來沒錯，可能只是改過副檔名，請重新下載原檔。')
}

/**
 * 從檔案開頭認出種類
 * @param {Uint8Array} head - 開頭至少 12 個位元組
 * @param {string} type - 瀏覽器說的檔案類型，認不出來時參考用
 * @returns {'gif'|'video'|null}
 */
export function recognize(head, type) {
  const text = (from, to) => String.fromCharCode(...head.subarray(from, to))
  if (/^GIF8[79]a/.test(text(0, 6))) return 'gif'
  // MP4 和 MOV：第 5 個位元組開始是區塊名稱。iPhone 照片（HEIC）也是這種格式，要排除
  if (text(4, 8) === 'ftyp') return IMAGE_BRANDS.includes(text(8, 12)) ? null : 'video'
  if (['moov', 'mdat', 'wide', 'free', 'skip'].includes(text(4, 8))) return 'video'
  if (head[0] === 0x1a && text(1, 4) === 'E\xdf\xa3') return 'video' // WebM
  return type.startsWith('video/') ? 'video' : null
}

async function readBytes(blob) {
  try {
    return new Uint8Array(await blob.arrayBuffer())
  } catch {
    throw new ConvertError('讀不到這個檔案，可能已經被移動或刪除。請重新選一次。')
  }
}
