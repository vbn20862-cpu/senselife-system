// 電子發票照片處理：讀左邊 QR code（財政部電子發票證明聯格式）、壓縮照片存檔供批次判讀
// 左 QR 前 53 碼：發票號(10) 民國日期 yyyMMdd(7) 隨機碼(4) 銷售額 16 進位(8) 總計含稅 16 進位(8) 買方統編(8) 賣方統編(8)
// 左 QR 第 78 碼起：:營業人自用區:品目總筆數:QR 內記載筆數:中文編碼(0=Big5 1=UTF-8 2=Base64):品名:數量:單價:品名:數量:單價…
// 右 QR 以「**」開頭，接續左 QR 放不下的品項（品名:數量:單價…）。
import jsQR from 'jsqr'
import { ref, set, get } from 'firebase/database'
import { db } from '../firebase'

export const COMPANY_TAX_ID = '56691879' // 深活共構有限公司統編（2026 勞動契約範本）

const LEFT_RE = /^([A-Z]{2}\d{8})(\d{7})([0-9A-Za-z]{4})([0-9a-fA-F]{8})([0-9a-fA-F]{8})(\d{8})(\d{8})/

// 依編碼參數把 QR 原始位元組轉成文字（jsQR 預設當 UTF-8／Latin-1 解，Big5 會變亂碼）
function decodeBytes(bytes, enc) {
  const u8 = Uint8Array.from(bytes || [])
  try {
    if (enc === '0') return new TextDecoder('big5').decode(u8)
    return new TextDecoder('utf-8').decode(u8)
  } catch { return '' }
}

// 左＋右 QR 的品項明細
export function parseItems(leftText, rightText) {
  const tail = String(leftText || '').slice(77)
  const parts = tail.split(':')
  // parts: ['', 自用區, 總筆數, QR內筆數, 編碼, 品名, 數量, 單價, ...]
  if (parts.length < 5) return { items: [], total: 0 }
  const total = parseInt(parts[2], 10) || 0
  const enc = parts[4]
  let rest = parts.slice(5).join(':')
  let right = String(rightText || '').replace(/^\*\*/, '')
  if (enc === '2') {
    const b64 = s => { try { return new TextDecoder('utf-8').decode(Uint8Array.from(atob(s.replace(/:+$/, '')), c => c.charCodeAt(0))) } catch { return '' } }
    rest = b64(rest); right = b64(right)
  }
  const tokens = (rest + (right ? (rest.endsWith(':') || !rest ? '' : ':') + right : '')).split(':').map(t => t.trim())
  const items = []
  for (let i = 0; i < tokens.length; i += 3) {
    const name = tokens[i]; if (!name) continue
    const qty = Number(tokens[i + 1]) || 0, price = Number(tokens[i + 2]) || 0
    items.push({ name, qty, price, amount: Math.round(qty * price * 100) / 100 })
  }
  return { items, total }
}

export function parseLeftQr(text) {
  const m = LEFT_RE.exec(String(text || '').trim())
  if (!m) return null
  const roc = m[2]
  const y = Number(roc.slice(0, 3)) + 1911, mo = roc.slice(3, 5), d = roc.slice(5, 7)
  return {
    receiptNo: m[1],
    date: `${y}-${mo}-${d}`,
    amount: parseInt(m[5], 16),
    buyerTaxId: m[6] === '00000000' ? '' : m[6],
    sellerTaxId: m[7],
  }
}

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => resolve({ img, url })
    img.onerror = reject
    img.src = url
  })
}

function draw(img, maxSide, crop) {
  const sx = crop ? crop.x : 0, sy = crop ? crop.y : 0
  const sw = crop ? crop.w : img.naturalWidth, sh = crop ? crop.h : img.naturalHeight
  const scale = Math.min(1, maxSide / Math.max(sw, sh))
  const c = document.createElement('canvas')
  c.width = Math.round(sw * scale); c.height = Math.round(sh * scale)
  const ctx = c.getContext('2d', { willReadFrequently: true })
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, c.width, c.height)
  return { c, ctx }
}

// 在一張圖裡找左 QR：找到右 QR（**開頭）或其他碼就塗白再找，最多 4 次
function scanCanvas(ctx, w, h) {
  let left = null, right = null
  for (let i = 0; i < 5; i++) {
    const data = ctx.getImageData(0, 0, w, h)
    const r = jsQR(data.data, w, h, { inversionAttempts: 'attemptBoth' })
    if (!r) break
    if (!left && parseLeftQr(r.data)) left = r
    else if (!right && /^\*\*/.test(r.data)) right = r
    if (left && right) break
    const p = r.location
    const xs = [p.topLeftCorner.x, p.topRightCorner.x, p.bottomLeftCorner.x, p.bottomRightCorner.x]
    const ys = [p.topLeftCorner.y, p.topRightCorner.y, p.bottomLeftCorner.y, p.bottomRightCorner.y]
    const pad = 6
    ctx.fillStyle = '#fff'
    ctx.fillRect(Math.min(...xs) - pad, Math.min(...ys) - pad, Math.max(...xs) - Math.min(...xs) + pad * 2, Math.max(...ys) - Math.min(...ys) + pad * 2)
  }
  if (!left) return null
  const head = parseLeftQr(left.data)
  const enc = String(left.data).slice(77).split(':')[4]
  const lText = enc === '0' ? decodeBytes(left.binaryData, '0') : left.data
  const rText = right ? (enc === '0' ? decodeBytes(right.binaryData, '0') : right.data) : ''
  const { items, total } = parseItems(lText, rText)
  return { ...head, items, itemTotal: total, rightFound: !!right }
}

// 讀一張照片：回傳 { qr: 解析結果或 null, jpeg: 壓縮後 base64（存檔供判讀）, thumb: 小圖 dataURL }
export async function readInvoicePhoto(file) {
  const { img, url } = await loadImage(file)
  try {
    let qr = null
    const W = img.naturalWidth, H = img.naturalHeight
    // 先整張（兩種解析度），再切左半、上半，QR 小的時候切塊比較讀得到
    const tries = [
      [1600, null], [2400, null],
      [1600, { x: 0, y: 0, w: Math.round(W * 0.6), h: H }],
      [1600, { x: 0, y: 0, w: W, h: Math.round(H * 0.6) }],
      [1600, { x: 0, y: Math.round(H * 0.3), w: W, h: Math.round(H * 0.7) }],
    ]
    for (const [side, crop] of tries) {
      const { c, ctx } = draw(img, side, crop)
      qr = scanCanvas(ctx, c.width, c.height)
      if (qr) break
    }
    const big = draw(img, 1400).c
    const jpeg = big.toDataURL('image/jpeg', 0.75).split(',')[1]
    const thumb = draw(img, 360).c.toDataURL('image/jpeg', 0.7)
    return { qr, jpeg, thumb }
  } finally {
    URL.revokeObjectURL(url)
  }
}

// 照片存到 /invoicePhotos/<帳目id>（不放 /appData，因為整個 appData 會被每台裝置訂閱，放照片會拖慢全站）
// 用途：留底，以及 AI 當下沒回應時，管理員在「待判讀」按「重新判讀」再送一次
export async function saveInvoicePhoto(expenseId, jpegBase64) {
  await set(ref(db, `invoicePhotos/${expenseId}`), { jpeg: jpegBase64, savedAt: new Date().toLocaleString('sv-SE') })
}

// 拍照即時判讀（Netlify 函式 invoice-ocr，用 ANTHROPIC_API_KEY）：讀欄位＋品項＋依明細判科目
export async function loadInvoicePhoto(expenseId) {
  const snap = await get(ref(db, `invoicePhotos/${expenseId}/jpeg`))
  return snap.val() || ''
}

export async function aiReadInvoice(jpegBase64, rules = '') {
  const r = await fetch('/.netlify/functions/invoice-ocr', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ image: jpegBase64, rules }),
  })
  const j = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(j.error || `辨識失敗（${r.status}）`)
  return j
}

// QR 已讀到明細時，只送文字判科目
export async function aiClassify({ vendor, items, summary }, rules = '') {
  const r = await fetch('/.netlify/functions/invoice-ocr', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ classify: { vendor, items, summary }, rules }),
  })
  const j = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(j.error || `科目判斷失敗（${r.status}）`)
  return j
}

export async function lookupCompanyName(taxId) {
  try {
    const r = await fetch('/.netlify/functions/company-name', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lookupTaxId: taxId }),
    })
    const j = await r.json().catch(() => ({}))
    return j.name || ''
  } catch { return '' }
}
