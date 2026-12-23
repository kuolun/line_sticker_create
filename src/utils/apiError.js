/**
 * 判斷是否為金鑰沒有開通付費造成的錯誤
 * 免費版金鑰呼叫本工具的模型時，Google 會回 free_tier 額度 limit: 0
 */
export function isFreeTierError(error) {
  return /free_tier/i.test(error?.message || '')
}

/**
 * 把 Gemini API 錯誤轉成使用者看得懂的說明，其他錯誤維持原訊息
 */
export function describeError(error) {
  const message = error?.message || String(error)
  if (isFreeTierError(error)) {
    return '這把 API Key 還沒有開通付費，無法使用。\n\n' +
      '本工具使用的 Gemini 模型沒有免費額度。請到 Google AI Studio 的專案頁面（https://aistudio.google.com/projects）替這把 Key 所屬的專案設定付費，完成後再回來重試。'
  }
  if (/\[429|exceeded your current quota|RESOURCE_EXHAUSTED|credits are depleted/i.test(message)) {
    return 'API 用量已達上限，或預付餘額已用完。\n\n' +
      '請稍等幾分鐘再試；如果還是失敗，請到 https://aistudio.google.com/ 查看用量與餘額。\n\n' +
      `原始訊息：${message.slice(0, 300)}`
  }
  return message
}
