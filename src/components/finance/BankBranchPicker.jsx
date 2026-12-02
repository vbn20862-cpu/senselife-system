import { useEffect, useMemo, useRef, useState } from 'react'
import { E } from '../../styles/earth'

// 銀行／分行選單：點一下展開清單選，清單上方可打代號、名稱篩選（清單來源見 src/data/banks.js）。
// 清單有 9 萬多字，用到才載入，不拖慢其他頁面。
// 寫回的欄位：bank「812 台新國際商業銀行」、bankCode、branch「屏東分行」、branchCode。
// 清單裡沒有的（例如手打的舊資料）照樣保留原字，不會被清掉。

const norm = s => (s || '').replace(/[\s　]/g, '').replace(/臺/g, '台').toLowerCase()
const strip = s => norm(s).replace(/股份有限公司|商業銀行|國際|銀行/g, '')
const bankLabel = b => `${b.c} ${b.n}`

export function findBank(banks, text) {
  const t = (text || '').trim()
  if (!t) return null
  const code = (t.match(/\d{3}/) || [])[0] || (/郵局|郵政/.test(t) ? '700' : '')
  if (code) { const b = banks.find(x => x.c === code); if (b) return b }
  const n = norm(t).replace(/\d|[()（）]/g, '')
  if (!n) return null
  const hits = banks.filter(x => norm(x.n).includes(n) || (strip(n).length > 1 && strip(x.n) === strip(n)))
  if (hits.length === 1) return hits[0]
  const exact = hits.filter(x => strip(x.n) === strip(n))
  return exact.length === 1 ? exact[0] : null
}

export function findBranch(bank, text) {
  const t = norm(text).replace(/^\d{4}-?/, '')
  if (!bank || !t) return null
  return bank.b.find(x => norm(x[1]) === t || norm(x[1]) === t + '分行') || null
}

const labelStyle = { fontSize: '12px', color: E.textSecond, display: 'block', marginBottom: '4px' }
const COMMON = ['808', '700', '004', '005', '006', '007', '008', '009', '012', '013', '017', '812', '822', '807', '803', '805', '050', '011']

// 自己做的下拉選單：點一下展開清單，上面可以打字篩選（瀏覽器內建的 datalist 在有些環境叫不出選單）
function SearchSelect({ id, text, placeholder, options, onPick, disabled, emptyHint }) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const wrap = useRef(null)
  const search = useRef(null)
  useEffect(() => {
    if (!open) return
    const off = e => { if (wrap.current && !wrap.current.contains(e.target)) setOpen(false) }
    document.addEventListener('mousedown', off)
    search.current?.focus()
    return () => document.removeEventListener('mousedown', off)
  }, [open])
  const nq = norm(q)
  const shown = nq ? options.filter(o => norm(o.label).includes(nq) || (o.alias && o.alias.includes(nq))) : options
  const pick = o => { onPick(o); setOpen(false); setQ('') }
  return (
    <div ref={wrap} style={{ position: 'relative' }}>
      <button type="button" id={id} disabled={disabled} aria-haspopup="listbox" aria-expanded={open}
        onClick={() => setOpen(v => !v)}
        style={{ ...E.input, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', textAlign: 'left', cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.55 : 1, width: '100%' }}>
        <span style={{ color: text ? E.textPrimary : '#b7a48f', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{text || placeholder}</span>
        <span aria-hidden="true" style={{ fontSize: '10px', color: E.textMuted }}>{open ? '▲' : '▼'}</span>
      </button>
      {open && (
        <div style={{ marginTop: '4px', background: '#fff', border: '1px solid #e0d4c4', borderRadius: '10px', boxShadow: '0 8px 28px rgba(60,30,0,.18)', overflow: 'hidden' }}>
          <input ref={search} value={q} onChange={e => setQ(e.target.value)} placeholder="打字篩選（代號或名稱）" aria-label="篩選選項"
            onKeyDown={e => { if (e.key === 'Enter' && shown[0]) { e.preventDefault(); pick(shown[0]) } if (e.key === 'Escape') setOpen(false) }}
            style={{ ...E.input, border: 'none', borderBottom: '1px solid #eee2d2', borderRadius: 0 }} />
          <div role="listbox" style={{ maxHeight: '240px', overflowY: 'auto' }}>
            {shown.length === 0 && <div style={{ padding: '10px 12px', fontSize: '13px', color: E.textMuted }}>{emptyHint || '沒有符合的選項'}</div>}
            {shown.map(o => (
              <div key={o.value} role="option" aria-selected={o.label === text} onClick={() => pick(o)}
                onMouseEnter={e => { e.currentTarget.style.background = '#f7efe4' }} onMouseLeave={e => { e.currentTarget.style.background = o.label === text ? '#fbf3e8' : '#fff' }}
                style={{ padding: '8px 12px', fontSize: '13px', cursor: 'pointer', color: E.textPrimary, background: o.label === text ? '#fbf3e8' : '#fff', borderTop: o.divider ? '1px solid #eee2d2' : 'none' }}>
                {o.label}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

// resolveKey：換了一筆資料時傳不同的值（例如帳戶 id），會把舊的手打寫法（「台新」「郵局」）自動對到清單、補上代號
export default function BankBranchPicker({ value, onChange, idPrefix = 'bank', resolveKey = '' }) {
  const [banks, setBanks] = useState([])
  useEffect(() => { import('../../data/banks.js').then(m => setBanks(m.BANKS)) }, [])

  const bank = findBank(banks, value.bankCode || value.bank)

  // 清單載入完、或換了一筆資料時做一次
  useEffect(() => {
    if (!banks.length) return
    const b = findBank(banks, value.bankCode || value.bank)
    if (!b) return
    const br = findBranch(b, value.branch)
    const patch = {}
    if (value.bankCode !== b.c || value.bank !== bankLabel(b)) { patch.bank = bankLabel(b); patch.bankCode = b.c }
    if (br && value.branchCode !== br[0]) { patch.branch = br[1]; patch.branchCode = br[0] }
    if (Object.keys(patch).length) onChange(patch)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [banks, resolveKey])

  // 常用的排前面，其餘照代號
  const bankOptions = useMemo(() => {
    const top = COMMON.map(c => banks.find(b => b.c === c)).filter(Boolean)
    const rest = banks.filter(b => !COMMON.includes(b.c))
    return [...top, ...rest].map((b, i) => ({ value: b.c, label: bankLabel(b), alias: b.c === '700' ? '郵局' : '', divider: i === top.length }))
  }, [banks])
  const branchOptions = useMemo(() => (bank ? bank.b.map(x => ({ value: x[0], label: x[1] })) : []), [bank])

  return (
    <>
      <div>
        <label style={labelStyle} htmlFor={`${idPrefix}-bank`}>銀行 / 郵局</label>
        <SearchSelect id={`${idPrefix}-bank`} text={bank ? bankLabel(bank) : (value.bank || '')} placeholder={banks.length ? '點一下選銀行' : '載入中…'} options={bankOptions}
          onPick={o => onChange({ bank: o.label, bankCode: o.value, branch: '', branchCode: '' })} />
        {!bank && value.bank && banks.length > 0 && <div style={{ fontSize: '11px', color: '#c04030', marginTop: '3px' }}>「{value.bank}」是舊的手打寫法，請從選單重選一次。</div>}
      </div>
      <div>
        <label style={labelStyle} htmlFor={`${idPrefix}-branch`}>分行</label>
        <SearchSelect id={`${idPrefix}-branch`} text={value.branch || ''} placeholder={bank ? '點一下選分行' : '先選銀行'} options={branchOptions} disabled={!bank}
          onPick={o => onChange({ branch: o.label, branchCode: o.value })} />
      </div>
    </>
  )
}
