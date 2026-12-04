# 深活共構管理系統 — Agent 操作手冊

公司內部管理系統（打卡/薪資/請假/交辦/活動/財務）。老闆＝阿慶（林家慶）。
本檔是任何 agent（Claude Code、OpenClaw 機器人）在任何機器上接手本專案的操作依據。

## 架構（事實，已查）

- **前端**：React 18 + Vite，單頁應用，路由在 `src/App.jsx`，選單在 `src/components/Layout.jsx`
- **資料**：Firebase Realtime Database（REST 端點 `https://senselifemaker-default-rtdb.firebaseio.com`）
  - 業務資料在 `/appData`，帳號在 `/accounts`
  - **登入與權限（V26.10.06，2026-12-04）**：登入走 `netlify/functions/auth-login.mjs`（核對 `/accounts` 帳密 → 簽發 Firebase custom token，
    claims `role/dn/un/em/empId`）→ 前端 `signInWithCustomToken`（`src/context/AuthContext.jsx`）；登入後才訂閱 `/appData`（`AppContext`）。
    帳號管理走 `netlify/functions/accounts.mjs`（驗 ID token；管理員可增改刪、本人只能改自己的名字／信箱／密碼；永不回傳密碼）。
    伺服器端與維運腳本一律用服務帳號管理權限：`netlify/lib/fb-admin.mjs`（Netlify 環境變數 `FIREBASE_SA_JSON_B64`；本機 `~/.config/senselife/firebase-sa.json`，**不進 repo**）。
    `ops/_fb.mjs` 的 fbGet／fbWrite 是 async、自帶管理權限。本機開發 `vite.config.js` 的 localFunctions 外掛會在 `/.netlify/functions/<名稱>` 跑函式。
  - 規則檔 `database.rules.json`（登入才可讀寫 /appData、/invoicePhotos；/payDrafts 只管理員；/payStatements 管理員＋本人；/accounts 只有伺服器）。
    ⚠️ **規則是否已套用、密碼是否已雜湊，看「待辦」第一條**；套用後前端不能再直接讀寫 `/accounts`。
- **程式碼**：GitHub `https://github.com/vbn20862-cpu/senselife-system`（**公開** repo，
  勿放任何密鑰／個資；備份檔在 `~/senselife-backups/` 不入 git）
- **部署**：Netlify `https://senselife-system.netlify.app`
  - **push `main` 即自動建置上線**（webhook + deploy key 已接，`netlify.toml` 已設定）
  - 手動備援：`npm run build && npx netlify-cli deploy --prod --dir=dist`（Netlify 帳號 wewewewe0327@gmail.com）
  - 本 repo 的 git 身分已設 `ching <wewewewe0327@gmail.com>`，新機器 clone 後照設
- **薪資引擎**：`src/utils/payrollEngine.js`（走法B）＋ `src/utils/salaryCalc.js`

## 版本號（`src/version.js`，畫面右下角顯示）

- 格式 `V年.大版.小版`，起點 **V26.07.01**（2026-10-06）
- 小更新／小改動 → 小版 +1（01→02→03）；大改動／大更新 → 大版 +1（07→08）、小版歸 01；跨年 → 年份更新
- **每次上線前先跳版本號，上線後回報阿慶「目前版本 Vxx.xx.xx」**

## 鐵則（違反＝任務失敗）

1. **部署前先 preview 給阿慶看，拿到明確「可以」才上線**。改動累積成批，不要每個小改都部署。
2. **不要整包重寫 `/appData`**。寫入一律走分區（`/appData/<key>`）或單筆追加——
   整包重寫曾造成 UTF-8 亂碼與互相蓋寫（見 ops/repair-garbled.mjs 的由來）。
3. **測試資料一律用 `[測]` 前綴**，測完立刻清掉並驗證零殘留。
4. **薪資相關改動**：先用真實資料驗算並列數字給阿慶確認，再上線。
5. 標了【逐字】的文案（族語尤其）一字不改。
6. **員工看得到的資料不可出現「阿慶」**（打卡備註、請假事由、發給員工的薪資明細等）。補登備註只寫「補登」「更正（原 xx:xx）」「補登（依…平均時間）」這類中性字樣。

## 資料雷區（都是真實踩過的）

- Firebase key **不能含 `/`**（例：區域名「服務台/市集區」曾炸掉物件）→ 用陣列結構
- 陣列可能有 **null 空洞**（斷網寫入失敗殘留）→ 讀取端已在 `AppContext.cleanFirebaseData` 過濾；
  資料端用 `node ops/compact-arrays.mjs` 壓實
- 歷史**亂碼**（U+FFFD）→ `node ops/repair-garbled.mjs`（dry-run），確認後 `--fix`
- 日期一律 `toLocaleDateString('sv-SE')`（**禁用** `toISOString().split('T')[0]`，UTC 會差一天）
- Node 腳本寫 Firebase 必須 `Buffer.from(JSON.stringify(body),'utf8')` ＋ charset header

## 業務規則摘要（詳見程式註解）

- 加班：只有打「加班開始/結束」卡才算；月薪制→超過8h部分轉補休（1.34/1.67），
  **國定假日 2026/9/1 起當一般工作日（調移到其他天休，不×2）**，常數 `HOLIDAY_AS_WORKDAY_FROM`；之前×2，
  季底(3/6/9/12月)未休折現；**時薪制→時數×時薪×1.0 直接併薪**，不入補休
- 缺時＝排班應到而少做的時數：先用補休抵，不足才扣薪（時薪 = 經常性給與÷240）
  - **當日加班先補當日缺時**（2026-10-15 阿慶定）；當日正常＋加班超過 8h 的部分才轉補休
- 停班（颱風/豪雨）：沒出勤＝無薪但**不算曠職**；部分停班整塊計
- 時薪制時數＝實際打卡＋已核准有薪假折算（全薪8h/病假4h/事假0）＋加班；**不以排班補足**
- 病假：年度上限內半薪（2026 年 12 天、之後 30 天，整年累計含 9 月前），超過仍可請但無薪；
  事假一年 14 天僅提示，超過仍可請
- 特休只扣有排班的工作日（排休日、週末、國定假日不扣；2026-10-16 改，勞基法特休僅用於工作日）
  `payrollEngine.annualLeaveHoursOnDate`；病假/事假年度天數仍按請假單 days 計
- **不再產生月底薪資單**（2026-09 拔除）：員工頁與管理員頁的實領都是 `buildDraftSlips` 即時計算，勿另寫一套；
  舊的 `/appData/payrolls` 歷史資料保留在資料庫、僅 Excel 匯出會帶出
- **薪資頁「實領」以薪資明細為準**（V26.09.11，2026-11-10 阿慶定）：`buildDraftSlips` 的 netPay 改為
  已發布 `payStatements/<empId>/<月>/net` ＞ 草稿 `payDrafts/…`（僅管理員）＞ 引擎即時計算。
  原因：明細可能含引擎算不出來的人工調整（例：姿晴分期補扣），兩邊各顯示一個數字會被當成系統算錯。
  只訂閱 `net` 一個欄位（不拉 HTML，明細每份約 6KB）；非管理員只訂閱自己那筆。
  回傳多了 `liveNet`／`netSource`('published'|'draft'|'live')，UI 用它標示來源與差額。
  ⚠️ 判斷「有沒有明細」務必先擋 `null`：節點不存在時 onValue 回 null，`Number(null) === 0`，
  用 `Number.isFinite` 直接判會把「沒有明細」變成「實領 0 元」（寫這版時踩過）。
  薪資頁預設月份同時改為**上個月**（結算中的那個月），當月／未來月份在月份選擇器旁標示進行中、無資料。
- **薪資明細流程**：每月 1 號 12:00 Netlify 排程函式 `netlify/functions/monthly-drafts.mjs`（與手動版
  `node ops/monthly-statements.mjs [YYYY-MM] --upload` 共用 `ops/lib/statements-core.mjs`）→ 草稿存 `/payDrafts/<empId>/<YYYY-MM>`（只有管理員看得到）→
  阿慶在薪資頁審核按「審核通過，發布」→ 存 `/payStatements/…`，員工點開確認；人工調整後用
  `node ops/publish-statement.mjs <姓名> <YYYY-MM> <html> --net=<實領>` 發布
- **員工確認才入帳**：員工按「我已確認」時，實領自動記一筆 Admin_sl／人事／人事費用 支出，日期＝次月 16 日（發薪日）
  （`payStatementKey=<empId>/<YYYY-MM>`，重發後再確認只更新不重複）；發布時要帶實領（草稿自帶 net、手動用 `--net`）
- 休息扣除：每連續段照勞基法 §35（>4h 扣 30 分、>8h 扣 60 分、>12h 扣 90 分）
- **活動日**（排班表「活動備註」有填，阿慶統一登打）2026/9/1 起：照登打時間全算、不扣休息；
  前 8h 為正常工時，**超過 8h 自動算加班**（月薪制轉補休、時薪制 ×1.0 併薪；2026-10-15 阿慶定，勞基法 §24）。
  `salaryCalc.normalDayMinutes`／`activityExtraOTMinutes`／`ACTIVITY_RAW_FROM`
- 員工排班：當月 1–5 號可自編，之後鎖定僅管理員
- 打卡地理圍欄（2026-10-16）：只能在 `Checkin.jsx` PUNCH_ZONES 多邊形區域內打卡（阿慶在地圖上畫的四角區域，涵蓋瑪家和平路
  與北葉辦公室；離邊界 ≤ 手機誤差且 ≤50 公尺也算）。地圖工具在 company-system/_map/（git 忽略）。活動日、外勤由管理員在打卡後台登記。
  **加班開始／加班結束不受定位限制**（有定位照記）；加班結束必填「加班內容」（≥4 字，存在 clockin.note「加班內容：…」）（2026-10-19）。
  **延續加班**（2026-10-20）：只打上下班、從上班起算第 9～10 小時為休息，第 10 小時後進加班池（`salaryCalc.extendedOTInfo`），下班打卡必填原因，
  存在下班卡 otReason/otStatus（待核准／核准／駁回）＋otRejectReason；核准才計入（併入 activityExtraOTMinutes），10/1 起回溯、活動日不適用。
  管理員「出勤審核」頁 /attendance-review（選單紅點＝待核准＋缺下班卡）：核准／駁回（5 個法定理由＋其他）、缺卡補登、加班卡內容、跨日、補登更正。
  跨日下班：06:00 前打下班、今天無上班卡、前一天有上班沒下班 → 記在前一天，note「跨日下班（實際 MM/DD HH:MM）」（2026-10-20）
- **Google 日曆同步**（2026-10-20，老闆只看日曆）：`netlify/functions/calendar-sync.mjs` 每天 06:00 排程（排程函式正式站不接受網址呼叫）＋`calendar-sync-now.mjs` 供前端在核准請假／補登／改班表時 POST 觸發，共用 `netlify/lib/calendar-sync-core.mjs`，
  把「已核准請假」與「排班表平日休假（週一～五、非國定假日）」寫成公司日曆的全天事件（標題「姓名 假別」「姓名 休假」，一律紅色 colorId 11），
  用 extendedProperties.private.slSource/slKey 認領，改了、刪了會跟著更新。需 Netlify 環境變數 GOOGLE_SA_JSON_B64（服務帳號金鑰 base64，
  日曆要分享「變更活動」給服務帳號）、GOOGLE_CALENDAR_ID；選填 CALENDAR_SYNC_TOKEN＝VITE_CALENDAR_SYNC_TOKEN。服務帳號 senselife-calendar@mystic-berm-493306-m9（2026-10-20 建，金鑰只在 Netlify）。請假頁管理員有「同步 Google 日曆」按鈕
- 「代墊申請」2026-10-20 改名「費用報支」（資料 key 仍是 reimbursements，交通費與員工自墊都走這裡，送出自動入帳目；1–5 月 26 筆未入帳的舊代墊阿慶決定不補）
- **交通費報支**（2026-10-20）：自用車里程＝Google Routes API 開車距離（netlify/functions/route-distance.mjs，用同一服務帳號 OAuth，GCP 專案 mystic-berm-493306-m9 需啟用 Routes API＋帳單）公里無條件捨去 × 3 元；
  員工送出「待審核」（不入帳），管理員核准才入帳目（科目 旅費、類別 交通）轉待還款，駁回要寫理由。其他交通（客運火車計程車過路停車）一般報支實報實銷。財務管理紅點＝待審核報支
- 交辦（dispatches）＝執行主系統，扁平一列一事；帳務缺欄進紅字不計預算；發票號硬擋

## 發票登錄（2026-12-04 定案：拍照即時 AI 判讀用 API 金鑰；額度用完時用訂閱批次補）

- 頁面 `/invoice`（`src/pages/InvoiceEntry.jsx`）：員工拍照 → 前端讀電子發票 QR（`src/utils/einvoice.js`，免費）＋ AI 依品項判科目；
  讀不到 QR 的整張送 AI 讀欄位／品項／科目 → 員工核對、選案件、選「誰付的」→ 送出即入帳目。
  AI 走 `netlify/functions/invoice-ocr.mjs`（Netlify 環境變數 `ANTHROPIC_API_KEY`，只放 Netlify；只接受本站來源）。賣方名稱查商業司：`company-name.mjs`。
- 科目固定 14 個：`src/utils/categories.js`（帳目頁、報支、發票、AI 共用）。判斷依「買了什麼」（品項／摘要），不是店名；開譜一律活動執行。
- **誰付的**（必填）：公司付／某員工代墊。代墊 → 同時在 reimbursements 記一筆「待還款」（`source:'invoice'`、`linkedExpenseId`），帳目帶 `paidBy`、`linkedReimbursementId`。
- 進「待審核」（needsReview）：員工勾不確定、買方統編不是公司、AI 沒把握、改過 QR 值、沒發票號。紙本收到在「紙本未收」勾。
- **學習**（`src/utils/invoiceRules.js`，資料 `/appData/invoiceRules`）：管理員在「待審核」或帳目頁改發票帳的科目 → 自動記一筆改正（廠商、品項、原科目→新科目、理由）；
  「判讀規則」分頁可寫白話規則。每次 AI 判讀前端都把規則＋最新 60 筆改正帶給函式（`rules`）；同廠商＋品項完全相同的直接照改正、不問 AI。
- **備援（AI 沒回應或員工科目留空）**：帳目標 `aiPending`，照片在 `/invoicePhotos/<帳目id>`（**不放 /appData**）。管理員在發票頁「待判讀」按「重新判讀」
  （`rejudge`：缺欄位的整張重讀、其餘只判科目；代墊金額與照片不同不改、丟待審核），或直接選科目。
- **API 額度用完時改用訂閱（2026-12-04 阿慶要的備援）**：函式回 402 `no_credit`，員工照樣送出、進待判讀。阿慶說「判讀發票」時（`invoice-judge` skill）：
  1. `node ops/invoice-pending.mjs` → 下載到 `~/senselife-invoices/<時間>/`（pending.json、照片、rules.txt）
  2. 先讀 rules.txt（規則與改正例子，優先）；`fixedCategory` 有值就照用；`category` 有值（員工已選）只補欄位。看照片與明細寫 `results.json`（格式見 `ops/invoice-apply.mjs` 開頭）
  3. `node ops/invoice-apply.mjs <資料夾>` 預覽給阿慶 → 說可以才 `--fix`（自動備份、單筆 PATCH）

## 日常維運（機器人的工作）

```bash
node ops/health-check.mjs      # 每日健檢（唯讀；exit 1 = 有事要報）
node ops/backup.mjs            # 每日備份到 ~/senselife-backups/（repo 外，含個資勿入 git）
node ops/compact-arrays.mjs    # 有空洞時壓實
node ops/repair-garbled.mjs    # 有亂碼時 dry-run → 確認 → --fix
```

建議排程：每天 08:30 跑 backup + health-check，異常摘要推 LINE/Discord 給阿慶。

## 帳號

人事管理頁籤（2026-10-20 整合）：班表／出勤（src/components/hr/AttendanceTab.jsx：審核＋打卡清單改刪增，取代打卡後台）／工時（WorkHoursTab.jsx，用薪資引擎）／員工（含登入帳號、重設密碼；改名雙向同步帳號）／操作紀錄。
HR.jsx 內舊的 attendance_old、clockin_old、accounts 區塊已不顯示，確認穩定後可刪。

管理員 `admin`／員工帳號在 `/accounts`（只有伺服器讀得到；密碼雜湊 `scrypt$salt$hash`，用 `node ops/hash-passwords.mjs` 轉換）。員工登入靠
`accounts.name === employees.name` 對應，改名要兩邊同步。

## 2026-10-20 交接（線上 V26.09.04）

- 選單：儀表板、交辦、案件、財務管理（帳目／費用報支／薪資／預算）、人事管理（班表／出勤／工時／請假／員工）、客戶與廠商（客戶／廠商／聯絡人／匯款帳戶）、
  擴充功能（財務工具＝採購／應付／統編發票、公司財產、操作紀錄、執行追蹤舊、歷年紀錄）、系統工具（使用說明、匯入資料）
- Netlify 環境變數：GOOGLE_SA_JSON_B64（服務帳號 senselife-calendar，日曆同步）、GOOGLE_CALENDAR_ID、GOOGLE_MAPS_API_KEY（地圖金鑰，限 Routes API）
- 待處理：缺下班卡 姿晴 10/7、10/12、寶琳 10/8；兩人 9 月明細未確認；現金 姿晴 8,867、寶琳 8,669；11/5 前 10 月草稿加姿晴 7–8 月第 2 期 22h
- 寶琳到職日系統寫 2026-03-02，契約 115/2/24，待阿慶確認；HR.jsx 舊 attendance_old／clockin_old／accounts 區塊待刪
- 「下載」資料夾的服務帳號金鑰 JSON 待刪；舊服務帳號 calendar-sync@ 可刪
- 測試用掉流水號 SL-2610-0040（報支流水號跳一號）

## 2026-10-24 交接（線上 V26.09.08）

- **臨時事件**（原「停班/豪雨假」）：班表頁「⚡ 臨時事件」按鈕，資料仍在 data.suspensions（日期為鍵；跨天每天一筆，欄位 label/kind(disaster|company|other)/scope(full|partial)/fromTime/excludeEmpIds/note/groupId）。
  規則（2026-10-01 起，之前月份照舊規則不回溯）：排班是「預定」、事件是臨時發生 → 受影響的人（不在 excludeEmpIds）那天不列入應到、**打卡也不計時數**（salaryCalc.applyEventRule，全天整天不計、部分事件 fromTime 後裁掉）、請假自動取消（單日）或引擎跳過（跨天）、特休不扣、不耗病假額度；排除名單的人照常。
  登錄時自動：取消當天單日請假（狀態「已取消」）、同步 Google 日曆（事件 key susp:日期）、寫操作紀錄、儀表板 7 天內公告、打卡頁提示。移除事件不會恢復已取消的請假。
- 請假送出擋下：同人日期重疊（待審核／已核准）不能重複；整段期間沒有排出勤的日子（休假、國定假日、全天事件）或該月未排班 → 擋。
- 延續加班改為工作滿 8h＋休息 30 分後起算（EXT_OT_START_MIN=570，打卡起算 9h30），10/1 起；工時全面算到分鐘（roundHours 改 2 位小數）。
- 班表格子疊已核准請假標記（紫框紫點）；手機活動備註改小字＋對話框編輯。
- 姿晴 10/22 車禍：10/22 公傷病假（全薪）、10/23 原病假因颱風假取消；等她的警方登記聯單決定是否申報勞保職災。寶琳 10/22 重複病假已刪一筆。

## 待辦（跨 session 交接）

- 🔴 Firebase 安全規則鎖定＋密碼雜湊：新登入 V26.10.06 上線、全員重新登入並驗證正常後，**經阿慶明確同意**才做兩步：
  ① 套用 `database.rules.json`（Firebase Console 貼上，或 REST `/.settings/rules.json` 用管理權限 PUT）
  ② `node ops/hash-passwords.mjs --fix`（自動備份；預覽不加 --fix）。做完驗證：未登入讀 `/appData.json` 應被拒、網站／ops 腳本／自動打卡（`scripts/auto-clockin.mjs`）正常，然後把本條改成已完成
- 案件駕駛艙：案件→階段(里程碑)→交辦，已拍板「委託案五階段」範本；
  三個執行中案件的階段設定還在等阿慶回覆
- npm audit：剩 5 個 braces（建置期）放著
- 活動日有出勤不算缺時已上線 V26.08.03（2026-10-16）。休息日活動不進補休：公司採「原則週休二日、配合活動調休」，
  排班表活動日排「出勤」、調休日排「休假」，缺時只算有排班的日子（computeScheduledStats）
- 寶琳轉 PT **暫緩**（2026-10-19，她自己的決定）：薪資設定已恢復月薪（29,500＋津貼）；PT 契約定稿備在
  ~/Desktop/勞動契約範本-2026-部分工時（PT）.docx（時薪 200、一般班週 3 日原則、時數帳餘額離職月結清），她要轉時再用。
  轉換程序：先把 salarySettings 改 payType hourly、baseSalary＝hourlyRate＝200、津貼 0、payTypeFrom＝生效日、prevSetting＝月薪快照（引擎 effectiveSetting 會讓之前月份照舊）
- **時數帳模式**（2026-10-19，目前只有寶琳）：salarySettings.hoursLedger={from:'2026-09-01',openingHours:13,openingNote}
  → 自 from 起缺時不扣薪，記入時數帳逐月累計（computeCompLedger 回傳 monthly[].ledger{open,opening,add,offsetByComp,close}）；
  補休先抵當月缺時、剩餘再抵餘額；餘額以勞務補足、離職月結清。請假照缺時規則記入（病假／生理假半天 4h、事假與超額病假 8h、特休公假喪假 0；2026-10-20 阿慶確認）。薪資頁與明細自動顯示；9 月明細為手動版（52.52h），10 月起草稿自帶
- 生理假假別：半薪，每月 1 天、全年 3 天內不併入病假（V26.08.07）
- 喪假需選親屬關係（8／6／3 天，Leave.jsx BEREAVEMENT_DAYS），公假全薪不計額度；兩者引擎皆 cat paid
- 已上線 V26.08.02（2026-10-16）：補休抵缺時 9 月起「先加權再抵」（payrollEngine WEIGHTED_OFFSET_FROM）
- 🔴 姿晴 7–8 月缺 72h 分三期（第 1 期 24h、第 2、3 期各 22h（68h 含喪假、生理假後），2026-10-16 雙方約定）：9 月明細已重發第 4 版（本次應領 23,805，含第 1 期扣 2,950；喪假 12h 補入缺 72h；9 月 13 筆上班時間更正為 10:00）；
  規則：當期以勞務補足的時數 × 122.92 退還、未補足的扣回（無條件捨去）。
  **第 2 期（10 月）已於 2026-11-10 補進 10 月草稿**（當月未補足→全額扣回），待在薪資頁審核發布；金額見草稿本身。
  ⚠️ **10 月草稿不要再跑 `ops/monthly-statements.mjs 2026-10`**，會整份覆蓋、沖掉第 2 期那段；真要重跑，重跑後必須再補一次。
  ✅ **第 3 期（11 月）22h 已於 2026-12-01 加進 11 月明細並發布**（11 月仍缺時 23.38h、無多餘勞務→全額扣回 2,704，本次應領 25,378）；三期處理完畢。
  自動版 monthly-drafts／手動版 monthly-statements 都不會自己加這段。
- Netlify 已升級 Pro（2026-10-16），push main 自動部署恢復；雲端建置若被 secrets scanning 擋，看 netlify.toml 的
  SECRETS_SCAN_* 設定（Firebase web key、VITE_ 金鑰皆為前端公開值）；備援仍可 `npx netlify-cli deploy --prod --dir=dist`
- 10/19–10/25 整週排出勤無休假日（員工自願，阿慶決定不調）；七休一責任在雇主，已告知
