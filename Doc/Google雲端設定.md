# Google 雲端設定

做法和 Investment 的台股操作表一致：

| 環節 | 做法 |
|---|---|
| 登入 | 網站用 Supabase 的 publishable key 直接登入 Supabase Auth（帳號固定 `frank@outfit.local`，使用者只輸入密碼） |
| 呼叫後端 | 帶 `Authorization: Bearer <登入憑證>` 呼叫 Edge Function `outfit-sync`；憑證到期用 refresh token 換新 |
| 權限 | 函式向 `/auth/v1/user` 查驗身分，`app_metadata.outfit_access` 必須是 `owner`（同 Investment 的 `access_role`） |
| Google | 函式用 service account 金鑰（Edge Function secrets）讀寫試算表 |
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
| 8 | 使用者 | 網站右上角「切換使用者」→「Google 雲端同步」輸入密碼；手機也做一次 | 電腦 2026-12-11 已驗證正式站登入並雙向同步，手機待驗收 |

金鑰、密碼與 token 都不要貼進對話或 repo；試算表編號只放 Supabase secret。早期設的 secret `OUTFIT_LOGIN_EMAIL` 已不使用，留著無害，可在 Secrets 頁刪除。

## 部署

```bash
gh workflow run deploy-supabase.yml --repo qwe953751/Outfit --ref main -f reason="部署 outfit-sync"
```

workflow 依序做：測試 → 確認三個 secret 都在 → 部署 `outfit-sync` → 給 `frank@outfit.local` 寫入 `app_metadata.outfit_access = owner` → 核對函式 ACTIVE、`verify_jwt=false`，且沒登入呼叫回 401。帳號還沒建立時會停在第四步。

## 會存成什麼

| 位置 | 內容 |
|---|---|
| Google 試算表 | Items、Inspirations、Photos、Outfits、WearLogs、Preferences 分頁，自動建立；原有的分頁不動 |
| Supabase 私人 bucket `outfit-photos` | 縮小後的照片（長邊 1200 px）。第一次上傳時自動建立 |

- 原始照片不會上傳：service account 沒有 Drive 儲存空間，不能把檔案放進個人雲端硬碟。
- 可以直接在試算表改內容，網站下次同步會跟上。不要改第 1 列和編號欄；自己的備註請加在最右邊。

## 常見狀況

| 狀況 | 處理 |
|---|---|
| 忘記密碼、手機遺失 | PersionProjects 的 Users 裡重設 `frank@outfit.local` 的密碼，並登出它的所有 session |
| 後端打不開試算表 | 確認步驟 1 的分享還在，權限是「編輯者」 |
| 網站顯示「同步暫停」 | 雲端突然少了很多資料。不是你刪的就選「補回雲端」 |
| 一直顯示「連不到雲端」 | 免費方案約 7 天沒使用會暫停專案。到 Dashboard 按恢復；這段期間的改動留在裝置上，恢復後自動補傳 |
| 網站顯示「沒有 Outfit 的使用權限」 | 帳號的 `app_metadata.outfit_access` 不是 `owner`，重跑「給帳號 Outfit 權限」 |
