// （API 額度用完時的備援，用 Claude 訂閱在 Claude Code 判讀；平常網站自己即時判）
// 發票批次判讀 第 2 步：把判讀結果寫回帳目（預設只預覽，加 --fix 才寫；寫之前自動跑一次備份）
// 用法：node ops/invoice-apply.mjs ~/senselife-invoices/<時間>          ← 預覽
//      node ops/invoice-apply.mjs ~/senselife-invoices/<時間> --fix    ← 寫回
// 讀資料夾內 results.json，格式（每筆一個）：
// { "id": "slm26-123",
//   "category": "活動執行",            ← 必填，只能是 src/utils/categories.js 的 14 個之一
//   "reason": "木板、膠帶＝展場佈置材料",  ← 必填，20 字內，要講看了哪些品項
//   "sure": true,                      ← 沒把握填 false → 丟待審核
//   "set": { "date": "2026-11-28", "receiptNo": "AB12345678", "amount": 1000, "vendor": "…",
//            "sellerTaxId": "…", "buyerTaxId": "…", "items": [{ "name": "…", "qty": 1, "price": 0, "amount": 0 }], "summary": "…" },
//                                      ← 選填，只放照片上看得到、原本缺或錯的欄位
//   "unsure": ["amount"] }             ← 選填，照片看不清的欄位 → 丟待審核
// 只改單筆路徑 /appData/expenses/<index>，不整包重寫
import { fbGet, fbWrite } from './_fb.mjs'
import { CATEGORY_NAMES } from '../src/utils/categories.js'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const COMPANY_TAX_ID = '56691879'
const dir = process.argv[2]
const fix = process.argv.includes('--fix')
if (!dir) { console.error('用法：node ops/invoice-apply.mjs <資料夾> [--fix]'); process.exit(1) }
const pending = JSON.parse(fs.readFileSync(path.join(dir, 'pending.json'), 'utf8'))
const results = JSON.parse(fs.readFileSync(path.join(dir, 'results.json'), 'utf8'))

const rawR = await fbGet('/appData/reimbursements.json')
const reimbs = Array.isArray(rawR) ? rawR.map((e, i) => [i, e]) : Object.entries(rawR || {})
const raw = await fbGet('/appData/expenses.json')
const all = Array.isArray(raw) ? raw.map((e, i) => [i, e]) : Object.entries(raw || {})
const normNo = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '')
const LABEL = { date: '日期', receiptNo: '發票號碼', amount: '金額', vendor: '廠商', sellerTaxId: '賣方統編', buyerTaxId: '買方統編', items: '品項', summary: '摘要' }

const plan = []
let bad = 0
for (const r of results) {
  const p = pending.find(x => x.id === r.id)
  const hit = all.find(([, e]) => e && e.id === r.id)
  const err = !p ? '不在 pending.json' : !hit ? '帳目找不到（被刪了？）' : !hit[1].aiPending ? '已經判讀過' : !hit[1].category && !CATEGORY_NAMES.includes(r.category) ? `科目「${r.category}」不在 14 個裡` : !hit[1].category && !String(r.reason || '').trim() ? '沒寫理由' : ''
  if (err) { console.log(`✗ ${r.id}：${err}`); bad++; continue }
  const [index, e] = hit
  const s = r.set || {}
  const patch = { category: e.category || r.category, categoryBy: e.category ? (e.categoryBy || '員工選') : `Claude 判讀：${String(r.reason).trim()}`, aiPending: false, pendingFields: [], judgedAt: new Date().toLocaleString('sv-SE').slice(0, 16) }
  for (const k of ['date', 'receiptNo', 'vendor', 'sellerTaxId', 'buyerTaxId']) if (s[k] != null && String(s[k]).trim()) patch[k] = k === 'receiptNo' ? normNo(s[k]) : String(s[k]).trim()
  if (s.amount != null && Number(s.amount) > 0) patch.amount = Math.round(Number(s.amount))
  if (Array.isArray(s.items) && s.items.length) patch.invoiceItems = s.items.map(l => ({ name: String(l.name || '').trim(), qty: Number(l.qty) || 0, price: Number(l.price) || 0, amount: Number(l.amount) || 0 }))
  if (s.summary) { patch.invoiceSummary = String(s.summary).slice(0, 60); if (!e.note || e.note === e.invoiceSummary) patch.note = patch.invoiceSummary }

  const reasons = [...(e.reviewReasons || [])]
  if (r.sure === false && !e.category) reasons.push(`科目判讀沒把握（${r.reason}）`)
  if ((r.unsure || []).length) reasons.push(`照片看不清：${r.unsure.map(k => LABEL[k] || k).join('、')}`)
  const no = patch.receiptNo || normNo(e.receiptNo)
  if (no && all.some(([, x]) => x && x.id !== e.id && normNo(x.receiptNo) === no)) reasons.push(`發票號碼 ${no} 跟其他帳目重複`)
  const buyer = patch.buyerTaxId ?? e.buyerTaxId
  if (buyer && buyer !== COMPANY_TAX_ID) reasons.push(`買方統編 ${buyer} 不是公司`)
  if (!no) reasons.push('沒有發票號碼')
  const missing = ['date', 'amount', 'vendor'].filter(k => (p.pendingFields || []).includes(LABEL[k]) && patch[k] == null)
  if (missing.length) reasons.push(`還缺 ${missing.map(k => LABEL[k]).join('、')}`)
  // 員工代墊的：欠款金額以員工填的為準，照片金額不同不直接改，丟待審核
  let rPatch = null, rIndex = null
  if (e.linkedReimbursementId) {
    const rh = reimbs.find(([, x]) => x && x.id === e.linkedReimbursementId)
    if (patch.amount != null && Number(e.amount) > 0 && patch.amount !== Number(e.amount)) {
      reasons.push(`代墊金額 ${e.amount} 跟照片 ${patch.amount} 不同（未改，請確認要還多少）`)
      delete patch.amount
    }
    if (rh) {
      rIndex = rh[0]
      rPatch = { category: patch.category }
      for (const k of ['date', 'receiptNo', 'vendor']) if (patch[k] != null) rPatch[k] = patch[k]
    }
  }
  if (reasons.length !== (e.reviewReasons || []).length) { patch.needsReview = true; patch.reviewReasons = [...new Set(reasons)] }

  plan.push({ index, e, patch, rIndex, rPatch })
  const extra = Object.keys(patch).filter(k => !['aiPending', 'pendingFields', 'judgedAt', 'categoryBy', 'reviewReasons', 'category', 'needsReview'].includes(k))
  console.log(`✓ ${e.id}｜${e.vendor}｜${patch.category}｜${patch.categoryBy.replace('Claude 判讀：', '')}${extra.length ? `｜補 ${extra.map(k => `${k}=${typeof patch[k] === 'object' ? JSON.stringify(patch[k]).slice(0, 40) : patch[k]}`).join(' ')}` : ''}${patch.needsReview ? `｜⚠ 待審核：${patch.reviewReasons.join('；')}` : ''}`)
}
console.log(`\n可寫 ${plan.length} 筆，錯誤 ${bad} 筆，pending 共 ${pending.length} 筆（沒結果的 ${pending.filter(p => !results.some(r => r.id === p.id)).length} 筆維持待判讀）`)
if (!fix) { console.log('預覽而已。確認後加 --fix 寫回。'); process.exit(0) }

const b = spawnSync(process.execPath, [path.join(path.dirname(new URL(import.meta.url).pathname), 'backup.mjs')], { stdio: 'inherit' })
if (b.status !== 0) { console.error('備份失敗，不寫'); process.exit(1) }
for (const { index, e, patch, rIndex, rPatch } of plan) {
  const cur = await fbGet(`/appData/expenses/${index}.json`)
  if (!cur || cur.id !== e.id) { console.log(`✗ ${e.id}：位置變了，跳過（重跑 pending 再來）`); continue }
  await fbWrite('PATCH', `/appData/expenses/${index}.json`, patch)
  if (rPatch) {
    const curR = await fbGet(`/appData/reimbursements/${rIndex}.json`)
    if (curR && curR.id === e.linkedReimbursementId) await fbWrite('PATCH', `/appData/reimbursements/${rIndex}.json`, rPatch)
  }
  console.log(`寫入 ${e.id}${rPatch ? '（含費用報支）' : ''}`)
}
console.log('完成')
