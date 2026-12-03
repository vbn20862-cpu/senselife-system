// （API 額度用完時的備援，用 Claude 訂閱在 Claude Code 判讀；平常網站自己即時判）
// 發票批次判讀 第 1 步：把「待判讀」（aiPending）的帳目和照片下載到 ~/senselife-invoices/<時間>/
// 用法：node ops/invoice-pending.mjs
// 產出：pending.json（每筆的現有欄位、品項、缺哪些欄位、照片路徑）＋ <帳目id>.jpg
// 之後在 Claude Code 看照片／明細判讀，寫 results.json，再跑 node ops/invoice-apply.mjs <資料夾>（見該檔說明）
// 資料夾含公司帳務，放 repo 外、勿入 git
import { fbGet } from './_fb.mjs'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { rulesText, matchFix } from '../src/utils/invoiceRules.js'

const raw = await fbGet('/appData/expenses.json')
const list = Array.isArray(raw) ? raw.map((e, i) => [i, e]) : Object.entries(raw || {})
const pending = list.filter(([, e]) => e && e.aiPending)
if (!pending.length) { console.log('沒有待判讀的發票'); process.exit(0) }

const stamp = new Date().toLocaleString('sv-SE').replace(' ', '_').replace(/:/g, '').slice(0, 15)
const dir = path.join(os.homedir(), 'senselife-invoices', stamp)
fs.mkdirSync(dir, { recursive: true })

const ruleList = (v => Array.isArray(v) ? v.filter(Boolean) : Object.values(v || {}))(await fbGet('/appData/invoiceRules.json'))
fs.writeFileSync(path.join(dir, 'rules.txt'), rulesText(ruleList) || '（還沒有規則）')
const out = []
for (const [index, e] of pending) {
  let photo = null
  if (e.hasPhoto) {
    const p = await fbGet(`/invoicePhotos/${e.id}.json`)
    if (p?.jpeg) { photo = path.join(dir, `${e.id}.jpg`); fs.writeFileSync(photo, Buffer.from(p.jpeg, 'base64')) }
  }
  out.push({
    id: e.id, index, project: e.project, createdBy: e.createdBy, source: e.invoiceSource,
    date: e.date, receiptNo: e.receiptNo || '', amount: e.amount, vendor: e.vendor,
    sellerTaxId: e.sellerTaxId || '', buyerTaxId: e.buyerTaxId || '',
    items: e.invoiceItems || [], summary: e.invoiceSummary || '', note: e.note || '',
    pendingFields: e.pendingFields || [], photo,
    category: e.category || '', // 員工已選的科目（有就不用再判，只補欄位）
    fixedCategory: matchFix(ruleList, e)?.to || '', // 管理員改正過完全相同的情況 → 一定用這個
  })
}
fs.writeFileSync(path.join(dir, 'pending.json'), JSON.stringify(out, null, 2))
console.log(`規則與改正例子在 ${path.join(dir, 'rules.txt')}（判讀前先讀，優先於一般原則）`)
console.log(`待判讀 ${out.length} 筆（有照片 ${out.filter(x => x.photo).length}）→ ${dir}`)
for (const x of out) console.log(`- ${x.id}｜${x.project}｜${x.vendor}｜${x.amount}｜缺：${x.pendingFields.join('、') || '只缺科目'}${x.photo ? '｜📷' : ''}`)
