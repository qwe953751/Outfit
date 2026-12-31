# Google 雲端設定

## Outfit/Frank 雲端

在「Google 雲端」選「只同步紀錄」或「同步紀錄與照片」。兩種模式使用同一份試算表。照片模式由本人在 Google 同意頁按一次「允許」就完成綁定，不用選檔案，也不用管理者逐一核准。Frank 使用現有的個人 Google Drive 資料夾與試算表。新增使用者填寫名稱、密碼和資料夾連結，登入後按「確認授權並綁定」，還沒有試算表時自動建立。

| 位置或身分 | 資料與權限 |
|---|---|
| Google Sheets | 指定資料夾下的原生試算表。同步單品、靈感、照片索引、搭配、實穿與偏好，分頁為 Items、Inspirations、Photos、Outfits、WearLogs、Preferences |
| Google Drive | 指定資料夾下由 Outfit 建立的四個資料夾：單品原圖、靈感原圖、實穿原圖、預覽。和試算表同一層，中間沒有多一層。Photos 的 `drive_file_id` 和 `preview_file_id` 指向原圖與預覽 |
| 網站服務帳號 | 指定資料夾的「編輯者」，透過 Sheets API 讀寫試算表，綁定時把照片資料夾放進指定資料夾，放好就收回它對照片資料夾的權限。共用雲端硬碟模式使用內容管理員 |
| 照片上傳帳號 | 使用者本人的 Gmail（Frank 用原有 Gmail）。授權範圍只有 `drive.file`：只能存取 Outfit 自己建立的檔案，看不到雲端硬碟的其他東西。照片由本人持有並計入本人的容量 |
| Windows 和 Mac Worker | 各有 Google「檢視者」身分，使用 `drive.readonly` 讀取同一個指定位置。Supabase 租約只管理派工。Worker 處理當輪照片時另外核對預覽資料夾、Drive ID 與 SHA-256 |
| Supabase | 帳號、角色、綁定與短期搭配任務。照片由 Google 保存 |
| 拍照的裝置 | IndexedDB 保存衣櫃、預覽快取與待上傳的原圖。Google 回報容量不足時保留原圖，下次同步再試 |

照片模式的後端需要 `GOOGLE_SHEETS_CLIENT_EMAIL`、`GOOGLE_SHEETS_PRIVATE_KEY`、`GOOGLE_OAUTH_CLIENT_ID`、`GOOGLE_OAUTH_CLIENT_SECRET` 和 `OUTFIT_TOKEN_KEY`。設定齊全後，每個 Outfit 帳號都能自己授權。

### 查看、切換及重設方案

「目前方案」顯示帳號正在使用的同步設定。選「變更方案」才會展開選項。選新方案後按「套用方案」或「確認授權並綁定」，權限檢查通過才會改用新方案。按「取消變更」會回到目前方案。需要從頭設定時，可用「解除綁定」停止同步後再連結。已寫入的試算表與照片會保留。

### 按下「確認授權並綁定」之後

1. 瀏覽器開啟 Google 同意頁（`accounts.google.com`），只要求 `drive.file`。已有試算表時，要用試算表擁有者的 Gmail 按「允許」，用錯帳號時面板會寫出該用哪一個。
2. Google 返回 Outfit，後端用授權碼換到更新權杖，加密後先存進該帳號的 Supabase 設定。後面的步驟若失敗，處理好再按一次即可，不用重新同意。
3. 後端以本人的授權建立四個照片資料夾，並關閉權限繼承。指定資料夾開著連結共用時，照片資料夾仍只有本人能開。
4. `drive.file` 打不開使用者指定的資料夾，所以先建在暫存資料夾，再由網站服務帳號一個一個移進指定資料夾，然後把搬空的暫存資料夾丟進垃圾桶。Google 若允許直接建在指定資料夾，就不經過暫存。
5. 確認或建立試算表，開始同步。切換成「只同步紀錄」再切回來、或重新綁定，都沿用同一份資料夾。

| 面板訊息 | 處理方式 |
|---|---|
| 請把這個資料夾分享給（服務帳號） | 網站服務帳號對指定資料夾沒有編輯權。在 Google 雲端硬碟分享給訊息裡的帳號，權限選「編輯者」，再按一次 |
| 剛才同意的不是這個資料夾的 Google 帳號 | 再按一次，在 Google 頁面改選訊息裡的 Gmail |
| Google 沒有把「單品原圖」等資料夾放進指定資料夾 | 依訊息打開它說的資料夾，把裡面 Outfit 的項目全部拖進指定資料夾，再按一次。搬到一半時，已搬和沒搬的都還能同步 |
| 「單品原圖」等資料夾已被移出指定資料夾 | 在 Google 雲端硬碟移回指定資料夾，再按一次 |
| 「Outfit 雲端資料」裡還有其他檔案或無法確認 | 照片資料夾已經放好。打開它看看，沒有要用的檔案就自己刪除 |
| 有 N 個舊照片檔不在照片資料夾裡 | 已經綁定完成。舊照片的紀錄保留，請在拍照的裝置重新加入 |
| 照片資料夾目前是公開連結 | 已經綁定完成。在 Google 雲端硬碟把照片資料夾的一般存取權改成「限制」 |

### 從「Outfit 雲端資料」搬出來

2026-12-18 到這版之前綁定的帳號，四個照片資料夾包在「Outfit 雲端資料」裡，不搬也能照常同步。要搬時，登入後在「Google 雲端」按「變更方案」，維持「同步紀錄與照片」，再按「套用方案」：

- 四個資料夾搬到指定資料夾，新使用者自動建立的試算表也一起搬。檔案編號不變，照片不用重傳，試算表不用改。
- 「Outfit 雲端資料」確認是空的才丟進垃圾桶。
- 指定資料夾裡若有自己建立的同名資料夾，Outfit 不會用到，也不會動它。Outfit 使用的四個有「限制存取」圖示（⊘），不要刪。沒有這個圖示的，確認裡面沒有要留的檔案再自己刪。

不要自己先刪掉或改放到別的資料夾。Outfit 用建立時的標記認這四個資料夾，名稱可以改。

「同步紀錄與照片」能不能按，只看後端設定和資料夾網址，不看有沒有授權過。授權就是按下去之後才發生的。

指定資料夾的「知道連結的任何人」共用會讓拿到網址的人讀寫試算表。把網站服務帳號加為具名「編輯者」之後，建議把一般存取權改成「限制」。

Google OAuth 同意畫面的發布狀態要是「實際運作中」。停在「測試中」時，更新權杖 7 天就失效，需要每週重新按一次「允許」。

網站切換前，在照片授權使用的 Google OAuth 網頁用戶端新增已授權的重新導向 URI `https://frank-outfit.github.io/`（含結尾斜線）。過渡期間保留舊站 URI，讓既有分頁能完成授權。Google Auth Platform 的品牌首頁和隱私權政策連結也要更新到新站。

### 選用：管理者代為配置固定工作區

一般帳號不需要這一節。只有要由管理者指定另一個上傳帳號，或使用組織共用雲端硬碟時，才設定 `OUTFIT_WORKSPACES`。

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

- 先匯出網站備份，保留仍在裝置上的原圖，並核對既有試算表的 Photos。Frank 以原 ID 留在原資料夾。以本人授權綁定時，指向別處的舊照片不會擋住綁定，面板會列出數量。以下的遷移要求只適用 `OUTFIT_WORKSPACES` 工作區。Outfit 會保留原分頁，依現有同步規則補齊所需欄位和分頁。
- 若 Photos 已有原圖或預覽 ID，先將原圖移到 Frank 裡相應的原圖資料夾，將預覽存進預覽資料夾。舊版 App Data 預覽須由原授權／備份取回或重建。重新建立時更新 Photos 的預覽 ID，且預覽內容須和 `photo_key` 的 SHA-256 相符。任何仍指向工作區外的照片會暫停連結，原綁定保留。
- Photos 尚未填入 Drive ID 的本機原圖會在新版連結成功後照既有同步流程上傳。照片在新位置驗收後，檢查舊資料夾的連結共用權限。
- 舊版整碟授權已停用。Frank 新授權只使用 `drive.file`，不沿用歷史權杖。若仍有舊版 Google 連結，可從 [Google 帳戶的第三方連結](https://myaccount.google.com/connections) 撤銷。

## 網站與 Worker 的 Drive API

Frank 的瀏覽器使用 Outfit 登入向後端傳送每段 2 MiB 的原檔和預覽。後端自行呼叫 Drive API，並以加密票據核對帳號、資料夾、分段位置與期限。下載預覽時核對父資料夾、檔案大小和 SHA-256。其他由管理者另外設定並採用 Google Apps Script 的工作區維持既有傳輸方式。

更新或新增 `google/drive-reader/Code.gs` 和同目錄 `appsscript.json` 的 Web App 部署版本，核對 `/exec` 回應 `{"reader":5}`。指令碼只使用 `script.external_request`。Script Properties 和 PersionProjects 的 `OUTFIT_DRIVE_READER_KEY` 使用同一個 64 字元的隨機十六進位值，`OUTFIT_DRIVE_READER_URL` 指向此部署。可分開部署 v5，讓舊網站在切換前繼續使用原有的 v3 部署。

Worker v7 透過 Outfit 後端唯讀讀取本輪的預覽圖。每次取圖都要帶當輪有效租約，後端核對裝置、租約和檔案是否列在本輪清單。純文字任務不取圖，也不需要照片授權。兩台裝置仍各自登入 Supabase，Google 憑證留在後端。其他 Google ACL 工作區的 Worker 以自己的 Google 服務帳號向 `oauth2.googleapis.com` 取得短效 `drive.readonly` token，直接呼叫 `www.googleapis.com/drive/v3`。裝置金鑰用於登入 Supabase，Google 服務帳號用於工作區 ACL。兩個服務的私鑰和登入憑證均由 Worker 進程保管，模型 CLI 只接收到當輪穿搭內容與預覽。

Windows 已在系統信任庫設定下探測到 OAuth 權杖端點有 HTTP 回應，Drive 端點則回 `ECONNRESET`。驗收時在使用組織核准網路或 Proxy 的同一個 Windows Worker 帳號下重試，並檢查 Mac 接手 GPT 的派工。

## 只同步紀錄

既有 Sheets 專用流程可直接把指定資料夾分享給畫面列出的 Outfit 舊版服務帳號，權限選「編輯者」。在資料夾建立原生試算表並貼資料夾連結。網站會沿用資料夾裡符合條件的試算表。照片留在拍照的裝置。已設定工作區的帳號同樣可選「只同步紀錄」，並沿用該工作區指定的試算表。

## 正式部署與驗收

1. 確認 Frank 原試算表與指定資料夾、既有 OAuth 設定，以及瀏覽器返回網址。頁面應直接從 Google 同意回到 Outfit 並完成綁定。若部署其他舊工作區，另核對其具名身分和 Google 中繼版本。取得使用者當次對 Supabase 設定與部署的同意。
2. 在 Outfit worktree 通過 `npm run build` 與 `npm test`，用 GitHub Actions 部署 `outfit-sync`。發布 Frank 授權功能時勾選 `require_frank_photos` 核對出包所需憑證。核對正式函式版本、ACTIVE、匿名呼叫 HTTP 401，後端相容後再發布相依前端。

```powershell
gh workflow run deploy-supabase.yml --repo qwe953751/Outfit --ref main -f reason="啟用 Outfit 專用 Google 工作區"
```

3. 用帳號實際連結，核對固定試算表一筆寫入與讀回、原檔和預覽上傳及另一台裝置的預覽取得。用專門建立的非 Outfit 私人測試檔驗證，網站與兩個 Worker 的服務帳號均無法讀取或編輯它，也確認 Worker 在專用工作區內可下載、寫入回 403。
4. 核對兩台 Worker 均以 v7 啟動並能讀取工作區。與使用者核對模型聊天會使用當輪衣櫃資料與預覽，完成設定後以實際衣櫃驗收 GPT 首選、Gemini 共識、選卡續聊及 Mac 不在線或失敗時的 Windows 接手。用公開 manifest 核對實際發布版本。正式設定或實機驗證失敗時保留可用版本，回報是哪個端點、裝置和驗證步驟失敗。
