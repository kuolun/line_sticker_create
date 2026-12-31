import React, { useEffect, useRef, useState } from 'react'
import './AnimatedMode.css'
import { openFile } from './animated/openFile'
import { convertInBackground } from './animated/convertInBackground'
import { ConvertError } from './animated/convertError'
import { describeChanges, formatSeconds } from './animated/describeChanges'
import { formatBytes } from './animated/lineSpec'
import CutoutPanel from './CutoutPanel'
import StickerPlayer from './StickerPlayer'

const DEFAULT_OPTIONS = { cutout: 'auto', strength: 'normal', spots: [] }

/**
 * 動態貼圖模式：單張 GIF 或短影片轉成 LINE 動態貼圖
 * 不需要 API Key，也不會連線，全部在瀏覽器裡完成
 */
function AnimatedMode() {
  const [file, setFile] = useState(null)
  const [source, setSource] = useState(null) // 讀好的檔案，改去背設定時不用重讀
  const [options, setOptions] = useState(DEFAULT_OPTIONS)
  const [progress, setProgress] = useState(null) // 正在做什麼、幾 %，沒有在跑時是 null
  const [result, setResult] = useState(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [cutoutNotice, setCutoutNotice] = useState('')
  const [dragging, setDragging] = useState(false)
  const running = useRef(null)

  const sourceUrl = useObjectUrl(file)
  const downloadUrl = useObjectUrl(result?.download)

  useEffect(() => () => running.current?.abort(), [])
  useEffect(() => {
    // 檔案沒拖準時，瀏覽器預設會改成打開那個檔案，兩個模式做到一半的東西就不見了
    const refuseDrop = (e) => {
      const isFileInput = e.target instanceof HTMLInputElement && e.target.type === 'file'
      if (e.defaultPrevented || isFileInput || !e.dataTransfer?.types.includes('Files')) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'none' // 游標顯示「不能放這裡」
    }
    window.addEventListener('dragover', refuseDrop)
    window.addEventListener('drop', refuseDrop)
    return () => {
      window.removeEventListener('dragover', refuseDrop)
      window.removeEventListener('drop', refuseDrop)
    }
  }, [])

  /** 開始一件新工作，上一件還沒做完就取消 */
  const start = () => {
    running.current?.abort()
    running.current = new AbortController()
    return running.current.signal
  }

  const runConvert = async (nextSource, nextOptions, signal) => {
    const report = (percent) => setProgress({ text: '轉檔中', percent })
    report(0)
    const converted = await convertInBackground(nextSource, nextOptions, report, signal)
    setResult({
      ...converted,
      options: nextOptions,
      download: new Blob([converted.file], { type: 'image/png' })
    })
    setProgress(null)
    return converted
  }

  const handleFile = async (nextFile) => {
    setNotice('')
    if (!nextFile) return
    const signal = start()
    setFile(nextFile)
    setSource(null)
    setOptions(DEFAULT_OPTIONS)
    setResult(null)
    setError('')
    setCutoutNotice('')
    setProgress({ text: '讀取檔案', percent: 0 })

    try {
      const opened = await openFile(nextFile, (percent) => setProgress({ text: '讀取影片', percent }), signal)
      setSource(opened)
      await runConvert(opened, DEFAULT_OPTIONS, signal)
    } catch (failure) {
      if (signal.aborted) return
      setProgress(null)
      setError(messageOf(failure))
    }
  }

  /** 改去背設定，用同一個檔案重轉一次 */
  const changeOptions = async (nextOptions) => {
    const signal = start()
    setOptions(nextOptions)
    setCutoutNotice('')
    try {
      return await runConvert(source, nextOptions, signal)
    } catch (failure) {
      if (signal.aborted) return null
      setProgress(null)
      setOptions(result.options)
      setCutoutNotice(`改回上一個設定，因為這樣轉不出來：${messageOf(failure)}`)
      return null
    }
  }

  /** 使用者在預覽圖上點或框了一個位置 */
  const addSpot = async ({ frame, x, y, width, height }) => {
    const { view } = result // 預覽圖是原圖的哪一塊
    const spot = {
      frame,
      x: view.x + x * view.width,
      y: view.y + y * view.height,
      width: width * view.width,
      height: height * view.height
    }
    const spots = [...options.spots, spot]
    const converted = await changeOptions({ ...options, spots })
    const hits = converted?.cutout.hits
    if (!hits) return
    // 沒有去掉東西的不用記，按復原才會退到真正有用的那一步
    setOptions({ ...options, spots: spots.filter((_, i) => hits[i] === 'pocket' || hits[i] === 'shade') })
    if (hits.at(-1) === 'nothing') {
      setCutoutNotice(width > 0
        ? '剛剛框的範圍裡沒有完整的空隙，所以沒有去掉東西。要框住空隙的一大半才算。'
        : '剛剛點的地方不是背景色，也不是影子，所以沒有去掉東西。')
    }
  }

  const undoSpot = () => changeOptions({ ...options, spots: options.spots.slice(0, -1) })

  const handleSelect = (e) => {
    handleFile(e.target.files[0])
    e.target.value = '' // 讓同一個檔案可以再選一次
  }

  const handleDrop = (e) => {
    e.preventDefault()
    setDragging(false)
    const { files } = e.dataTransfer
    handleFile(files[0])
    if (files.length === 0) setNotice('沒有收到檔案。如果是從網頁上直接拖過來，請先把檔案存到電腦再試一次。')
    if (files.length > 1) setNotice(`你放了 ${files.length} 個檔案，目前一次只能轉一個，這次只轉「${files[0].name}」。`)
  }

  const progressText = progress && `${progress.text}… ${Math.round(progress.percent)}%`

  return (
    <div className="app">
      <div className="container">
        <h1 className="title">LINE 動態貼圖製作</h1>

        <div className="step-section">
          <h2>步驟 1: 選一個 GIF 或短影片</h2>
          <p className="animated-intro">
            把會動的 GIF 或短影片轉成 LINE 動態貼圖。不需要 API Key，檔案也不會上傳，全部在你的瀏覽器裡完成。
            <br />
            影片建議 4 秒以內，更長的會加速到 4 秒。
          </p>
          <label
            className={`drop-area${dragging ? ' is-dragging' : ''}`}
            onDragOver={(e) => {
              e.preventDefault()
              setDragging(true)
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={handleDrop}
          >
            <input
              type="file"
              accept="image/gif,video/*,.gif,.mp4,.mov,.webm"
              onChange={handleSelect}
              className="drop-area-input"
            />
            <strong>{file ? '換一個檔案' : '點這裡選擇 GIF 或影片'}</strong>
            <span>或把檔案拖進來，一次一個。支援 GIF、MP4、MOV、WebM</span>
          </label>
          {notice && <p className="animated-warning" role="status">{notice}</p>}
        </div>

        {file && (
          <div className="step-section">
            <h2>步驟 2: 轉檔結果</h2>
            {error && (
              <p className="animated-error" role="alert">
                <strong>{file.name}</strong>
                <br />
                {error}
              </p>
            )}
            {progress && !result && <div className="progress">{progressText}</div>}

            {!error && (
              <div className="animated-compare">
                <figure>
                  <figcaption>原始檔案</figcaption>
                  {source?.kind === 'video' && (
                    <video src={sourceUrl} className="preview-image" autoPlay loop muted playsInline aria-label="原始影片" />
                  )}
                  {source?.kind === 'gif' && <img src={sourceUrl} alt="原始 GIF" className="preview-image" />}
                  <p className="animated-file-info">
                    {file.name}
                    <br />
                    {result && `${describeSource(result.source)}・`}
                    {formatBytes(file.size)}
                  </p>
                </figure>
                {result && (
                  <figure>
                    <figcaption>{progress ? progressText : '轉好的貼圖'}</figcaption>
                    <StickerPlayer
                      frames={result.frames}
                      width={result.apng.width}
                      height={result.apng.height}
                      isUpdating={progress !== null}
                      onPick={result.cutout.state === 'removed' ? addSpot : undefined}
                      onUndo={options.cutout !== 'off' && options.spots.length > 0 ? undoSpot : undefined}
                    />
                    <p className="animated-file-info">
                      {!result.changes.opaque && <>藍色是 LINE 聊天室的底色，不是貼圖的一部分。<br /></>}
                      預覽會一直重播，下載的檔案播 {result.apng.loops} 次就會停。
                    </p>
                  </figure>
                )}
              </div>
            )}

            {result && (
              <>
                <CutoutPanel
                  cutout={result.cutout}
                  isVideo={result.source.kind === 'video'}
                  options={options}
                  notice={cutoutNotice}
                  onChange={changeOptions}
                />
                <ConvertResult result={result} fileName={file.name} downloadUrl={downloadUrl} isUpdating={progress !== null} />
              </>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function ConvertResult({ result, fileName, downloadUrl, isUpdating }) {
  const notes = describeChanges(result)
  const passed = result.checks.every((check) => check.ok)
  const { opaque, barelyMoves, almostGone } = result.changes
  const isRemoved = result.cutout.state === 'removed'

  return (
    <>
      <table className="spec-table">
        <thead>
          <tr>
            <th>項目</th>
            <th>這張貼圖</th>
            <th>LINE 規定</th>
          </tr>
        </thead>
        <tbody>
          {result.checks.map((check) => (
            <tr key={check.label} className={check.ok ? 'is-ok' : 'is-bad'}>
              <th scope="row">{check.ok ? '✓' : '✗'} {check.label}</th>
              <td>{check.value}</td>
              <td>{check.rule}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {almostGone && (
        <p className="animated-warning">
          去背後只剩下一點點圖案。請看預覽，如果連角色也不見了，去背力道改選「弱」。還是不行的話，請 AI 重新生成時加一句「純綠色背景」。
        </p>
      )}
      {opaque && (
        <p className="animated-warning">
          {isRemoved
            ? '去掉外圍的背景後，剩下的圖案填滿整個長方形。如果裡面還有背景，例如有白邊的照片，LINE 可能會退件，因為規定背景要透明。'
            : '這張貼圖幾乎沒有透明的地方，背景應該還在。LINE 要求背景透明，送審前要先去背。'}
        </p>
      )}
      {barelyMoves && (
        <p className="animated-warning">
          畫面幾乎沒有在動。LINE 不收不會動的貼圖，下載前請先看預覽，確認動作夠明顯。
        </p>
      )}

      {notes.length > 0 && (
        <div className="animated-notes">
          <h3>轉檔時做了這些調整</h3>
          <ul>
            {notes.map((note) => <li key={note}>{note}</li>)}
          </ul>
        </div>
      )}

      {passed ? (
        <>
          <a
            className={`btn btn-download animated-download${isUpdating ? ' is-updating' : ''}`}
            href={isUpdating ? undefined : downloadUrl}
            download={toPngName(fileName)}
          >
            {isUpdating ? '更新中…' : '下載貼圖'}
          </a>
          <p className="form-hint">
            檔名結尾是 .png 沒有錯，LINE 動態貼圖用的就是會動的 PNG（APNG）。電腦內建的看圖程式可能只顯示第一張，用 Chrome 打開就會動。
          </p>
        </>
      ) : (
        <p className="animated-error" role="alert">
          標 ✗ 的項目不合規，LINE 不會收。請換一個畫面單純一點、細節少一點的檔案再轉一次。
        </p>
      )}
    </>
  )
}

function describeSource({ kind, width, height, frameCount, ms }) {
  return kind === 'video'
    ? `${width}×${height}・長度 ${formatSeconds(ms)}`
    : `${width}×${height}・${frameCount} 幀・一圈 ${formatSeconds(ms)}`
}

function messageOf(failure) {
  return failure instanceof ConvertError ? failure.message : `轉檔失敗：${failure.message}`
}

function toPngName(name) {
  return `${name.replace(/\.(gif|mp4|m4v|mov|webm|mkv|avi|3gp)$/i, '')}.png`
}

/** 讓 Blob 可以當圖片或下載網址用，換檔案時自動釋放記憶體 */
function useObjectUrl(blob) {
  const [current, setCurrent] = useState({})
  useEffect(() => {
    if (!blob) return undefined
    const url = URL.createObjectURL(blob)
    setCurrent({ blob, url })
    return () => URL.revokeObjectURL(url)
  }, [blob])
  // 剛換檔案的那一瞬間，手上還是舊檔案的網址，不能拿來用
  return current.blob === blob ? current.url : undefined
}

export default AnimatedMode
