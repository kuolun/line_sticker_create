import React, { useEffect, useRef, useState } from 'react'

const MIN_DRAG = 6 // 拖超過幾個像素才算框，沒超過就是點
const MAX_LAG_MS = 50 // 分頁在背景時計時會變慢，回來後不要一口氣追趕
const DOUBLE_CLICK_MS = 350

/**
 * 播放轉好的貼圖。停住以後，可以點或框出沒去乾淨的地方
 * 滑鼠移上去就停住；觸控沒有「移上去」，第一下先停住，之後才算點
 * @param {Array<{pixels: Uint32Array, delayMs: number, picture: number}>} props.frames - convert() 的結果
 * @param {(spot: {frame, x, y, width, height}) => void} [props.onPick]
 *   位置用貼圖寬高的比例表示（0 到 1），點的時候寬高是 0。不給就只能看
 * @param {() => void} [props.onUndo] - 不給就不顯示復原
 */
function StickerPlayer({ frames, width, height, isUpdating, onPick, onUndo }) {
  const [index, setIndex] = useState(0)
  const [isPaused, setPaused] = useState(false) // 按了暫停
  const [isHovered, setHovered] = useState(false) // 滑鼠停在上面
  const [drag, setDrag] = useState(null) // 正在拖的框，from 和 to 是 0 到 1 的比例
  const canvas = useRef(null)
  const lastPick = useRef(-Infinity)

  const isStopped = isPaused || Boolean(onPick && isHovered)
  const current = Math.min(index, frames.length - 1)

  useEffect(() => {
    if (isStopped) return undefined
    let at = current
    let due = performance.now()
    let timer
    const wait = () => {
      due = Math.max(due, performance.now() - MAX_LAG_MS) + frames[at].delayMs
      timer = setTimeout(() => {
        at = (at + 1) % frames.length
        setIndex(at)
        wait()
      }, due - performance.now())
    }
    wait()
    return () => clearTimeout(timer)
  }, [isStopped, frames])

  useEffect(() => {
    const { pixels } = frames[current]
    const image = new ImageData(new Uint8ClampedArray(pixels.buffer), width, height)
    canvas.current.getContext('2d').putImageData(image, 0, 0)
  }, [frames, current, width, height])

  const locate = (e) => {
    const area = canvas.current.getBoundingClientRect()
    const limit = (value) => Math.min(1, Math.max(0, value))
    return { x: limit((e.clientX - area.left) / area.width), y: limit((e.clientY - area.top) / area.height) }
  }

  const handleDown = (e) => {
    const canPick = isStopped || e.pointerType === 'mouse' // 滑鼠移進來馬上按，畫面還來不及記成停住，也要算
    if (!onPick || !canPick || e.button !== 0) return
    e.currentTarget.setPointerCapture(e.pointerId) // 拖到外面也收得到
    setDrag({ from: locate(e), to: locate(e) })
  }

  const handleUp = (e) => {
    if (!drag) return
    setDrag(null)
    const box = toBox({ from: drag.from, to: locate(e) })
    const isBox = Math.max(box.width * canvas.current.clientWidth, box.height * canvas.current.clientHeight) > MIN_DRAG
    if (e.timeStamp - lastPick.current < DOUBLE_CLICK_MS) return // 連點兩下只算一下
    lastPick.current = e.timeStamp
    onPick({ frame: frames[current].picture, ...(isBox ? box : { ...drag.from, width: 0, height: 0 }) })
  }

  const mode = `${onPick ? ' is-pickable' : ''}${isStopped ? ' is-stopped' : ''}${isUpdating ? ' is-updating' : ''}`

  return (
    <div className="sticker-player">
      <div
        className={`sticker-screen on-chat-color${mode}`}
        onPointerEnter={(e) => setHovered(e.pointerType === 'mouse')}
        onPointerLeave={() => setHovered(false)}
        onPointerDown={handleDown}
        onPointerMove={(e) => drag && setDrag({ ...drag, to: locate(e) })}
        onPointerUp={handleUp}
        onPointerCancel={() => setDrag(null)}
        onClick={(e) => onPick && !isStopped && e.nativeEvent.pointerType !== 'mouse' && setPaused(true)}
      >
        <canvas ref={canvas} width={width} height={height} role="img" aria-label="轉好的動態貼圖" />
        {drag && <span className="sticker-box" style={toStyle(toBox(drag))} />}
      </div>
      <div className="sticker-controls">
        <button type="button" onClick={() => setPaused(!isPaused)}>{isPaused ? '播放' : '暫停'}</button>
        <input
          type="range"
          min="1"
          max={frames.length}
          value={current + 1}
          aria-label="第幾幀"
          onChange={(e) => {
            setPaused(true)
            setIndex(e.target.value - 1)
          }}
        />
        <span>{current + 1} / {frames.length}</span>
      </div>
      {(onPick || onUndo) && (
        <p className="sticker-hint">
          {onPick && (isStopped ? '點一下，或按住往旁邊拖一個框，去掉那裡的背景' : '滑鼠移上去，或用手指點一下，就會停住')}
          {onUndo && <button type="button" className="link-button" onClick={onUndo}>復原上一步</button>}
        </p>
      )}
    </div>
  )
}

function toBox({ from, to }) {
  return {
    x: Math.min(from.x, to.x),
    y: Math.min(from.y, to.y),
    width: Math.abs(from.x - to.x),
    height: Math.abs(from.y - to.y)
  }
}

function toStyle({ x, y, width, height }) {
  return { left: `${x * 100}%`, top: `${y * 100}%`, width: `${width * 100}%`, height: `${height * 100}%` }
}

export default StickerPlayer
