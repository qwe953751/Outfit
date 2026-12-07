#!/usr/bin/env node
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const distDir = path.resolve(process.cwd(), 'dist');
if (!fs.existsSync(path.join(distDir, 'index.html'))) {
  console.error('dist/index.html 不存在，請先執行 vite build');
  process.exit(1);
}

function getCommitSha() {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA;
  try {
    return execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

function walkFiles(dir, base = dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, base));
    } else if (entry.name !== 'manifest.json') {
      const stat = fs.statSync(full);
      results.push({
        path: path.relative(base, full).split(path.sep).join('/'),
        bytes: stat.size,
      });
    }
  }
  return results;
}

const files = walkFiles(distDir).sort((a, b) => a.path.localeCompare(b.path));
const totalBytes = files.reduce((sum, f) => sum + f.bytes, 0);
const images = files
  .filter((f) => f.path.startsWith('images/'))
  .map((f) => f.path);

const now = new Date();
const manifest = {
  app: 'Outfit',
  style: 'Editorial Atelier',
  version: Math.floor(now.getTime() / 1000),
  generatedAt: now.toISOString(),
  commit: getCommitSha(),
  fileCount: files.length,
  totalBytes,
  images,
};

const manifestPath = path.join(distDir, 'manifest.json');
fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
console.log(
  `已產生 dist/manifest.json：version=${manifest.version} commit=${manifest.commit.slice(0, 7)} files=${manifest.fileCount} size=${(totalBytes / 1e6).toFixed(2)}MB`
);
