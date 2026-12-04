// 發票登錄（2026-12-03 阿慶定）
// 流程：員工拍照（可一次選多張）→ 讀電子發票 QR（免費）帶出號碼／日期／金額／統編／品項，再請 AI 依明細判科目；
//   讀不到 QR 的整張送 AI 判讀（欄位＋品項＋科目）→ 員工核對、選案件、選誰付的 → 送出入帳（Netlify 函式 invoice-ocr，ANTHROPIC_API_KEY）
// 備援：AI 沒回應（金鑰沒設、斷線）時照樣可送出，標 aiPending（待判讀），照片存 /invoicePhotos/<id>，
//   管理員在「待判讀」分頁按「重新判讀」再送一次 AI（rejudge），或直接自己選科目；
//   API 額度用完時改用訂閱：在 Claude Code 說「判讀發票」（node ops/invoice-pending.mjs → 判讀 → node ops/invoice-apply.mjs）
// 老闆只看「有疑問」的（needsReview），紙本交給老闆後在這頁勾「已收紙本」（paperReceived）
// 帳目欄位沿用 expenses；新增：sellerTaxId、buyerTaxId、invoiceSource(qr|photo|manual)、invoiceSummary、invoiceItems、
// aiPending、pendingFields、hasPhoto、categoryBy、needsReview、reviewReasons、paperReceived、reviewedBy/At、paperBy/At
import { useMemo, useRef, useState } from 'react'
import { Camera, Check, Trash2, AlertTriangle, FileText } from 'lucide-react'
import { useApp } from '../context/AppContext'
import { useAuth } from '../context/AuthContext'
import { E, useIsMobile } from '../styles/earth'
import { readInvoicePhoto, saveInvoicePhoto, loadInvoicePhoto, aiReadInvoice, aiClassify, lookupCompanyName, COMPANY_TAX_ID } from '../utils/einvoice'
import { EXPENSE_CATEGORIES } from '../utils/categories'
import { makeFix, matchFix, rulesText } from '../utils/invoiceRules'

const normNo = s => { const n = String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); return n.length >= 6 ? n : '' }
const nowStr = () => new Date().toLocaleString('sv-SE').slice(0, 16)
const norm = s => String(s || '').replace(/\s|股份有限公司|有限公司|企業社|商行/g, '')
let seq = 0
const blank = () => ({ key: `k${Date.now()}${seq++}`, status: 'ready', source: 'manual', thumb: '', orig: {}, uncertain: [],
  date: '', receiptNo: '', amount: '', vendor: '', sellerTaxId: '', buyerTaxId: '', summary: '', lines: [], itemTotal: 0, jpeg: '', category: '', catReason: '', catSure: true, catBusy: false,
  project: '', payer: '', method: '現金', note: '', doubt: false, doubtNote: '', error: '' })

export default function InvoiceEntry() {
  const { data, addItem, updateItem, deleteItem, logEdit, generateSerial } = useApp()
  const { currentUser, isAdmin } = useAuth()
  const mob = useIsMobile()
  const who = currentUser?.name || currentUser?.username || '未知'
  const fileRef = useRef(null)
  const [items, setItems] = useState([])
  const [view, setView] = useState('entry')

  const expenses = useMemo(() => (data.expenses || []).filter(Boolean), [data.expenses])
  const projects = useMemo(() => (data.projects || []).filter(p => p && (p.status === '執行中' || p.status === '長期')), [data.projects])
  const reviewList = useMemo(() => expenses.filter(e => e.needsReview).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '')), [expenses])
  const paperList = useMemo(() => expenses.filter(e => e.invoiceSource && !e.paperReceived).sort((a, b) => (a.date || '').localeCompare(b.date || '')), [expenses])
  const aiList = useMemo(() => expenses.filter(e => e.aiPending).sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || '')), [expenses])
  const mineToday = useMemo(() => expenses.filter(e => e.invoiceSource && e.createdBy === who && (e.createdAt || '').startsWith(new Date().toLocaleDateString('sv-SE'))), [expenses, who])

  const rules = useMemo(() => (data.invoiceRules || []).filter(Boolean), [data.invoiceRules])
  const learnedText = useMemo(() => rulesText(rules), [rules])
  const [ruleDraft, setRuleDraft] = useState('')
  const [flash, setFlash] = useState('')
  const [rej, setRej] = useState({}) // 待判讀重新判讀的狀態：id → 'busy' | 錯誤訊息
  const staff = useMemo(() => (data.employees || []).filter(e => e && e.name && e.status !== '離職').map(e => e.name), [data.employees])
  const set = (key, patch) => setItems(list => list.map(x => x.key === key ? { ...x, ...patch } : x))

  // 同一家廠商上次記在哪個案件 → 自動帶入（員工可改）；科目不帶，統一依明細判讀
  function suggest(it) {
    const hit = [...expenses].reverse().find(e => (it.sellerTaxId && e.sellerTaxId === it.sellerTaxId) || (it.vendor && norm(e.vendor) && norm(e.vendor) === norm(it.vendor)))
    if (!hit) return {}
    return { vendor: it.vendor || hit.vendor, project: projects.some(p => p.id === hit.project) ? hit.project : '' }
  }

  async function onFiles(files) {
    const list = [...files].map(f => ({ f, it: { ...blank(), status: 'reading' } }))
    setItems(prev => [...list.map(x => x.it), ...prev])
    for (const { f, it } of list) {
      try {
        const { qr, jpeg, thumb } = await readInvoicePhoto(f)
        set(it.key, { thumb, jpeg })
        if (qr) {
          const known = [...expenses].reverse().find(e => e.sellerTaxId === qr.sellerTaxId)
          let vendor = known?.vendor || ''
          if (!vendor) vendor = await lookupCompanyName(qr.sellerTaxId)
          const { items: lines = [], itemTotal = 0, rightFound, ...head } = qr
          const base = { ...head, lines, itemTotal, amount: String(qr.amount), vendor, source: 'qr', orig: { ...head, amount: String(qr.amount) } }
          set(it.key, { ...base, ...suggest(base), status: 'ready' })
          classify(it.key, base)
        } else {
          set(it.key, { status: 'ai' })
          try {
            const r = await aiReadInvoice(jpeg, learnedText)
            const f2 = { receiptNo: r.invoiceNo || '', date: r.date || '', amount: r.amount ? String(r.amount) : '', vendor: r.sellerName || '', sellerTaxId: r.sellerTaxId || '', buyerTaxId: r.buyerTaxId || '', summary: r.summary || '' }
            const base = { ...f2, lines: (r.items || []).map(x => ({ name: x.name, qty: x.qty, price: x.price, amount: x.amount })), source: 'ai', orig: f2, uncertain: r.uncertain || [] }
            const fx = matchFix(rules, base)
            const cat = fx ? { category: fx.to, catReason: `照你改正過的（${fx.at.slice(0, 10)}${fx.why ? `：${fx.why}` : ''}）`, catSure: true } : r.category ? { category: r.category, catReason: `依明細：${r.categoryReason || ''}`, catSure: !!r.categorySure } : {}
            set(it.key, { ...base, ...suggest(base), ...cat, status: 'ready', error: r.kind === '其他' ? '這張看起來不是發票或收據，請確認' : '' })
          } catch (err) {
            // AI 沒回應：照樣可送出，之後批次判讀
            set(it.key, { status: 'ready', source: 'photo', aiError: String(err.message || err) })
          }
        }
      } catch (err) {
        set(it.key, { status: 'ready', source: 'manual', error: `${err.message || err}；請手動填寫` })
      }
    }
  }

  // 依品項明細／摘要請 AI 判科目；失敗就留空，送出後進待判讀
  async function classify(key, it) {
    const items = (it.lines || []).filter(l => String(l.name || '').trim())
    const fx = matchFix(rules, it)
    if (fx) { set(key, { category: fx.to, catReason: `照你改正過的（${fx.at.slice(0, 10)}${fx.why ? `：${fx.why}` : ''}）`, catSure: true }); return }
    if (!items.length && !it.summary) return
    set(key, { catBusy: true })
    try {
      const r = await aiClassify({ vendor: it.vendor, items, summary: it.summary }, learnedText)
      set(key, { category: r.category, catReason: `依明細：${r.categoryReason || ''}`, catSure: !!r.categorySure, catBusy: false })
    } catch (err) {
      set(key, { catBusy: false, catReason: `${err.message || err}，科目可自己選，或空著送出給管理員補` })
    }
  }

  function reasonsOf(it) {
    const r = []
    if (it.doubt) r.push(`員工註記：${it.doubtNote.trim() || '不確定'}`)
    if (it.buyerTaxId && it.buyerTaxId !== COMPANY_TAX_ID) r.push(`買方統編 ${it.buyerTaxId} 不是公司`)
    if (!it.buyerTaxId && (it.source === 'qr' || it.source === 'ai')) r.push('沒打公司統編')
    if (it.source === 'ai' && it.uncertain.length) r.push(`AI 沒把握：${it.uncertain.map(k => ({ invoiceNo: '發票號', date: '日期', amount: '金額', sellerName: '廠商', sellerTaxId: '賣方統編', buyerTaxId: '買方統編', items: '品項明細' }[k] || k)).join('、')}`)
    if (it.category && it.catReason.startsWith('依明細') && !it.catSure) r.push('AI 看明細判斷不出科目')
    if (it.source === 'qr') {
      const ch = [['receiptNo', '發票號'], ['date', '日期'], ['amount', '金額']].filter(([k]) => String(it[k]) !== String(it.orig[k])).map(([, l]) => l)
      if (ch.length) r.push(`改過 QR 讀到的${ch.join('、')}`)
    }
    if (!normNo(it.receiptNo) && it.source !== 'photo') r.push('沒有發票號碼')
    return r
  }

  function dupOf(it) {
    const no = normNo(it.receiptNo)
    if (!no) return null
    const e = expenses.find(x => normNo(x.receiptNo) === no)
    if (e) return `帳目已有（${e.vendor}｜${e.date}｜NT$${Number(e.amount).toLocaleString()}）`
    const r = (data.reimbursements || []).find(x => x && normNo(x.receiptNo) === no)
    if (r) return `已由 ${r.person} 的費用報支入帳（${r.serialNo || r.date}）`
    // 清單新的在上面：只擋後加的那張（它下面有同號的）
    const idx = items.findIndex(x => x.key === it.key)
    if (items.some((x, i) => i > idx && x.status !== 'saved' && normNo(x.receiptNo) === no)) return '這批裡有同一張'
    return null
  }

  async function save(it) {
    const amt = Number(it.amount)
    if (!it.project) { set(it.key, { error: '請選案件' }); return }
    if (!it.payer) { set(it.key, { error: '請選這筆錢是誰付的' }); return }
    const advance = it.payer !== '公司' // 員工代墊 → 同時記一筆「待還款」到費用報支
    if (advance && !amt) { set(it.key, { error: '代墊的要填金額（公司要還多少）' }); return }
    // AI 沒判讀到的照片（source photo）：欄位可空著，之後批次補；其餘一定要填
    if (it.source !== 'photo' && (!it.date || !it.vendor.trim() || !amt)) { set(it.key, { error: '日期、廠商、金額都要填' }); return }
    const dup = dupOf(it)
    if (dup) { set(it.key, { error: `⛔ 發票號碼重複：${dup}` }); return }
    const reasons = reasonsOf(it)
    const lines = (it.lines || []).filter(l => String(l.name || '').trim()).map(l => ({ name: String(l.name).trim(), qty: Number(l.qty) || 0, price: Number(l.price) || 0, amount: Number(l.amount) || Math.round((Number(l.qty) || 0) * (Number(l.price) || 0)) }))
    const summary = it.summary || lines.map(l => `${l.name}×${l.qty}`).join('、').slice(0, 60)
    const maxId = Math.max(0, ...expenses.map(e => /^slm26-(\d+)$/.exec(e?.id || '')).filter(Boolean).map(m => Number(m[1]))) + 1
    const id = `slm26-${String(maxId).padStart(3, '0')}`
    const pendingFields = [['date', '日期'], ['amount', '金額'], ['vendor', '廠商'], ['receiptNo', '發票號碼']].filter(([k]) => !String(it[k] || '').trim() || (k === 'amount' && !amt)).map(([, l]) => l)
    if (it.jpeg) {
      set(it.key, { status: 'saving', error: '' })
      try { await saveInvoicePhoto(id, it.jpeg) } catch (err) { set(it.key, { status: 'ready', error: `照片存檔失敗：${err.message || err}，請再按一次送出` }); return }
    }
    const serial = generateSerial()
    const date = it.date || new Date().toLocaleDateString('sv-SE')
    const rId = Date.now()
    if (advance) addItem('reimbursements', {
      id: rId, serialNo: serial, date, person: it.payer, vendor: it.vendor.trim() || '（待判讀）', project: it.project, amount: amt,
      description: summary || it.note || '發票登錄', method: it.method, receiptNo: it.receiptNo.trim().toUpperCase(), category: it.category || '', account: '',
      status: '待還款', source: 'invoice', linkedExpenseId: id, submittedAt: nowStr(), submittedBy: who,
    })
    addItem('expenses', {
      id, serialNo: serial, date, direction: '支出', project: it.project, category: it.category || '', categoryBy: it.category ? (it.catReason.startsWith('依明細') ? `AI ${it.catReason}` : it.catReason || '手動選') : '',
      amount: amt || 0, vendor: it.vendor.trim() || '（待判讀）', method: it.method, receiptNo: it.receiptNo.trim().toUpperCase(), noReceipt: false, noReceiptNote: '',
      note: [summary, it.note, advance ? `${it.payer} 代墊` : ''].filter(Boolean).join('；'), linkedSerial: '', paidBy: it.payer, ...(advance ? { linkedReimbursementId: rId } : {}),
      sellerTaxId: it.sellerTaxId, buyerTaxId: it.buyerTaxId, invoiceSource: it.source, invoiceSummary: summary, invoiceItems: lines,
      aiPending: !it.category || (it.source === 'photo' && pendingFields.length > 0), pendingFields: it.source === 'photo' || !it.category ? pendingFields : [], hasPhoto: !!it.jpeg,
      needsReview: reasons.length > 0, reviewReasons: reasons, paperReceived: false,
      createdBy: who, createdAt: nowStr(),
    })
    logEdit({ user: who, action: '新增', entityType: '帳目', entityName: it.vendor.trim(), summary: `發票登錄 ${it.project} ${amt ? `NT$${amt.toLocaleString()}` : '金額待判讀'}${advance ? `（${it.payer} 代墊，待還款）` : ''}${reasons.length ? '（待審核）' : ''}` })
    set(it.key, { status: 'saved', error: '', savedReasons: reasons })
  }

  function approve(e) {
    updateItem('expenses', e.id, { needsReview: false, reviewedBy: who, reviewedAt: nowStr() })
    logEdit({ user: who, action: '審核通過', entityType: '帳目', entityName: e.vendor, summary: `${e.receiptNo || ''} NT$${Number(e.amount).toLocaleString()}` })
  }
  // 管理員改科目 → 記成「改正例子」，之後 AI 判讀都會帶著（同一家同樣品項直接照改）
  function recat(e, to) {
    if (!to || to === e.category) return
    // 有些瀏覽器（內嵌面板）不支援 prompt，會直接丟錯 → 當成沒填理由照樣改
    let why = ''
    try { why = window.prompt(`把「${e.vendor}」從「${e.category || '未定'}」改成「${to}」。\n為什麼？（會教給 AI，之後類似的照這樣判；可留空）`) } catch { why = '' }
    if (why === null) return
    // 管理員親自改了科目＝這筆已審過，直接離開待審核／待判讀
    updateItem('expenses', e.id, { category: to, categoryBy: `管理員改正${why.trim() ? `：${why.trim()}` : ''}`, aiPending: false, needsReview: false, reviewedBy: who, reviewedAt: nowStr() })
    if (e.linkedReimbursementId) updateItem('reimbursements', e.linkedReimbursementId, { category: to })
    addItem('invoiceRules', makeFix(e, e.category, to, why, who))
    logEdit({ user: who, action: '改正科目', entityType: '帳目', entityName: e.vendor, summary: `${e.category || '未定'} → ${to}（已教給 AI）` })
    setFlash(`已把「${e.vendor}」改成「${to}」，並記進判讀規則`)
    setTimeout(() => setFlash(''), 5000)
  }
  // 待判讀的帳目再送一次 AI：缺欄位的（source photo）整張照片重讀，其餘只依明細判科目
  async function rejudge(e) {
    setRej(m => ({ ...m, [e.id]: 'busy' }))
    try {
      const patch = { aiPending: false, pendingFields: [] }
      const reasons = [...(e.reviewReasons || [])]
      const fx = matchFix(rules, e)
      if (e.invoiceSource === 'photo' && e.hasPhoto) {
        const jpeg = await loadInvoicePhoto(e.id)
        if (!jpeg) throw new Error('找不到照片，請到帳目頁手動補')
        const r = await aiReadInvoice(jpeg, learnedText)
        const miss = e.pendingFields || []
        if (miss.includes('日期') && r.date) patch.date = r.date
        if (miss.includes('廠商') && r.sellerName) patch.vendor = r.sellerName
        if (miss.includes('發票號碼') && r.invoiceNo) patch.receiptNo = String(r.invoiceNo).toUpperCase()
        if (miss.includes('金額') && r.amount) patch.amount = r.amount
        // 代墊的金額是員工填的欠款數字，照片不同不改，丟待審核
        if (e.linkedReimbursementId && r.amount && Number(e.amount) > 0 && r.amount !== Number(e.amount)) reasons.push(`代墊金額 ${e.amount} 跟照片 ${r.amount} 不同（未改）`)
        if (!e.sellerTaxId && r.sellerTaxId) patch.sellerTaxId = r.sellerTaxId
        if (!e.buyerTaxId && r.buyerTaxId) patch.buyerTaxId = r.buyerTaxId
        if (!(e.invoiceItems || []).length && (r.items || []).length) patch.invoiceItems = r.items
        if (!e.invoiceSummary && r.summary) { patch.invoiceSummary = r.summary; if (!e.note) patch.note = r.summary }
        patch.invoiceSource = 'ai'
        if ((r.uncertain || []).length) reasons.push('AI 重新判讀仍有欄位沒把握')
        const still = ['日期', '廠商', '金額'].filter(l => miss.includes(l) && patch[{ 日期: 'date', 廠商: 'vendor', 金額: 'amount' }[l]] == null)
        if (still.length) reasons.push(`還缺 ${still.join('、')}`)
        const buyer = patch.buyerTaxId || e.buyerTaxId
        if (buyer && buyer !== COMPANY_TAX_ID) reasons.push(`買方統編 ${buyer} 不是公司`)
        const no = normNo(patch.receiptNo)
        if (no && expenses.some(x => x.id !== e.id && normNo(x.receiptNo) === no)) reasons.push(`發票號碼 ${no} 跟其他帳目重複`)
        if (!e.category) {
          patch.category = fx ? fx.to : r.category
          patch.categoryBy = fx ? '照管理員改正過的' : `AI 依明細：${r.categoryReason || ''}`
          if (!fx && !r.categorySure) reasons.push('AI 看明細判斷不出科目')
        }
      } else if (!e.category) {
        if (fx) { patch.category = fx.to; patch.categoryBy = '照管理員改正過的' }
        else {
          const r = await aiClassify({ vendor: e.vendor, items: e.invoiceItems || [], summary: e.invoiceSummary || e.note }, learnedText)
          patch.category = r.category; patch.categoryBy = `AI 依明細：${r.categoryReason || ''}`
          if (!r.categorySure) reasons.push('AI 看明細判斷不出科目')
        }
      }
      const uniq = [...new Set(reasons)]
      if (uniq.length > (e.reviewReasons || []).length) { patch.needsReview = true; patch.reviewReasons = uniq }
      updateItem('expenses', e.id, patch)
      if (e.linkedReimbursementId) updateItem('reimbursements', e.linkedReimbursementId, { ...(patch.category ? { category: patch.category } : {}), ...(patch.vendor ? { vendor: patch.vendor } : {}), ...(patch.receiptNo ? { receiptNo: patch.receiptNo } : {}) })
      setRej(m => { const n = { ...m }; delete n[e.id]; return n })
    } catch (err) {
      setRej(m => ({ ...m, [e.id]: `沒判讀成功：${err.message || err}` }))
    }
  }
  function addRule() {
    const text = ruleDraft.trim()
    if (!text) return
    addItem('invoiceRules', { id: Date.now(), type: 'rule', text, by: who, at: nowStr() })
    setRuleDraft('')
  }
  function paperIn(e) {
    updateItem('expenses', e.id, { paperReceived: true, paperBy: who, paperAt: nowStr() })
  }

  const label = { fontSize: '11px', color: E.textSecond, display: 'block', marginBottom: '3px' }
  const inp = { ...E.input, padding: '7px 9px', fontSize: '13px' }
  const pill = (t, bg, c) => <span style={{ fontSize: '11px', padding: '2px 8px', borderRadius: '999px', background: bg, color: c, fontWeight: 600, whiteSpace: 'nowrap' }}>{t}</span>
  const projName = id => projects.find(p => p.id === id)?.name || (data.projects || []).find(p => p?.id === id)?.name || id

  const pending = items.filter(x => x.status !== 'saved')
  const TABS = [['entry', '登錄發票'], ...(isAdmin ? [['ai', `待判讀（${aiList.length}）`], ['review', `待審核（${reviewList.length}）`], ['paper', `紙本未收（${paperList.length}）`], ['rules', `判讀規則（${rules.length}）`]] : [])]

  return (
    <div className="page-enter" style={{ display: 'flex', flexDirection: 'column', gap: '14px', maxWidth: '980px' }}>
      <div>
        <h1 style={{ fontSize: '22px', fontWeight: 700, color: E.textPrimary, margin: 0 }}>發票登錄</h1>
        <div style={{ fontSize: '12px', color: E.textSecond, marginTop: '4px' }}>拍發票（可一次選多張）→ 系統自動讀出號碼、日期、金額、品項並建議科目 → 你核對、選案件和誰付的 → 送出就入帳。紙本記得交給管理員。</div>
      </div>

      {TABS.length > 1 && (
        <div style={{ display: 'flex', gap: '4px', background: E.cardBg, borderRadius: '12px', padding: '4px', border: `1px solid ${E.cardBorder}`, overflowX: 'auto', whiteSpace: 'nowrap' }}>
          {TABS.map(([k, l]) => <button key={k} onClick={() => setView(k)} style={{ ...E.tab(view === k), flexShrink: 0 }}>{l}</button>)}
        </div>
      )}

      {flash && <div style={{ ...E.card, padding: '8px 14px', fontSize: '13px', color: '#3a6d31', background: '#f3f8ef', display: 'flex', alignItems: 'center', gap: '6px' }}><Check size={14} />{flash}</div>}

      {view === 'entry' && <>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <button onClick={() => fileRef.current?.click()} style={{ ...E.btnPrimary, display: 'flex', alignItems: 'center', gap: '8px', padding: '12px 20px', fontSize: '15px' }}><Camera size={18} />拍照／選照片</button>
          <button onClick={() => setItems(p => [blank(), ...p])} style={{ ...E.btnGhost, display: 'flex', alignItems: 'center', gap: '6px' }}><FileText size={15} />手動輸入一張</button>
          <input ref={fileRef} type="file" accept="image/*" multiple style={{ display: 'none' }} onChange={e => { if (e.target.files?.length) onFiles(e.target.files); e.target.value = '' }} />
        </div>

        {items.map(it => {
          const dup = it.status !== 'saved' && dupOf(it)
          const reasons = it.status === 'saved' ? (it.savedReasons || []) : reasonsOf(it)
          if (it.status === 'saved') return (
            <div key={it.key} style={{ ...E.card, padding: '10px 14px', display: 'flex', alignItems: 'center', gap: '10px', background: '#f3f8ef' }}>
              <Check size={16} style={{ color: '#3a6d31' }} />
              <span style={{ fontSize: '13px', color: E.textPrimary }}>已送出：{it.vendor || '（待判讀）'}｜{it.receiptNo || '號碼待判讀'}｜{Number(it.amount) ? `NT$${Number(it.amount).toLocaleString()}` : '金額待判讀'}｜{projName(it.project)}{it.payer && it.payer !== '公司' ? `｜${it.payer} 代墊，待還款` : ''}</span>
              {reasons.length > 0 && pill('待管理員審核', '#fff1d6', '#8a5a00')}
            </div>
          )
          return (
            <div key={it.key} style={{ ...E.card, padding: '14px', display: 'grid', gridTemplateColumns: mob ? '1fr' : '150px 1fr', gap: '14px' }}>
              <div>
                {it.thumb ? <img src={it.thumb} alt="" style={{ width: '100%', borderRadius: '8px', border: `1px solid ${E.cardBorder}` }} /> : <div style={{ height: '80px', borderRadius: '8px', background: E.sandLight, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '12px', color: E.textMuted }}>{it.status === 'reading' ? '讀取中…' : '手動輸入'}</div>}
                <div style={{ marginTop: '6px', display: 'flex', gap: '4px', flexWrap: 'wrap' }}>
                  {it.status === 'reading' && pill('讀取照片…', E.sandLight, E.textSecond)}
                  {it.status === 'saving' && pill('存照片中…', E.sandLight, E.textSecond)}
                  {it.status === 'ready' && it.source === 'qr' && pill('QR 讀取 ✓', '#e3f0dd', '#3a6d31')}
                  {it.status === 'ai' && pill('AI 判讀中…', E.sandLight, E.textSecond)}
                  {it.status === 'ready' && it.source === 'ai' && pill('AI 判讀，請核對', '#fff1d6', '#8a5a00')}
                  {it.status === 'ready' && it.source === 'photo' && pill('沒判讀到', '#fff1d6', '#8a5a00')}
                </div>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', opacity: it.status === 'ready' ? 1 : 0.5, pointerEvents: it.status === 'ready' ? 'auto' : 'none' }}>
                <div style={{ display: 'grid', gridTemplateColumns: mob ? '1fr 1fr' : '130px 150px 110px 1fr', gap: '8px' }}>
                  <div><label style={label}>日期</label><input type="date" value={it.date} onChange={e => set(it.key, { date: e.target.value })} style={inp} /></div>
                  <div><label style={label}>發票號碼</label><input value={it.receiptNo} onChange={e => set(it.key, { receiptNo: e.target.value })} placeholder="AB12345678" style={{ ...inp, ...(dup ? { borderColor: '#c0202a' } : {}) }} /></div>
                  <div><label style={label}>金額（含稅）</label><input type="number" value={it.amount} onChange={e => set(it.key, { amount: e.target.value })} style={inp} /></div>
                  <div><label style={label}>廠商</label><input value={it.vendor} onChange={e => set(it.key, { vendor: e.target.value })} placeholder="賣方名稱" style={inp} /></div>
                </div>
                {it.source === 'photo' && <div style={{ fontSize: '12px', color: '#8a5a00' }}>這張現在沒判讀到{it.aiError ? `（${it.aiError}）` : ''}。看得清楚的欄位請先填，空著也可以送出，管理員之後會照照片補上。</div>}
                <div style={{ display: 'grid', gridTemplateColumns: mob ? '1fr' : '2fr 1.4fr 1fr 110px', gap: '8px' }}>
                  <div><label style={label}>案件 *</label>
                    <select value={it.project} onChange={e => set(it.key, { project: e.target.value })} style={inp}>
                      <option value="">— 請選擇 —</option>
                      {projects.map(p => <option key={p.id} value={p.id}>{p.id}｜{p.name}</option>)}
                    </select></div>
                  <div><label style={label}>科目{it.catBusy ? '（判斷中…）' : ''}</label>
                    <select value={it.category} onChange={e => set(it.key, { category: e.target.value, catReason: e.target.value ? '手動選' : '', catSure: true })} style={inp}>
                      <option value="">— 不確定，給管理員判 —</option>
                      {EXPENSE_CATEGORIES.map(([n, d]) => <option key={n} value={n}>{n}（{d}）</option>)}
                    </select></div>
                  <div><label style={label}>誰付的 *</label>
                    <select value={it.payer} onChange={e => set(it.key, { payer: e.target.value })} style={inp}>
                      <option value="">— 請選擇 —</option>
                      <option value="公司">公司付（公司的錢／公司卡）</option>
                      {staff.map(n => <option key={n} value={n}>{n} 代墊</option>)}
                    </select></div>
                  <div><label style={label}>付款方式</label>
                    <select value={it.method} onChange={e => set(it.key, { method: e.target.value })} style={inp}>{['現金', '轉帳', '信用卡', '支票'].map(m => <option key={m}>{m}</option>)}</select></div>
                </div>
                <div style={{ fontSize: '11px', color: E.textMuted }}>
                  {it.sellerTaxId && `賣方統編 ${it.sellerTaxId}　`}{it.buyerTaxId ? `買方統編 ${it.buyerTaxId}${it.buyerTaxId === COMPANY_TAX_ID ? '（公司）' : ''}` : (it.source === 'qr' ? '沒有買方統編' : '')}{it.summary && `　品項：${it.summary}`}
                </div>
                <LinesTable it={it} onChange={lines => set(it.key, { lines })} inp={inp} />
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', fontSize: '11px', color: it.catSure ? E.textMuted : '#8a5a00' }}>
                  {it.catReason && <span>科目：{it.category || '—'}｜{it.catReason}{it.category && !it.catSure ? '（沒把握，請確認）' : ''}</span>}
                  {(it.lines || []).some(l => String(l.name || '').trim()) && <button type="button" disabled={it.catBusy} onClick={() => classify(it.key, it)} style={{ ...E.btnGhost, padding: '2px 10px', fontSize: '11px' }}>依明細重新判斷科目</button>}
                </div>
                <input value={it.note} onChange={e => set(it.key, { note: e.target.value })} placeholder="備註（選填）" style={inp} />
                <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: E.textSecond, cursor: 'pointer' }}>
                  <input type="checkbox" checked={it.doubt} onChange={e => set(it.key, { doubt: e.target.checked })} /> 我不確定，請管理員看一下
                </label>
                {it.doubt && <input value={it.doubtNote} onChange={e => set(it.key, { doubtNote: e.target.value })} placeholder="哪裡不確定？例：不知道算哪個案子" style={inp} />}
                {it.payer && it.payer !== '公司' && <div style={{ fontSize: '12px', color: E.textSecond }}>送出後會記一筆「公司要還 {it.payer} NT${Number(it.amount || 0).toLocaleString()}」到費用報支的待還款。</div>}
                {dup && <div style={{ fontSize: '12px', color: '#c0202a', fontWeight: 600 }}>⛔ 發票號碼重複：{dup}</div>}
                {!dup && reasons.length > 0 && <div style={{ fontSize: '12px', color: '#8a5a00', display: 'flex', gap: '6px' }}><AlertTriangle size={14} style={{ flexShrink: 0, marginTop: '1px' }} />送出後會請管理員審核：{reasons.join('；')}</div>}
                {it.error && <div style={{ fontSize: '12px', color: '#c0202a' }}>{it.error}</div>}
                <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
                  <button onClick={() => setItems(p => p.filter(x => x.key !== it.key))} style={{ ...E.btnGhost, display: 'flex', alignItems: 'center', gap: '4px', fontSize: '12px' }}><Trash2 size={13} />不要這張</button>
                  <button onClick={() => save(it)} disabled={!!dup} style={{ ...E.btnPrimary, opacity: dup ? 0.5 : 1 }}>送出</button>
                </div>
              </div>
            </div>
          )
        })}

        {!items.length && <div style={{ ...E.card, textAlign: 'center', color: E.textMuted, fontSize: '13px', padding: '28px' }}>按「拍照／選照片」開始。電子發票會讀左邊的 QR code；舊式、手寫發票或收據由 AI 判讀，請核對後再送出。</div>}
        {pending.length === 0 && mineToday.length > 0 && <div style={{ fontSize: '12px', color: E.textSecond }}>你今天已登錄 {mineToday.length} 張。</div>}
      </>}

      {view === 'ai' && isAdmin && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <div style={{ ...E.card, padding: '12px 14px', fontSize: '12px', color: E.textSecond, lineHeight: 1.7, display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
            <span style={{ flex: '1 1 260px' }}>這些是 AI 當下沒判出來（斷線、額度）或員工選「不確定」的。按「重新判讀」再送一次 AI，或直接自己選科目。API 額度用完時「重新判讀」也會失敗，這時在電腦的 Claude Code 說「<b>判讀發票</b>」，改用訂閱一次補完。</span>
            {aiList.length > 1 && <button onClick={async () => { for (const e of aiList) await rejudge(e) }} disabled={Object.values(rej).some(v => v === 'busy')} style={{ ...E.btnPrimary, fontSize: '12px' }}>全部重新判讀</button>}
          </div>
          {!aiList.length && <div style={{ ...E.card, textAlign: 'center', color: E.textMuted, fontSize: '13px', padding: '28px' }}>沒有待判讀的發票</div>}
          {aiList.map(e => (
            <div key={e.id} style={{ ...E.card, padding: '10px 14px', display: 'flex', gap: '10px', alignItems: 'flex-start', flexWrap: 'wrap' }}>
              <div style={{ flex: '1 1 300px', minWidth: 0, fontSize: '13px', color: E.textPrimary }}>
                {e.date}｜{e.receiptNo || '無號碼'}｜{e.vendor}｜{Number(e.amount) ? `NT$${Number(e.amount).toLocaleString()}` : '金額待判讀'}｜{e.project}<span style={{ color: E.textMuted }}>｜{e.createdBy}{e.hasPhoto ? '｜有照片' : ''}{(e.pendingFields || []).length ? `｜缺 ${e.pendingFields.join('、')}` : ''}</span>
                {(e.invoiceItems || []).length > 0 && <div style={{ fontSize: '11px', color: E.textSecond, marginTop: '2px' }}>明細：{e.invoiceItems.map(l => `${l.name} ${l.qty}×${l.price}`).join('、')}</div>}
                {rej[e.id] && rej[e.id] !== 'busy' && <div style={{ fontSize: '12px', color: '#c0202a', marginTop: '2px' }}>{rej[e.id]}</div>}
              </div>
              <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                <select value="" onChange={ev => recat(e, ev.target.value)} style={{ ...E.input, width: 'auto', padding: '4px 8px', fontSize: '12px' }}>
                  <option value="">自己選科目…</option>
                  {EXPENSE_CATEGORIES.map(([n]) => <option key={n} value={n}>{n}</option>)}
                </select>
                <button onClick={() => rejudge(e)} disabled={rej[e.id] === 'busy'} style={{ ...E.btnPrimary, fontSize: '12px', whiteSpace: 'nowrap' }}>{rej[e.id] === 'busy' ? '判讀中…' : '重新判讀'}</button>
              </div>
            </div>
          ))}
        </div>
      )}

      {view === 'review' && isAdmin && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {!reviewList.length && <div style={{ ...E.card, textAlign: 'center', color: E.textMuted, fontSize: '13px', padding: '28px' }}>沒有待審核的發票</div>}
          {reviewList.map(e => (
            <div key={e.id} style={{ ...E.card, padding: '12px 14px', display: 'flex', gap: '12px', alignItems: 'flex-start', flexWrap: 'wrap' }}>
              <div style={{ flex: '1 1 300px', minWidth: 0 }}>
                <div style={{ fontSize: '14px', fontWeight: 600, color: E.textPrimary }}>{e.vendor}　NT${Number(e.amount).toLocaleString()}</div>
                <div style={{ fontSize: '12px', color: E.textSecond, marginTop: '2px' }}>{e.date}｜{e.receiptNo || '無號碼'}｜{e.project} {projName(e.project)}｜{e.category}｜{e.createdBy}</div>
                <div style={{ fontSize: '12px', color: '#8a5a00', marginTop: '4px' }}>⚠ {(e.reviewReasons || []).join('；')}</div>
                {(e.invoiceItems || []).length > 0 && <div style={{ fontSize: '11px', color: E.textSecond, marginTop: '2px' }}>明細：{e.invoiceItems.map(l => `${l.name} ${l.qty}×${l.price}`).join('、')}</div>}
                {e.note && <div style={{ fontSize: '11px', color: E.textMuted, marginTop: '2px' }}>{e.note}</div>}
              </div>
              <div style={{ display: 'flex', gap: '6px' }}>
                <select value="" onChange={ev => recat(e, ev.target.value)} style={{ ...E.input, width: 'auto', padding: '4px 8px', fontSize: '12px' }}>
                  <option value="">科目不對，改成…</option>
                  {EXPENSE_CATEGORIES.filter(([n]) => n !== e.category).map(([n]) => <option key={n} value={n}>{n}</option>)}
                </select>
                <a href="/finance?tab=expenses" style={{ ...E.btnGhost, fontSize: '12px', textDecoration: 'none' }}>到帳目修改</a>
                <button onClick={() => approve(e)} style={{ ...E.btnPrimary, fontSize: '12px', display: 'flex', alignItems: 'center', gap: '4px' }}><Check size={13} />沒問題</button>
              </div>
            </div>
          ))}
        </div>
      )}

      {view === 'rules' && isAdmin && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <div style={{ ...E.card, padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <div style={{ fontSize: '12px', color: E.textSecond, lineHeight: 1.7 }}>AI 每次判讀都會先讀這裡。你在「待審核」或帳目頁改過的科目會自動記進來；同一家、同樣品項的發票之後直接照你改的，不再問 AI。也可以直接用白話寫規則。</div>
            <div style={{ display: 'flex', gap: '6px' }}>
              <input value={ruleDraft} onChange={e => setRuleDraft(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') addRule() }} placeholder="例：全聯、7-11 買的飲料零食，案件是活動的都算活動執行" style={{ ...inp, flex: 1 }} />
              <button onClick={addRule} style={{ ...E.btnPrimary, fontSize: '12px', whiteSpace: 'nowrap' }}>新增規則</button>
            </div>
          </div>
          {!rules.length && <div style={{ ...E.card, textAlign: 'center', color: E.textMuted, fontSize: '13px', padding: '28px' }}>還沒有規則。改過一次科目就會開始累積。</div>}
          {[...rules].reverse().map(r => (
            <div key={r.id} style={{ ...E.card, padding: '10px 14px', display: 'flex', gap: '10px', alignItems: 'flex-start' }}>
              <div style={{ flex: 1, fontSize: '13px', color: E.textPrimary }}>
                {r.type === 'rule' ? <>{pill('規則', '#e3f0dd', '#3a6d31')}　{r.text}</> : <>{pill('改正', '#fff1d6', '#8a5a00')}　{r.vendor}：{(r.items || []).join('、') || r.summary || '（無明細）'} → <b>{r.to}</b>{r.from ? `（原本判 ${r.from}）` : ''}{r.why ? `｜${r.why}` : ''}</>}
                <div style={{ fontSize: '11px', color: E.textMuted, marginTop: '2px' }}>{r.at}</div>
              </div>
              <button onClick={() => { if (window.confirm('刪掉這條？AI 之後不會再參考它')) deleteItem('invoiceRules', r.id) }} style={{ background: 'none', border: 'none', cursor: 'pointer', color: E.textMuted }}><Trash2 size={14} /></button>
            </div>
          ))}
        </div>
      )}

      {view === 'paper' && isAdmin && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <div style={{ fontSize: '12px', color: E.textSecond }}>用「發票登錄」入帳、還沒交紙本給你的發票。收到一張就按一張。</div>
          {!paperList.length && <div style={{ ...E.card, textAlign: 'center', color: E.textMuted, fontSize: '13px', padding: '28px' }}>紙本都收齊了</div>}
          {paperList.map(e => (
            <div key={e.id} style={{ ...E.card, padding: '10px 14px', display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
              <div style={{ flex: '1 1 280px', fontSize: '13px', color: E.textPrimary }}>{e.date}｜<b>{e.receiptNo || '無號碼'}</b>｜{e.vendor}｜NT${Number(e.amount).toLocaleString()}<span style={{ color: E.textMuted }}>｜{e.createdBy}</span></div>
              <button onClick={() => paperIn(e)} style={{ ...E.btnGhost, fontSize: '12px', display: 'flex', alignItems: 'center', gap: '4px' }}><Check size={13} />已收紙本</button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// 品項明細：可改、可加減列；合計跟發票金額對不起來時提醒
function LinesTable({ it, onChange, inp }) {
  const lines = it.lines || []
  const upd = (i, patch) => onChange(lines.map((l, j) => {
    if (j !== i) return l
    const next = { ...l, ...patch }
    if (patch.amount === undefined) next.amount = Math.round((Number(next.qty) || 0) * (Number(next.price) || 0) * 100) / 100
    return next
  }))
  const sum = lines.reduce((s, l) => s + (Number(l.amount) || 0), 0)
  const off = lines.length > 0 && Number(it.amount) > 0 && Math.abs(sum - Number(it.amount)) >= 1
  const cell = { ...inp, padding: '5px 7px', fontSize: '12px' }
  return (
    <div style={{ border: `1px solid ${E.cardBorder}`, borderRadius: '8px', padding: '8px', background: '#fffdf9' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: lines.length ? '6px' : 0 }}>
        <span style={{ fontSize: '12px', fontWeight: 600, color: E.textSecond }}>品項明細{lines.length ? `（${lines.length} 項${it.itemTotal > lines.length ? `，發票共 ${it.itemTotal} 項，QR 只記到這些` : ''}）` : '：沒有讀到，可手動加'}</span>
        <button type="button" onClick={() => onChange([...lines, { name: '', qty: 1, price: 0, amount: 0 }])} style={{ ...E.btnGhost, padding: '2px 10px', fontSize: '11px' }}>＋ 加一列</button>
      </div>
      {lines.length > 0 && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 56px 76px 76px 24px', gap: '4px', fontSize: '10px', color: E.textMuted, marginBottom: '2px' }}>
          <span>品名</span><span>數量</span><span>單價</span><span>金額</span><span />
        </div>
      )}
      {lines.map((l, i) => (
        <div key={i} style={{ display: 'grid', gridTemplateColumns: '1fr 56px 76px 76px 24px', gap: '4px', marginBottom: '4px', alignItems: 'center' }}>
          <input value={l.name} onChange={e => upd(i, { name: e.target.value })} placeholder="品名" style={cell} />
          <input type="number" value={l.qty} onChange={e => upd(i, { qty: e.target.value })} style={cell} />
          <input type="number" value={l.price} onChange={e => upd(i, { price: e.target.value })} style={cell} />
          <input type="number" value={l.amount} onChange={e => upd(i, { amount: e.target.value })} style={cell} />
          <button type="button" onClick={() => onChange(lines.filter((x, j) => j !== i))} style={{ background: 'none', border: 'none', cursor: 'pointer', color: E.textMuted, fontSize: '14px' }}>×</button>
        </div>
      ))}
      {lines.length > 0 && <div style={{ fontSize: '11px', color: off ? '#8a5a00' : E.textMuted, textAlign: 'right' }}>明細合計 NT${sum.toLocaleString()}{off ? `，跟發票金額 NT$${Number(it.amount).toLocaleString()} 不同（可能是折扣、稅額或 QR 沒記全）` : ''}</div>}
    </div>
  )
}
