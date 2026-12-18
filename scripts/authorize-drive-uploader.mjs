import { createHash, randomBytes } from 'node:crypto';
import { realpath, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDriveId } from '../supabase/functions/outfit-sync/chat-contract.mjs';
import { DRIVE_FILE, driveFileGrant, isGoogleUserEmail } from '../supabase/functions/outfit-sync/google-account.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const HOST = '127.0.0.1:5198';
const ORIGIN = 'http://' + HOST;
const REDIRECT = ORIGIN + '/';
const COOKIE = 'outfit_picker';
const FOLDER = 'application/vnd.google-apps.folder';
const random = () => randomBytes(32).toString('base64url');

async function privatePath(path) {
  if (!path || !isAbsolute(path)) throw new Error('請提供 repo 外的絕對路徑');
  const full = join(await realpath(dirname(path)), basename(path));
  const rel = relative(await realpath(ROOT), full);
  if (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)) throw new Error('設定與輸出必須在 repo 外');
  return full;
}

function pickerPage({ projectNumber, pickerKey }, folderIds, accessToken) {
  const data = JSON.stringify({ folderIds, projectNumber, pickerKey, accessToken }).replaceAll('<', '\\u003c');
  return '<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>設定 Outfit 上傳帳號</title>' +
    '<h1>選取指定的四個照片資料夾</h1><p>在 Frank 資料夾內勾選單品原圖、靈感原圖、實穿原圖與預覽。</p>' +
    '<button type="button" id="open" disabled>選取資料夾</button><p id="status" role="status">正在載入 Google Picker…</p>' +
    '<script src="https://apis.google.com/js/api.js"></script><script>' +
    '(' + selectFolders.toString() + ')(' + data + ');</script></html>';
}

function selectFolders(config) {
  const button = document.getElementById('open');
  const status = document.getElementById('status');
  if (!globalThis.gapi) {
    status.textContent = 'Google Picker 連線失敗';
    return;
  }
  gapi.load('picker', () => {
    button.disabled = false;
    status.textContent = '請選取四個指定資料夾';
    button.addEventListener('click', () => {
      const view = new google.picker.DocsView(google.picker.ViewId.FOLDERS);
      if (typeof view.setFileIds !== 'function') {
        status.textContent = 'Google 未提供指定資料夾的授權畫面';
        return;
      }
      view.setIncludeFolders(true).setSelectFolderEnabled(true).setMode(google.picker.DocsViewMode.LIST)
        .setFileIds(config.folderIds.join(','));
      new google.picker.PickerBuilder()
        .addView(view)
        .enableFeature(google.picker.Feature.NAV_HIDDEN)
        .enableFeature(google.picker.Feature.MULTISELECT_ENABLED)
        .setAppId(config.projectNumber)
        .setDeveloperKey(config.pickerKey)
        .setOAuthToken(config.accessToken)
        .setOrigin(location.origin)
        .setCallback(async (result) => {
          if (result.action !== google.picker.Action.PICKED) return;
          button.disabled = true;
          const ids = result.docs.map((entry) => entry.id);
          try {
            const response = await fetch('/confirm', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ ids }),
            });
            status.textContent = await response.text();
            button.disabled = response.ok;
          } catch {
            status.textContent = '連不到本機設定服務，請重試';
            button.disabled = false;
          }
        }).build().setVisible(true);
    });
  });
}

async function main() {
  const source = await privatePath(process.argv[2]);
  await privatePath(await realpath(source));
  const output = await privatePath(process.argv[3]);
  const config = JSON.parse(await readFile(source, 'utf8'));
  const { email, clientId, clientSecret, projectNumber, pickerKey, rootId, folders, role = 'writer' } = config;
  const approved = ['item', 'inspiration', 'wear', 'preview'].map((kind) => folders?.[kind]);
  if (!['owner', 'writer'].includes(role) || !isGoogleUserEmail(email) || !/^[0-9]+-[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$/.test(clientId) ||
      typeof clientSecret !== 'string' || !clientSecret || !/^[0-9]{6,20}$/.test(projectNumber) ||
      !/^[a-zA-Z0-9_-]{20,100}$/.test(pickerKey) || ![rootId, ...approved].every(isDriveId) ||
      new Set([rootId, ...approved]).size !== 5) throw new Error('請核對 Google OAuth、Picker 與指定資料夾設定');

  const state = random();
  const verifier = random();
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const session = random();
  let current;
  let finishing = false;
  const respond = (res, status, text, headers = {}) => {
    res.writeHead(status, {
      'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff', ...headers,
    });
    res.end(text);
  };
  async function handle(req, res) {
    if (req.headers.host !== HOST) return respond(res, 403, '請在同一台電腦開啟設定連結');
    const url = new URL(req.url, ORIGIN);
    if (req.method === 'GET' && url.pathname === '/start') {
      const authorization = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      authorization.search = new URLSearchParams({
        client_id: clientId, login_hint: email, scope: DRIVE_FILE, redirect_uri: REDIRECT, response_type: 'code',
        state, code_challenge: challenge, code_challenge_method: 'S256',
        access_type: 'offline', prompt: 'consent', include_granted_scopes: 'false',
      });
      return respond(res, 303, '', { Location: authorization.href });
    }
    if (req.method === 'GET' && url.pathname === '/') {
      const code = url.searchParams.get('code');
      if (!code || url.searchParams.get('state') !== state || current) return respond(res, 400, '授權已過期或帳號沒有同意');
      try {
        current = await driveFileGrant({
          grant_type: 'authorization_code', client_id: clientId, client_secret: clientSecret,
          redirect_uri: REDIRECT, code, code_verifier: verifier,
        }, email);
        if (!current.refresh_token) throw new Error();
      } catch {
        current = undefined;
        return respond(res, 403, '無法核對Outfit 上傳帳號與 drive.file 權限，請重新執行本機設定');
      }
      return respond(res, 303, '', {
        Location: '/pick', 'Set-Cookie': COOKIE + '=' + session + '; HttpOnly; SameSite=Lax; Path=/',
      });
    }
    if (!current || !req.headers.cookie?.split('; ').includes(COOKIE + '=' + session)) return respond(res, 403, '請先用指定的 Google 帳號授權');
    if (req.method === 'GET' && url.pathname === '/pick') {
      return respond(res, 200, pickerPage(config, approved, current.access_token), {
        'Content-Type': 'text/html; charset=utf-8', 'Referrer-Policy': 'strict-origin',
      });
    }
    if (req.method !== 'POST' || url.pathname !== '/confirm' || req.headers.origin !== ORIGIN || finishing) {
      return respond(res, 403, '無法確認 Google Picker 選擇');
    }
    let contents = '';
    for await (const chunk of req) {
      contents += chunk;
      if (contents.length > 8192) return respond(res, 400, '設定資料過大');
    }
    let ids;
    try { ({ ids } = JSON.parse(contents)); } catch { return respond(res, 400, '無法讀取選擇的資料夾'); }
    if (!Array.isArray(ids) || ids.length !== approved.length || approved.some((id) => !ids.includes(id))) {
      return respond(res, 400, '請一次選取 Frank 下方已指定的四個照片資料夾');
    }
    finishing = true;
    try {
      const metadata = await Promise.all(approved.map(async (id) => {
        const request = 'https://www.googleapis.com/drive/v3/files/' + id +
          '?supportsAllDrives=true&fields=id,driveId,parents,mimeType,trashed,capabilities(canAddChildren)';
        const result = await fetch(request, {
          headers: { Authorization: 'Bearer ' + current.access_token },
          redirect: 'error', signal: AbortSignal.timeout(20_000),
        });
        if (!result.ok) throw new Error();
        return result.json();
      }));
      if (metadata.some((item, i) => item.id !== approved[i] || item.driveId || item.parents?.length !== 1 ||
        item.parents[0] !== rootId || item.mimeType !== FOLDER || item.trashed !== false || item.capabilities?.canAddChildren !== true)) {
        throw new Error();
      }
      const saved = { email, role, clientId, clientSecret, refreshToken: current.refresh_token };
      await writeFile(output, JSON.stringify(saved, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    } catch {
      finishing = false;
      return respond(res, 400, 'Google 無法核對資料夾或輸出檔已存在。請檢查設定及終端機網路');
    }
    current = undefined;
    respond(res, 200, '已完成Outfit 上傳帳號設定。可關閉視窗。');
    console.log('已將Outfit 上傳帳號憑證寫入指定的私人檔案。');
    server.close();
  }

  const server = createServer((req, res) => {
    handle(req, res).catch(() => respond(res, 500, '本機授權服務發生錯誤'));
  });
  server.requestTimeout = 30_000;
  server.on('error', () => {
    console.error('無法在本機啟動 Outfit 上傳授權，請確認連接埠 5198 可用。');
    process.exitCode = 1;
  });
  server.listen(5198, '127.0.0.1', () => console.log('以Outfit 上傳帳號開啟 ' + ORIGIN + '/start'));
  setTimeout(() => server.close(), 10 * 60_000).unref();
}

await main().catch((error) => {
  const known = error.message.startsWith('請提供') || error.message.startsWith('設定與輸出') || error.message.startsWith('請核對');
  console.error(known ? error.message : '無法讀取本機 Google 設定');
  process.exitCode = 1;
});
