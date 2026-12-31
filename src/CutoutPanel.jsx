import React from 'react'

const STRENGTHS = [
  { id: 'weak', name: '弱', hint: '角色被去掉一塊時選這個，淡影子會留著' },
  { id: 'normal', name: '中', hint: '大部分情況' },
  { id: 'strong', name: '強', hint: '背景還有殘留時選這個' }
]

const CHANGE_BACKGROUND = '請 AI 重新生成時可以加一句「純白色背景」，角色本身很白的話，改成「純綠色背景」。'
const FILM_AGAIN = '如果是自己拍的，請在單一顏色的牆壁或紙張前面重拍一次。如果是 AI 做的，'

/**
 * 去背的開關、力道、復原
 * @param {object} cutout - convert() 說這次去背的結果
 * @param {boolean} isVideo
 * @param {object} options - 使用者目前的設定
 */
function CutoutPanel({ cutout, isVideo, options, notice, onChange }) {
  const { state, color, isSolid } = cutout
  const isOn = options.cutout === 'on' || (options.cutout === 'auto' && (state === 'removed' || state === 'erased'))

  return (
    <fieldset className="cutout-panel">
      <legend>去背</legend>
      <label className="cutout-switch">
        <input
          type="checkbox"
          checked={isOn}
          onChange={(e) => onChange({ ...options, cutout: e.target.checked ? 'on' : 'off' })}
        />
        去掉單一顏色的背景
        {isOn && color && (
          <span className="color-chip" style={{ background: `rgb(${color.join()})` }} role="img" aria-label="找到的背景色" />
        )}
      </label>

      {state === 'complex' && (
        <p>背景不是單一顏色，所以沒有去背。複雜背景目前還去不掉。{isVideo && FILM_AGAIN}{CHANGE_BACKGROUND}</p>
      )}
      {state === 'transparent' && <p>背景本來就是透明的，不用去背。</p>}
      {state === 'erased' && (
        <p>角色和背景的顏色太接近，去背會把整個角色都去掉，所以沒有去。請改選「弱」。還是不行的話，{CHANGE_BACKGROUND}</p>
      )}
      {state === 'removed' && !isSolid && <p>背景不是單一顏色，只能去掉其中一種，結果可能不乾淨。</p>}

      {isOn && (
        <div className="cutout-strengths" role="radiogroup" aria-label="去背力道">
          {STRENGTHS.map(({ id, name, hint }) => (
            <label key={id}>
              <input
                type="radio"
                name="cutout-strength"
                checked={options.strength === id}
                onChange={() => onChange({ ...options, strength: id })}
              />
              <strong>{name}</strong>
              <span>{hint}</span>
            </label>
          ))}
        </div>
      )}

      {state === 'removed' && (
        <p>
          還有沒去乾淨的地方，例如手臂和身體中間的空隙、腳下的影子，在上面的貼圖直接點那裡。文字裡有很多小空隙時，按住拖一個框，一次去掉。每一幀都會一起改。
          {options.spots.length > 0 && (
            <button type="button" className="link-button" onClick={() => onChange({ ...options, spots: options.spots.slice(0, -1) })}>
              復原上一步
            </button>
          )}
        </p>
      )}
      {notice && <p className="animated-warning" role="status">{notice}</p>}
    </fieldset>
  )
}

export default CutoutPanel
