import React, { useState } from 'react'
import './Root.css'
import App from './App'
import AnimatedMode from './AnimatedMode'

const MODES = [
  { id: 'static', name: '靜態貼圖', hint: 'AI 生成，用自己的 API Key', Page: App },
  { id: 'animated', name: '動態貼圖', hint: 'GIF、影片轉檔，不用 API Key', Page: AnimatedMode }
]

/**
 * 切換靜態和動態模式
 * 兩個頁面都留著、只切換顯示，切過去再切回來，已經生成的圖不會不見
 */
function Root() {
  const [mode, setMode] = useState('static')

  return (
    <>
      <nav className="mode-tabs" aria-label="選擇模式">
        {MODES.map(({ id, name, hint }) => (
          <button
            key={id}
            type="button"
            className="mode-tab"
            aria-current={mode === id ? 'page' : undefined}
            onClick={() => setMode(id)}
          >
            <strong>{name}</strong>
            <span>{hint}</span>
          </button>
        ))}
      </nav>
      {MODES.map(({ id, Page }) => (
        <div key={id} hidden={mode !== id}>
          <Page />
        </div>
      ))}
    </>
  )
}

export default Root
