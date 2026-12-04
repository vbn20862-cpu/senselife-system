// 共用：Firebase REST 讀寫（UTF-8 安全）
import https from 'node:https'
import { adminToken } from '../netlify/lib/fb-admin.mjs'
// 2026-12-04 資料庫規則上鎖後，維運腳本一律用服務帳號的管理權限（金鑰在 ~/.config/senselife/firebase-sa.json，不進 repo）

export const DB = 'https://senselifemaker-default-rtdb.firebaseio.com'

export async function fbGet(path) {
  const token = await adminToken()
  return new Promise((resolve, reject) => {
    https.get(`${DB}${path}`, { headers: { Authorization: `Bearer ${token}` } }, res => {
      const chunks = []
      res.on('data', c => chunks.push(c))
      res.on('end', () => {
        if (res.statusCode >= 300) return reject(new Error(`HTTP ${res.statusCode}: ${Buffer.concat(chunks).toString('utf8').slice(0, 200)}`))
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))) }
        catch (e) { reject(e) }
      })
    }).on('error', reject)
  })
}

export async function fbWrite(method, path, body) {
  const token = await adminToken()
  return new Promise((resolve, reject) => {
    const req = https.request(new URL(`${DB}${path}`), {
      method, headers: { 'Content-Type': 'application/json; charset=utf-8', Authorization: `Bearer ${token}` },
    }, res => {
      const chunks = []
      res.on('data', c => chunks.push(c))
      res.on('end', () => {
        const s = Buffer.concat(chunks).toString('utf8')
        res.statusCode < 300 ? resolve(s ? JSON.parse(s) : null) : reject(new Error(`HTTP ${res.statusCode}: ${s.slice(0, 200)}`))
      })
    })
    req.on('error', reject)
    if (body != null) req.write(Buffer.from(JSON.stringify(body), 'utf8'))
    req.end()
  })
}

export const arr = v => Array.isArray(v) ? v.filter(x => x != null) : Object.values(v || {})
export const todayStr = () => new Date().toLocaleDateString('sv-SE')
