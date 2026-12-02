// 玉山匯款（批次預填單）：一次列很多筆匯款，按一次全部交給 Chrome 擴充功能「玉山預填單一鍵填入」，
// 它會在玉山「預約預填分行業務」逐張填好送出（收款銀行是玉山 → 本行轉帳表單；其他 → 跨行匯款表單）。
// 這一頁負責：選收款人（來自匯款帳戶）、金額、附言、關聯的應付款項，以及把結果記回系統。
// 網頁本身不能操作玉山的網站，所以一定要有擴充功能；沒裝會直接說，什麼都不記。
// 匯款人戶名／統編／電話／扣款帳號不經過公司系統，只存在擴充功能裡。
import { useEffect, useMemo, useRef, useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { useApp } from '../context/AppContext'
import { useAuth } from '../context/AuthContext'
import { E, useIsMobile } from '../styles/earth'
import Modal from '../components/Modal'
import BankBranchPicker, { findBank, findBranch } from '../components/finance/BankBranchPicker'

const DRAFT_KEY = 'esunRemitDraft'
const DAILY_LIMIT = 20 // 玉山預填系統：同一支手機一天最多 20 筆（從該站程式碼讀到，未實測）
const digits = s => (s || '').toString().replace(/\D/g, '')
const norm = s => String(s || '').toLowerCase().replace(/[\s　·˙・.]/g, '')
const money = n => `NT$${Math.round(Number(n) || 0).toLocaleString()}`
const nowStr = () => new Date().toLocaleString('sv-SE').slice(0, 16)
const newRow = (patch = {}) => ({ rid: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, accountId: '', payableId: '', amount: '', memo: '', comment: '', status: '', note: '', ...patch })
const MANUAL = '__manual' // 這一列的收款人是直接打的，資料在 row.manual；送出時存進匯款帳戶
const EMPTY_MANUAL = { name: '', bank: '', bankCode: '', branch: '', branchCode: '', account: '' }
const labelStyle = { fontSize: '12px', color: E.textSecond, display: 'block', marginBottom: '4px' }

// 交給擴充功能；回傳 { ok, error }
function sendToExtension(items) {
  return new Promise(resolve => {
    const reqId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const onMsg = e => {
      if (e.source !== window || e.data?.type !== 'ESUN_PREFILL_ACK' || e.data.reqId !== reqId) return
      cleanup(); resolve({ ok: !!e.data.ok, error: e.data.error || '' })
    }
    const timer = setTimeout(() => {
      cleanup()
      resolve({ ok: false, error: '這台電腦的 Chrome 沒有回應。請確認已安裝並啟用「玉山預填單一鍵填入」擴充功能，然後重新整理這一頁再試。' })
    }, 2500)
    function cleanup() { clearTimeout(timer); window.removeEventListener('message', onMsg) }
    window.addEventListener('message', onMsg)
    window.postMessage({ type: 'ESUN_PREFILL_REQUEST', reqId, items }, window.location.origin)
  })
}

export default function EsunRemit() {
  const { data, addItem, updateItem, logEdit } = useApp()
  const { currentUser } = useAuth()
  const mob = useIsMobile()
  const who = currentUser?.name || currentUser?.username || '未知'

  const accounts = useMemo(() => (data.bankAccounts || []).filter(Boolean), [data.bankAccounts])
  const pendingPayables = useMemo(() => (data.payables || []).filter(p => p && p.status === '待付'), [data.payables])

  const [banks, setBanks] = useState([])
  useEffect(() => { import('../data/banks.js').then(m => setBanks(m.BANKS)) }, [])

  const [rows, setRows] = useState(() => {
    try { const d = JSON.parse(localStorage.getItem(DRAFT_KEY)); if (Array.isArray(d) && d.length) return d } catch { /* 草稿壞了就重來 */ }
    return [newRow()]
  })
  useEffect(() => { localStorage.setItem(DRAFT_KEY, JSON.stringify(rows)) }, [rows])
  const setRow = (rid, patch) => setRows(rs => rs.map(r => r.rid === rid ? { ...r, ...patch } : r))

  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState(null) // { text, warn }
  const [showPayables, setShowPayables] = useState(false)
  const [picked, setPicked] = useState({})
  const [newPayee, setNewPayee] = useState(null) // { forRid, name, bank, bankCode, branch, branchCode, account }

  // 把一筆匯款帳戶解析成可以送出的資料；回傳 { ok, error, ... }
  const resolve = acc => {
    if (!acc) return { ok: false, error: '還沒選收款人' }
    if (acc.manual && !(acc.name || '').trim()) return { ok: false, error: '還沒填戶名' }
    const bank = findBank(banks, acc.bankCode || acc.bank)
    if (!bank) return { ok: false, error: acc.manual ? '還沒選銀行' : '這個帳戶的銀行對不到清單，請到「客戶與廠商 → 匯款帳戶」編輯，從選單選銀行' }
    const esun = bank.c === '808'
    const br = findBranch(bank, acc.branch)
    if (!esun && !br) return { ok: false, error: acc.manual ? '還沒選分行' : '這個帳戶沒有分行，請到「客戶與廠商 → 匯款帳戶」編輯，從選單選分行' }
    if (!digits(acc.account)) return { ok: false, error: acc.manual ? '還沒填帳號' : '這個帳戶沒有帳號' }
    return { ok: true, esun, bank: `${bank.c} ${bank.n}`, bankCode: bank.c, branch: br ? br[1] : '', branchCode: br ? br[0] : '', account: digits(acc.account) }
  }
  const accOf = r => r.accountId === MANUAL ? { ...EMPTY_MANUAL, ...r.manual, manual: true } : accounts.find(a => String(a.id) === String(r.accountId))
  const guessAccount = vendor => {
    const v = norm(vendor); if (!v) return null
    return accounts.find(b => norm(b.name) === v) || accounts.find(b => { const n = norm(b.name); return n && (n.includes(v) || v.includes(n)) }) || null
  }

  const total = rows.reduce((s, r) => s + (Number(r.amount) || 0), 0)
  const usable = rows.filter(r => r.accountId || r.amount)

  function addFromPayables() {
    const add = pendingPayables.filter(p => picked[p.id] && !rows.some(r => String(r.payableId) === String(p.id)))
      .map(p => newRow({ payableId: p.id, accountId: guessAccount(p.vendor)?.id ?? '', amount: String(Number(p.amount) || '') }))
    setRows(rs => [...rs.filter(r => r.accountId || r.amount || r.payableId), ...add])
    setPicked({}); setShowPayables(false)
  }

  function savePayee() {
    const p = newPayee
    if (!p.name.trim() || !digits(p.account) || !p.bankCode) return
    const id = Date.now()
    addItem('bankAccounts', { id, name: p.name.trim(), type: 'vendor', bank: p.bank, bankCode: p.bankCode, branch: p.branch || '', branchCode: p.branchCode || '', account: digits(p.account), note: '', updatedBy: who, updatedAt: nowStr() })
    logEdit({ user: who, action: '新增', entityType: '匯款帳戶', entityName: p.name.trim(), summary: `${p.bank} ${p.branch || ''}（玉山匯款頁）` })
    if (p.forRid) setRow(p.forRid, { accountId: id })
    setNewPayee(null)
  }

  async function sendAll() {
    setMessage(null)
    const list = rows.filter(r => r.accountId || r.amount || r.payableId)
    if (!list.length) { setMessage({ text: '還沒有任何一筆。', warn: true }); return }
    // 逐筆檢查，有問題的標在那一列，全部都對才送
    let bad = 0
    const items = []
    const checked = list.map(r => {
      const acc = accOf(r), res = resolve(acc)
      let err = ''
      if (!res.ok) err = res.error
      else if (!(Number(r.amount) > 0)) err = '還沒填金額'
      if (err) { bad++; return { ...r, status: '要修正', note: err } }
      items.push({
        data: { bank: res.bank, branch: res.branch, branchCode: res.branchCode, acct: res.account, payeeName: acc.name, amount: String(Number(r.amount)), memo: (r.memo || '').trim(), comment: (r.comment || '').trim() },
        ref: { rowId: r.rid, payableId: r.payableId || null },
      })
      return { ...r, status: '', note: '' }
    })
    setRows(checked)
    if (bad) { setMessage({ text: `有 ${bad} 筆要先修正（看每一列的紅字），全部都對才會送出。`, warn: true }); return }
    if (items.length > DAILY_LIMIT && !window.confirm(`玉山預填系統同一支手機一天最多 ${DAILY_LIMIT} 筆，這次有 ${items.length} 筆，超過的可能會被擋。還是要送嗎？`)) return

    setBusy(true)
    const r = await sendToExtension(items)
    setBusy(false)
    if (!r.ok) { setMessage({ text: r.error || '交給擴充功能時失敗，什麼都沒有記錄。', warn: true }); return }

    // 擴充功能收下了 → 記錄
    const at = nowStr()
    const final = checked.map((row, i) => {
      if (row.accountId !== MANUAL) return row
      const m = accOf(row), res = resolve(m)
      const have = accounts.find(a => digits(a.account) === res.account && (a.bankCode || '') === res.bankCode)
      const id = have ? have.id : Date.now() + i
      if (!have) addItem('bankAccounts', { id, name: m.name.trim(), type: 'vendor', bank: res.bank, bankCode: res.bankCode, branch: res.branch, branchCode: res.branchCode, account: res.account, note: '', updatedBy: who, updatedAt: at })
      const { manual, ...rest } = row
      return { ...rest, accountId: id, payeeName: m.name.trim() }
    })
    checked.forEach(row => {
      const acc = accOf(row), res = resolve(acc)
      // 匯款帳戶：只補缺的代號，不改你原本寫的銀行／分行名稱（直接打的那幾筆上面已經存好了）
      if (!acc.manual && ((acc.bankCode || '') !== res.bankCode || (acc.branchCode || '') !== res.branchCode)) {
        updateItem('bankAccounts', acc.id, { bank: acc.bank || res.bank, bankCode: res.bankCode, branch: acc.branch || res.branch, branchCode: res.branchCode, updatedBy: who, updatedAt: at })
      }
      // 應付款項：記下已送去預填（狀態仍是「待付」，去完銀行再按「標記已付」）
      if (row.payableId) {
        updateItem('payables', Number(row.payableId) || row.payableId, { esunPrefill: { at, by: who, status: '排隊中', form: res.esun ? '本行轉帳表單' : '跨行匯款表單', payee: acc.name, bank: res.bank, branch: res.branch, account: res.account, amount: Number(row.amount) }, updatedBy: who, updatedAt: at })
      }
    })
    const names = checked.map(row => (accOf(row).name || '').trim())
    logEdit({ user: who, action: '匯入玉山預填單', entityType: '玉山匯款', entityName: `${checked.length} 筆`, summary: `合計 ${money(total)}：${names.slice(0, 8).join('、')}${names.length > 8 ? '…' : ''}` })
    setRows(final.map(row => ({ ...row, status: '排隊中', note: '' })))
    setMessage({ text: `已交給擴充功能 ${checked.length} 筆。玉山網頁會自動一張一張填，這一頁請先不要關，狀態會更新在每一列。` })
  }

  // 擴充功能逐張回報 → 更新這一列與應付款項
  const rowsRef = useRef(rows); rowsRef.current = rows
  useEffect(() => {
    const onMsg = e => {
      if (e.source !== window || e.data?.type !== 'ESUN_PREFILL_RESULT') return
      const { ref, status, note } = e.data
      if (!ref?.rowId) return
      const row = rowsRef.current.find(r => r.rid === ref.rowId)
      if (!row) return
      setRow(row.rid, { status, note: note || '' })
      if (row.payableId) {
        const id = Number(row.payableId) || row.payableId
        const pay = (data.payables || []).find(p => p && p.id === id)
        if (pay?.esunPrefill && pay.esunPrefill.status !== status) updateItem('payables', id, { esunPrefill: { ...pay.esunPrefill, status, resultAt: nowStr() } })
      }
    }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
  }, [data.payables, updateItem])

  const statusColor = s => s === '已送出' ? '#2f7d4f' : (s === '要修正' || s === '沒送出') ? '#c04030' : E.textMuted
  const cell = { padding: mob ? '0' : '0 6px' }
  const grid = mob ? { display: 'flex', flexDirection: 'column', gap: '8px' } : { display: 'grid', gridTemplateColumns: '28px minmax(200px,2.2fr) 120px minmax(120px,1.2fr) minmax(130px,1.2fr) 32px', alignItems: 'start', gap: '0' }

  return (
    <div className="page-enter" style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <div>
        <h1 style={{ fontSize: '20px', fontWeight: 800, color: E.textPrimary, margin: 0 }}>玉山匯款</h1>
        <div style={{ fontSize: '13px', color: E.textMuted, marginTop: '4px' }}>
          把要匯的款項一次列好，按一次就全部填進玉山的預填單。收款銀行是玉山會用本行轉帳表單，其他銀行用跨行匯款表單。
        </div>
      </div>

      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
        <button onClick={() => setRows(rs => [...rs, newRow()])} style={{ ...E.btnPrimary, display: 'flex', alignItems: 'center', gap: '6px' }}><Plus size={15} />加一筆</button>
        <button onClick={() => setShowPayables(true)} style={{ ...E.btnPrimary, backgroundColor: '#fff', color: E.green, border: `1px solid ${E.green}` }}>從待付款項帶入（{pendingPayables.length}）</button>
        <button onClick={() => setNewPayee({ forRid: null, name: '', bank: '', bankCode: '', branch: '', branchCode: '', account: '' })} style={{ ...E.btnPrimary, backgroundColor: '#fff', color: E.green, border: `1px solid ${E.green}` }}>新收款人</button>
        <button onClick={() => { if (window.confirm('清空這張清單？（不會動到已記錄的資料）')) { setRows([newRow()]); setMessage(null) } }} style={{ ...E.btnPrimary, backgroundColor: '#fff', color: E.textMuted, border: '1px solid #e0d4c4', marginLeft: 'auto' }}>清空清單</button>
      </div>

      <div style={{ ...E.card, padding: mob ? '12px' : '14px 10px' }}>
        {!mob && (
          <div style={{ ...grid, fontSize: '11px', color: E.textMuted, fontWeight: 600, paddingBottom: '8px', borderBottom: '1px solid #eee2d2', marginBottom: '8px' }}>
            <div style={cell}>#</div><div style={cell}>收款人</div><div style={cell}>金額</div><div style={cell}>匯款附言</div><div style={cell}>狀態</div><div />
          </div>
        )}
        {rows.map((r, i) => {
          const acc = accOf(r), res = acc ? resolve(acc) : null
          const pay = r.payableId ? (data.payables || []).find(p => p && String(p.id) === String(r.payableId)) : null
          return (
            <div key={r.rid} style={{ ...grid, padding: '8px 0', borderBottom: i < rows.length - 1 ? '1px dashed #eee2d2' : 'none' }}>
              <div style={{ ...cell, fontSize: '12px', color: E.textMuted, paddingTop: '10px' }}>{i + 1}</div>
              <div style={cell}>
                <select aria-label={`第 ${i + 1} 筆收款人`} value={r.accountId} style={{ ...E.input, cursor: 'pointer' }}
                  onChange={e => setRow(r.rid, e.target.value === MANUAL ? { accountId: MANUAL, manual: r.manual || { ...EMPTY_MANUAL }, status: '', note: '' } : { accountId: e.target.value, status: '', note: '' })}>
                  <option value="">選收款人…</option>
                  <option value={MANUAL}>✎ 自己輸入…</option>
                  {/* 選項只顯示戶名本身（送去玉山的就是這個字）；廠商／員工只用分組標題區分 */}
                  {[['廠商', x => x.type !== 'employee'], ['員工', x => x.type === 'employee']].map(([label, test]) => (
                    <optgroup key={label} label={label}>
                      {accounts.filter(test).sort((x, y) => (x.name || '').localeCompare(y.name || '', 'zh-Hant')).map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
                    </optgroup>
                  ))}
                </select>
                {r.accountId === MANUAL && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '6px', padding: '10px', background: '#faf3e8', borderRadius: '10px' }}>
                    <div>
                      <label style={labelStyle} htmlFor={`m-${r.rid}-name`}>戶名</label>
                      <input id={`m-${r.rid}-name`} value={acc.name} onChange={e => setRow(r.rid, { manual: { ...r.manual, name: e.target.value }, status: '', note: '' })} style={E.input} />
                    </div>
                    <BankBranchPicker idPrefix={`m-${r.rid}`} value={acc} onChange={patch => setRows(rs => rs.map(x => x.rid === r.rid ? { ...x, manual: { ...x.manual, ...patch }, status: '', note: '' } : x))} />
                    <div>
                      <label style={labelStyle} htmlFor={`m-${r.rid}-acct`}>帳號</label>
                      <input id={`m-${r.rid}-acct`} inputMode="numeric" value={acc.account} onChange={e => setRow(r.rid, { manual: { ...r.manual, account: digits(e.target.value) }, status: '', note: '' })} style={E.input} />
                    </div>
                  </div>
                )}
                {acc && (
                  <div style={{ fontSize: '11px', color: res?.ok ? E.textMuted : '#c04030', marginTop: '3px' }}>
                    {res?.ok ? `${res.esun ? '本行' : '跨行'}｜${res.bank}${res.branch ? ' ' + res.branch : ''}｜${res.account}${acc.manual ? '　（送出時會存進匯款帳戶）' : ''}` : res?.error}
                  </div>
                )}
                {pay && <div style={{ fontSize: '11px', color: E.green, marginTop: '2px' }}>應付款項：{pay.vendor}{pay.serialNo ? ` · ${pay.serialNo}` : ''} · {money(pay.amount)}</div>}
              </div>
              <div style={cell}>
                <input aria-label={`第 ${i + 1} 筆金額`} inputMode="numeric" placeholder="金額" value={r.amount} style={{ ...E.input, textAlign: 'right' }}
                  onChange={e => setRow(r.rid, { amount: e.target.value.replace(/[^\d]/g, ''), status: '', note: '' })} />
              </div>
              <div style={cell}>
                <input aria-label={`第 ${i + 1} 筆附言`} placeholder={res?.esun ? '本行轉帳沒有附言' : '選填'} disabled={!!res?.esun} value={res?.esun ? '' : r.memo} style={E.input}
                  onChange={e => setRow(r.rid, { memo: e.target.value })} />
              </div>
              <div style={{ ...cell, fontSize: '12px', paddingTop: mob ? 0 : '9px', color: statusColor(r.status) }}>
                {r.status ? <b>{r.status}</b> : <span style={{ color: '#cbb9a4' }}>—</span>}
                {r.note && <div style={{ fontSize: '11px', marginTop: '2px', whiteSpace: 'pre-wrap' }}>{r.note}</div>}
              </div>
              <div style={{ paddingTop: mob ? 0 : '8px' }}>
                <button aria-label={`刪除第 ${i + 1} 筆`} onClick={() => setRows(rs => rs.length > 1 ? rs.filter(x => x.rid !== r.rid) : [newRow()])} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#d0b8a8' }}><Trash2 size={15} /></button>
              </div>
            </div>
          )
        })}
      </div>

      <div style={{ ...E.card, display: 'flex', alignItems: 'center', gap: '16px', flexWrap: 'wrap' }}>
        <div>
          <div style={{ fontSize: '11px', color: E.textMuted }}>共 {usable.length} 筆</div>
          <div style={{ fontSize: '20px', fontWeight: 800, color: E.textPrimary }}>{money(total)}</div>
        </div>
        <button onClick={sendAll} disabled={busy} style={{ ...E.btnPrimary, marginLeft: 'auto', padding: '12px 22px', fontSize: '15px', opacity: busy ? 0.6 : 1 }}>
          {busy ? '交給擴充功能中…' : `全部匯入玉山預填單（${usable.length} 筆）`}
        </button>
      </div>
      {message && <div role="status" style={{ fontSize: '13px', color: message.warn ? '#c04030' : '#2f7d4f', whiteSpace: 'pre-wrap' }}>{message.text}</div>}
      <div style={{ fontSize: '12px', color: E.textMuted }}>
        需要這台電腦的 Chrome 裝有「玉山預填單一鍵填入」擴充功能；匯款人戶名、統編、電話、扣款帳號與玉山登入用的手機號碼設定在擴充功能裡。清單會自動存在這台電腦，關掉頁面也還在。
      </div>

      {showPayables && (
        <Modal title="從待付款項帶入" onClose={() => setShowPayables(false)}>
          {pendingPayables.length === 0 ? <div style={{ fontSize: '13px', color: E.textMuted }}>目前沒有待付款項。</div> : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', maxHeight: '50vh', overflowY: 'auto' }}>
              {pendingPayables.slice().sort((a, b) => (a.dueDate || '').localeCompare(b.dueDate || '')).map(p => {
                const used = rows.some(r => String(r.payableId) === String(p.id))
                return (
                  <label key={p.id} style={{ display: 'flex', gap: '10px', alignItems: 'center', fontSize: '13px', opacity: used ? 0.45 : 1, cursor: used ? 'default' : 'pointer' }}>
                    <input type="checkbox" disabled={used} checked={!!picked[p.id]} onChange={e => setPicked(s => ({ ...s, [p.id]: e.target.checked }))} />
                    <span style={{ flex: 1 }}>{p.vendor}<span style={{ color: E.textMuted, fontSize: '11px' }}>　{p.dueDate || '未設應付日'}{used ? '　已在清單' : ''}{p.esunPrefill ? `　玉山：${p.esunPrefill.status}` : ''}</span></span>
                    <b>{money(p.amount)}</b>
                  </label>
                )
              })}
            </div>
          )}
          <div style={{ display: 'flex', gap: '8px', marginTop: '14px' }}>
            <button onClick={() => setPicked(Object.fromEntries(pendingPayables.filter(p => !rows.some(r => String(r.payableId) === String(p.id))).map(p => [p.id, true])))} style={{ ...E.btnPrimary, backgroundColor: '#fff', color: E.green, border: `1px solid ${E.green}` }}>全選</button>
            <button onClick={addFromPayables} style={{ ...E.btnPrimary, flex: 1 }}>帶入 {Object.values(picked).filter(Boolean).length} 筆</button>
          </div>
        </Modal>
      )}

      {newPayee && (
        <Modal title="新收款人（會存進匯款帳戶）" onClose={() => setNewPayee(null)}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <div>
              <label style={labelStyle} htmlFor="np-name">戶名 *</label>
              <input id="np-name" value={newPayee.name} onChange={e => setNewPayee(p => ({ ...p, name: e.target.value }))} style={E.input} />
            </div>
            <BankBranchPicker idPrefix="np" value={newPayee} onChange={patch => setNewPayee(p => ({ ...p, ...patch }))} />
            <div>
              <label style={labelStyle} htmlFor="np-acct">帳號 *</label>
              <input id="np-acct" inputMode="numeric" value={newPayee.account} onChange={e => setNewPayee(p => ({ ...p, account: e.target.value }))} style={E.input} />
            </div>
          </div>
          <button onClick={savePayee} disabled={!newPayee.name.trim() || !digits(newPayee.account) || !newPayee.bankCode}
            style={{ ...E.btnPrimary, marginTop: '16px', width: '100%', padding: '11px 0', opacity: (!newPayee.name.trim() || !digits(newPayee.account) || !newPayee.bankCode) ? 0.5 : 1 }}>存進匯款帳戶</button>
        </Modal>
      )}
    </div>
  )
}
