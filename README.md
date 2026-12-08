# Outfit｜私人衣櫃與穿搭工作台

多裝置響應式（桌面／平板／手機）私人衣櫃與穿搭管理網站，視覺風格採用 **Editorial Atelier（暖紙雜誌畫報風）**。

- **正式網址（GitHub Pages）**：https://qwe953751.github.io/Outfit/
- **規劃藍圖**：[專案計劃與驗收 v1.5](Doc/plan/Outfit_%E5%B0%88%E6%A1%88%E8%A8%88%E5%8A%83%E8%88%87%E9%A9%97%E6%94%B6_v1.5.md)、[使用者流程圖 v1.5](Doc/plan/Outfit_%E4%BD%BF%E7%94%A8%E8%80%85%E6%B5%81%E7%A8%8B%E5%9C%96_v1.5.md)
- **專案狀態與交接文件**：[完成進度](Doc/%E5%AE%8C%E6%88%90%E9%80%B2%E5%BA%A6.md)｜[版本紀錄](Doc/%E7%89%88%E6%9C%AC%E7%B4%80%E9%8C%84.md)｜[TODO](Doc/TODO.md)｜[開發環境](Doc/%E9%96%8B%E7%99%BC%E7%92%B0%E5%A2%83.md)｜[裝置接手流程](Doc/%E8%A3%9D%E7%BD%AE%E6%8E%A5%E6%89%8B%E6%B5%81%E7%A8%8B.md)

## 主要功能

1. **今日搭配**：依場合、即時天氣（Open-Meteo）、必穿／候選／疊穿與個人偏好，同頁列出「理想搭配」（可含建議添購）與「依我的衣櫃」（只用可穿的單品）。選一套後可以說「只換鞋」「太熱」「這套下雨能穿嗎」，每次調整都留版本。
2. **我的衣櫃**：類別多選、可穿狀態、單品編輯、補照片、換主圖、封存與刪除。
3. **入庫與找衣**：單件多照或一次多件；入庫前先比對是否已有同一件。拍照找衣最多列 5 件候選，由使用者確認。
4. **靈感收藏、我的搭配與實穿日記**：靈感和自有單品分開；實穿照片選填，逐件勾選實際穿了什麼。
5. **多個衣櫃與備份**：同一瀏覽器可建多個衣櫃，資料互不混用；可匯出／匯入含照片的 JSON 備份。

## 目前的限制

- 資料只存在使用者當下的瀏覽器，不會跨裝置同步；Google Drive／Sheets 還沒接上。
- 沒有密碼保護，能用該瀏覽器的人都看得到。
- 推薦是規則引擎，拍照找衣是顏色與輪廓比對，都不是 AI 模型。
- 只保存壓縮後的照片，原始照片請自行保留。

後續項目見 [TODO](Doc/TODO.md)。

## 本機開發與驗證

```bash
npm ci
npm run dev      # 啟動本機預覽（http://localhost:5188/）
npm run build    # TypeScript 檢查＋Vite 建置＋產生 dist/manifest.json
npm test         # 執行前端與發布契約測試
```

## 正式網站發布（GitHub Actions → `gh-pages`）

發布流程沿用 `qwe953751/Investment` 的靜態站發布架構（orphan commit、`github-actions[bot]`、`.nojekyll`、容量守門、`manifest.json` 線上核對）：

```bash
gh workflow run publish-site.yml --ref main -f reason="發布更新"
```

詳細驗證指令與規範見 [AGENTS.md](AGENTS.md)。
