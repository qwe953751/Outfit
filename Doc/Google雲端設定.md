# Google 雲端設定

## 專用工作區

「授權 Google」將已登入的 Outfit 帳號連結到管理者指定的 Google Workspace 共用雲端硬碟。Frank 的工作區稱為「Outfit/Frank 雲端」。每個 Outfit 帳號各有自己的固定工作區與服務帳號。

| 位置或身分 | 資料與權限 |
|---|---|
| Google Sheets | 同一個共用雲端硬碟根目錄的原生試算表。同步單品、靈感、照片索引、搭配、實穿與偏好，分頁為 Items、Inspirations、Photos、Outfits、WearLogs、Preferences |
| Google Drive | 同一個根目錄的四個資料夾，分別放單品原圖、靈感原圖、實穿原圖、預覽。Photos 的 `drive_file_id` 和 `preview_file_id` 指向原圖與預覽 |
| 網站服務帳號 | Google 的「內容管理員」，透過 Sheets API 讀寫指定試算表，透過 Drive API 讀寫指定照片資料夾 |
| Windows 和 Mac Worker | 各有 Google「檢視者」身分，使用 `drive.readonly` 讀取同一顆共用雲端硬碟。Supabase 租約只管理派工。Worker 處理當輪照片時另外核對預覽資料夾、Drive ID 與 SHA-256 |
| Supabase | 帳號、角色、綁定與短期搭配任務。照片由 Google 保存 |
| 拍照的裝置 | IndexedDB 保存衣櫃、預覽快取與待上傳的原圖。Google 回報容量不足時保留原圖，下次同步再試 |

Google 驗證衣櫃共用硬碟的成員角色。Outfit 後端另用固定的硬碟、試算表和資料夾 ID 限制操作。瀏覽器用自己的 Outfit 帳密登入，選「Google 雲端」的「授權 Google」即可完成連結流程。

### 初次設定

1. 在有共用雲端硬碟功能的 Google Workspace 內，開一顆專供該 Outfit 帳號使用的共用雲端硬碟。存取範圍設為「僅限共用雲端硬碟成員」。Frank 原本的個人 Drive 資料夾是現有資料來源，工作區連結採用 Workspace 共用雲端硬碟的根目錄。
2. 在 Outfit 的 Google Cloud 專案確認 Drive API 和 Sheets API 都已啟用。為該工作區建立三個獨立 Google 服務帳號。將網站帳號加入為內容管理員，Windows 和 Mac 各加入為檢視者，並確認檢視者可下載。由 Workspace 管理者確認組織政策允許這三個指定服務帳號成為成員。
3. 在該共用雲端硬碟根目錄備好一份原生試算表和四個原圖／預覽資料夾。已使用 `Outfit-Frank` 的帳號沿用現有試算表 ID，先備份後再遷入。用下方方式處理既有照片。
4. 在 [PersionProjects](https://supabase.com/dashboard/project/nnypwnvxpktylkptdnzu) 設定 Edge Function secret `OUTFIT_WORKSPACES`。以 Supabase Auth 使用者 UUID 作為 JSON 屬性名稱。把 Windows 和 Mac 的 Google 服務帳號金鑰分別存到各裝置的私有目錄。裝置啟動方式見 [開發環境](開發環境.md#訂閱-worker)。

```json
{
  "<Outfit 使用者的 Supabase Auth UUID>": {
    "driveId": "<共用雲端硬碟根目錄 ID>",
    "sheetId": "<現有 Outfit 試算表 ID>",
    "folders": {
      "item": "<單品原圖資料夾 ID>",
      "inspiration": "<靈感原圖資料夾 ID>",
      "wear": "<實穿原圖資料夾 ID>",
      "preview": "<預覽資料夾 ID>"
    },
    "writer": { "email": "<網站服務帳號 client_email>", "privateKey": "<網站服務帳號 private_key>" },
    "viewers": { "windows": "<Windows 檢視者 email>", "mac": "<Mac 檢視者 email>" }
  }
}
```

工作區設定和金鑰只放秘密管理設定。網站帳號的私鑰放 Supabase，兩台 Worker 的私鑰各在自己的裝置。服務帳號成員權限由 Workspace 管理者在 Google 設定。參考 [Google 共用雲端硬碟](https://developers.google.com/workspace/drive/api/guides/about-shareddrives) 與 [共用雲端硬碟角色](https://developers.google.com/workspace/drive/api/guides/ref-roles)。

### 遷入既有資料

- 先匯出網站備份，保留仍在裝置上的原圖，並核對既有試算表的 Photos。將既有試算表以原 ID 遷入工作區根目錄。Outfit 會保留原分頁，依現有同步規則補齊所需欄位和分頁。
- 若 Photos 已有原圖或預覽 ID，先將原圖移到工作區所屬的原圖資料夾，將預覽存進預覽資料夾。舊版 App Data 預覽須由原授權／備份取回或重建。重新建立時更新 Photos 的預覽 ID，且預覽內容須和 `photo_key` 的 SHA-256 相符。任何仍指向工作區外的照片會暫停連結，原綁定保留。
- Photos 尚未填入 Drive ID 的本機原圖會在新版連結成功後照既有同步流程上傳。照片在新位置驗收後，檢查舊資料夾的連結共用權限。
- 新版停止交換個人 OAuth 授權碼。連結成功或解除舊連結時，後端可用既有 `OUTFIT_TOKEN_KEY` 解開並撤銷歷史授權。也能從 [Google 帳戶的第三方連結](https://myaccount.google.com/connections) 撤銷。

## 網站與 Worker 的 Drive API

網站先向 Outfit 後端申請單一檔案的簽名操作票據。Google Apps Script 透過 Drive API 分段上傳原檔及預覽，每段 2 MiB。預覽經後端確認綁定後下載，指令碼核對所在硬碟、父資料夾與內容雜湊。操作票據只允許相應的檔案或上傳工作。

更新或新增 `google/drive-reader/Code.gs` 和同目錄 `appsscript.json` 的 Web App 部署版本，核對 `/exec` 回應 `{"reader":4}`。指令碼只使用 `script.external_request`。Script Properties 和 PersionProjects 的 `OUTFIT_DRIVE_READER_KEY` 使用同一個 64 字元的隨機十六進位值，`OUTFIT_DRIVE_READER_URL` 指向此部署。可分開部署 v4，讓舊網站在切換前繼續使用原有的 v3 部署。

Worker v3 以自己的 Google 服務帳號向 `oauth2.googleapis.com` 取得短效 `drive.readonly` token，直接呼叫 `www.googleapis.com/drive/v3`。JWT 裝置帳號用於 Supabase，Google 服務帳號用於工作區 ACL。兩個服務的私鑰和登入憑證均由 Worker 進程保管，模型 CLI 只接收到當輪穿搭內容與預覽。

Windows 已在系統信任庫設定下探測到 OAuth 權杖端點有 HTTP 回應，Drive 端點則回 `ECONNRESET`。驗收時在使用組織核准網路或 Proxy 的同一個 Windows Worker 帳號下重試，並檢查 Mac 接手 GPT 的派工。

## 只用連結

既有 Sheets 專用流程可直接把指定資料夾分享給畫面列出的 Outfit 舊版服務帳號，權限選「編輯者」。在資料夾建立原生試算表並貼資料夾連結。網站會沿用資料夾裡符合條件的試算表。照片留在拍照的裝置。已指定專用工作區的帳號使用「授權 Google」。

## 正式部署與驗收

1. 確認 Workspace 和角色已備妥，既有資料有備份，並核對 Google 中繼版本。取得使用者當次對 Supabase secret 設定與部署的同意。
2. 在 Outfit worktree 通過 `npm run build` 與 `npm test`，用 GitHub Actions 部署 `outfit-sync`。核對正式函式版本、ACTIVE、匿名呼叫 HTTP 401，後端相容後再發布相依前端。

```powershell
gh workflow run deploy-supabase.yml --repo qwe953751/Outfit --ref main -f reason="啟用 Outfit 專用 Google 工作區"
```

3. 用帳號實際連結，核對固定試算表一筆寫入與讀回、原檔和預覽上傳及另一台裝置的預覽取得。用專門建立的非 Outfit 私人測試檔驗證，網站與兩個 Worker 的服務帳號均無法讀取或編輯它，也確認 Worker 在專用工作區內可下載、寫入回 403。
4. 核對兩台 Worker 均以 v3 啟動並能讀取工作區。與使用者核對模型聊天會使用當輪衣櫃資料與預覽，完成設定後以實際衣櫃驗收 GPT 首選、Gemini 共識、選卡續聊及 Windows 失敗時的 Mac 接手。用公開 manifest 核對實際發布版本。正式設定或實機驗證失敗時保留可用版本，回報是哪個端點、裝置和驗證步驟失敗。
