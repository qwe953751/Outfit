import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('src/index.css 定義四邊獨立 safe-area-inset 與行動／觸控裝置左側關閉鍵規則', () => {
  const css = read('src/index.css');
  for (const inset of [
    'env(safe-area-inset-top',
    'env(safe-area-inset-right',
    'env(safe-area-inset-bottom',
    'env(safe-area-inset-left',
  ]) {
    assert.ok(css.includes(inset), `src/index.css 缺少 ${inset}`);
  }
  assert.match(css, /\.safe-modal-backdrop\b/);
  assert.match(css, /\.safe-modal-panel\b/);
  assert.match(css, /\.safe-px-3\b/);
  assert.match(css, /\.safe-px-4\b/);
  assert.match(css, /\.safe-px-nav\b/);
  assert.match(css, /\.close-header\b/);
  assert.match(css, /\.close-icon-btn\b/);
  assert.match(
    css,
    /@media\s*\(max-width:\s*1023px\),\s*\(pointer:\s*coarse\)\s*\{[\s\S]*?\.close-header\s*\{[\s\S]*?flex-direction:\s*row-reverse;/
  );
});

test('所有彈窗、對話框與可關閉面板的 X 按鈕皆套用 close-header／close-icon-btn 與無障礙標籤', () => {
  const expectedCounts = [
    ['src/components/Modals.tsx', 3],
    ['src/components/AccountModal.tsx', 1],
    ['src/components/WeatherWidget.tsx', 1],
    ['src/components/ArchiveDiaryView.tsx', 1],
    ['src/components/NotesView.tsx', 1],
    ['src/components/WorkbenchView.tsx', 1],
  ];

  for (const [file, count] of expectedCounts) {
    const src = read(file);
    const headers = src.match(/className="[^"]*(?<![\w-])close-header(?![\w-])[^"]*"/g) ?? [];
    const bodies = src.match(/className="[^"]*(?<![\w-])close-header-body(?![\w-])[^"]*"/g) ?? [];
    const buttons = src.match(/className="[^"]*(?<![\w-])close-icon-btn(?![\w-])[^"]*"/g) ?? [];
    const closeLabels = src.match(/aria-label="關閉(?:編輯)?"/g) ?? [];
    assert.equal(headers.length, count, `${file} 的 close-header 數量應為 ${count}`);
    assert.equal(bodies.length, count, `${file} 的 close-header-body 數量應為 ${count}`);
    assert.equal(buttons.length, count, `${file} 的 close-icon-btn 數量應為 ${count}`);
    assert.ok(closeLabels.length >= count, `${file} 每個關閉按鈕須有 aria-label="關閉"`);
  }

  // 所有彈窗與外殼皆套用非對稱 safe-area 類別
  assert.equal((read('src/components/Modals.tsx').match(/\bsafe-modal-backdrop\b/g) ?? []).length, 3);
  assert.match(read('src/components/AccountModal.tsx'), /\bsafe-modal-backdrop\b/);
  assert.match(read('src/components/LoginGate.tsx'), /\bsafe-modal-backdrop\b/);
  assert.match(read('src/components/AppShell.tsx'), /\bsafe-top-inset\b/);
  assert.match(read('src/components/AppShell.tsx'), /\bsafe-px-3\b/);
  assert.match(read('src/components/AppShell.tsx'), /\bsafe-px-4\b/);
  assert.match(read('src/components/AppShell.tsx'), /\bsafe-px-nav\b/);
  assert.doesNotMatch(read('index.html'), /<footer\b/i, 'index.html 不應在 #root 下方附加多餘頁尾區塊');
  // 天氣彈出面板在手機／平板靠左展開，避免溢出螢幕左側
  assert.match(read('src/components/WeatherWidget.tsx'), /\bleft-0\b[^\n]*\blg:right-0\b/);
  // 衣櫃篩選列包含顏色、版型、品牌與聯名下拉選單，編輯與入庫皆含聯名欄位
  const wardrobeView = read('src/components/WardrobeView.tsx');
  assert.match(wardrobeView, /key:\s*'color',\s*label:\s*'顏色'/);
  assert.match(wardrobeView, /key:\s*'fit',\s*label:\s*'版型'/);
  assert.match(wardrobeView, /key:\s*'brand',\s*label:\s*'品牌'/);
  assert.match(wardrobeView, /key:\s*'collaboration',\s*label:\s*'聯名'/);
  assert.match(read('src/components/Modals.tsx'), /key:\s*'collaboration',\s*label:\s*'聯名'/);
  assert.match(read('src/components/Modals.tsx'), /key:\s*'productCode',\s*label:\s*'貨號'/);
  const intakeView = read('src/components/IntakeAndMatchView.tsx');
  assert.match(intakeView, /key:\s*'collaboration',\s*label:\s*'聯名'/);
  assert.match(intakeView, /key:\s*'productCode',\s*label:\s*'貨號'/);
  // 單件入庫共用找衣入口。可以直接建檔，有上傳主圖時會先搜尋。
  assert.doesNotMatch(intakeView, /入庫與找衣模式|initialTab|ref=\{matchInput\}/);
  assert.match(intakeView, /const queryPhoto = uploadMode === 'single' \? photos\[0\] : undefined/);
  assert.match(intakeView, /\{\(!searching \|\| isManualSearch\) && \(/);
  assert.match(intakeView, /const singleReady = Boolean\(form.name.trim\(\)\) && form.category !== null/);
  assert.match(intakeView, /查看單品/);
  assert.match(intakeView, /補照到此單品/);
  assert.match(intakeView, /確認補照片/);
  assert.match(read('src/components/Modals.tsx'), /pendingPhotoAction/);
  assert.equal((wardrobeView.match(/onClick=\{onGoIntake\}/g) ?? []).length, 1);
  // 入庫與找衣相似搜尋使用 Gemini 4 Hydrogen (Low)
  const providers = read('worker/providers.mjs');
  assert.match(providers, /const effort = similarity \? 'low' : 'high';/);
  assert.match(providers, /Gemini 4 Hydrogen \(Low\)/);
});
