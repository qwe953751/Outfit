/**
 * 假的 Google Sheets、Google 授權（OAuth）、Google 雲端硬碟與 Supabase Auth（含管理 API），只模擬 outfit-sync 與網站用得到的行為。
 * 測試直接呼叫；也可以 `node tests/support/fake-cloud.mjs` 起一個本機後端
 * （帳號 frank 是最高權限、amy 是一般使用者，密碼都是 outfit-local-test；分享給後端的試算表有 BOOK 和 AMYBOOK，其他編號都打不開；
 * Google 授權畫面一律當作 Google 帳號 frank-google 按了同意，它的雲端硬碟有空資料夾 folder-frank-closet，
 * 給新使用者用的空資料夾 folder-newuser-closet，另有一個別人分享給它、只能檢視的 folder-readonly-closet；
 * /quota?account=frank-google&bytes=1 讓它的雲端硬碟變成滿的；
 * 只用連結：Google 帳號 amy-google 的 folder-link-closet 開了「知道連結的任何人＝編輯者」，folder-link-viewonly 只開「檢視者」，
 * /anyone?file=folder-link-viewonly&role=writer 改連結權限，/sa-create?on=1 讓 service account 能自己建檔（預設不能，同正式 Google）），
 * 網站用下面的指令連它（Google 授權畫面會直接同意並導回網站）：
 *   VITE_SUPABASE_URL=http://localhost:5199 \
 *   VITE_GOOGLE_AUTH_URL=http://localhost:5199/google-auth npm run dev
 */
import http from 'node:http';
import { pathToFileURL } from 'node:url';
import crypto from 'node:crypto';
import { createHandler, DRIVE_SCOPES } from '../../supabase/functions/outfit-sync/handler.js';
import { SUPABASE } from '../../src/cloud/client.ts';

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const RELAY_URL = 'https://script.google.com/macros/s/test/exec';
const OWNER = 'frank@outfit.local';
/** 和前端用同一把，前端的呼叫才會被接受。 */
const PUBLISHABLE = SUPABASE.publishableKey;
const json = (body, status = 200) => Response.json(body, { status });
const GOOGLE_CLIENT = { id: 'client.test', secret: 'client-secret' };
const FOLDER = 'application/vnd.google-apps.folder';
const SPREADSHEET = 'application/vnd.google-apps.spreadsheet';
const SERVICE_ACCOUNT = 'robot@google.test';
const s256 = (text) => crypto.createHash('sha256').update(text).digest('base64url');

const newBook = (title) => ({ title, sheets: [{ id: 0, title: '工作表1', rowCount: 1000, cells: [] }], named: [] });
const newUser = (password, app_metadata = {}, user_metadata = {}) => ({
  id: crypto.randomUUID(),
  password,
  app_metadata,
  user_metadata,
  created_at: new Date().toISOString(),
  last_sign_in_at: '',
});

export function createBackend({ password = 'correct-horse' } = {}) {
  const state = {
    /** 已分享給 service account 的試算表；不在這裡的編號都打不開。BOOK 是 OUTFIT_SPREADSHEET_ID（Frank 的）。 */
    books: { BOOK: newBook('Outfit-Frank') },
    /**
     * 使用者本人的 Google：授權碼、refresh token、存取憑證、雲端硬碟檔案（account 是擁有者，editors／viewers 是分享對象，
     * 權限沿著上層資料夾繼承；appDataFolder 只有擁有者看得到）、每個帳號的容量上限（bytes，沒設就是不限）。
     */
    google: { codes: new Map(), refresh: new Map(), access: new Map(), files: new Map(), uploads: new Map(), quota: new Map() },
    /** service account 能不能自己建檔：正式 Google 不能（它沒有雲端硬碟空間）。 */
    serviceAccountCanCreate: false,
    /** 測試用：Google Cloud 專案還沒啟用 Drive API。 */
    driveApiOff: false,
    /** 前端看到的 Google API 網址（本機伺服器模式會改成 http://localhost:5199/google）。 */
    sessions: [],
    /** 換過的 refresh token → 它屬於哪一次登入。 */
    usedRefresh: new Map(),
    users: {
      [OWNER]: newUser(password, { outfit_access: 'owner' }),
      'other@project.test': newUser('other-password'),
    },
    /** 測試用：Google 試算表暫時故障（回 503）。 */
    sheetsDown: false,
    /** 測試用：在下一次寫入試算表之前插進一件事。 */
    beforeWrite: null,
    sheetWrites: 0,
  };
  // 舊測試直接看 Frank 那份試算表。
  for (const key of ['sheets', 'named']) {
    Object.defineProperty(state, key, { get: () => state.books.BOOK[key], set: (v) => { state.books.BOOK[key] = v; } });
  }
  const byId = (id) => Object.entries(state.users).find(([, u]) => u.id === id);

  const apply = (draft, request) => {
    const [[type, r]] = Object.entries(request);
    const bad = (m) => { throw new Error(m); };
    const sheet = (id) => draft.sheets.find((s) => s.id === id) ?? bad('no sheet');
    if (type === 'addSheet') {
      const { sheetId, title, gridProperties } = r.properties;
      if (draft.sheets.some((s) => s.id === sheetId || s.title === title)) bad('duplicate sheet');
      draft.sheets.push({ id: sheetId, title, rowCount: gridProperties.rowCount, cells: [] });
    } else if (type === 'updateCells') {
      const s = sheet(r.start.sheetId);
      r.rows.forEach((row, i) => {
        const at = r.start.rowIndex + i;
        if (at >= s.rowCount) bad('out of grid');
        row.values.forEach((v, c) => { (s.cells[at] ??= [])[c] = v.userEnteredValue.stringValue; });
      });
    } else if (type === 'appendDimension') sheet(r.sheetId).rowCount += r.length;
    else if (type === 'deleteDimension') {
      const s = sheet(r.range.sheetId);
      if (s.rowCount <= 2) bad('cannot delete all non-frozen rows');
      s.cells.splice(r.range.startIndex, 1);
      s.rowCount--;
    } else if (type === 'addNamedRange') {
      if (draft.named.some((n) => n.namedRangeId === r.namedRange.namedRangeId || n.name === r.namedRange.name)) bad('duplicate range');
      draft.named.push(r.namedRange);
    } else if (type === 'deleteNamedRange') {
      const i = draft.named.findIndex((n) => n.namedRangeId === r.namedRangeId);
      if (i < 0) bad('no range');
      draft.named.splice(i, 1);
    } else if (type === 'updateSpreadsheetProperties') {
      if (r.fields !== 'title') bad('only title');
      draft.title = r.properties.title;
    } else if (type !== 'setDataValidation') bad(`unknown ${type}`);
  };

  const grant = (email, family = crypto.randomUUID()) => {
    const s = { email, family, access: crypto.randomUUID(), refresh: crypto.randomUUID() };
    state.sessions.push(s);
    return json({ access_token: s.access, refresh_token: s.refresh, user: { email } });
  };
  const user = (email) => {
    const { password: _, ...rest } = state.users[email];
    return { email, ...rest };
  };
  /** Supabase 改密碼時登出這個帳號的所有裝置（正式站行為待核對）；刪帳號時也一樣。 */
  const dropSessions = (email) => { state.sessions = state.sessions.filter((s) => s.email !== email); };

  async function request(input, init = {}) {
    const url = new URL(input);
    const bearer = init.headers?.Authorization?.replace('Bearer ', '');
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;

    if (url.host === 'oauth2.googleapis.com') {
      const g = state.google;
      if (url.pathname === '/revoke') {
        const r = g.refresh.get(body.get('token'));
        if (r) r.revoked = true;
        return json({});
      }
      const type = body.get('grant_type');
      if (type === 'urn:ietf:params:oauth:grant-type:jwt-bearer') {
        const [head, claim, signature] = body.get('assertion').split('.');
        const ok = crypto.verify('RSA-SHA256', Buffer.from(`${head}.${claim}`), publicKey, Buffer.from(signature, 'base64url'));
        return ok ? json({ access_token: 'google-token' }) : json({}, 400);
      }
      if (body.get('client_id') !== GOOGLE_CLIENT.id || body.get('client_secret') !== GOOGLE_CLIENT.secret) return json({ error: 'invalid_client' }, 401);
      const issue = (refresh) => {
        const token = `ya29.${crypto.randomUUID()}`;
        g.access.set(token, refresh);
        return token;
      };
      if (type === 'authorization_code') {
        const c = g.codes.get(body.get('code'));
        g.codes.delete(body.get('code'));
        if (!c || c.redirectUri !== body.get('redirect_uri') || (c.challenge && s256(body.get('code_verifier') ?? '') !== c.challenge)) {
          return json({ error: 'invalid_grant' }, 400);
        }
        const refresh = `1//${crypto.randomUUID()}`;
        g.refresh.set(refresh, { account: c.account, scope: c.scope, revoked: false });
        return json({ access_token: issue(refresh), refresh_token: refresh, expires_in: 3599, scope: c.scope, token_type: 'Bearer' });
      }
      if (type === 'refresh_token') {
        const r = g.refresh.get(body.get('refresh_token'));
        if (!r || r.revoked) return json({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }, 400);
        const scope = body.get('scope') || r.scope;
        if (!scope.split(' ').every((entry) => r.scope.split(' ').includes(entry))) {
          return json({ error: 'invalid_scope' }, 400);
        }
        return json({ access_token: issue(body.get('refresh_token')), expires_in: 3599, scope, token_type: 'Bearer' });
      }
      return json({ error: 'unsupported_grant_type' }, 400);
    }
    if (url.host === 'www.googleapis.com') return drive(url, init, bearer, body);
    if (url.host === 'sheets.googleapis.com') {
      if (state.sheetsDown) return json({}, 503);
      if (bearer !== 'google-token') return json({}, 401);
      const id = /^\/v4\/spreadsheets\/([^/:?]+)/.exec(url.pathname)?.[1];
      // 沒有直接分享給 service account、但它靠連結（或資料夾繼承）能編輯的試算表也打得開。
      const file = state.google.files.get(id);
      if (!state.books[id] && file?.mimeType === SPREADSHEET) {
        const r = roleOf(file, SERVICE_ACCOUNT);
        if (r === 'reader') return json({ error: { code: 403, message: 'The caller does not have permission' } }, 403);
        if (r) state.books[id] = newBook(file.name);
      }
      const book = state.books[id];
      if (!book) return json({}, 404);
      if (url.pathname.endsWith(':batchUpdate')) {
        const hook = state.beforeWrite;
        state.beforeWrite = null;
        await hook?.();
        const draft = structuredClone({ sheets: book.sheets, named: book.named, title: book.title });
        try {
          body.requests.forEach((r) => apply(draft, r));
        } catch (e) {
          return json({ error: { message: e.message } }, 400);
        }
        Object.assign(book, draft);
        if (file) file.name = book.title;
        state.sheetWrites++;
        return json({});
      }
      return json({
        properties: { title: book.title },
        spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${id}/edit`,
        ...(book.named.length ? { namedRanges: book.named } : {}),
        sheets: book.sheets.map((s) => ({
          properties: { sheetId: s.id, title: s.title, gridProperties: { rowCount: s.rowCount } },
          data: [s.cells.length ? { rowData: Array.from(s.cells, (row) => (row ? { values: Array.from(row, (v) => (v ? { formattedValue: v } : {})) } : {})) } : {}],
        })),
      });
    }

    // 瀏覽器用 publishable key 只能登入；Storage 只接受後端的 secret key。
    const apikey = init.headers?.apikey;
    if (apikey !== 'sb_secret_test' && !(apikey === PUBLISHABLE && url.pathname.startsWith('/auth/'))) return json({}, 401);
    if (url.pathname.startsWith('/auth/v1/admin/')) {
      if (apikey !== 'sb_secret_test') return json({}, 401);
      const id = url.pathname.split('/')[5];
      if (!id && init.method === 'POST') {
        if (state.users[body.email]) return json({ error_code: 'email_exists', msg: 'A user with this email address has already been registered' }, 422);
        if (!body.email_confirm) throw new Error('建立的帳號要直接確認，不寄信');
        if (String(body.password).length < 6) return json({ error_code: 'weak_password' }, 422);
        state.users[body.email] = newUser(body.password, body.app_metadata, body.user_metadata);
        return json(user(body.email));
      }
      if (!id) {
        const page = Number(url.searchParams.get('page')), per = Number(url.searchParams.get('per_page'));
        return json({ users: Object.keys(state.users).slice((page - 1) * per, page * per).map(user) });
      }
      const found = byId(id);
      if (!found) return json({ error_code: 'user_not_found' }, 404);
      const [email, u] = found;
      if (init.method === 'DELETE') {
        delete state.users[email];
        dropSessions(email);
        return json({});
      }
      if (init.method === 'PUT') {
        if (body.app_metadata) u.app_metadata = Object.fromEntries(Object.entries({ ...u.app_metadata, ...body.app_metadata }).filter(([, v]) => v !== null));
        if (body.password) {
          u.password = body.password;
          dropSessions(email);
        }
      }
      return json(user(email));
    }
    if (url.pathname === '/auth/v1/token') {
      if (url.searchParams.get('grant_type') === 'password') {
        if (state.users[body.email]?.password !== body.password) return json({ error_code: 'invalid_credentials' }, 400);
        state.users[body.email].last_sign_in_at = new Date().toISOString();
        return grant(body.email);
      }
      const i = state.sessions.findIndex((s) => s.refresh === body.refresh_token);
      if (i >= 0) {
        const [s] = state.sessions.splice(i, 1);
        state.usedRefresh.set(s.refresh, s.family);
        return grant(s.email, s.family);
      }
      // 同 Supabase：用過的 refresh token 又被拿來換，當成外洩，整個登入作廢（真的 Supabase 容許 10 秒內重送，這裡更嚴格）。
      const family = state.usedRefresh.get(body.refresh_token);
      if (!family) return json({ error_code: 'refresh_token_not_found' }, 400);
      state.sessions = state.sessions.filter((s) => s.family !== family);
      return json({ error_code: 'refresh_token_already_used' }, 400);
    }
    if (url.pathname === '/auth/v1/user') {
      const s = state.sessions.find((x) => x.access === bearer);
      return s ? json(user(s.email)) : json({ msg: 'invalid JWT' }, 401);
    }
    if (url.pathname === '/auth/v1/logout') {
      state.sessions = state.sessions.filter((s) => s.access !== bearer);
      return new Response(null, { status: 204 });
    }
    // Supabase 只做登入與權限：沒有 Storage（照片不放 Supabase）。
    if (url.pathname.startsWith('/storage/')) throw new Error(`不該呼叫 Supabase Storage：${url.pathname}`);
    return json({ message: 'not found' }, 404);
  }

  /** 這個 Google 帳號對檔案的權限：owner／writer／reader／''（看不到）。分享沿著上層資料夾繼承。 */
  function roleOf(f, account, depth = 0) {
    if (!f || depth > 20) return '';
    if (f.parents?.includes('appDataFolder')) return f.account === account ? 'owner' : '';
    if (f.account === account) return 'owner';
    if (f.editors?.includes(account)) return 'writer';
    // 「知道連結的任何人」：任何登入的 Google 身分（含 service account）拿檔案編號就能用。
    if (f.anyone === 'writer') return 'writer';
    const inherited = (f.parents ?? []).map((p) => roleOf(state.google.files.get(p), account, depth + 1)).find(Boolean);
    return inherited || (f.viewers?.includes(account) || f.anyone === 'reader' ? 'reader' : '');
  }
  const used = (account) => [...state.google.files.values()].filter((f) => f.account === account).reduce((n, f) => n + (f.data?.length ?? 0), 0);

  /** 假的 Google 雲端硬碟（完整 drive 權限＋appdata：看得到自己的與分享給自己的檔案）。 */
  async function drive(url, init, bearer, body) {
    const g = state.google;
    const path = url.pathname;
    const method = init.method ?? 'GET';
    const error = (status, message, reason) => json({ error: { code: status, message, ...(reason ? { errors: [{ reason }] } : {}) } }, status);
    // 可續傳上傳的第二步：上傳網址本身就是授權，不帶 Authorization。
    if (path === '/upload/drive/v3/files' && method === 'PUT') {
      const meta = g.uploads.get(url.searchParams.get('upload_id'));
      if (!meta) return error(404, 'upload not found');

      const data = init.body instanceof Blob ? Buffer.from(await init.body.arrayBuffer()) : Buffer.from(init.body ?? '');
      const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(init.headers?.['Content-Range'] ?? '');
      const offset = meta.received?.length ?? 0;
      if (range && (+range[1] !== offset || +range[2] + 1 !== offset + data.length || +range[3] < offset + data.length)) {
        return error(400, 'invalid chunk range');
      }
      const limit = g.quota.get(meta.account);
      if (limit !== undefined && used(meta.account) + offset + data.length > limit) {
        return error(403, "The user's Drive storage quota has been exceeded.", 'storageQuotaExceeded');
      }
      const combined = meta.received ? Buffer.concat([meta.received, data]) : data;
      if (range && combined.length < +range[3]) {
        meta.received = combined;
        return new Response(null, { status: 308, headers: { Range: 'bytes=0-' + (combined.length - 1) } });
      }
      delete meta.received;
      g.uploads.delete(url.searchParams.get('upload_id'));
      const id = `file-${crypto.randomUUID()}`;
      g.files.set(id, { ...meta, id, data: combined, mimeType: meta.mimeType ?? init.headers?.['Content-Type'], trashed: false });
      return json({ id });
    }
    const refresh = g.access.get(bearer);
    const robot = bearer === 'google-token';
    if (robot && state.driveApiOff) return error(403, 'Google Drive API has not been used in project 1 before or it is disabled.', 'accessNotConfigured');
    const account = robot ? SERVICE_ACCOUNT : refresh && !g.refresh.get(refresh)?.revoked ? g.refresh.get(refresh).account : null;
    if (!account) return error(401, 'Invalid Credentials');
    // 正式 Google：service account 沒有雲端硬碟空間，建立的檔案會算它的，所以建不了。
    const noSpace = () =>
      robot && !state.serviceAccountCanCreate
        ? error(403, 'Service Accounts do not have storage quota. Leverage shared drives, or use OAuth delegation instead.', 'storageQuotaExceeded')
        : null;
    const role = (f) => roleOf(f, account);
    const canEdit = (f) => ['owner', 'writer'].includes(role(f));
    const parentsOk = (parents = []) => {
      for (const p of parents) {
        if (p === 'appDataFolder') continue;
        const f = g.files.get(p);
        if (!f || !role(f)) return error(404, `File not found: ${p}.`);
        if (!canEdit(f)) return error(403, 'The user does not have sufficient permissions for this file.', 'insufficientFilePermissions');
      }
      return null;
    };
    if (path === '/upload/drive/v3/files' && method === 'POST') {
      if (url.searchParams.get('uploadType') !== 'resumable') return error(400, 'only resumable');
      const meta = typeof body === 'object' ? body : JSON.parse(body);
      const bad = parentsOk(meta.parents) ?? noSpace();
      if (bad) return bad;
      const id = crypto.randomUUID();
      g.uploads.set(id, { ...meta, account, parents: meta.parents ?? ['root'] });
      return new Response(null, { status: 200, headers: { Location: `https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=${id}` } });
    }
    if (path === '/drive/v3/files' && method === 'POST') {
      const bad = parentsOk(body.parents) ?? noSpace();
      if (bad) return bad;
      const id = `${body.mimeType === FOLDER ? 'folder' : body.mimeType === SPREADSHEET ? 'sheet' : 'file'}-${crypto.randomUUID()}`;
      g.files.set(id, { ...body, id, account, parents: body.parents ?? ['root'], trashed: false });
      return json({ id });
    }
    if (path === '/drive/v3/files' && method === 'GET') {
      const q = url.searchParams.get('q') ?? '';
      const parent = /'([^']+)' in parents/.exec(q)?.[1];
      const key = /value='([^']+)'/.exec(q)?.[1];
      const name = /name = '([^']+)'/.exec(q)?.[1];
      const mimeType = /mimeType = '([^']+)'/.exec(q)?.[1];
      const files = [...g.files.values()].filter(
        (f) =>
          role(f) && !f.trashed && f.parents.includes(parent) &&
          (key === undefined || f.appProperties?.outfit_key === key) &&
          (name === undefined || f.name === name) &&
          (mimeType === undefined || f.mimeType === mimeType)
      );
      return json({ files: files.map((f) => ({ id: f.id })) });
    }
    const share = /^\/drive\/v3\/files\/([^/]+)\/permissions$/.exec(path)?.[1];
    if (share && method === 'POST') {
      const file = g.files.get(decodeURIComponent(share));
      if (!file || !role(file)) return error(404, 'File not found');
      if (!canEdit(file)) return error(403, 'The user does not have sufficient permissions for this file.', 'insufficientFilePermissions');
      (file.shares ??= []).push({ ...body, notify: url.searchParams.get('sendNotificationEmail') !== 'false' });
      // 試算表分享給 service account 之後，後端才打得開。
      if (body.emailAddress === SERVICE_ACCOUNT && file.mimeType === SPREADSHEET) state.books[file.id] ??= newBook(file.name);
      else if (body.role === 'writer') (file.editors ??= []).push(body.emailAddress);
      else (file.viewers ??= []).push(body.emailAddress);
      return json({ id: `perm-${crypto.randomUUID()}` });
    }
    const id = /^\/drive\/v3\/files\/([^/]+)$/.exec(path)?.[1];
    const file = id && g.files.get(decodeURIComponent(id));
    if (!file || !role(file)) return error(404, 'File not found');
    if (method === 'PATCH') {
      if (!canEdit(file)) return error(403, 'The user does not have sufficient permissions for this file.', 'insufficientFilePermissions');
      Object.assign(file, typeof body === 'object' ? body : JSON.parse(body));
      return json({ id: file.id });
    }
    if (url.searchParams.get('alt') === 'media') return new Response(file.data, { headers: { 'Content-Type': file.mimeType } });
    return json({
      id: file.id,
      name: file.name,
      mimeType: file.mimeType,
      trashed: file.trashed,
      parents: file.parents,
      spaces: [file.parents.includes('appDataFolder') ? 'appDataFolder' : 'drive'],
      appProperties: file.appProperties,
      size: file.data?.length,
      capabilities: { canAddChildren: file.mimeType === FOLDER && canEdit(file) },
    });
  }

  const env = {
    SUPABASE_URL: 'https://project.test',
    SUPABASE_SECRET_KEYS: '{"default":"sb_secret_test"}',
    GOOGLE_SHEETS_CLIENT_EMAIL: SERVICE_ACCOUNT,
    GOOGLE_SHEETS_PRIVATE_KEY: JSON.stringify(privateKey),
    OUTFIT_SPREADSHEET_ID: 'BOOK',
    GOOGLE_OAUTH_CLIENT_ID: GOOGLE_CLIENT.id,
    GOOGLE_OAUTH_CLIENT_SECRET: GOOGLE_CLIENT.secret,
    OUTFIT_TOKEN_KEY: crypto.randomBytes(32).toString('base64'),
    OUTFIT_DRIVE_READER_URL: RELAY_URL,
    OUTFIT_DRIVE_READER_KEY: crypto.randomBytes(32).toString('hex'),
  };
  const handler = createHandler((name) => env[name] ?? '', request);
  const call = async (body, access) => {
    const res = await handler(
      new Request('https://project.test/functions/v1/outfit-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(access ? { Authorization: `Bearer ${access}` } : {}) },
        body: JSON.stringify(body),
      })
    );
    return { status: res.status, ...(await res.json()) };
  };
  async function fakeRelay(init) {
    const { ticket, proof, start, chunk } = JSON.parse(init.body);
    const expected = crypto.createHmac('sha256', env.OUTFIT_DRIVE_READER_KEY).update('browser-photo-v1:' + ticket).digest('hex');
    if (proof !== expected) return json({ error: 'denied' });
    const command = JSON.parse(ticket);
    if (command.expires <= Date.now()) return json({ error: 'drive_expired' });
    if (command.operation === 'upload') {
      const payload = Buffer.from(chunk, 'base64');
      const out = await request(command.location, {
        method: 'PUT',
        headers: { 'Content-Range': `bytes ${start}-${start + payload.length - 1}/${command.size}` },
        body: payload,
      });
      if (out.status === 308) return json({ offset: Number(out.headers.get('Range')?.split('-').at(-1)) + 1 });
      const data = await out.json();
      return json(out.ok ? { id: data.id } : {
        error: data.error?.errors?.[0]?.reason === 'storageQuotaExceeded' ? 'drive_full' : out.status === 404 ? 'drive_expired' : 'drive',
      });
    }
    const result = await call({ action: 'drivePhotoReadGrant', ticket, proof }, env.OUTFIT_DRIVE_READER_KEY);
    if (!result.token) return json({ error: 'denied' });
    const file = state.google.files.get(result.id);
    const media = await request('https://www.googleapis.com/drive/v3/files/' + result.id + '?alt=media', {
      headers: { Authorization: 'Bearer ' + result.token },
    });
    if (!media.ok || file.trashed || !file.parents.includes('appDataFolder') ||
        file.appProperties?.outfit_key !== result.key) return json({ error: 'photo_invalid' });
    return json({ image: Buffer.from(await media.arrayBuffer()).toString('base64'), mimeType: file.mimeType });
  }
  /** 給前端 client 用的假 fetch：函式網址交給 handler，其他交給假 Supabase。 */
  const browserFetch = async (input, init = {}) => {
    const url = new URL(input);
    if (url.href === RELAY_URL) return fakeRelay(init);
    if (url.pathname === '/functions/v1/outfit-sync') {
      if (init.headers?.apikey !== PUBLISHABLE) return json({}, 401);
      return handler(new Request(url, init));
    }
    return request(url.href, init);
  };
  return {
    state,
    env,
    handler,
    raw: call,
    browserFetch,
    /** 登入，回傳 access token；帳號可以只寫「frank」。 */
    login: async (email = OWNER, pw = password) => (await (await request('https://project.test/auth/v1/token?grant_type=password', {
      method: 'POST',
      headers: { apikey: PUBLISHABLE },
      body: JSON.stringify({ email: email.includes('@') ? email : `${email}@outfit.local`, password: pw }),
    })).json()).access_token,
    sheet: (title) => state.sheets.find((s) => s.title === title),
    /** 加一個帳號，回傳它的 id。 */
    addUser: (email, pw, app_metadata = {}, user_metadata = {}) => (state.users[email] = newUser(pw, app_metadata, user_metadata)).id,
    /** 分享一份新的試算表給 service account。 */
    addBook: (id, title) => (state.books[id] = newBook(title)),
    /** 使用者在 Google 授權畫面按了同意：回傳授權碼。account 是哪一個 Google 帳號。 */
    googleCode: ({ redirectUri = 'https://site.test/Outfit/', verifier = '', account = 'frank-google', scope = DRIVE_SCOPES.join(' ') } = {}) => {
      const code = `4/${crypto.randomUUID()}`;
      state.google.codes.set(code, { redirectUri, challenge: verifier ? s256(verifier) : '', account, scope });
      return code;
    },
    /** 某個 Google 帳號在雲端硬碟裡擁有的檔案（含資料夾）。 */
    driveFiles: (account = 'frank-google') => [...state.google.files.values()].filter((f) => f.account === account),
    /** 使用者自己在雲端硬碟建的資料夾（不是網站建的），回傳編號；editors／viewers 是分享對象。 */
    userFolder: (account = 'frank-google', { name = '我的衣櫃', parent = 'root', editors = [], viewers = [], id, anyone } = {}) => {
      const folderId = id ?? `folder-${crypto.randomUUID()}`;
      state.google.files.set(folderId, { id: folderId, name, mimeType: FOLDER, account, parents: [parent], editors, viewers, anyone, trashed: false });
      return folderId;
    },
    /** 使用者自己在資料夾裡新增的試算表（不是網站建的），回傳編號。 */
    userSheet: (account, parent, name = '未命名的試算表') => {
      const id = `sheet-${crypto.randomUUID()}`;
      state.google.files.set(id, { id, name, mimeType: SPREADSHEET, account, parents: [parent], trashed: false });
      return id;
    },
    /** 這個 Google 帳號的雲端硬碟容量上限（bytes）。 */
    setQuota: (account, bytes) => state.google.quota.set(account, bytes),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const backend = createBackend({ password: 'outfit-local-test' });
  const { state } = backend;
  // 一般使用者 amy，綁定自己的試算表 AMYBOOK；另外分享一份還沒人用的 SPAREBOOK，測綁定。
  backend.state.books.AMYBOOK = newBook('Outfit-Amy');
  backend.state.books.SPAREBOOK = newBook('Outfit-Spare');
  // 假 Google 帳號 frank-google 自己建的空資料夾，連結時貼 https://drive.google.com/drive/folders/folder-frank-closet
  backend.userFolder('frank-google', { name: '我的衣櫃', id: 'folder-frank-closet' });
  backend.userFolder('frank-google', { name: '新使用者的衣櫃', id: 'folder-newuser-closet' });
  backend.userFolder('frank-google', { name: '只能檢視的資料夾', id: 'folder-readonly-closet' });
  backend.state.google.files.get('folder-readonly-closet').account = 'someone-else';
  backend.state.google.files.get('folder-readonly-closet').viewers = ['frank-google'];
  // 只用連結：別的 Google 帳號的資料夾，開了「知道連結的任何人」。
  backend.userFolder('amy-google', { name: 'Amy 的衣櫃', id: 'folder-link-closet' });
  backend.state.google.files.get('folder-link-closet').anyone = 'writer';
  backend.userFolder('amy-google', { name: '只開檢視的連結', id: 'folder-link-viewonly' });
  backend.state.google.files.get('folder-link-viewonly').anyone = 'reader';
  backend.state.users['amy@outfit.local'] = newUser('outfit-local-test', { outfit_access: 'member', outfit_sheet: 'AMYBOOK' }, { outfit_name: 'Amy' });
  http
    .createServer(async (req, res) => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Headers', 'authorization, x-client-info, apikey, content-type, x-upload-content-type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      res.setHeader('Access-Control-Expose-Headers', 'Location');
      if (req.method === 'OPTIONS') return res.end();
      if (req.url === '/state') {
        const { books, sessions, users, google } = backend.state;
        return res.end(JSON.stringify({
          books: Object.fromEntries(Object.entries(books).map(([id, b]) => [id, Object.fromEntries(b.sheets.map((s) => [s.title, s.cells.length - 1]))])),
          sessions: sessions.map((s) => s.email),
          users: Object.fromEntries(Object.entries(users).map(([e, u]) => [e, { ...u.app_metadata, ...(u.app_metadata.outfit_drive ? { outfit_drive: { ...u.app_metadata.outfit_drive, token: u.app_metadata.outfit_drive.token ? '(已加密)' : undefined } } : {}) }])),
          drive: [...google.files.values()].map((f) => ({ id: f.id, account: f.account, name: f.name, parents: f.parents, size: f.data?.length ?? 0, mimeType: f.mimeType, trashed: f.trashed })),
        }));
      }
      // 假的 Google 授權畫面：直接當作使用者按了同意，帶著授權碼回到網站。
      if (req.url.startsWith('/google-auth?')) {
        const q = new URL(req.url, 'http://localhost').searchParams;
        const code = backend.googleCode({ redirectUri: q.get('redirect_uri'), account: 'frank-google', scope: q.get('scope') });
        state.google.codes.get(code).challenge = q.get('code_challenge');
        res.statusCode = 302;
        res.setHeader('Location', `${q.get('redirect_uri')}?${new URLSearchParams({ code, state: q.get('state'), scope: q.get('scope') })}`);
        return res.end();
      }
      if (req.url === '/wipe') return res.end(String((backend.sheet('Items').cells.length = 1)));
      // 讓憑證過期，測自動換新。
      if (req.url === '/expire') return res.end(String(backend.state.sessions.forEach((s) => { s.access = crypto.randomUUID(); })));
      if (req.url === '/signout') return res.end(String((backend.state.sessions = [])));
      // 模擬資料夾擁有者把某個 Google 帳號加成編輯者：/share?file=folder-readonly-closet&editor=frank-google
      if (req.url.startsWith('/share?')) {
        const q = new URL(req.url, 'http://localhost').searchParams;
        const file = backend.state.google.files.get(q.get('file'));
        if (file) (file.editors ??= []).push(q.get('editor'));
        return res.end(String(Boolean(file)));
      }
      // 改資料夾的「知道連結的任何人」權限：/anyone?file=folder-link-viewonly&role=writer（role 空白＝關掉）
      if (req.url.startsWith('/anyone?')) {
        const q = new URL(req.url, 'http://localhost').searchParams;
        const file = backend.state.google.files.get(q.get('file'));
        if (file) file.anyone = q.get('role') || undefined;
        return res.end(String(Boolean(file)));
      }
      if (req.url.startsWith('/sa-create?')) {
        return res.end(String((backend.state.serviceAccountCanCreate = new URL(req.url, 'http://localhost').searchParams.get('on') === '1')));
      }
      // 讓某個 Google 帳號的雲端硬碟只剩這麼多空間，測「空間不足」：/quota?account=frank-google&bytes=1
      if (req.url.startsWith('/quota?')) {
        const q = new URL(req.url, 'http://localhost').searchParams;
        return res.end(String(backend.setQuota(q.get('account'), Number(q.get('bytes')))));
      }
      const headers = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k === 'authorization' ? 'Authorization' : k === 'content-type' ? 'Content-Type' : k, v]));
      const raw = Buffer.concat(chunks);
      // 照片是二進位，不能轉成文字；JSON 才轉。
      const text = /json|text|form/.test(req.headers['content-type'] ?? '');
      const relay = req.url === '/google-relay';
      const out = await backend.browserFetch(relay ? RELAY_URL : `https://project.test${req.url}`, {
        method: req.method,
        headers,
        ...(chunks.length ? { body: text ? raw.toString() : new Blob([raw]) } : {}),
      });
      res.statusCode = out.status;
      const location = out.headers.get('Location');
      if (location) res.setHeader('Location', location);
      const bytes = Buffer.from(await out.arrayBuffer());
      if (req.url === '/functions/v1/outfit-sync') {
        const response = JSON.parse(bytes);
        if (response.url === RELAY_URL) return res.end(JSON.stringify({ ...response, url: 'http://localhost:5199/google-relay' }));
      }
      res.end(bytes);
    })
    .listen(5199, '127.0.0.1', () => console.log('http://localhost:5199'));
}
