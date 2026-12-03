// 發票登錄：三種用途
// 1. POST { image: <jpeg base64> }  → 用 Claude 看照片讀出發票欄位＋品項明細，並依明細判斷科目（QR 讀不到、紙本三聯式／收據時）
// 2. POST { classify: { vendor, items:[{name,qty,price}], summary } } → 只依明細／摘要判斷科目（電子發票 QR 已讀到明細時，純文字，便宜）
// 3. POST { lookupTaxId: '12345678' } → 用統編查公司名稱（經濟部商業司公開資料，免金鑰）
// 金鑰：Netlify 環境變數 ANTHROPIC_API_KEY（只放 Netlify，不進 repo）
import Anthropic from '@anthropic-ai/sdk'
import { EXPENSE_CATEGORIES, CATEGORY_NAMES } from '../../src/utils/categories.js'

const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } })

// 只接受自己網站來的請求，避免別人拿這支函式燒 API 費用
const ALLOWED = [/^https:\/\/senselife-system\.netlify\.app$/, /^https:\/\/[a-z0-9-]+--senselife-system\.netlify\.app$/, /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/]

const CATEGORY_GUIDE = `科目只能從下面 14 個選一個（公司是文化活動／展覽／市集的專案公司，大部分支出是為了執行案件）：
${EXPENSE_CATEGORIES.map(([n, d]) => `- ${n}：${d}`).join('\n')}
判斷依據是「買了什麼」（品項明細、摘要），不是只看店名。例：在五金行買展板材料＝活動執行；在 3C 店買電腦＝設備器材、買傳輸線＝文具耗材；餐飲是活動現場用的＝活動執行。`

const CATEGORY_PROPS = {
  category: { type: 'string', enum: CATEGORY_NAMES, description: '依品項明細判斷的科目' },
  categoryReason: { type: 'string', description: '判斷理由，20 字以內，要提到是看哪些品項' },
  categorySure: { type: 'boolean', description: '明細清楚、科目有把握就 true；明細看不出用途就 false' },
}

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['kind', 'invoiceNo', 'date', 'amount', 'sellerName', 'sellerTaxId', 'buyerTaxId', 'summary', 'items', 'category', 'categoryReason', 'categorySure', 'uncertain'],
  properties: {
    kind: { type: 'string', enum: ['電子發票', '三聯式發票', '二聯式發票', '收銀機發票', '收據', '其他', '看不出來'] },
    invoiceNo: { type: 'string', description: '發票號碼，格式兩個英文字母＋8 位數字，例如 AB12345678；收據寫收據上的編號；沒有就空字串' },
    date: { type: 'string', description: '開立日期，西元 YYYY-MM-DD（民國年要加 1911）；看不出來就空字串' },
    amount: { type: 'integer', description: '總計金額（含稅），新台幣整數；看不出來填 0' },
    sellerName: { type: 'string', description: '賣方（開立人）名稱，照發票上印的寫' },
    sellerTaxId: { type: 'string', description: '賣方統一編號 8 碼；沒有就空字串' },
    buyerTaxId: { type: 'string', description: '買方統一編號 8 碼；沒有寫就空字串' },
    summary: { type: 'string', description: '品項摘要，30 字以內，例如「影印紙 5 包、碳粉」' },
    items: {
      type: 'array', description: '品項明細，照發票上的順序逐列列出；沒有明細就空陣列',
      items: {
        type: 'object', additionalProperties: false, required: ['name', 'qty', 'price', 'amount'],
        properties: {
          name: { type: 'string', description: '品名' },
          qty: { type: 'number', description: '數量；沒寫就 1' },
          price: { type: 'number', description: '單價；沒寫就 0' },
          amount: { type: 'number', description: '該列金額；沒寫就 數量×單價' },
        },
      },
    },
    ...CATEGORY_PROPS,
    uncertain: { type: 'array', items: { type: 'string', enum: ['invoiceNo', 'date', 'amount', 'sellerName', 'sellerTaxId', 'buyerTaxId', 'items'] }, description: '照片模糊、被遮住或自己沒把握的欄位' },
  },
}

const CLASSIFY_SCHEMA = { type: 'object', additionalProperties: false, required: ['category', 'categoryReason', 'categorySure'], properties: CATEGORY_PROPS }

const PROMPT = `這是一張台灣的發票或收據照片。請把欄位讀出來，照 JSON 格式回答。
規則：
- 只寫照片上真的看得到的內容，看不清楚的欄位不要猜，留空並列進 uncertain。
- 金額取「總計／合計」含稅金額。
- 品項明細逐列讀出品名、數量、單價、金額；看不清楚的列照樣列出並把 items 放進 uncertain。
- 日期換成西元 YYYY-MM-DD。
- 照片裡如果不是發票或收據，kind 填「其他」，其餘留空，科目填雜項支出、categorySure 填 false。

${CATEGORY_GUIDE}`

// 管理員訂的規則與改正過的例子（前端從 /appData/invoiceRules 組好帶上來）；優先於一般原則
const learned = body => {
  const t = String(body.rules || '').slice(0, 8000).trim()
  return t ? `\n\n以下是這家公司的管理員訂的規則，以及他親自改正過的例子。這些優先於上面的一般原則：遇到相同或類似的情況，一定要照這裡的科目判，不可以再判成被改掉的那個。\n${t}` : ''
}

async function ask(content, schema) {
  const client = new Anthropic()
  const res = await client.messages.create({
    model: 'claude-opus-5-5',
    max_tokens: 8000,
    output_config: { effort: 'low', format: { type: 'json_schema', schema } },
    messages: [{ role: 'user', content }],
  })
  if (res.stop_reason === 'refusal') throw Object.assign(new Error('無法辨識，請手動填寫'), { status: 422 })
  const text = res.content.filter(b => b.type === 'text').map(b => b.text).join('')
  try { return JSON.parse(text) } catch { throw Object.assign(new Error('辨識結果格式不對，請手動填寫'), { status: 502 }) }
}

export default async (req) => {
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405)
  const origin = req.headers.get('origin') || ''
  if (!ALLOWED.some(r => r.test(origin))) return json({ error: 'forbidden' }, 403)
  let body = {}
  try { body = await req.json() } catch {}

  // 統編查公司名稱
  if (body.lookupTaxId) {
    const id = String(body.lookupTaxId).replace(/\D/g, '')
    if (id.length !== 8) return json({ name: '' })
    try {
      const url = `https://data.gcis.nat.gov.tw/od/data/api/5F64D864-61CB-4D0D-8AD9-492047CC1EA6?$format=json&$filter=Business_Accounting_NO%20eq%20${id}&$skip=0&$top=1`
      const r = await fetch(url, { signal: AbortSignal.timeout(8000) })
      const j = await r.json().catch(() => [])
      return json({ name: (Array.isArray(j) && j[0]?.Company_Name) || '' })
    } catch { return json({ name: '' }) }
  }

  if (!process.env.ANTHROPIC_API_KEY) return json({ error: '系統還沒設定辨識金鑰（ANTHROPIC_API_KEY），請先手動填寫' }, 503)

  try {
    // 只判斷科目（QR 已讀到明細）
    if (body.classify) {
      const c = body.classify
      const items = (Array.isArray(c.items) ? c.items : []).slice(0, 60).map(i => `${String(i.name || '').slice(0, 60)} × ${Number(i.qty) || 0}，單價 ${Number(i.price) || 0}`)
      const text = `${CATEGORY_GUIDE}

${learned(body)}

這張發票：
賣方：${String(c.vendor || '（不明）').slice(0, 80)}
${items.length ? `品項明細：\n${items.join('\n')}` : `摘要：${String(c.summary || '（沒有明細）').slice(0, 200)}`}

請判斷科目，照 JSON 格式回答。`
      return json(await ask([{ type: 'text', text }], CLASSIFY_SCHEMA))
    }

    const image = String(body.image || '').replace(/^data:image\/\w+;base64,/, '')
    if (!image) return json({ error: '沒有照片' }, 400)
    if (image.length > 6_000_000) return json({ error: '照片太大' }, 413)
    const out = await ask([
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: image } },
      { type: 'text', text: PROMPT + learned(body) },
    ], SCHEMA)
    return json(out)
  } catch (err) {
    console.error('[invoice-ocr]', err)
    if (err.status === 422 || err.status === 502) return json({ error: err.message }, err.status)
    if (err instanceof Anthropic.AuthenticationError) return json({ error: '辨識金鑰無效，請通知管理員' }, 500)
    // API 額度用完：前端照樣讓員工送出（進待判讀），之後額度恢復按「重新判讀」，或在 Claude Code 用訂閱批次補（ops/invoice-pending.mjs）
    if (/credit balance is too low/i.test(String(err.message || ''))) return json({ error: 'AI 判讀暫停中（額度用完）', code: 'no_credit' }, 402)
    if (err instanceof Anthropic.RateLimitError) return json({ error: '辨識太頻繁，稍等一下再試' }, 429)
    return json({ error: String(err.message || err).slice(0, 200) }, 500)
  }
}
