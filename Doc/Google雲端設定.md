# Google 雲端設定

做法和 Investment 的台股操作表一致：

| 環節 | 做法 |
|---|---|
| 帳號 | 每位使用者一個帳號（3～20 個英文字母或數字，Supabase Auth 裡是「帳號@outfit.local」），密碼就是這個帳號的密碼。沒登入時是訪客（不用密碼、示範資料、只存在那台）。帳號未滿 10 個（含 Frank）時誰都能在網站「新增使用者」，滿了只有 Frank 能新增；網站呼叫函式的 `register`，由函式用 Auth 管理 API 建立，不開放 Supabase 的公開註冊。「切換使用者」會列出所有帳號（不用登入就看得到顯示名稱和帳號，看不到試算表或衣櫃），點自己的名字輸入密碼就登入 |
| 登入 | 網站用 Supabase 的 publishable key 直接登入 Supabase Auth。每台記得上次登入的帳號，開站自動登入；切換到別的帳號要輸入那個帳號的密碼，原本的登出 |
| 呼叫後端 | 帶 `Authorization: Bearer <登入憑證>` 呼叫 Edge Function `outfit-sync`；憑證到期用 refresh token 換新。refresh token 只能用一次，同一瀏覽器用 Web Locks 讓多個分頁一次只換一處 |
| 權限 | 函式向 `/auth/v1/user` 查驗身分，`app_metadata.outfit_access` 必須是 `owner`（最高權限，只有 Frank）或 `member`（網站建立的帳號）。只有 owner 能看全部帳號、重設別人的密碼、刪除別人的帳號；owner 帳號不能刪 |
| Google | 函式用 service account 金鑰（Edge Function secrets）讀寫試算表。每個帳號各自一份：存在 `app_metadata.outfit_sheet`（使用者在網站綁定時寫入，空字串＝解除）；Frank 沒設定過時用 secret `OUTFIT_SPREADSHEET_ID` |
| 照片 | 私人 bucket `outfit-photos`：Frank 的放最上層（沿用原本位置），其他帳號各自放在「帳號 id/」資料夾，刪帳號時一起刪 |
| 維運 | 部署與帳號權限走 GitHub Actions（`deploy-supabase.yml`）；token 是 Outfit repo 的 secret `SUPABASE_ACCESS_TOKEN`，只能管理 PersionProjects，不和 Investment 共用 |

函式部署在 Supabase 專案 [PersionProjects](https://supabase.com/dashboard/project/nnypwnvxpktylkptdnzu)。service account 是 Outfit 自己的 `outfit-sync@outfit-sheet-sync.iam.gserviceaccount.com`（Google Cloud 專案 `outfit-sheet-sync`，已啟用 Sheets API），不和 Investment 共用。publishable key 和 Investment 一樣直接寫在前端（`src/cloud/client.ts`），它本來就是公開的。

## 第一次設定

| # | 誰做 | 做什麼 | 狀態 |
|---|---|---|---|
| 1 | 使用者 | `Outfit-Frank` 分享給 service account，權限「編輯者」 | 2026-12-08 完成 |
| 2 | 維護者 | Edge Function secret `OUTFIT_SPREADSHEET_ID` | 2026-12-10 完成 |
| 3 | 使用者 | PersionProjects → Authentication → Users → Add user → Create new user：`frank@outfit.local`，自訂密碼，勾 Auto Confirm | 2026-12-10 完成 |
| 4 | 使用者 | Google Cloud → IAM 與管理 → 服務帳戶 → `outfit-sync` →「金鑰」→ 新增金鑰 → JSON；把 `client_email`、`private_key` 貼進 PersionProjects → Edge Functions → Secrets 的 `GOOGLE_SHEETS_CLIENT_EMAIL`、`GOOGLE_SHEETS_PRIVATE_KEY`，再刪掉 JSON 檔 | 2026-12-11 完成 |
| 5 | 使用者 | Supabase → Account → Access Tokens → Generate new token：名稱 `Outfit-GitHub`；Resource access 選 Project → 組織 Persion → 專案 PersionProjects；Permissions 頂端維持「Preset · No access」，只展開開啟四項：Project → Project settings「Read only」、Database → Database「Read and write」、Application services → Edge Functions「Read and write」、Application services → Edge function secrets「Read only」 | 2026-12-11 完成 |
| 6 | 使用者 | 把 token 存成 GitHub repo `qwe953751/Outfit` 的 Actions secret `SUPABASE_ACCESS_TOKEN` | 2026-12-11 完成 |
| 7 | 維護者 | 執行 workflow `Deploy Outfit Backend`，需使用者當次同意 | 2026-12-11 完成 |
| 8 | 使用者 | 右上角「切換使用者」→ 點 Frank → 輸入密碼；手機也做一次，之後兩邊都自動登入 | 電腦 2026-12-11 已驗證正式站登入並雙向同步；2026-12-12 新版帳號流程發布後每台要重新輸入一次密碼，手機待驗收 |

金鑰、密碼與 token 都不要貼進對話或 repo；試算表編號只放 Supabase（Frank 的在 secret，其他帳號的在各自的 `app_metadata`）。

## 其他人要用

1. 在網站右上角「切換使用者」→「新增使用者」：填顯示名稱、帳號、密碼（至少 6 個字），建立後那台會切到新帳號。Frank 登入時建立的不會切換，請對方用新帳號登入。
2. 要在手機和電腦共用：在自己的 Google 雲端硬碟建一份空白試算表，分享給 `outfit-sync@outfit-sheet-sync.iam.gserviceaccount.com`（編輯者），把網址貼在建立帳號的欄位，或登入後在「Google 試算表同步」綁定。網站會先確認打得開才存。
3. 忘記密碼：請 Frank 在「帳號管理」重設。早期設的 secret `OUTFIT_LOGIN_EMAIL` 已不使用，留著無害，可在 Secrets 頁刪除。

## 部署

```bash
gh workflow run deploy-supabase.yml --repo qwe953751/Outfit --ref main -f reason="部署 outfit-sync"
```

workflow 依序做：測試 → 確認三個 secret 都在 → 部署 `outfit-sync` → 給 `frank@outfit.local` 寫入 `app_metadata.outfit_access = owner` → 核對函式 ACTIVE、`verify_jwt=false`，且沒登入呼叫回 401。帳號還沒建立時會停在第四步。網站建立的帳號由函式寫入 `member`，workflow 不動它們。

## 會存成什麼

| 位置 | 內容 |
|---|---|
| 各帳號自己的 Google 試算表 | Items、Inspirations、Photos、Outfits、WearLogs、Preferences 分頁，自動建立；原有的分頁不動 |
| Supabase 私人 bucket `outfit-photos` | 縮小後的照片（長邊 1200 px），每個帳號分開放。第一次上傳時自動建立 |
| Supabase Auth 的帳號設定 | 角色（`outfit_access`）、綁定的試算表編號（`outfit_sheet`）、顯示名稱（`user_metadata.outfit_name`） |

- 原始照片不會上傳：service account 沒有 Drive 儲存空間，不能把檔案放進個人雲端硬碟。
- 可以直接在試算表改內容，網站下次同步會跟上。不要改第 1 列和編號欄；自己的備註請加在最右邊。

## 常見狀況

| 狀況 | 處理 |
|---|---|
| 忘記密碼、手機遺失 | 其他帳號：Frank 在網站「帳號管理」重設。Frank 自己的：PersionProjects 的 Users 裡重設 `frank@outfit.local` 的密碼，並登出它的所有 session |
| 後端打不開試算表 | 確認那份試算表還分享給 service account，權限是「編輯者」 |
| 新增使用者顯示「已經有 10 個帳號」 | 已達自行註冊上限，請 Frank 登入後新增，或先刪掉不用的帳號 |
| 網站顯示「同步暫停」 | 雲端突然少了很多資料。不是你刪的就選「補回雲端」 |
| 一直顯示「連不到雲端」 | 免費方案約 7 天沒使用會暫停專案。到 Dashboard 按恢復；這段期間的改動留在裝置上，恢復後自動補傳 |
| 網站顯示「沒有 Outfit 的使用權限」 | 帳號的 `app_metadata.outfit_access` 不是 `owner` 或 `member`。Frank 的重跑「給帳號 Outfit 權限」；其他帳號請在網站重新建立 |
| 打開網站又出現登入畫面 | 只有這台記得的帳號登入真的失效才會出現（改了密碼、被登出、帳號被刪、權限被移除），畫面會寫是哪個帳號與原因，可以重新輸入密碼或改用訪客；斷線或伺服器問題不會要你重新登入 |
| 每次重新整理都要登入 | 這個瀏覽器沒有保留網站資料：無痕視窗、關閉視窗就清除網站資料的設定，或 iPhone Safari 多天沒開。改用一般視窗，或把網站加入主畫面 |
