// Firebase 管理端存取（伺服器專用，無外部套件）：用服務帳號取得管理權限讀寫資料庫、簽發登入通行證
// 金鑰來源：Netlify 環境變數 FIREBASE_SA_JSON_B64（base64 的服務帳號 JSON）；本機維運腳本讀 ~/.config/senselife/firebase-sa.json
// 金鑰絕不進 repo（repo 是公開的）
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const DB = 'https://senselifemaker-default-rtdb.firebaseio.com'

let _sa = null
export function serviceAccount() {
  if (_sa) return _sa
  const b64 = process.env.FIREBASE_SA_JSON_B64
  if (b64) return (_sa = JSON.parse(Buffer.from(b64, 'base64').toString('utf8')))
  const local = path.join(os.homedir(), '.config', 'senselife', 'firebase-sa.json')
  if (fs.existsSync(local)) return (_sa = JSON.parse(fs.readFileSync(local, 'utf8')))
  throw new Error('缺 Firebase 服務帳號金鑰（FIREBASE_SA_JSON_B64 或 ~/.config/senselife/firebase-sa.json）')
}

const enc = o => Buffer.from(JSON.stringify(o)).toString('base64url')
const sign = (unsigned, key) => crypto.sign('RSA-SHA256', Buffer.from(unsigned), key).toString('base64url')

// 管理權限的 access token（略過資料庫規則）；快取到過期前 5 分鐘
let _tok = null
export async function adminToken() {
  if (_tok && _tok.exp > Date.now() + 300_000) return _tok.value
  const sa = serviceAccount()
  const now = Math.floor(Date.now() / 1000)
  const unsigned = `${enc({ alg: 'RS256', typ: 'JWT' })}.${enc({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/firebase.database https://www.googleapis.com/auth/userinfo.email', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 })}`
  const res = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${sign(unsigned, sa.private_key)}` }) })
  if (!res.ok) throw new Error(`取得管理權限失敗 ${res.status}`)
  const j = await res.json()
  _tok = { value: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 }
  return _tok.value
}

// 以管理權限讀寫（UTF-8 安全）。p 例：'/appData/expenses'（不用加 .json）
export async function dbGet(p) {
  const res = await fetch(`${DB}${p}.json`, { headers: { Authorization: `Bearer ${await adminToken()}` } })
  if (!res.ok) throw new Error(`讀取 ${p} 失敗 ${res.status}`)
  return res.json()
}
export async function dbWrite(method, p, body) {
  const res = await fetch(`${DB}${p}.json`, { method, headers: { Authorization: `Bearer ${await adminToken()}`, 'Content-Type': 'application/json; charset=utf-8' }, body: body == null ? undefined : Buffer.from(JSON.stringify(body), 'utf8') })
  if (!res.ok) throw new Error(`寫入 ${p} 失敗 ${res.status}`)
  return res.json().catch(() => null)
}

// 簽發 Firebase 登入通行證（custom token，1 小時內要拿去換正式登入）；claims 會出現在資料庫規則的 auth.token
export function customToken(uid, claims = {}) {
  const sa = serviceAccount()
  const now = Math.floor(Date.now() / 1000)
  const unsigned = `${enc({ alg: 'RS256', typ: 'JWT' })}.${enc({ iss: sa.client_email, sub: sa.client_email, aud: 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit', iat: now, exp: now + 3600, uid: String(uid), claims })}`
  return `${unsigned}.${sign(unsigned, sa.private_key)}`
}

// 密碼雜湊（scrypt）：存成 scrypt$<salt>$<hash>
export function hashPassword(pw) {
  const salt = crypto.randomBytes(16)
  return `scrypt$${salt.toString('base64url')}$${crypto.scryptSync(String(pw), salt, 32).toString('base64url')}`
}
export function verifyPassword(pw, stored) {
  const [k, s, h] = String(stored || '').split('$')
  if (k !== 'scrypt' || !s || !h) return false
  const a = crypto.scryptSync(String(pw), Buffer.from(s, 'base64url'), 32), b = Buffer.from(h, 'base64url')
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}
