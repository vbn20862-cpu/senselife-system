// 把 /accounts 裡還是明文的密碼一次換成雜湊（scrypt）。資料庫規則上鎖、新版登入上線之後跑一次。
// 用法：node ops/hash-passwords.mjs（預覽）｜--fix（寫入，先自動備份）
import { fbGet, fbWrite } from './_fb.mjs'
import { hashPassword } from '../netlify/lib/fb-admin.mjs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'

const fix = process.argv.includes('--fix')
const raw = await fbGet('/accounts.json')
const list = Array.isArray(raw) ? raw.map((a, i) => [i, a]) : Object.entries(raw || {})
const todo = list.filter(([, a]) => a && a.password != null && !a.passwordHash)
console.log(`帳號 ${list.filter(([, a]) => a).length} 個，明文密碼 ${todo.length} 個：${todo.map(([, a]) => a.username).join('、') || '無'}`)
if (!fix || !todo.length) process.exit(0)
const b = spawnSync(process.execPath, [path.join(path.dirname(new URL(import.meta.url).pathname), 'backup.mjs')], { stdio: 'inherit' })
if (b.status !== 0) { console.error('備份失敗，不寫'); process.exit(1) }
for (const [k, a] of todo) await fbWrite('PATCH', `/accounts/${k}.json`, { passwordHash: hashPassword(a.password), password: null })
console.log('已全部換成雜湊')
