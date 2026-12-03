// 用統編查公司名稱（經濟部商業司公開資料，免金鑰）。發票登錄 QR 讀到賣方統編時用。
// POST { lookupTaxId: '12345678' } → { name }
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } })
const ALLOWED = [/^https:\/\/senselife-system\.netlify\.app$/, /^https:\/\/[a-z0-9-]+--senselife-system\.netlify\.app$/, /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/]

export default async (req) => {
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405)
  if (!ALLOWED.some(r => r.test(req.headers.get('origin') || ''))) return json({ error: 'forbidden' }, 403)
  let body = {}
  try { body = await req.json() } catch {}
  const id = String(body.lookupTaxId || '').replace(/\D/g, '')
  if (id.length !== 8) return json({ name: '' })
  try {
    const url = `https://data.gcis.nat.gov.tw/od/data/api/5F64D864-61CB-4D0D-8AD9-492047CC1EA6?$format=json&$filter=Business_Accounting_NO%20eq%20${id}&$skip=0&$top=1`
    const r = await fetch(url, { signal: AbortSignal.timeout(8000) })
    const j = await r.json().catch(() => [])
    return json({ name: (Array.isArray(j) && j[0]?.Company_Name) || '' })
  } catch { return json({ name: '' }) }
}
