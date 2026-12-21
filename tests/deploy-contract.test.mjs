/** 實際執行部署 workflow 與 Mac 安裝腳本裡的 shell，不只比對文字。 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { WORKER_VERSION } from '../supabase/functions/outfit-sync/chat-contract.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const workflowText = () => readFileSync(join(root, '.github/workflows/deploy-supabase.yml'), 'utf8').replaceAll('\r\n', '\n');
const shellPath = (directory) => directory.replaceAll('\\', '/');
const temporary = (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'outfit-deploy-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
};

test('部署 workflow 把全部 migration 依檔名順序合成同一次查詢', (t) => {
  const workflow = workflowText();
  const step = workflow.split('- name: 套用 Outfit 聊天任務 migration')[1].split('\n      - name:')[0];
  const script = step.split('run: |\n')[1].replace(/^ {10}/gm, '');
  const bin = temporary(t);
  writeFileSync(join(bin, 'curl'), '#!/bin/sh\nfor a in "$@"; do case "$a" in @*) cat "${a#@}";; esac; done\n');
  chmodSync(join(bin, 'curl'), 0o755);
  const run = 'curl() { bash "$RUNNER_TEMP/curl" "$@"; }\n' + script;
  const sent = execFileSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', run], {
    cwd: root, encoding: 'utf8', env: { ...process.env, RUNNER_TEMP: shellPath(bin), PROJECT_REF: 'ref', SUPABASE_ACCESS_TOKEN: 'x' },
  });
  const folder = join(root, 'supabase/migrations');
  const files = readdirSync(folder).sort();
  assert.ok(files.length >= 2);
  assert.equal(JSON.parse(sent).query.replaceAll('\r\n', '\n'),
    files.map((name) => readFileSync(join(folder, name), 'utf8').replaceAll('\r\n', '\n')).join(''));
  // 資料庫要先有新的欄位和函式，才換上會用到它們的後端。
  assert.ok(workflow.indexOf('套用 Outfit 聊天任務 migration') < workflow.indexOf('name: 部署 outfit-sync'));
});

test('派工開關只在指定時才改，而且在後端部署之後', (t) => {
  const workflow = workflowText();
  assert.match(workflow, /worker:[\s\S]*?default: keep/);
  const step = workflow.split('- name: 切換訂閱 Worker 派工')[1].split('\n      - name:')[0];
  assert.match(step, /if: inputs\.worker == 'on' \|\| inputs\.worker == 'off'/);
  assert.ok(workflow.indexOf('name: 部署 outfit-sync') < workflow.indexOf('切換訂閱 Worker 派工'));
  const bin = temporary(t);
  writeFileSync(join(bin, 'supabase'), '#!/bin/sh\necho "$@"\n');
  chmodSync(join(bin, 'supabase'), 0o755);
  const run = 'supabase() { bash "$OUTFIT_TEST_BIN/supabase" "$@"; }\n' + step.split('run: |\n')[1].replace(/^ {10}/gm, '');
  for (const [worker, value] of [['on', 'true'], ['off', 'false']]) {
    const sent = execFileSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', run], {
      encoding: 'utf8', env: { ...process.env, OUTFIT_TEST_BIN: shellPath(bin), PROJECT_REF: 'ref', WORKER: worker } });
    assert.equal(sent.trim(), 'secrets set OUTFIT_WORKER_ENABLED=' + value + ' --project-ref ref');
  }
});

test('Mac 安裝腳本複製出來的 Worker 離開 repo 也能執行，並記下版本與提交', { skip: process.platform === 'win32' }, (t) => {
  const home = temporary(t);
  const run = (...args) => execFileSync('bash', [join(root, 'scripts/install-mac-worker.sh'), ...args],
    { encoding: 'utf8', env: { ...process.env, HOME: home }, stdio: 'pipe' });
  const output = run('--files-only');
  assert.match(output, new RegExp('\\[Outfit Worker v' + WORKER_VERSION + '\\] 協定版本 ' + WORKER_VERSION));
  const installed = join(home, 'Library/Application Support/Outfit/worker');
  assert.match(readFileSync(join(installed, 'PUBLISHED_COMMIT'), 'utf8'), /^[0-9a-f]{40}(-dirty)?$|^unknown$/m);
  assert.match(run('--files-only'), /程式已放到/);
  // 只複製檔案時不建立背景服務，也不寫帳號設定。
  assert.deepEqual([existsSync(join(home, 'Library/LaunchAgents')), existsSync(join(home, '.config'))], [false, false]);
  assert.throws(() => run('--unknown'), /不認得的參數/);
  // 裝置金鑰只建立一次、只有本人可讀，印出來的是公鑰。
  const key = () => execFileSync(process.execPath, [join(installed, 'worker/worker.mjs'), '--device-key'], { encoding: 'utf8', env: { ...process.env, HOME: home } });
  const publicKey = key();
  assert.match(publicKey, /^[A-Za-z0-9_-]{43}\n$/);
  assert.equal(key(), publicKey);
  assert.equal(statSync(join(home, '.config/outfit/worker-key.pem')).mode & 0o777, 0o600);
});

test('Windows 安裝腳本複製出來的 Worker 離開 repo 也能執行；排程的啟動腳本讀設定並每次寫一組記錄', { skip: process.platform !== 'win32' }, (t) => {
  const directory = temporary(t);
  const local = join(directory, 'local');
  const profile = join(directory, 'profile');
  const env = { ...process.env, LOCALAPPDATA: local, USERPROFILE: profile, HOME: profile };
  const powershell = (file, ...args) => execFileSync('powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file, ...args], { encoding: 'utf8', env, stdio: 'pipe' });
  const install = (...args) => powershell(join(root, 'scripts/install-windows-worker.ps1'), ...args);
  const output = install('-FilesOnly');
  assert.match(output, new RegExp('\\[Outfit Worker v' + WORKER_VERSION + '\\] 協定版本 ' + WORKER_VERSION));
  const installed = join(local, 'Outfit/worker');
  const commit = readFileSync(join(installed, 'PUBLISHED_COMMIT'), 'utf8').trim();
  assert.match(commit, /^[0-9a-f]{40}(-dirty)?$|^unknown$/);
  assert.match(install('-FilesOnly'), /程式已放到/);
  // 只複製檔案時不建立排程、記錄和帳號設定。
  assert.deepEqual([existsSync(join(local, 'Outfit/Logs')), existsSync(join(profile, '.config'))], [false, false]);
  assert.throws(() => install('-Unknown'), (error) => error.status !== 0);
  assert.throws(() => install('-FilesOnly', '-Uninstall'), /只能擇一/);

  // 排程執行的 run.ps1：讀 worker.env、用指定的 Node 執行，啟動失敗也照實記下並回傳失敗，排程才會補啟動。
  mkdirSync(join(profile, '.config/outfit'), { recursive: true });
  writeFileSync(join(profile, '.config/outfit/worker.env'), ['OUTFIT_WORKER_DEVICE=phone', 'OUTFIT_NODE_PATH=' + process.execPath, ''].join('\r\n'));
  assert.throws(() => powershell(join(installed, 'run.ps1')), (error) => error.status === 1);
  const logs = readdirSync(join(local, 'Outfit/Logs'));
  const out = logs.find((name) => name.endsWith('.out.log'));
  assert.match(out, new RegExp('^chat-worker-\\d{8}-\\d{6}-' + commit.slice(0, 7) + '\\.out\\.log$'));
  assert.ok(logs.includes(out.replace('.out.log', '.err.log')));
  assert.match(readFileSync(join(local, 'Outfit/Logs', out), 'utf8'), new RegExp('\\[Outfit Worker v' + WORKER_VERSION + '\\] 失敗｜worker_config'));
});
