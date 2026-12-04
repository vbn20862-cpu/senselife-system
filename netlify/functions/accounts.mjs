// 帳號管理（/accounts 鎖起來後，網頁不能直接讀寫，改走這支）
// 一律要帶登入後的 Firebase ID token：Authorization: Bearer <idToken>
// POST { action: 'list' }                                   管理員 → 帳號清單（不含密碼）
// POST { action: 'add', account: { username, name, email, role, password } }   管理員
// POST { action: 'update', id, updates: { name, email, role, username, password } }  管理員；本人只能改自己的 name／email／password
// POST { action: 'delete', id }                             管理員（預設管理員 admin_001 不能刪）
import { dbGet, dbWrite, hashPassword } from '../lib/fb-admin.mjs'

const API_KEY = 'AIzaSyDyhe4L4Q0SFWox0XCdm1g2JZWtu-pQHLI' // Firebase 網頁公開金鑰（前端本來就有）
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } })
const list = v => Array.isArray(v) ? v.filter(Boolean) : Object.values(v || {}).filter(Boolean)
const pub = ({ password, passwordHash, ...a }) => a

// 驗證 ID token：請 Firebase 確認它有效，再讀裡面的身分（uid、role）
async function whoIs(req) {
  const t = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '')
  if (!t) return null
  const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${API_KEY}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken: t }) })
  if (!r.ok) return null
  try {
    const p = JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString('utf8'))
    return { uid: p.user_id || p.sub, role: p.role || 'employee' }
  } catch { return null }
}

export default async (req) => {
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405)
  const me = await whoIs(req)
  if (!me) return json({ error: '請重新登入' }, 401)
  const admin = me.role === 'admin'
  let body = {}
  try { body = await req.json() } catch {}
  try {
    const accounts = list(await dbGet('/accounts'))
    const save = next => dbWrite('PUT', '/accounts', next)

    if (body.action === 'list') {
      if (!admin) return json({ error: '只有管理員可以看帳號清單' }, 403)
      return json({ accounts: accounts.map(pub) })
    }
    if (body.action === 'add') {
      if (!admin) return json({ error: '只有管理員可以新增帳號' }, 403)
      const a = body.account || {}, username = String(a.username || '').trim()
      if (!username || !a.name || !a.password) return json({ error: '請填寫帳號、姓名及密碼' }, 400)
      if (accounts.some(x => x.username === username)) return json({ error: '帳號名稱已存在' }, 409)
      const acc = { id: `user_${Date.now()}`, username, name: String(a.name).trim(), email: a.email || '', role: a.role === 'admin' ? 'admin' : 'employee', passwordHash: hashPassword(a.password), createdAt: new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Taipei' }) }
      await save([...accounts, acc])
      return json({ ok: true, account: pub(acc) })
    }
    if (body.action === 'update') {
      const id = String(body.id || ''), u = body.updates || {}
      if (!admin && id !== me.uid) return json({ error: '只能改自己的帳號' }, 403)
      const cur = accounts.find(x => x.id === id)
      if (!cur) return json({ error: '找不到帳號' }, 404)
      const next = { ...cur }
      if (u.name != null) next.name = String(u.name).trim()
      if (u.email != null) next.email = String(u.email)
      if (admin && u.role != null) next.role = u.role === 'admin' ? 'admin' : (cur.role && cur.role !== 'admin' ? cur.role : 'employee')
      if (admin && u.username != null) {
        const un = String(u.username).trim()
        if (!un) return json({ error: '帳號名稱不能為空' }, 400)
        if (accounts.some(x => x.username === un && x.id !== id)) return json({ error: '帳號名稱已存在' }, 409)
        next.username = un
      }
      if (u.password) { next.passwordHash = hashPassword(u.password); delete next.password }
      await save(accounts.map(x => x.id === id ? next : x))
      return json({ ok: true, account: pub(next) })
    }
    if (body.action === 'delete') {
      if (!admin) return json({ error: '只有管理員可以刪除帳號' }, 403)
      if (body.id === 'admin_001') return json({ error: '無法刪除預設管理員帳號' }, 400)
      await save(accounts.filter(x => x.id !== body.id))
      return json({ ok: true })
    }
    return json({ error: '不認得的動作' }, 400)
  } catch (err) {
    console.error('[accounts]', err)
    return json({ error: '帳號服務暫時有問題，請稍後再試' }, 500)
  }
}
