// 登入（2026-12-04 鎖 Firebase 規則用）：帳號密碼在伺服器驗證，通過後簽發 Firebase 通行證（custom token）
// 前端拿通行證 signInWithCustomToken → 資料庫規則才認得「誰登入了」。/accounts 之後只有伺服器讀得到
// POST { username, password } → { token }
// 密碼：新帳號與改過的密碼存雜湊 passwordHash；舊資料的明文 password 仍可登入，由 ops/hash-passwords.mjs 一次全部換成雜湊
//（不在登入時順手換：規則上鎖前舊版網頁還在用明文比對，先換會讓人登不進去）
import { dbGet, customToken, verifyPassword } from '../lib/fb-admin.mjs'

const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } })
const ALLOWED = [/^https:\/\/senselife-system\.netlify\.app$/, /^https:\/\/[a-z0-9-]+--senselife-system\.netlify\.app$/, /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/]
const entries = v => Array.isArray(v) ? v.map((x, i) => [i, x]).filter(([, x]) => x) : Object.entries(v || {}).filter(([, x]) => x)

export default async (req) => {
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405)
  if (!ALLOWED.some(r => r.test(req.headers.get('origin') || ''))) return json({ error: 'forbidden' }, 403)
  let body = {}
  try { body = await req.json() } catch {}
  const username = String(body.username || '').trim(), password = String(body.password || '')
  if (!username || !password) return json({ error: '請輸入帳號與密碼' }, 400)
  try {
    const hit = entries(await dbGet('/accounts')).find(([, a]) => a.username === username)
    const acc = hit?.[1]
    const ok = !!acc && (acc.passwordHash ? verifyPassword(password, acc.passwordHash) : (acc.password != null && acc.password === password))
    if (!ok) { await new Promise(r => setTimeout(r, 400)); return json({ error: '帳號或密碼錯誤' }, 401) }
    // 員工編號：登入帳號的姓名＝員工姓名（薪資明細「只能看自己的」靠這個）
    const emp = entries(await dbGet('/appData/employees')).map(([, e]) => e).find(e => e.name === acc.name)
    // 自訂欄位避開 Firebase 保留字（name、email…）：dn 顯示名稱、un 帳號、em 信箱
    const token = customToken(acc.id, { role: acc.role || 'employee', dn: acc.name || '', un: acc.username, em: acc.email || '', empId: emp ? String(emp.id) : '' })
    return json({ token })
  } catch (err) {
    console.error('[auth-login]', err)
    return json({ error: '登入服務暫時有問題，請稍後再試' }, 500)
  }
}
