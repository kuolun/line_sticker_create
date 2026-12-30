import React, { useEffect, useRef, useState } from 'react'
import './AnimatedMode.css'
import { convertInBackground } from './animated/convertInBackground'
import { ConvertError } from './animated/convertError'
import { describeChanges, formatSeconds } from './animated/describeChanges'
import { formatBytes } from './animated/lineSpec'
import { makeEndlessCopy } from './animated/apng'

/**
 * 動態貼圖模式：單張 GIF 轉成 LINE 動態貼圖
 * 不需要 API Key，也不會連線，全部在瀏覽器裡完成
 */
function AnimatedMode() {
  const [file, setFile] = useState(null)
  const [percent, setPercent] = useState(0)
  const [result, setResult] = useState(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [dragging, setDragging] = useState(false)
  const running = useRef(null)

  const sourceUrl = useObjectUrl(file)
  const downloadUrl = useObjectUrl(result?.download)
  const previewUrl = useObjectUrl(result?.preview)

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

  const handleFile = async (nextFile) => {
    setNotice('')
    if (!nextFile) return
    running.current?.abort() // 上一個還沒轉完就換檔案
    const current = new AbortController()
    running.current = current

    setFile(nextFile)
    setPercent(0)
    setResult(null)
    setError('')

    try {
      const converted = await convertInBackground(nextFile, setPercent, current.signal)
      setResult({
        ...converted,
        download: new Blob([converted.file], { type: 'image/png' }),
        preview: new Blob([makeEndlessCopy(converted.file)], { type: 'image/png' })
      })
    } catch (failure) {
      if (current.signal.aborted) return
      setError(failure instanceof ConvertError ? failure.message : `轉檔失敗：${failure.message}`)
    }
  }

  const handleSelect = (e) => {
    handleFile(e.target.files[0])
    e.target.value = '' // 讓同一個檔案可以再選一次
  }

  const handleDrop = (e) => {
    e.preventDefault()
    setDragging(false)
    const { files } = e.dataTransfer
    handleFile(files[0])
    if (files.length === 0) setNotice('沒有收到檔案。如果是從網頁上直接拖過來，請先把 GIF 存到電腦再試一次。')
    if (files.length > 1) setNotice(`你放了 ${files.length} 個檔案，目前一次只能轉一個，這次只轉「${files[0].name}」。`)
  }

  return (
    <div className="app">
      <div className="container">
        <h1 className="title">LINE 動態貼圖製作</h1>

        <div className="step-section">
          <h2>步驟 1: 選一個 GIF</h2>
          <p className="animated-intro">
            把會動的 GIF 轉成 LINE 動態貼圖。不需要 API Key，檔案也不會上傳，全部在你的瀏覽器裡完成。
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
            <input type="file" accept="image/gif,.gif" onChange={handleSelect} className="drop-area-input" />
            <strong>{file ? '換一個 GIF' : '點這裡選擇 GIF'}</strong>
            <span>或把檔案拖進來，一次一個</span>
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
            {!error && !result && <div className="progress">轉檔中… {percent}%</div>}

            {!error && (
              <div className="animated-compare">
                <figure>
                  <figcaption>原始 GIF</figcaption>
                  <img src={sourceUrl} alt="原始 GIF" className="preview-image" />
                  <p className="animated-file-info">
                    {file.name}
                    <br />
                    {result && `${result.source.width}×${result.source.height}・${result.source.frameCount} 幀・一圈 ${formatSeconds(result.source.ms)}・`}
                    {formatBytes(file.size)}
                  </p>
                </figure>
                {result && (
                  <figure>
                    <figcaption>轉好的貼圖</figcaption>
                    <img src={previewUrl} alt="轉好的動態貼圖" className="preview-image" />
                    <p className="animated-file-info">
                      預覽會一直重播，下載的檔案播 {result.apng.loops} 次就會停。
                    </p>
                  </figure>
                )}
              </div>
            )}

            {result && <ConvertResult result={result} fileName={file.name} downloadUrl={downloadUrl} />}
          </div>
        )}
      </div>
    </div>
  )
}

function ConvertResult({ result, fileName, downloadUrl }) {
  const notes = describeChanges(result)
  const passed = result.checks.every((check) => check.ok)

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

      {result.changes.opaque && (
        <p className="animated-warning">
          這張貼圖幾乎沒有透明的地方，背景應該還在。LINE 要求背景透明，這個版本還不會去背，送審前請改用背景透明的 GIF。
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
          <a className="btn btn-download animated-download" href={downloadUrl} download={toPngName(fileName)}>
            下載貼圖
          </a>
          <p className="form-hint">
            檔名結尾是 .png 沒有錯，LINE 動態貼圖用的就是會動的 PNG（APNG）。電腦內建的看圖程式可能只顯示第一張，用 Chrome 打開就會動。
          </p>
        </>
      ) : (
        <p className="animated-error" role="alert">
          標 ✗ 的項目不合規，LINE 不會收。請把 GIF 剪短，或換畫面單純一點的 GIF 再轉一次。
        </p>
      )}
    </>
  )
}

function toPngName(name) {
  return `${name.replace(/\.gif$/i, '')}.png`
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
