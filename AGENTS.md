# Outfit 專案工作規則

## 回覆與溝通

- 主要使用正體中文；先給結論，再提供必要的證據、風險與下一步。
- 不把尚未驗證的推測說成既定事實。
- 給指令時說明執行位置、用途、預期結果，以及出錯時應提供的資訊。

## 每次編輯前必須重新思考

每次準備修改程式碼、文件、設定或資料前，都必須重新完成以下檢查，不得只沿用上一次編輯的假設：

1. 重新讀取最新且與修改範圍相關的 `Doc/`、`README.md`、`Doc/TODO.md` 及程式碼。
2. 確認目前 branch、HEAD、遠端 `main` 狀態、工作區變更與檔案實際內容。
3. 從需求、資料流、既有行為、相容性與失敗模式重新推導修改方案。
4. 比較至少一個較簡單或較安全的替代方案，說明為何選目前方案。
5. 修改後執行與風險相稱的 build、test 或執行驗證，並檢查是否產生非預期檔案。
6. 最新文件與目前程式或舊對話矛盾時，以最新 `main` 的 `Doc/` 與可驗證的程式行為為準，先指出矛盾再修改。

## 文件權威順序

- `Doc/完成進度.md`、`Doc/版本紀錄.md`、`Doc/TODO.md`、`Doc/開發環境.md`、`Doc/裝置接手流程.md` 是目前狀態與決策的主要依據。
- `README.md` 補充網站功能、線上網址與建置發布說明。
- `Doc/plan/Outfit_專案計劃與驗收_v1.10.md` 與 `Doc/plan/Outfit_使用者流程圖_v1.10.md` 是產品規劃與驗收藍圖。
- 每次更新 `Doc/plan/` 的計畫文件，兩份藍圖一起升到同一版，並同步更新檔名、標題、日期和所有指向最新版的連結。

## 專案架構與資料原則

- 前端為 React 19 + TypeScript + Vite 6 + Tailwind CSS v4 單頁多裝置響應式網站，定版視覺為 **Editorial Atelier（暖紙雜誌畫報風）**。
- 靜態資源一律透過 `src/utils/assets.ts` 的 `assetUrl()` 解析（搭配 `vite.config.ts` 的 `base: './'`），不可寫死 `/images/...`，確保 GitHub Pages `/Outfit/` 子路徑與本機開發一致。
- 資料存在瀏覽器 IndexedDB `outfit_wardrobe_db`（`src/utils/storage.ts`）：`state` 放快照、`photos` 放照片 Blob，照片網址寫成 `idb:<key>`，顯示時一律經 `assetUrl()`。每位使用者一份 workspace（`src/state/`）。
- 改快照格式時要升 `schemaVersion` 並在 `src/state/migrate.ts` 補遷移；舊資料庫 `outfit_atelier_db` 只讀不寫，不可刪除。
- 雲端同步：後端是 `supabase/functions/outfit-sync/`，部署在 Supabase 專案 PersionProjects（`nnypwnvxpktylkptdnzu`，不是 Investment 的專案），做法與 Investment 一致：網站用 publishable key 直接登入 Supabase Auth，帶 Authorization 呼叫函式，函式要求 `app_metadata.outfit_access` 是 `owner` 或 `member`，再用 Outfit 專屬的 Google service account（`outfit-sheet-sync` 專案，不和 Investment 共用）讀寫試算表。**儲存原則（使用者 2026-12-12 重申）：每位使用者用自己的 Google 雲端硬碟與空間——原圖存雲端硬碟、資料存 Google 試算表；Supabase 只做權限控管與暫存（帳號、角色、試算表與資料夾編號、加密的授權），不存照片或衣櫃資料。不可改用 Frank 或任何共用的雲端硬碟。** 使用者貼上自己能編輯的資料夾網址（建立帳號時或之後），選兩種連結方式之一（使用者 2026-12-13 指定，新增使用者只填帳號、密碼、資料夾，帳號就是顯示名稱）：**只用連結**（預設）＝資料夾的一般存取權設成「知道連結的任何人＋編輯者」，不授權 Google，service account 靠連結讀寫資料夾裡的試算表（它沒有雲端硬碟空間，建不了檔時請使用者在資料夾裡新增一份空白試算表），原圖留在拍照的裝置、不算待處理，之後可再授權；**授權 Google**＝授權一次（OAuth，`drive`＋`drive.appdata`；Google 列為受限權限，未驗證時有警告、專案最多 100 個 Google 帳號）。`outfit_drive.mode = 'link'` 標記只用連結，`me` 的 `drive.mode` 是 `oauth`／`link`／空字串。綁定時可以貼任意資料夾；**連結中不能更換**，出問題時跳出原因讓使用者自行排查後「重新檢查」；要換資料夾得先「解除連結」，再貼任意資料夾重新綁定（使用者 2026-12-13 指定），新資料夾重建試算表與原圖資料夾，舊資料夾的檔案不搬不刪。函式用本人的授權在那個資料夾建立 `單品原圖／`、`靈感原圖／`、`實穿原圖／` 與試算表「Outfit 衣櫃資料」，把試算表分享給 service account 並綁定（已綁定、打得開的試算表沿用）。refresh token 用 `OUTFIT_TOKEN_KEY` 加密存在 `app_metadata.outfit_drive`，同步時發短效存取憑證，網站直接上傳：原圖（原本格式，不可用縮小版充當）放原圖資料夾，預覽圖放 `appDataFolder`；空間不足時跳提醒、原圖留在裝置；刪除時移到雲端硬碟垃圾桶。`me` 的 `drive.linked` 是已授權、`drive.ready` 是資料夾和試算表都建好，畫面要依 `ready` 才說「已在存」。前端在 `src/cloud/drive.ts`。前端在 `src/cloud/`，以上次同步的 `base` 做逐列三方合併。使用者與帳號（`src/cloud/account.ts`）：沒登入是訪客（`USR-GUEST`，示範資料、只存在那台）；其他使用者都是一個帳號（`data.cloud[profileId]`，Supabase Auth 的「帳號@outfit.local」，密碼就是帳號密碼），一台同時只有一個帳號登入中，開站自動登入上次的帳號；「切換使用者」直接列出所有帳號（函式的 `directory` 不用登入，只給顯示名稱、帳號與角色，不可加試算表或其他資料），點了只要輸入那個帳號的密碼。角色 `owner`（只有 Frank，所有操作都可以，帳號不能刪）／`member`；帳號未滿 10 個時任何人都能建立，滿了只有 owner 能新增，由函式用 Auth 管理 API 建立。每個帳號各自的試算表（`app_metadata.outfit_sheet`，Frank 沒設定時用 `OUTFIT_SPREADSHEET_ID`）與自己的雲端硬碟。換新憑證要經 `session()` 的 Web Locks，不可讓多個分頁拿同一個 refresh token 去換。欄位要前後端一起改（`tests/cloud.test.mjs` 會比對）。部署一律走 GitHub Actions `deploy-supabase.yml`（repo secret `SUPABASE_ACCESS_TOKEN` 只管 PersionProjects，不和 Investment 共用）；部署與改 secrets 要使用者當次同意，後端沒部署成功就不發布依賴它的前端。設定見 `Doc/Google雲端設定.md`。
- 使用者的資料夾、試算表編號、金鑰與密碼都不可寫進 repo（repo 是公開的）。本機測試用 `node tests/support/fake-cloud.mjs`。
- 左側聊天室支援 `src/engine/` 的規則引擎及訂閱 Worker。`worker/` 在獨立裝置執行模型，`outfit-sync` 與 `supabase/migrations/` 管理短期佇列與租約。照片授權、站點啟用條件與裝置設定見 [開發環境](Doc/開發環境.md#訂閱-worker)。拍照找衣使用顏色與輪廓比對。介面據實顯示同步和模型進度。
- 後續串接 Google Drive / Google Sheets 與視覺 AI 模型 API（見 `Doc/TODO.md`）時，所有憑證與金鑰不可進入前端程式碼或 git repository。唯一例外是 Supabase publishable key，它設計上就是公開的（同 Investment）。

## Skills

- **載入位置**：Claude Code 從 `.claude/skills/` 載入；Antigravity 與 Codex 從 `.agents/skills/` 載入（專案根目錄的 `AGENTS.md` 亦會由 Antigravity 與 Codex 自動載入為專案規則）。
- 兩處以一般檔案各保存同一套 16 個 skill（共 21 檔，避免 Windows Git checkout 符號連結異常），來源為 `qwe953751/Investment` 的 `Skill/`（commit `bd43202e185a241c42f60b121e80cccf1667dc2a`）。
- 內容以 Investment 為準，不在這裡改；要更新時用同一個來源 commit 同步替換兩處完整目錄（含腳本與範本，並保留執行權限），並更新上面的 commit。`tests/skills-contract.test.mjs` 會檢查兩處一致性與 `SKILL.md` frontmatter 格式。
- Skill 與本檔衝突時，以本檔為準。

## 執行環境

- Node.js 24+（本機與 CI 皆使用 Node 24+ / npm）、Python 3（`scripts/publish-gh-pages.sh` 容量守門使用）、GitHub CLI（`gh`）。
- 沒有必要的環境變數或權限時，明確停止並回報，不可用假值繼續。

## 機密與安全

- Google OAuth 憑證、API Key、使用者密碼雜湊、GitHub token 與任何 Secret 不得寫入 repository、`AGENTS.md`、文件、log、截圖或 commit。
- 回報環境變數時只回報是否已設定，不回報值。
- 任何 GitHub 寫入、刪除、push 或 Actions 操作，都先確認精確目標與範圍。

## Git 與發佈

- `main` 保存程式碼與文件；`gh-pages` 是由 CI 重新產生的 orphan 靜態快照。
- **修改一律在獨立 worktree 做**：開工前先檢查：

```bash
git rev-parse --path-format=absolute --git-dir
git rev-parse --path-format=absolute --git-common-dir
```

  - 兩者不同＝已在 worktree 裡，直接操作。
  - 兩者相同＝在主資料夾，先開 worktree 再改檔；主資料夾不改檔、不 commit、不使用 `git stash`。
- 不可手動修改 `gh-pages` 的歷史快照，也不從本機直接硬推 `gh-pages`；發布一律透過 GitHub Actions（`.github/workflows/publish-site.yml`）。
- **每次 commit 前，先判斷是否需要同步更新 `Doc/完成進度.md`、`Doc/版本紀錄.md` 或 `Doc/TODO.md`**；判斷不需要時須在回報說明原因。
- `Doc/完成進度.md` 的排版是固定 7 個 `##` 小節規格，更新前先讀該檔〈說明〉的「排版規格」表。

### 推送 `main` 前的固定檢查

在自己的 worktree 根目錄執行：

```bash
git status --short --branch
git diff --check
npm run build
npm test
```

確認建置與測試全數通過後，再執行：

```bash
git fetch origin main
git log --oneline HEAD..origin/main   # 有輸出須先 git rebase origin/main 並重跑 build + test
git push origin HEAD:main
```

### 已驗證的網站發布流程（沿用 Investment 靜態站發布機制）

1. 程式碼與文件已推上 `main`。
2. 透過 GitHub CLI 觸發 CI 發布：

```bash
gh workflow run publish-site.yml --ref main -f reason="發布更新說明"
```

3. 取得最新 run ID 並監看結果：

```bash
gh run list --workflow publish-site.yml --limit 5 --json databaseId,status,conclusion,headSha,createdAt
gh run watch <RUN_ID> --exit-status --interval 10
gh run view <RUN_ID> --json status,conclusion,headSha,url,jobs
```

4. **發布後固定驗證（Actions 綠燈不算數，必須核對線上版本）**：

```bash
# 1. 檢查 gh-pages 分支上的 manifest.json
gh api 'repos/qwe953751/Outfit/contents/manifest.json?ref=gh-pages' --jq '.content' | base64 -d

# 2. 檢查公開網址的 manifest.json（須與 gh-pages 同版同 commit）
curl -sS "https://qwe953751.github.io/Outfit/manifest.json?verify=$(date +%s)"

# 3. 檢查首頁與圖片 HTTP 200，以及網站總容量（上限 1 GB，truncated 必為 false）
curl -sS -o /dev/null -w "HOME: %{http_code}\n" "https://qwe953751.github.io/Outfit/?verify=$(date +%s)"
gh api 'repos/qwe953751/Outfit/git/trees/gh-pages?recursive=1' --jq '{truncated, total: ([.tree[] | select(.type=="blob") | .size] | add)}'
```

`gh-pages` API 已更新但公開 URL 暫為舊版時，視為 GitHub Pages CDN 快取延遲，等待數十秒後重試直到同版為止。

## 驗證與除錯

- 優先重現問題，再用最小範圍修改。
- 任何聲稱「已修好」或「已發布」的結論都必須附上實際驗證結果（指令輸出、commit、run ID、線上版本）。
