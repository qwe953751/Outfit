# Google 雲端設定

做法和 Investment 的台股操作表一致：

| 環節 | 做法 |
|---|---|
| 帳號 | 每位使用者一個帳號（3～20 個英文字母或數字，Supabase Auth 裡是「帳號@outfit.local」），密碼就是這個帳號的密碼。沒登入時是訪客（不用密碼、示範資料、只存在那台）。帳號未滿 10 個（含 Frank）時誰都能在網站「新增使用者」，滿了只有 Frank 能新增；網站呼叫函式的 `register`，由函式用 Auth 管理 API 建立，不開放 Supabase 的公開註冊。「切換使用者」會列出所有帳號（不用登入就看得到顯示名稱和帳號，看不到試算表或衣櫃），點自己的名字輸入密碼就登入 |
| 登入 | 網站用 Supabase 的 publishable key 直接登入 Supabase Auth。每台記得上次登入的帳號，開站自動登入；切換到別的帳號要輸入那個帳號的密碼，原本的登出 |
| 呼叫後端 | 帶 `Authorization: Bearer <登入憑證>` 呼叫 Edge Function `outfit-sync`；憑證到期用 refresh token 換新。refresh token 只能用一次，同一瀏覽器用 Web Locks 讓多個分頁一次只換一處 |
| 權限 | 函式向 `/auth/v1/user` 查驗身分，`app_metadata.outfit_access` 必須是 `owner`（最高權限，只有 Frank）或 `member`（網站建立的帳號）。只有 owner 能看全部帳號、重設別人的密碼、刪除別人的帳號；owner 帳號不能刪 |
| 連結資料夾 | 每個帳號用**自己的** Google 雲端硬碟（2026-12-12 起，見下方「儲存原則」）。使用者貼上自己雲端硬碟裡一個資料夾的網址（建立帳號時填，或登入後在「Google 雲端（試算表與原圖）」填），選兩種方式之一（使用者 2026-12-13 指定）。**只用連結**（預設）：資料夾的「一般存取權」設成「知道連結的任何人」＋「編輯者」，不用授權；函式用 service account 靠這個連結讀寫資料夾裡的試算表（沿用打得開的、或資料夾裡的「Outfit 衣櫃資料」、或使用者新增的空白試算表並改名；都沒有才試著自己建，service account 沒有空間建不了時請使用者新增一份空白試算表），原圖留在拍照的裝置，之後可以再授權 Google 升級。**授權 Google**：按「授權 Google」授權一次（Google OAuth，權限 `drive`、`drive.appdata`）。連結中不能更換資料夾，出問題時跳出原因讓使用者排查；要換得先「解除連結」，再貼任意資料夾重新綁定（使用者 2026-12-13 指定）。函式用這份授權在那個資料夾裡建立試算表「Outfit 衣櫃資料」和 `單品原圖／`、`靈感原圖／`、`實穿原圖／`，檔案都屬於使用者本人、佔本人的空間；再把試算表分享給 service account（編輯者、不寄通知信），綁定到帳號 |
| Google 試算表 | 函式用 service account 金鑰（Edge Function secrets）讀寫試算表。每個帳號各自一份：存在 `app_metadata.outfit_sheet`；Frank 沒設定過時用 secret `OUTFIT_SPREADSHEET_ID`。已經綁定、打得開的試算表（例如 Frank 的 `Outfit-Frank`）連結時沿用，不另建 |
| 照片 | 網站用 Outfit API 申請單一檔案的短效票據，Google Apps Script 透過 Drive API 分段上傳原圖及預覽圖，或讀取同一份預覽圖。使用者的雲端硬碟空間不足時，網站會保留本機原圖並在下次同步重試。 |
| 維運 | 部署與帳號權限走 GitHub Actions（`deploy-supabase.yml`）；token 是 Outfit repo 的 secret `SUPABASE_ACCESS_TOKEN`，只能管理 PersionProjects，不和 Investment 共用 |

### 儲存原則（使用者 2026-12-12 重申，依 v1.8 規劃）

- **原圖存 Google 雲端硬碟**，資料存 Google 試算表。原圖保留原本的檔名格式與內容，不拿縮小版充當原圖。
- **每位使用者用自己的**：試算表和原圖都在使用者本人的 Google 雲端硬碟（本人貼上的資料夾裡），用本人的空間；網站不管容量，放不進去就跳提醒。
- **Supabase 只做權限控管與暫存**：帳號、角色、試算表編號、雲端硬碟資料夾編號與加密的授權。不存照片、不存衣櫃資料。
- 2026-12-11 的版本把縮小照片放在 Supabase bucket `outfit-photos`，和上面兩條不符，2026-12-12 改掉；bucket 等使用者確認後刪除。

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
| 9 | 使用者 | Google Cloud 專案 `outfit-sheet-sync` → API 和服務 → 程式庫 → 啟用 **Google Drive API**（「只用連結」和「授權 Google」都要；沒啟用時網站會說「還沒啟用 Google Drive API」） | 2026-12-14 核對已啟用 |
| 10 | 使用者 | （第 10～13 步只有「授權 Google」需要；沒做時網站的授權選項停用，只能用「只用連結」）同專案 → Google Auth Platform（OAuth 同意畫面）：使用者類型「外部」、應用程式名稱 `Outfit`；資料存取加入 `https://www.googleapis.com/auth/drive` 與 `https://www.googleapis.com/auth/drive.appdata`；品牌填入正式站首頁與 [隱私權政策](https://qwe953751.github.io/Outfit/privacy.html)，再從「目標對象」發布為正式版（停在「測試」時 Google 給的授權 7 天就失效）。`drive` 是 Google 列為受限的權限，沒經過 Google 驗證時：授權畫面會顯示「Google 尚未驗證這個應用程式」，要按「進階」→「前往 Outfit」；整個專案一輩子最多 100 個 Google 帳號授權（不能重設）。Outfit 最多 10 個帳號，用得完的機會很低，不申請驗證 | 2026-12-15 Google Cloud 已顯示「實際運作中」。Drive 受限權限的 Google 審查仍待完成 |
| 11 | 使用者 | 同專案 → 用戶端 → 建立用戶端 → 網頁應用程式；已授權的重新導向 URI 填 `https://qwe953751.github.io/Outfit/`（本機開發再加 `http://localhost:5188/`） | 2026-12-14 核對既有「Outfit 網站」已設定正式回呼 |
| 12 | 使用者 | 在 PersionProjects → Edge Functions → Secrets 新增：`GOOGLE_OAUTH_CLIENT_ID`、`GOOGLE_OAUTH_CLIENT_SECRET`（上一步的用戶端 ID 與密鑰）、`OUTFIT_TOKEN_KEY`（在自己的終端機執行 `openssl rand -base64 32` 產生，直接貼進 Secrets，不要留在別處） | 2026-12-14 設定完成 |
| 13 | 維護者 | 執行 workflow `Deploy Outfit Backend`（必要的 3 個 secret 要在；授權用的 3 個要嘛都設、要嘛都不設），需使用者當次同意；成功後才發布網站 | 2026-12-15 已部署 v9 並驗證 |
| 14 | 使用者 | 在自己的 Google 雲端硬碟建一個資料夾（例如「Outfit」），複製它的網址。登入後「切換使用者」→「Google 雲端（試算表與原圖）」貼上網址、按「連結 Google」，在 Google 畫面勾選全部項目。Frank 已綁定的 `Outfit-Frank` 會沿用，資料夾裡只建三個原圖資料夾。每個帳號做一次即可，各裝置共用 | 待做 |
| 15 | 使用者 | 舊的測試單品「11111」只有縮小版，沒有原圖：刪掉後用手機重新上傳。確認沒問題後，再決定刪除 Supabase bucket `outfit-photos` | 待做 |

金鑰、密碼與 token 都不要貼進對話或 repo；試算表編號只放 Supabase（Frank 的在 secret，其他帳號的在各自的 `app_metadata`）。`OUTFIT_TOKEN_KEY` 換掉或遺失時，所有帳號要重新連結一次雲端硬碟（舊授權解不開），雲端硬碟裡的檔案不受影響。

## 網站與 Worker 的 Drive API

- 試算表由 `outfit-sync` 使用 Outfit 專用 Google 服務帳號透過 Sheets API 讀寫。用私人設備完成一次「授權 Google」後，各台設備沿用同一份帳號授權。
- 瀏覽器先向 `outfit-sync` 申請單一檔案的簽名票據，用一般 HTTPS POST 向 Google Apps Script 傳送每段 2 MiB 原檔或讀取 App Data 預覽。中繼服務只接受簽名內的 Google Drive 上傳工作及預覽圖。原圖保留原格式，完整上傳後才寫回檔案編號。照片內容直接在瀏覽器與 Google 之間傳輸。
- Worker v2 用短期租約的簽名票據領取當輪 App Data 預覽。Apps Script 向 `outfit-sync` 核對有效租約和檔案清單，再以短效 App Data 憑證向 Drive API 讀取。Worker 驗證下載雜湊。Google 權杖留在 Outfit 後端與 Apps Script。

使用 `google/drive-reader/Code.gs` 和同目錄 `appsscript.json` 更新既有 Google Apps Script Web App。指令碼僅使用 `script.external_request`。以 64 位小寫十六進位隨機金鑰設定指令碼的 Script Properties 和 PersionProjects Edge Function secrets 的 `OUTFIT_DRIVE_READER_KEY`，並將正式 `/exec` 網址設在後端 `OUTFIT_DRIVE_READER_URL`。既有部署改用新版本時沿用原網址。

依序確認 `/exec` 回應 `{"reader":3}`、未簽名請求被拒、工作台瀏覽器可從其網址送出跨站請求。部署後端及驗證傳輸服務後才發布相依前端。用真實帳號驗收 Drive 原圖、預覽、兩個裝置及 Worker 租約，通過後才啟用正式派工。曾透過 Windows 測到直接呼叫 `www.googleapis.com` 時出現 `ERR_CONNECTION_RESET`，故日常照片同步會從瀏覽器連到指令碼的公開部署網址。

## 其他人要用

1. 在自己的 Google 雲端硬碟建一個資料夾，複製網址。要用「只用連結」：對資料夾按「共用」，「一般存取權」改成「知道連結的任何人」、角色選「編輯者」；網站建不了試算表時，再在資料夾裡按「新增」→「Google 試算表」建一份空白的。
2. 在網站右上角「切換使用者」→「新增使用者」：填帳號（也是顯示的名字）、密碼（至少 6 個字）和資料夾網址，選「只用連結」或「授權 Google」。只用連結：建立時就接好資料夾裡的試算表，手機和電腦共用資料，原圖留在拍照的裝置。授權 Google：建立後到 Google 授權（「進階」→「前往」，全部勾選），回到網站時試算表「Outfit 衣櫃資料」和三個原圖資料夾就建好了，原圖也存進去。
3. Frank 登入時幫別人建立的帳號不會切換：選只用連結時一樣當場接好資料夾；選授權 Google 時請對方用新帳號登入後，在「Google 雲端（試算表與原圖）」按「授權 Google」，用**對方自己的** Google 帳號授權。
4. 資料夾可以之後再填；沒連結前衣櫃只存在登入的那台。授權後網站拿得到整個雲端硬碟的權限（Google 沒有「只限這個資料夾」的權限可選），但只在你貼的資料夾裡建立和讀寫檔案。
5. 忘記密碼：請 Frank 在「帳號管理」重設。早期設的 secret `OUTFIT_LOGIN_EMAIL` 已不使用，留著無害，可在 Secrets 頁刪除。

## 部署

```bash
gh workflow run deploy-supabase.yml --repo qwe953751/Outfit --ref main -f reason="部署 outfit-sync"
```

workflow 依序做：測試 → 確認必要的 secret 都在（授權用的沒設只警告）→ 部署 `outfit-sync` → 給 `frank@outfit.local` 寫入 `app_metadata.outfit_access = owner` → 核對函式 ACTIVE、`verify_jwt=false`，且沒登入呼叫回 401。帳號還沒建立時會停在第四步。網站建立的帳號由函式寫入 `member`，workflow 不動它們。

## 會存成什麼

| 位置 | 內容 |
|---|---|
| 只用連結時 | 只有資料夾裡的試算表（下一列）；原圖和預覽圖都留在拍照的裝置，其他裝置看不到照片。之後授權 Google 時沿用同一份試算表，另建三個原圖資料夾，這台留著的原圖在下次同步時上傳 |
| 使用者貼上的資料夾裡的試算表「Outfit 衣櫃資料」 | Items、Inspirations、Photos、Outfits、WearLogs、Preferences 分頁，自動建立；原有的分頁不動。Photos 每張照片一列，`drive_file_id` 是原圖、`preview_file_id` 是預覽圖在雲端硬碟的檔案編號。已綁定的舊試算表（例如 `Outfit-Frank`）沿用，不另建 |
| 使用者貼上的資料夾裡的 `單品原圖／`、`靈感原圖／`、`實穿原圖／` | 原圖，檔名是照片編號加原本的副檔名（例如 `PH-0103.jpeg`）。網站認編號不認名稱；原圖資料夾被丟進垃圾桶時下次同步在原處重建 |
| 同一個雲端硬碟的 App 專屬空間（`appDataFolder`） | 長邊 1200 px 的預覽圖，給其他裝置顯示用。使用者在雲端硬碟裡看不到，佔用自己的雲端硬碟容量 |
| Supabase Auth 的帳號設定 | 角色（`outfit_access`）、綁定的試算表編號（`outfit_sheet`）、雲端硬碟資料夾編號與加密的授權（`outfit_drive`）、顯示名稱（`user_metadata.outfit_name`） |
| 拍照的裝置（IndexedDB） | 預覽圖當作顯示快取；原圖只在還沒傳上雲端硬碟前暫存，傳完就刪。訪客沒有雲端硬碟，只存預覽圖 |

- 上傳的是選照片時拿到的檔案。iPhone 從網頁選照片時，Safari 通常會先把 HEIC 轉成 JPEG，網站收到的就是那份 JPEG。
- 刪掉單品、靈感或實穿紀錄後，沒有其他紀錄引用的原圖會移到 Drive 垃圾桶。App Data 不支援垃圾桶，同一內容的預覽保留以供去重。刪帳號或解除連結會保留 Drive 檔案。
- 可以直接在試算表改內容，網站下次同步會跟上。不要改第 1 列和編號欄；自己的備註請加在最右邊。舊試算表的 Photos 少了新欄位時會自動補上；那幾欄已經有自己加的內容時會停下來，請把內容往右移。

## 常見狀況

| 狀況 | 處理 |
|---|---|
| 只用連結時跳出「網站打不開這個資料夾」或「連結只能檢視」 | 資料夾沒開連結共用，或只開「檢視者」。對資料夾按「共用」，「一般存取權」改成「知道連結的任何人」、角色選「編輯者」，再按「重新檢查」。不想開連結共用就改按「授權 Google」 |
| 只用連結時跳出「網站沒辦法自己在這個資料夾裡建立試算表」 | service account 沒有雲端硬碟空間。打開資料夾按「新增」→「Google 試算表」建一份空白的（不用改名），再按「重新檢查」 |
| 跳出「還沒啟用 Google Drive API」 | 照第一次設定第 9 步啟用 |
| 忘記密碼、手機遺失 | 其他帳號：Frank 在網站「帳號管理」重設。Frank 自己的：PersionProjects 的 Users 裡重設 `frank@outfit.local` 的密碼，並登出它的所有 session |
| 後端打不開試算表 | 確認那份試算表還分享給 `outfit-sync@outfit-sheet-sync.iam.gserviceaccount.com`，權限是「編輯者」（網站建立的試算表會自動分享；被取消分享時請重新分享） |
| 跳出「只有檢視權限」「打不開綁定的雲端硬碟資料夾」「不是雲端硬碟的資料夾」 | **連結中不能更換資料夾**（使用者 2026-12-13 指定），網站跳出原因，請使用者自己排查：只有檢視權限→請擁有者在「共用」改成「編輯者」；打不開→從垃圾桶還原、確認授權時選的 Google 帳號、確認沒被取消分享。處理好後在面板按「重新檢查」，Google 授權已存著，不用再授權。綁定的根本不是資料夾（貼錯網址），或真的要改用別的資料夾：按「解除連結」，再貼正確的資料夾網址重新綁定；新資料夾會重建試算表與原圖資料夾，舊資料夾的檔案不搬不刪 |
| 跳出「你的 Google 雲端硬碟空間不足」 | 使用者自己的雲端硬碟滿了。原圖先留在拍照的裝置（不要清除瀏覽資料），文字照常同步；清出空間或升級容量後，下次同步自動補傳 |
| 新增使用者顯示「已經有 10 個帳號」 | 已達自行註冊上限，請 Frank 登入後新增，或先刪掉不用的帳號 |
| 網站顯示「同步暫停」 | 雲端突然少了很多資料。不是你刪的就選「補回雲端」 |
| 一直顯示「連不到雲端」 | 免費方案約 7 天沒使用會暫停專案。到 Dashboard 按恢復；這段期間的改動留在裝置上，恢復後自動補傳 |
| 網站顯示「沒有 Outfit 的使用權限」 | 帳號的 `app_metadata.outfit_access` 不是 `owner` 或 `member`。Frank 的重跑「給帳號 Outfit 權限」；其他帳號請在網站重新建立 |
| 打開網站又出現登入畫面 | 只有這台記得的帳號登入真的失效才會出現（改了密碼、被登出、帳號被刪、權限被移除），畫面會寫是哪個帳號與原因，可以重新輸入密碼或改用訪客；斷線或伺服器問題不會要你重新登入 |
| 頁首顯示「照片待處理」 | 資料已同步，只有照片要處理。把滑鼠移上去（手機在「切換使用者」裡）會寫原因：還沒連結 Google、資料夾還沒設定好、雲端硬碟空間不足、有原圖還在這台等上傳，或有照片的原圖不在任何地方（2026-12-11 版本上傳的只有縮小版） |
| 「Google 雲端硬碟授權已失效，請重新連結」 | 在 Google 帳號移除了網站的存取權、改了密碼，或 `OUTFIT_TOKEN_KEY` 被換掉。重新按「連結 Google」，資料夾和試算表沿用原本的 |
| 連結時顯示「請在 Google 授權畫面勾選所有項目」 | Google 授權畫面有項目沒勾。重新連結並全部勾選 |
| 連結時 Google 顯示 `redirect_uri_mismatch` | 用戶端的「已授權的重新導向 URI」少了目前網址，照第一次設定第 11 步補上（結尾的 `/` 要一樣） |
| 每次重新整理都要登入 | 這個瀏覽器沒有保留網站資料：無痕視窗、關閉視窗就清除網站資料的設定，或 iPhone Safari 多天沒開。改用一般視窗，或把網站加入主畫面 |
