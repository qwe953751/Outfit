# Outfit｜私人衣櫃與 AI 穿搭工作台

多裝置響應式（桌面／平板／手機）私人衣櫃與 AI 穿搭管理網站，視覺風格採用 **Editorial Atelier（暖紙雜誌畫報風）**。

- **正式網址（GitHub Pages）**：https://qwe953751.github.io/Outfit/
- **規劃藍圖**：[專案計劃與驗收 v1.5](Doc/plan/Outfit_%E5%B0%88%E6%A1%88%E8%A8%88%E5%8A%83%E8%88%87%E9%A9%97%E6%94%B6_v1.5.md)、[使用者流程圖 v1.5](Doc/plan/Outfit_%E4%BD%BF%E7%94%A8%E8%80%85%E6%B5%81%E7%A8%8B%E5%9C%96_v1.5.md)
- **專案狀態與交接文件**：[完成進度](Doc/%E5%AE%8C%E6%88%90%E9%80%B2%E5%BA%A6.md)｜[版本紀錄](Doc/%E7%89%88%E6%9C%AC%E7%B4%80%E9%8C%84.md)｜[TODO](Doc/TODO.md)｜[開發環境](Doc/%E9%96%8B%E7%99%BC%E7%92%B0%E5%A2%83.md)｜[裝置接手流程](Doc/%E8%A3%9D%E7%BD%AE%E6%8E%A5%E6%89%8B%E6%B5%81%E7%A8%8B.md)

## 主要功能

1. **今日搭配工作台（F03 / F03A / F07）**
   - 一次提問同頁並排呈現「AI 最佳 OOTD」與「依我的衣櫃」兩組搭配提案。
   - 內建**自動定位／指定城市即時天氣**（串接 Open-Meteo），顯示氣溫、體感、降雨機率與對應穿著提示。
   - 支援必穿／候選／疊穿限制、未入庫單品三路徑補件（F03A）、續聊「只換鞋」版本對照（`v1 / v2`）、近期潮流查證與偏好確認。
2. **我的衣櫃（R02 / R03 / R05）**
   - 購物式 3:4 雜誌比例瀏覽、類別多選篩選、可穿／清洗中／收納中／封存狀態管理與單品多照詳情。
3. **單品入庫與拍照找衣（F02 / F06 / R04）**
   - 支援桌面選檔與手機實拍上傳（自動壓縮預覽並保留原檔資訊）、單件多照設主圖、批次分組與 Drive／Sheets 同步狀態檢視。
4. **靈感收藏（F04 / F05）與搭配／實穿日記（R11–R13）**
   - 獨立收藏外部參考圖並一鍵帶入搭配工作台；記錄實穿照反查單品、管理已確認個人偏好。
5. **帳號切換、建檔流程與離線持久化（F08 / F10）**
   - 內建瀏覽器 IndexedDB 自動持久化與 JSON 匯出／匯入備份還原。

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
