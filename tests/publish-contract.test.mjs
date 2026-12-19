import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();

function collectSourceFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectSourceFiles(full));
    else if (/\.(ts|tsx|css)$/.test(entry.name)) out.push(full);
  }
  return out;
}

test('vite.config.ts 使用相對路徑 base "./" 以相容 GitHub Pages 子路徑', () => {
  const cfg = fs.readFileSync(path.join(root, 'vite.config.ts'), 'utf8');
  assert.match(cfg, /base:\s*['"]\.\/['"]/);
});

test('src/ 不可寫死根路徑 /images/，須透過 assetUrl() 解析', () => {
  const files = collectSourceFiles(path.join(root, 'src'));
  const offenders = [];
  for (const file of files) {
    const content = fs.readFileSync(file, 'utf8');
    if (/['"]\/images\//.test(content)) {
      offenders.push(path.relative(root, file));
    }
  }
  assert.deepEqual(offenders, [], `發現寫死 /images/ 路徑：${offenders.join(', ')}`);
});

test('src/ 不可出現假的雲端狀態、示範密碼或虛構欄位', () => {
  // driveFileId 在 2026-12-12 起是真的欄位：原圖實際上傳到使用者的 Google 雲端硬碟後才會有值。
  const fake = /passwordDemo|trendCitation|matchScore|寫入 Sheets|Drive ID|已同步 Drive|AI 辨識完成/;
  const offenders = collectSourceFiles(path.join(root, 'src'))
    .filter((file) => fake.test(fs.readFileSync(file, 'utf8')))
    .map((file) => path.relative(root, file));
  assert.deepEqual(offenders, []);
});

test('scripts/publish-gh-pages.sh 具備 orphan commit、bot 身分、.nojekyll 與容量守門', () => {
  const scriptPath = path.join(root, 'scripts/publish-gh-pages.sh');
  const script = fs.readFileSync(scriptPath, 'utf8');
  assert.match(script, /github-actions\[bot\]/);
  assert.match(script, /\.nojekyll/);
  assert.match(script, /GH_PAGES_SIZE_LIMIT_BYTES/);
  assert.match(script, /manifest\.json/);
});

test('publish-site.yml 必須先跑 build 與 npm test 門檻再發布', () => {
  const wf = fs.readFileSync(
    path.join(root, '.github/workflows/publish-site.yml'),
    'utf8'
  );
  const buildIdx = wf.indexOf('npm run build');
  const testIdx = wf.indexOf('npm test');
  const pubIdx = wf.indexOf('scripts/publish-gh-pages.sh');
  assert.ok(buildIdx > 0 && testIdx > buildIdx && pubIdx > testIdx);
  assert.match(wf, /contents:\s*write/);
  assert.match(wf, /GH_PAGES_REMOTE=git@github\.com:frank-Outfit\/frank-outfit\.github\.io\.git/);
  const verifyIdx = wf.indexOf('cmp -s "dist/$file" "$downloaded"');
  assert.match(wf, /for file in manifest\.json index\.html "\$entry_js" "\$entry_css"/);
  const retireIdx = wf.indexOf('if: ${{ inputs.retire_legacy }}');
  assert.ok(pubIdx < verifyIdx && verifyIdx < retireIdx);
});

test('dist 建置產物包含 index.html、有效 manifest.json 與完整圖片集', () => {
  const distDir = path.join(root, 'dist');
  assert.ok(fs.existsSync(path.join(distDir, 'index.html')), '缺少 dist/index.html');
  const manifestRaw = fs.readFileSync(path.join(distDir, 'manifest.json'), 'utf8');
  const manifest = JSON.parse(manifestRaw);

  assert.equal(manifest.app, 'Outfit');
  assert.equal(manifest.style, 'Editorial Atelier');
  assert.equal(typeof manifest.version, 'number');
  assert.ok(manifest.version > 1700000000, 'version 應為有效 Unix 時間戳');
  assert.ok(typeof manifest.commit === 'string' && manifest.commit.length >= 7);
  assert.ok(Array.isArray(manifest.images) && manifest.images.length >= 14);
  assert.doesNotMatch(fs.readFileSync(path.join(distDir, 'privacy.html'), 'utf8'), /qwe953751/i);

  for (const rel of manifest.images) {
    assert.ok(fs.existsSync(path.join(distDir, rel)), `缺少圖片：${rel}`);
  }
});

test('Doc/完成進度.md 遵守固定 7 個 ## 小節順序與標題規格', () => {
  const docPath = path.join(root, 'Doc/完成進度.md');
  const content = fs.readFileSync(docPath, 'utf8');
  const headings = content
    .split(/\r?\n/)
    .filter((line) => line.startsWith('## '))
    .map((line) => line.slice(3).trim());

  assert.deepEqual(headings, [
    '說明',
    '專案關鍵數字',
    '排程與自動化',
    '現況摘要',
    '已經能做的事',
    '踩過並且已經解掉的坑',
    '最新已發布版本',
  ]);
});
