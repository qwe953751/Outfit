import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const claudeSkillsDir = path.join(root, '.claude', 'skills');
const agentsSkillsDir = path.join(root, '.agents', 'skills');

function collectRelativeFiles(baseDir, currentDir = baseDir) {
  const out = [];
  for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
    const full = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectRelativeFiles(baseDir, full));
    } else if (entry.isFile()) {
      out.push(path.relative(baseDir, full).replace(/\\/g, '/'));
    } else if (entry.isSymbolicLink()) {
      assert.fail(`不應使用符號連結（會影響 Windows checkout）：${path.relative(root, full)}`);
    }
  }
  return out.sort();
}

function parseFrontmatter(content, fileLabel) {
  assert.ok(content.startsWith('---\n'), `${fileLabel} 缺少 YAML frontmatter 開頭 ---`);
  const endIdx = content.indexOf('\n---\n', 4);
  assert.ok(endIdx > 0, `${fileLabel} 缺少 YAML frontmatter 結尾 ---`);
  const block = content.slice(4, endIdx);
  const fields = {};
  for (const line of block.split('\n')) {
    if (!line.trim()) continue;
    const colonIdx = line.indexOf(':');
    assert.ok(colonIdx > 0, `${fileLabel} frontmatter 格式異常：${line}`);
    const key = line.slice(0, colonIdx).trim();
    const val = line.slice(colonIdx + 1).trim();
    assert.ok(!val.includes(': '), `${fileLabel} 的 ${key} 含未加引號的 ASCII 冒號空白`);
    fields[key] = val;
  }
  return { fields, body: content.slice(endIdx + 5) };
}

test('.agents/skills 與 .claude/skills 皆存在且含完全一致的 16 個 skill（21 檔）', () => {
  assert.ok(fs.existsSync(claudeSkillsDir), '缺少 .claude/skills');
  assert.ok(fs.existsSync(agentsSkillsDir), '缺少 .agents/skills（Antigravity / Codex 探索目錄）');

  const claudeDirs = fs
    .readdirSync(claudeSkillsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  const agentsDirs = fs
    .readdirSync(agentsSkillsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  assert.equal(claudeDirs.length, 16, `預期 16 個 skill，實際 .claude/skills 有 ${claudeDirs.length} 個`);
  assert.deepEqual(agentsDirs, claudeDirs, '.agents/skills 與 .claude/skills 的 skill 清單不一致');

  const claudeFiles = collectRelativeFiles(claudeSkillsDir);
  const agentsFiles = collectRelativeFiles(agentsSkillsDir);
  assert.equal(claudeFiles.length, 21, `預期 21 檔，實際為 ${claudeFiles.length} 檔`);
  assert.deepEqual(agentsFiles, claudeFiles, '兩處 skill 檔案清單不一致');

  for (const rel of claudeFiles) {
    const a = fs.readFileSync(path.join(claudeSkillsDir, rel));
    const b = fs.readFileSync(path.join(agentsSkillsDir, rel));
    assert.ok(a.equals(b), `檔案內容不一致：${rel}`);
  }
});

test('.agents/skills 所有 SKILL.md 符合 Antigravity / Codex frontmatter 與相對連結規格', () => {
  const dirs = fs
    .readdirSync(agentsSkillsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  for (const dir of dirs) {
    assert.match(dir, /^[a-z0-9-]+$/, `skill 目錄名稱應為小寫連字號：${dir}`);
    const skillPath = path.join(agentsSkillsDir, dir, 'SKILL.md');
    assert.ok(fs.existsSync(skillPath), `缺少 ${dir}/SKILL.md`);

    const content = fs.readFileSync(skillPath, 'utf8').replace(/\r\n/g, '\n');
    const { fields, body } = parseFrontmatter(content, `${dir}/SKILL.md`);
    assert.equal(fields.name, dir, `${dir}/SKILL.md 的 name 與目錄名不符`);
    assert.ok(fields.description && fields.description.length > 20, `${dir}/SKILL.md 的 description 過短或遺漏`);

    // 檢查相對檔案連結皆指向存在的同層附檔，且無寫死 .claude/ 路徑
    assert.ok(!body.includes('.claude/skills'), `${dir}/SKILL.md 不應寫死 .claude/skills 路徑`);
    const linkRe = /\[[^\]]+\]\(([^)]+)\)/g;
    for (const match of body.matchAll(linkRe)) {
      const target = match[1];
      if (/^https?:\/\/|^#/.test(target)) continue;
      const resolved = path.join(agentsSkillsDir, dir, target);
      assert.ok(fs.existsSync(resolved), `${dir}/SKILL.md 的相對連結目標不存在：${target}`);
    }
  }
});

test('.agents/skills/github-pages-static-publish/publish-gh-pages.sh 保留可執行權限', () => {
  const scriptPath = path.join(
    agentsSkillsDir,
    'github-pages-static-publish',
    'publish-gh-pages.sh'
  );
  assert.ok(fs.existsSync(scriptPath));
  if (process.platform !== 'win32') {
    const mode = fs.statSync(scriptPath).mode;
    assert.ok((mode & 0o111) !== 0, 'publish-gh-pages.sh 應保留可執行權限');
  }
});
