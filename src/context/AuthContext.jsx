import { createContext, useContext, useState, useEffect, useCallback } from 'react'
import { auth } from '../firebase'
import { onAuthStateChanged, signInWithCustomToken, signOut } from 'firebase/auth'

// 登入機制（2026-12-04 改）：
// - 帳號密碼送 Netlify 函式 auth-login 驗證（密碼在伺服器比對、存雜湊），通過後拿 Firebase 通行證登入
// - 資料庫規則靠 Firebase 的登入狀態認人；/accounts 只有伺服器讀得到，網頁不再下載帳密
// - 帳號管理（清單／新增／改密碼／刪除）走函式 accounts，只有管理員能用
// - 登入者的身分（role、姓名、員工編號）寫在通行證裡；改了角色或姓名要重新登入才會更新到規則
const AuthContext = createContext(null)

async function api(path, body, withAuth = true) {
  const headers = { 'Content-Type': 'application/json' }
  if (withAuth && auth.currentUser) headers.Authorization = `Bearer ${await auth.currentUser.getIdToken()}`
  const r = await fetch(`/.netlify/functions/${path}`, { method: 'POST', headers, body: JSON.stringify(body) })
  const j = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(j.error || `服務沒有回應（${r.status}）`)
  return j
}

export function AuthProvider({ children }) {
  const [accounts, setAccounts] = useState([])
  const [currentUser, setCurrentUser] = useState(null)
  const [authLoading, setAuthLoading] = useState(true)

  useEffect(() => onAuthStateChanged(auth, async (u) => {
    if (!u) { setCurrentUser(null); setAccounts([]); setAuthLoading(false); return }
    try {
      const c = (await u.getIdTokenResult()).claims
      if (!c.role) throw new Error('通行證沒有身分')
      setCurrentUser({ id: u.uid, username: c.un || '', name: c.dn || '', email: c.em || '', role: c.role, empId: c.empId || '' })
    } catch { await signOut(auth); setCurrentUser(null) }
    setAuthLoading(false)
  }), [])

  const isAdmin = currentUser?.role === 'admin'

  // 帳號清單：只有管理員抓得到（不含密碼）
  const refreshAccounts = useCallback(async () => {
    try { setAccounts((await api('accounts', { action: 'list' })).accounts || []) } catch (err) { console.error('帳號清單讀取失敗', err) }
  }, [])
  // 非管理員只看得到自己那筆（改自己的密碼用）
  useEffect(() => {
    if (isAdmin) refreshAccounts()
    else if (currentUser) setAccounts([{ id: currentUser.id, username: currentUser.username, name: currentUser.name, email: currentUser.email, role: currentUser.role }])
  }, [isAdmin, currentUser?.id, refreshAccounts]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── 登入：回傳 true／false；服務壞掉時丟錯 ──
  async function login(username, password) {
    let token
    try { token = (await api('auth-login', { username: username.trim(), password }, false)).token }
    catch (err) { if (/帳號或密碼/.test(err.message)) return false; throw err }
    await signInWithCustomToken(auth, token)
    localStorage.removeItem('auth_session') // 舊版留下的登入紀錄
    return true
  }

  function logout() { signOut(auth) }

  // ── 帳號 CRUD（管理員用）──
  // 介面維持同步回傳 { ok } / { error }（HR 頁沿用）：先在本機檢查、畫面先更新，再送伺服器；伺服器拒絕就提示並重抓
  const send = (body) => api('accounts', body).then(() => { if (isAdmin) refreshAccounts() }).catch(err => { alert(`帳號沒有存成功：${err.message}`); if (isAdmin) refreshAccounts() })

  function addAccount(data) {
    const username = String(data.username || '').trim()
    if (accounts.some(a => a.username === username)) return { error: '帳號名稱已存在' }
    const { password, ...rest } = data
    const draft = { ...rest, username, id: `user_${Date.now()}`, createdAt: new Date().toLocaleDateString('sv-SE') }
    setAccounts(list => [...list, draft])
    send({ action: 'add', account: { ...rest, username, password } })
    return { ok: true, account: draft }
  }

  function updateAccount(id, data) {
    if (data.username) {
      const dup = accounts.find(a => a.username === data.username.trim() && a.id !== id)
      if (dup) return { error: '帳號名稱已存在' }
    }
    const { password, ...shown } = data
    setAccounts(list => list.map(a => a.id === id ? { ...a, ...shown } : a))
    if (currentUser?.id === id) setCurrentUser(u => ({ ...u, ...(shown.name != null ? { name: shown.name } : {}), ...(shown.email != null ? { email: shown.email } : {}), ...(shown.username ? { username: shown.username.trim() } : {}) }))
    send({ action: 'update', id, updates: data })
    return { ok: true }
  }

  function deleteAccount(id) {
    if (id === 'admin_001') return { error: '無法刪除預設管理員帳號' }
    setAccounts(list => list.filter(a => a.id !== id))
    send({ action: 'delete', id })
    return { ok: true }
  }

  return (
    <AuthContext.Provider value={{
      currentUser, accounts, isAdmin, authLoading,
      login, logout,
      addAccount, updateAccount, deleteAccount,
    }}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  return useContext(AuthContext)
}
