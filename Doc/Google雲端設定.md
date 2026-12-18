# Google 雲端設定

## Outfit/Frank 雲端

在「Google 雲端」選「只同步紀錄」或「同步紀錄與照片」。兩種模式都可使用現有試算表，照片模式需完成指定資料夾的 Google 權限設定。Frank 使用現有的個人 Google Drive 資料夾與試算表。網站既有帳號可在「Google 雲端」貼指定連結。新增使用者填寫名稱、密碼和資料夾連結。後端核對該 Outfit 帳號、資料夾和 Google 權限後自動接上同步。

| 位置或身分 | 資料與權限 |
|---|---|
| Google Sheets | 指定資料夾下的原生試算表。同步單品、靈感、照片索引、搭配、實穿與偏好，分頁為 Items、Inspirations、Photos、Outfits、WearLogs、Preferences |
| Google Drive | 指定資料夾下的四個資料夾，分別放單品原圖、靈感原圖、實穿原圖、預覽。Photos 的 `drive_file_id` 和 `preview_file_id` 指向原圖與預覽 |
| 網站服務帳號 | Frank 的具名「編輯者」，透過 Sheets API 讀寫試算表，經 Drive API 核對並讀取照片。共用雲端硬碟模式使用內容管理員 |
| 照片上傳帳號 | Frank 使用原有 Gmail。用 `drive.file` 授權四個照片資料夾，持有新上傳的原圖與預覽並承擔容量 |
| Windows 和 Mac Worker | 各有 Google「檢視者」身分，使用 `drive.readonly` 讀取同一個指定位置。Supabase 租約只管理派工。Worker 處理當輪照片時另外核對預覽資料夾、Drive ID 與 SHA-256 |
| Supabase | 帳號、角色、綁定與短期搭配任務。照片由 Google 保存 |
| 拍照的裝置 | IndexedDB 保存衣櫃、預覽快取與待上傳的原圖。Google 回報容量不足時保留原圖，下次同步再試 |

Google 以具名共用權限限制對 Frank 資料夾的存取。Outfit 再核對試算表與四個子資料夾的 ID 和實際父資料夾。個人資料夾模式在綁定時核對根目錄、試算表和照片資料夾的共用權限，並確認上傳帳號身分、角色及 `drive.file` 範圍。正式切換才調整舊資料的共用權限。

照片模式僅在後端已設定工作區時開放，還須通過 Google 權限核對。正式站發布後，若尚未完成設定，仍可用紀錄模式同步既有試算表。

### 查看、切換及重設方案

「目前方案」顯示帳號正在使用的同步設定。選「變更方案」才會展開選項。選新方案後按「套用方案」或「確認授權並綁定」，權限檢查通過才會改用新方案。按「取消變更」會回到目前方案。需要從頭設定時，可用「解除綁定」停止同步後再連結。已寫入的試算表與照片會保留。

### 正式站的確認流程

1. 登入 Outfit。管理者備妥指定位置的 Google 權限後，「同步紀錄與照片」會顯示固定的資料夾網址。按「確認授權並綁定」即可套用，後端查驗權限與位置後開始同步。
2. Frank 若需更新已存在的 Gmail 授權，Google 的同意頁會直接返回 Outfit，使用原綁定的試算表和四個照片資料夾。操作者的流程不會開啟 Google Drive 的選取器。
3. Google 的 OAuth 同意無法憑網址為既有項目新增個別檔案權限。首次由擁有者在下方維護流程完成。準備中顯示等待管理者，原試算表仍可用「只同步紀錄」。
4. 核對指定位置的具名權限後才會綁定照片模式。兩種模式可切換，並保留原圖、預覽與既有的檔案授權。解除連結會停用同步。

正式 Google Web OAuth 用戶端沿用 GitHub Pages 的既有回呼網址。既有 Google Web 授權續用需要 `GOOGLE_OAUTH_CLIENT_ID`、`GOOGLE_OAUTH_CLIENT_SECRET` 和 `OUTFIT_TOKEN_KEY`。授權碼由後端交換，更新權杖加密存入 Frank 的 Supabase 帳號設定。採用此既有授權的 Frank 照片由 Outfit 後端分段呼叫 Google Drive API。

### 管理者首次配置現有的個人 Drive 資料夾

1. 使用 Frank 原本的 Gmail 當上傳帳號，另準備網站編輯者和 Windows、Mac 兩個檢視者服務帳號。啟用 Drive API、Sheets API 和 Google Picker API。
2. 在現有 Frank 資料夾中使用原試算表，為單品原圖、靈感原圖、實穿原圖和預覽準備四個直屬資料夾。將網站服務帳號加為編輯者，兩台 Worker 各加為檢視者。一般存取權設為「限制」。如果根目錄下的試算表或照片資料夾另有公開或網域共用，將其恢復為限制存取。Frank 的 Gmail 保有資料夾及現有試算表的擁有者角色。
3. 在 Google Cloud 建立桌面版 OAuth 用戶端，為 Picker 設定可從 `http://127.0.0.1:5198/*` 使用的 API key。建立 repo 外的私有 JSON，內容有 `email`、`role`（Frank 設為 `owner`）、`clientId`、`clientSecret`、`projectNumber`、`pickerKey`、`rootId` 與下方格式的 `folders`。維護者在 Outfit worktree、可以連到 Google Drive API 的裝置執行下方命令。它會顯示本機授權網址，以原 Gmail 登入後，Google 對話框只列出預先指定的四個照片資料夾。擁有者授權後，工具產出 `uploader` 欄位用的秘密 JSON。出錯時回報頁面的錯誤文字。密碼和金鑰留在私有設定中。

```powershell
node scripts/authorize-drive-uploader.mjs "<私有設定 JSON 的完整路徑>" "<輸出秘密 JSON 的完整路徑>"
```

4. 在 [PersionProjects](https://supabase.com/dashboard/project/nnypwnvxpktylkptdnzu) 設定 Edge Function secret `OUTFIT_WORKSPACES`，以 Supabase Auth 使用者 UUID 作為 JSON 屬性名稱。將兩台 Worker 的 Google 金鑰各留在自己的裝置。參考 [Google 的資料夾共用權限](https://support.google.com/drive/answer/7166529) 與 [Google Drive 的 per-file 授權](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)。

```json
{
  "<Outfit 使用者的 Supabase Auth UUID>": {
    "mode": "folder",
    "rootId": "<指定個人資料夾 ID>",
    "sheetId": "<現有 Outfit 試算表 ID>",
    "folders": {
      "item": "<單品原圖資料夾 ID>",
      "inspiration": "<靈感原圖資料夾 ID>",
      "wear": "<實穿原圖資料夾 ID>",
      "preview": "<預覽資料夾 ID>"
    },
    "writer": { "email": "<網站服務帳號 client_email>", "privateKey": "<網站服務帳號 private_key>" },
    "viewers": { "windows": "<Windows 檢視者 email>", "mac": "<Mac 檢視者 email>" },
    "uploader": {
      "email": "<原 Gmail email>",
      "role": "owner",
      "clientId": "<桌面 OAuth 用戶端 ID>",
      "clientSecret": "<桌面 OAuth 用戶端機密>",
      "refreshToken": "<授權工具輸出的 refresh token>"
    }
  }
}
```

網站服務帳號和上傳帳號憑證只放在 Supabase 的私有工作區設定。網站在一般操作者按下確認後才啟用同步。兩個 Worker 的私鑰分別放在裝置。若採用組織共用雲端硬碟，可設定 `"mode": "shared"` 並以 `driveId` 指定硬碟，使用內容管理員上傳。參考 [共用雲端硬碟角色](https://developers.google.com/workspace/drive/api/guides/ref-roles)。

### 遷入既有資料

- 先匯出網站備份，保留仍在裝置上的原圖，並核對既有試算表的 Photos。Frank 以原 ID 留在原資料夾。Outfit 會保留原分頁，依現有同步規則補齊所需欄位和分頁。
- 若 Photos 已有原圖或預覽 ID，先將原圖移到 Frank 裡相應的原圖資料夾，將預覽存進預覽資料夾。舊版 App Data 預覽須由原授權／備份取回或重建。重新建立時更新 Photos 的預覽 ID，且預覽內容須和 `photo_key` 的 SHA-256 相符。任何仍指向工作區外的照片會暫停連結，原綁定保留。
- Photos 尚未填入 Drive ID 的本機原圖會在新版連結成功後照既有同步流程上傳。照片在新位置驗收後，檢查舊資料夾的連結共用權限。
- 舊版整碟授權已停用。Frank 新授權只使用 `drive.file`，不沿用歷史權杖。若仍有舊版 Google 連結，可從 [Google 帳戶的第三方連結](https://myaccount.google.com/connections) 撤銷。

## 網站與 Worker 的 Drive API

Frank 的瀏覽器使用 Outfit 登入向後端傳送每段 2 MiB 的原檔和預覽。後端自行呼叫 Drive API，並以加密票據核對帳號、資料夾、分段位置與期限。下載預覽時核對父資料夾、檔案大小和 SHA-256。其他由管理者另外設定並採用 Google Apps Script 的工作區維持既有傳輸方式。

更新或新增 `google/drive-reader/Code.gs` 和同目錄 `appsscript.json` 的 Web App 部署版本，核對 `/exec` 回應 `{"reader":5}`。指令碼只使用 `script.external_request`。Script Properties 和 PersionProjects 的 `OUTFIT_DRIVE_READER_KEY` 使用同一個 64 字元的隨機十六進位值，`OUTFIT_DRIVE_READER_URL` 指向此部署。可分開部署 v5，讓舊網站在切換前繼續使用原有的 v3 部署。

Worker v5 的 Frank 裝置角色可透過 Outfit 後端唯讀讀取 Frank 指定的預覽資料夾。兩台裝置仍各自登入 Supabase，Google 憑證留在後端。其他 Google ACL 工作區的 Worker 以自己的 Google 服務帳號向 `oauth2.googleapis.com` 取得短效 `drive.readonly` token，直接呼叫 `www.googleapis.com/drive/v3`。JWT 裝置帳號用於 Supabase，Google 服務帳號用於工作區 ACL。兩個服務的私鑰和登入憑證均由 Worker 進程保管，模型 CLI 只接收到當輪穿搭內容與預覽。

Windows 已在系統信任庫設定下探測到 OAuth 權杖端點有 HTTP 回應，Drive 端點則回 `ECONNRESET`。驗收時在使用組織核准網路或 Proxy 的同一個 Windows Worker 帳號下重試，並檢查 Mac 接手 GPT 的派工。

## 只同步紀錄

既有 Sheets 專用流程可直接把指定資料夾分享給畫面列出的 Outfit 舊版服務帳號，權限選「編輯者」。在資料夾建立原生試算表並貼資料夾連結。網站會沿用資料夾裡符合條件的試算表。照片留在拍照的裝置。已設定工作區的帳號同樣可選「只同步紀錄」，並沿用該工作區指定的試算表。

## 正式部署與驗收

1. 確認 Frank 原試算表與指定資料夾、既有 OAuth 設定，以及瀏覽器返回網址。頁面應直接從 Google 同意回到 Outfit。個人 Drive 的首次檔案授權交由擁有者在維護流程處理，正式操作頁只使用已授權的位置。若部署其他舊工作區，另核對其具名身分和 Google 中繼版本。取得使用者當次對 Supabase 設定與部署的同意。
2. 在 Outfit worktree 通過 `npm run build` 與 `npm test`，用 GitHub Actions 部署 `outfit-sync`。發布 Frank 授權功能時勾選 `require_frank_photos` 核對出包所需憑證。核對正式函式版本、ACTIVE、匿名呼叫 HTTP 401，後端相容後再發布相依前端。

```powershell
gh workflow run deploy-supabase.yml --repo qwe953751/Outfit --ref main -f reason="啟用 Outfit 專用 Google 工作區"
```

3. 用帳號實際連結，核對固定試算表一筆寫入與讀回、原檔和預覽上傳及另一台裝置的預覽取得。用專門建立的非 Outfit 私人測試檔驗證，網站與兩個 Worker 的服務帳號均無法讀取或編輯它，也確認 Worker 在專用工作區內可下載、寫入回 403。
4. 核對兩台 Worker 均以 v5 啟動並能讀取工作區。與使用者核對模型聊天會使用當輪衣櫃資料與預覽，完成設定後以實際衣櫃驗收 GPT 首選、Gemini 共識、選卡續聊及 Windows 失敗時的 Mac 接手。用公開 manifest 核對實際發布版本。正式設定或實機驗證失敗時保留可用版本，回報是哪個端點、裝置和驗證步驟失敗。
