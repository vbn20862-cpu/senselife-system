// 發票科目的「學習」：管理員訂的規則＋改正過的例子，存 /appData/invoiceRules，每次 AI 判讀都帶進去（2026-12-04 阿慶定）
// type 'rule'：管理員用白話寫的規則（text）
// type 'fix' ：管理員把某張發票的科目從 from 改成 to（附廠商、統編、品項、理由）
// 完全相同的情況（同一家＋同樣品項）不問 AI，直接照改正過的科目 → 保證不再錯；類似的情況靠 AI 參考這些例子

const names = lines => [...new Set((lines || []).map(l => String(l.name || '').replace(/\s/g, '')).filter(Boolean))].sort()
const sameVendor = (r, it) => (r.sellerTaxId && it.sellerTaxId && r.sellerTaxId === it.sellerTaxId) || (!!r.vendor && r.vendor === it.vendor)

export function makeFix(e, from, to, why, by) {
  return {
    id: Date.now(), type: 'fix', vendor: e.vendor || '', sellerTaxId: e.sellerTaxId || '',
    items: names(e.invoiceItems || e.lines), summary: e.invoiceSummary || e.summary || e.note || '',
    from: from || '', to, why: String(why || '').trim(), by, at: new Date().toLocaleString('sv-SE').slice(0, 16), expenseId: e.id || '',
  }
}

// 同一家廠商＋品項完全相同（或都沒有品項）→ 直接用改正過的科目；找最新的一筆
export function matchFix(rules, it) {
  const mine = names(it.lines || it.invoiceItems).join('|')
  return [...(rules || [])].reverse().find(r => r && r.type === 'fix' && sameVendor(r, it) && (r.items || []).join('|') === mine) || null
}

// 給 AI 的文字（規則全帶，改正例子帶最新 60 筆；上限約 8000 字）
export function rulesText(rules) {
  const list = (rules || []).filter(Boolean)
  const rl = list.filter(r => r.type === 'rule' && r.text).map(r => `- ${r.text}`)
  const fx = list.filter(r => r.type === 'fix').slice(-60).reverse().map(r =>
    `- ${r.vendor || '（不明廠商）'}${r.sellerTaxId ? `（統編 ${r.sellerTaxId}）` : ''}：${(r.items || []).join('、') || r.summary || '（無明細）'} → 「${r.to}」${r.from ? `，不是「${r.from}」` : ''}${r.why ? `。理由：${r.why}` : ''}`)
  return [rl.length ? `【管理員訂的規則】\n${rl.join('\n')}` : '', fx.length ? `【管理員改正過的例子】\n${fx.join('\n')}` : ''].filter(Boolean).join('\n\n').slice(0, 8000)
}
