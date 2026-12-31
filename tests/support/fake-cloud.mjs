/** 假 Supabase、Google Sheets 與 Drive。測試可呼叫 createBackend，或在 5199 啟動本機驗收服務。 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import crypto from 'node:crypto';
import { createHandler } from '../../supabase/functions/outfit-sync/handler.js';
import { DRIVE_FILE, DRIVE_READ, DRIVE_WRITE, SHEETS_WRITE } from '../../supabase/functions/outfit-sync/google-account.mjs';
import { SUPABASE } from '../../src/cloud/client.ts';
import { chatRest, openChatDb } from './chat-db.mjs';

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
const FOLDER = 'application/vnd.google-apps.folder';
const SPREADSHEET = 'application/vnd.google-apps.spreadsheet';
const SERVICE_ACCOUNT = 'robot@google.test';
/** 同一個人在每個檔案上的權限編號都一樣，和 Google 相同。 */
const permissionId = (email) => 'user-' + email;
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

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
  const devices = { windows: crypto.generateKeyPairSync('ed25519'), mac: crypto.generateKeyPairSync('ed25519') };
  const state = {
    /** 已分享給 service account 的試算表；不在這裡的編號都打不開。BOOK 是 OUTFIT_SPREADSHEET_ID（Frank 的）。 */
    books: { BOOK: newBook('Outfit-Frank') },
    google: { refresh: new Map(), uploadGrants: new Map(), grants: new Map(), drives: new Map(), files: new Map(), uploads: new Map(), quota: new Map() },
    /** service account 能不能自己建檔：正式 Google 不能（它沒有雲端硬碟空間）。 */
    serviceAccountCanCreate: false,
    /** 測試用：Google Cloud 專案還沒啟用 Drive API。 */
    driveApiOff: false,
    /** 測試用：Google 是否讓只有 drive.file 的 App 直接在別人建立的資料夾裡新增（文件沒寫，預設照 404 處理）。 */
    appMayUseForeignParent: false,
    /** Google 拒絕移動資料夾（'deny'），或回成功卻沒移（'ignore'）。 */
    moves: '',
    /** 測試用：再移動這麼多次之後 Google 就拒絕，測搬到一半失敗。 */
    movesLeft: Infinity,
    /** 測試用：剛分享的權限還沒生效，接下來這麼多次修改都被拒。 */
    shareLag: 0,
    /** 測試用：App 看不到自己沒有權限的上層資料夾編號。 */
    hideForeignParents: false,
    sessions: [],
    /** 後端產生、只能用一次的登入連結。 */
    links: new Map(),
    /** 兩台測試裝置的公鑰，取代正式的信任清單。 */
    deviceKeys: Object.fromEntries(Object.entries(devices).map(([name, pair]) => [name, pair.publicKey.export({ format: 'jwk' }).x])),
    /** 換過的 refresh token → 它屬於哪一次登入。 */
    usedRefresh: new Map(),
    users: {
      [OWNER]: newUser(password, { outfit_access: 'owner' }),
      'other@project.test': newUser('other-password'),
    },
    /** 測試用：Google 試算表暫時故障（回 503）。 */
    sheetsDown: false,
    /** 聊天佇列的 PGlite（Promise），沒用到就不建立；測試結束時用 close() 關掉。 */
    chatDb: undefined,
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
    return json({ access_token: s.access, refresh_token: s.refresh, user: { email, app_metadata: state.users[email].app_metadata } });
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
        g.uploadGrants.delete(body.get('token'));
        return json({});
      }
      if (['authorization_code', 'refresh_token'].includes(body.get('grant_type'))) {
        const code = body.get('grant_type') === 'authorization_code';
        const refresh = body.get(code ? 'code' : 'refresh_token');
        const grant = g.uploadGrants.get(refresh);
        if (!grant || (code && grant.redirectUri && grant.redirectUri !== body.get('redirect_uri'))) return json({}, 400);
        const token = crypto.randomUUID();
        g.grants.set(token, { account: grant.account, scopes: [grant.scope], picked: grant.picked });
        return json({ access_token: token, expires_in: 3599, scope: grant.scope, ...(code ? { refresh_token: refresh } : {}) });
      }
      if (body.get('grant_type') !== 'urn:ietf:params:oauth:grant-type:jwt-bearer') return json({}, 400);
      const [head, claim, signature] = body.get('assertion').split('.');
      const ok = crypto.verify('RSA-SHA256', Buffer.from(head + '.' + claim), publicKey, Buffer.from(signature, 'base64url'));
      const { iss: account, scope, sub } = JSON.parse(Buffer.from(claim, 'base64url').toString());
      if (!ok || sub) return json({}, 400);
      const token = crypto.randomUUID();
      g.grants.set(token, { account, scopes: scope.split(' ') });
      return json({ access_token: token, expires_in: 3599 });
    }
    if (url.host === 'www.googleapis.com') return drive(url, init, bearer, body);
    if (url.host === 'sheets.googleapis.com') {
      if (state.sheetsDown) return json({}, 503);
      const grant = state.google.grants.get(bearer);
      if (!grant) return json({}, 401);
      const id = /^\/v4\/spreadsheets\/([^/:?]+)/.exec(url.pathname)?.[1];
      const file = state.google.files.get(id);
      const role = file ? roleOf(file, grant.account) : grant.account === SERVICE_ACCOUNT ? 'writer' : '';
      if (!role) return json({}, 404);
      if (url.pathname.endsWith(':batchUpdate') &&
          (role === 'reader' || !grant.scopes.includes(SHEETS_WRITE))) return json({}, 403);
      if (!state.books[id] && file?.mimeType === SPREADSHEET) {
        if (role === 'reader') return json({}, 403);
        state.books[id] = newBook(file.name);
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
    // 聊天佇列：第一次用到才建資料庫，跑的是正式的 migration。
    if (url.pathname.startsWith('/rest/v1/')) return chatRest(await (state.chatDb ??= openChatDb()), url, init);
    if (url.pathname.startsWith('/auth/v1/admin/')) {
      if (apikey !== 'sb_secret_test') return json({}, 401);
      const id = url.pathname.split('/')[5];
      if (url.pathname.endsWith('/generate_link')) {
        if (body.type !== 'magiclink' || !state.users[body.email]) return json({ error_code: 'validation_failed' }, 400);
        const hashed_token = crypto.randomUUID();
        state.links.set(hashed_token, body.email);
        return json({ ...user(body.email), hashed_token, verification_type: 'magiclink' });
      }
      if (!id && init.method === 'POST') {
        if (state.users[body.email]) return json({ error_code: 'email_exists', msg: 'A user with this email address has already been registered' }, 422);
        if (!body.email_confirm) throw new Error('建立的帳號要直接確認，不寄信');
        // 裝置帳號沒有密碼，只能由後端換憑證。
        if (body.password !== undefined && String(body.password).length < 6) return json({ error_code: 'weak_password' }, 422);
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
    if (url.pathname === '/auth/v1/verify') {
      const email = state.links.get(body.token_hash);
      state.links.delete(body.token_hash);
      return email ? grant(email) : json({ error_code: 'otp_expired' }, 403);
    }
    if (url.pathname === '/auth/v1/token') {
      if (url.searchParams.get('grant_type') === 'password') {
        if (!body.password || state.users[body.email]?.password !== body.password) return json({ error_code: 'invalid_credentials' }, 400);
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

  /** 具名分享（含從上層繼承來的），不含「知道連結的任何人」。 */
  const named = (f, account, depth = 0) => Boolean(f) && depth <= 20 && (f.account === account ||
    Boolean(f.editors?.includes(account) || f.viewers?.includes(account)) ||
    (!f.inheritedPermissionsDisabled && (f.parents ?? []).some((p) => named(state.google.files.get(p), account, depth + 1))));

  /**
   * 這個 Google 帳號對檔案的權限：owner／writer／reader／metadata／''（看不到）。分享沿著上層資料夾繼承。
   * 關掉繼承的資料夾，上層的具名使用者只看得到名稱（metadata），打不開也看不到裡面。
   */
  function roleOf(f, account, depth = 0) {
    if (!f || depth > 20) return '';
    if (f.account === account) return 'owner';
    if (f.editors?.includes(account)) return 'writer';
    // 「知道連結的任何人」：任何登入的 Google 身分（含 service account）拿檔案編號就能用。
    if (f.anyone === 'writer') return 'writer';
    const parents = (f.parents ?? []).map((p) => state.google.files.get(p));
    const inherited = f.inheritedPermissionsDisabled ? ''
      : parents.map((p) => roleOf(p, account, depth + 1)).find((role) => role && role !== 'metadata');
    return inherited || (f.viewers?.includes(account) || f.anyone === 'reader' ? 'reader' : '') ||
      (f.inheritedPermissionsDisabled && parents.some((p) => named(p, account, depth + 1)) ? 'metadata' : '');
  }
  const used = (account) => [...state.google.files.values()].filter((f) => f.account === account).reduce((n, f) => n + (f.data?.length ?? 0), 0);

  /** Drive API 的工作區 ACL、繼承權限、OAuth scope 與可續傳上傳。 */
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
    const grant = g.grants.get(bearer);
    if (!grant) return error(401, 'Invalid Credentials');
    const { account, scopes } = grant;
    const robot = account === SERVICE_ACCOUNT;
    if (robot && state.driveApiOff) return error(403, 'Google Drive API is disabled.', 'accessNotConfigured');
    if (path === '/drive/v3/about' && method === 'GET') return json({ user: { emailAddress: account } });
    const canWrite = scopes.includes(DRIVE_WRITE) || scopes.includes(DRIVE_FILE);
    if (!canWrite && (!scopes.includes(DRIVE_READ) || method !== 'GET')) return error(403, 'insufficient OAuth scope');
    const noSpace = (parents) => robot && !state.serviceAccountCanCreate && !g.files.get(parents?.[0])?.driveId
      ? error(403, 'Service Accounts do not have storage quota.', 'storageQuotaExceeded') : null;
    const role = (f) => {
      // drive.file：只看得到使用者挑給 App 的，以及 App 自己建立的檔案；知道編號也一樣是 404。
      if (grant.picked && !(grant.picked.has(f?.id) || (f?.account === account && f?.app))) return '';
      return roleOf(f, account);
    };
    const byApp = grant.picked ? { app: true } : {};
    const canEdit = (f) => ['owner', 'writer'].includes(role(f));
    const driveId = /^\/drive\/v3\/drives\/([^/]+)$/.exec(path)?.[1];
    if (driveId) {
      const shared = g.drives.get(driveId);
      const root = g.files.get(driveId);
      if (!shared || !role(root)) return error(404, 'Shared drive not found');
      return json({
        id: driveId, restrictions: { driveMembersOnly: shared.membersOnly },
        capabilities: {
          canAddChildren: canEdit(root), canEdit: canEdit(root), canTrashChildren: canEdit(root),
          canDownload: true, canListChildren: true, canManageMembers: role(root) === 'owner',
        },
      });
    }
    const visibleParents = (f) => {
      if (f.hideParentUntilNamed && account !== f.account && !g.files.get(f.parents[0])?.viewers?.includes(account)) return undefined;
      if (grant.picked && state.hideForeignParents && !role(g.files.get(f.parents[0]))) return undefined;
      return f.parents;
    };
    const parentsOk = (parents = []) => {
      for (const p of parents) {
        const f = g.files.get(p);
        if (f && grant.picked && state.appMayUseForeignParent && roleOf(f, account) === 'owner') continue;
        if (!f || !role(f)) return error(404, `File not found: ${p}.`);
        if (!canEdit(f)) return error(403, 'The user does not have sufficient permissions for this file.', 'insufficientFilePermissions');
      }
      return null;
    };
    if (path === '/upload/drive/v3/files' && method === 'POST') {
      if (url.searchParams.get('uploadType') !== 'resumable') return error(400, 'only resumable');
      const meta = typeof body === 'object' ? body : JSON.parse(body);
      const bad = parentsOk(meta.parents) ?? noSpace(meta.parents);
      if (bad) return bad;
      const id = crypto.randomUUID();
      g.uploads.set(id, { ...meta, ...byApp, account, driveId: g.files.get(meta.parents?.[0])?.driveId, parents: meta.parents ?? ['root'] });
      return new Response(null, { status: 200, headers: { Location: `https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=${id}` } });
    }
    if (path === '/drive/v3/files' && method === 'POST') {
      const bad = parentsOk(body.parents) ?? noSpace(body.parents);
      if (bad) return bad;
      const id = `${body.mimeType === FOLDER ? 'folder' : body.mimeType === SPREADSHEET ? 'sheet' : 'file'}-${crypto.randomUUID()}`;
      g.files.set(id, { ...body, ...byApp, id, account, driveId: g.files.get(body.parents?.[0])?.driveId, parents: body.parents ?? ['root'], trashed: false });
      return json({ id, parents: body.parents ?? ['root'] });
    }
    if (path === '/drive/v3/files' && method === 'GET') {
      const q = url.searchParams.get('q') ?? '';
      const selectedDrive = url.searchParams.get('driveId');
      if (selectedDrive && (!g.drives.has(selectedDrive) || !role(g.files.get(selectedDrive)))) return error(404, 'Shared drive not found');
      const parent = /'([^']+)' in parents/.exec(q)?.[1];
      const [, property, key] = /key='([^']+)' and value='([^']+)'/.exec(q) ?? [];
      const names = [...q.matchAll(/(?:^|\W)name = '([^']+)'/g)].map((match) => match[1]);
      const mimeType = /mimeType = '([^']+)'/.exec(q)?.[1];
      const files = [...g.files.values()].filter(
        (f) =>
          role(f) && !f.trashed && (parent === undefined || f.parents.includes(parent)) &&
          (!selectedDrive || f.driveId === selectedDrive) &&
          (key === undefined || f.appProperties?.[property] === key) &&
          (!names.length || names.includes(f.name)) &&
          (mimeType === undefined || f.mimeType === mimeType)
      );
      return json({ files: files.map((f) => ({ id: f.id, name: f.name, mimeType: f.mimeType, trashed: f.trashed,
        parents: visibleParents(f), driveId: f.driveId, appProperties: f.appProperties })) });
    }
    const [_, changedFile, changedPermission] = /^\/drive\/v3\/files\/([^/]+)\/permissions\/([^/]+)$/.exec(path) ?? [];
    if (changedFile && method === 'DELETE') {
      const f = g.files.get(changedFile);
      if (!canEdit(f)) return error(403, 'Cannot update permissions');
      if (changedPermission === 'anyone') delete f.anyone;
      else {
        const others = (list) => list?.filter((email) => permissionId(email) !== decodeURIComponent(changedPermission));
        const [editors, viewers] = [others(f.editors), others(f.viewers)];
        if (editors?.length === f.editors?.length && viewers?.length === f.viewers?.length) return error(404, 'Permission not found');
        Object.assign(f, { editors, viewers });
      }
      return new Response(null, { status: 204 });
    }
    const share = /^\/drive\/v3\/files\/([^/]+)\/permissions$/.exec(path)?.[1];
    if (share && method === 'GET') {
      const item = g.files.get(share);
      if (!item || !role(item)) return error(404, 'File not found');
      const describe = (file) => [
        { id: permissionId(file.account), type: 'user', role: 'owner', emailAddress: file.account },
        ...(file.editors ?? []).map((emailAddress) => ({ id: permissionId(emailAddress), type: 'user', role: 'writer', emailAddress })),
        ...(file.viewers ?? []).map((emailAddress) => ({ id: permissionId(emailAddress), type: 'user', role: 'reader', emailAddress })),
        ...(file.anyone ? [{ id: 'anyone', type: 'anyone', role: file.anyone }] : []),
        // 關掉繼承後，上層的共用對象仍列在清單裡，但只看得到名稱。
        ...file.parents.flatMap((parent) => g.files.has(parent) ? describe(g.files.get(parent)) : [])
          .map((entry) => file.inheritedPermissionsDisabled && entry.role !== 'owner' ? { ...entry, role: 'reader', view: 'metadata' } : entry),
      ];
      return json({ permissions: describe(item) });
    }
    if (share && method === 'POST') {
      const file = g.files.get(decodeURIComponent(share));
      if (!file || !role(file)) return error(404, 'File not found');
      if (!canEdit(file)) return error(403, 'The user does not have sufficient permissions for this file.', 'insufficientFilePermissions');
      (file.shares ??= []).push({ ...body, notify: url.searchParams.get('sendNotificationEmail') !== 'false' });
      // 試算表分享給 service account 之後，後端才打得開。
      if (body.emailAddress === SERVICE_ACCOUNT && file.mimeType === SPREADSHEET) state.books[file.id] ??= newBook(file.name);
      if (body.role === 'writer') (file.editors ??= []).push(body.emailAddress);
      else (file.viewers ??= []).push(body.emailAddress);
      return json({ id: permissionId(body.emailAddress) });
    }
    const id = /^\/drive\/v3\/files\/([^/]+)$/.exec(path)?.[1];
    const file = id && g.files.get(decodeURIComponent(id));
    if (!file || !role(file) || (file.driveId && url.searchParams.get('supportsAllDrives') !== 'true')) return error(404, 'File not found');
    if (method === 'PATCH') {
      const lagging = account !== file.account && state.shareLag > 0 && state.shareLag--;
      if (lagging || !canEdit(file)) return error(403, 'The user does not have sufficient permissions for this file.', 'insufficientFilePermissions');
      const [add, remove] = ['addParents', 'removeParents'].map((name) => url.searchParams.get(name));
      if (add) {
        // 編輯者可以把項目從一個自己能編輯的資料夾，移到另一個自己能編輯的資料夾。
        const bad = parentsOk([remove, add].filter(Boolean));
        if (bad) return bad;
        if (remove !== file.parents[0]) return error(403, 'Increasing the number of parents is not allowed', 'cannotAddParent');
        if (state.moves === 'deny' || state.movesLeft <= 0) return error(403, 'Cannot move this item', 'cannotMoveItem');
        state.movesLeft--;
        if (state.moves !== 'ignore') file.parents = [add];
      }
      Object.assign(file, body === undefined ? {} : typeof body === 'object' ? body : JSON.parse(body));
      return json({ id: file.id, parents: visibleParents(file) });
    }
    if (url.searchParams.get('alt') === 'media') return new Response(file.data, { headers: { 'Content-Type': file.mimeType } });
    return json({
      id: file.id,
      name: file.name,
      mimeType: file.mimeType,
      trashed: file.trashed,
      parents: visibleParents(file),
      driveId: file.driveId,
      appProperties: file.appProperties,
      owners: [{ emailAddress: file.account }],
      size: file.data?.length,
      capabilities: { canEdit: canEdit(file), canShare: canEdit(file), canAddChildren: file.mimeType === FOLDER && canEdit(file), canListChildren: file.mimeType === FOLDER && role(file) !== 'metadata' },
    });
  }

  const env = {
    SUPABASE_URL: 'https://project.test',
    SUPABASE_SECRET_KEYS: '{"default":"sb_secret_test"}',
    GOOGLE_SHEETS_CLIENT_EMAIL: SERVICE_ACCOUNT,
    GOOGLE_SHEETS_PRIVATE_KEY: JSON.stringify(privateKey),
    OUTFIT_SPREADSHEET_ID: 'BOOK',
    OUTFIT_TOKEN_KEY: crypto.randomBytes(32).toString('base64'),
    OUTFIT_DRIVE_READER_URL: RELAY_URL,
    OUTFIT_DRIVE_READER_KEY: crypto.randomBytes(32).toString('hex'),
  };
  let handler;
  const handle = (req) => (handler ??= createHandler((name) => env[name] ?? '', request, { deviceKeys: state.deviceKeys }))(req);
  const call = async (body, access) => {
    const res = await handle(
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
    if (!file || !file.data || file.trashed || (file.driveId ?? null) !== result.driveId || file.parents.length !== 1 ||
        file.parents[0] !== result.parent || sha256(file.data) !== result.key) return json({ error: 'photo_invalid' });
    const media = await request('https://www.googleapis.com/drive/v3/files/' + result.id + '?alt=media&supportsAllDrives=true', {
      headers: { Authorization: 'Bearer ' + result.token },
    });
    if (!media.ok) return json({ error: 'photo_invalid' });
    return json({ image: Buffer.from(await media.arrayBuffer()).toString('base64'), mimeType: file.mimeType });
  }
  /** 給前端 client 用的假 fetch：函式網址交給 handler，其他交給假 Supabase。 */
  const browserFetch = async (input, init = {}) => {
    const url = new URL(input);
    if (url.href === RELAY_URL) return fakeRelay(init);
    if (url.pathname === '/functions/v1/outfit-sync') {
      if (init.headers?.apikey !== PUBLISHABLE) return json({}, 401);
      return handle(new Request(url, init));
    }
    return request(url.href, init);
  };
  return {
    state,
    env,
    handler,
    /** 後端重新啟動：記憶體裡快取的 Google 短效權杖都不在了。 */
    restart: () => { handler = undefined; },
    raw: call,
    close: async () => (await state.chatDb)?.close(),
    browserFetch,
    request,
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
    addWorkspace(email = OWNER, { personal = false, uploaderOwnsFolder = false } = {}) {
      const user = state.users[email];
      const account = email.split('@')[0];
      const rootId = (personal ? 'personal-' : 'workspace-') + account;
      const driveId = personal ? null : rootId;
      const sheetId = 'workspace-sheet-' + account;
      const writer = { email: account + '-writer@outfit-tests.iam.gserviceaccount.com', privateKey };
      const viewers = Object.fromEntries(['windows', 'mac'].map((device) =>
        [device, account + '-' + device + '@outfit-tests.iam.gserviceaccount.com']));
      const viewerKeys = Object.values(viewers).map((email) => ({ email, privateKey }));
      const folders = Object.fromEntries(['item', 'inspiration', 'wear', 'preview'].map((kind) =>
        [kind, 'workspace-' + account + '-' + kind]));
      const rootOwner = uploaderOwnsFolder ? account + '-owner@example.test' : account + '-workspace-admin';
      const uploader = personal ? {
        email: uploaderOwnsFolder ? rootOwner : account + '-photos@example.test',
        ...(uploaderOwnsFolder ? { role: 'owner' } : {}),
        clientId: 'test-client',
        clientSecret: 'test-client-secret', refreshToken: 'test-refresh-' + account,
      } : undefined;
      if (uploader) state.google.uploadGrants.set(uploader.refreshToken, {
        account: uploader.email, scope: DRIVE_FILE, picked: new Set(Object.values(folders)),
      });
      else state.google.drives.set(driveId, { membersOnly: true });
      state.google.files.set(rootId, { id: rootId, driveId, mimeType: FOLDER, account: rootOwner,
        parents: [], editors: [writer.email, ...(uploader && !uploaderOwnsFolder ? [uploader.email] : [])], viewers: Object.values(viewers), trashed: false });
      for (const [name, id] of Object.entries(folders)) {
        state.google.files.set(id, { id, driveId, name, mimeType: FOLDER, account: rootOwner, parents: [rootId], trashed: false });
      }
      const previous = user.app_metadata.outfit_sheet || (email === OWNER ? env.OUTFIT_SPREADSHEET_ID : '');
      state.books[sheetId] = state.books[previous] ?? newBook('Outfit ' + account);
      if (email === OWNER) env.OUTFIT_SPREADSHEET_ID = sheetId;
      else if (previous) user.app_metadata.outfit_sheet = sheetId;
      state.google.files.set(sheetId, { id: sheetId, driveId, name: state.books[sheetId].title,
        mimeType: SPREADSHEET, account: rootOwner, parents: [rootId], trashed: false });
      const location = personal ? { mode: 'folder', rootId, uploader } : { driveId };
      const record = { ...location, sheetId, folders, writer, viewers };
      env.OUTFIT_WORKSPACES = JSON.stringify({ ...JSON.parse(env.OUTFIT_WORKSPACES ?? '{}'), [user.id]: record });
      return { ...record, rootId, driveId, viewerKeys };
    },
    seedLegacyAuthorization(email, root) {
      const token = 'prior-refresh-' + crypto.randomUUID();
      state.google.refresh.set(token, { revoked: false });
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(env.OUTFIT_TOKEN_KEY, 'base64'), iv);
      const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final(), cipher.getAuthTag()]);
      state.users[email].app_metadata.outfit_drive = { root, token: Buffer.concat([iv, ciphertext]).toString('base64') };
      return token;
    },
    /** 改成 2026-12-18 那版綁定後的樣子：四個照片資料夾（和 Outfit 建立的試算表）包在「Outfit 雲端資料」裡。回傳那一層的編號。 */
    useLegacyLayout(email = OWNER) {
      const { files } = state.google;
      const record = state.users[email].app_metadata.outfit_personal_photos;
      if (record.photoRoot !== record.rootId) return record.photoRoot;
      const id = `folder-legacy-${crypto.randomUUID()}`;
      files.set(id, { id, name: 'Outfit 雲端資料', mimeType: FOLDER, account: files.get(record.folders.item).account, app: true,
        appProperties: { outfit_place: 'data:' + record.rootId }, parents: [record.rootId], trashed: false });
      for (const folder of Object.values(record.folders)) Object.assign(files.get(folder), { parents: [id], inheritedPermissionsDisabled: true });
      if (files.get(record.sheetId).app) files.get(record.sheetId).parents = [id];
      record.photoRoot = id;
      return id;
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
    deviceKey: (device) => devices[device].privateKey,
    setQuota: (account, bytes) => state.google.quota.set(account, bytes),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const backend = createBackend({ password: 'outfit-local-test' });
  const { state } = backend;
  // 一般使用者 amy，綁定自己的試算表 AMYBOOK；另外分享一份還沒人用的 SPAREBOOK，測綁定。
  backend.state.books.AMYBOOK = newBook('Outfit-Amy');
  backend.state.books.SPAREBOOK = newBook('Outfit-Spare');
  if (process.argv.includes('--consent')) {
    // 和正式站相同的起點：Frank 已綁定只同步紀錄，還沒授權過照片。/consent 產生一個「按了允許」的授權碼。
    Object.assign(backend.env, { GOOGLE_SHEETS_CLIENT_EMAIL: 'writer@project-test.iam.gserviceaccount.com',
      GOOGLE_OAUTH_CLIENT_ID: 'photo-client', GOOGLE_OAUTH_CLIENT_SECRET: 'photo-client-secret' });
    const root = backend.userFolder('frank@example.test', { name: 'Frank', id: 'folder-frank-closet', anyone: 'writer' });
    const sheet = backend.userSheet('frank@example.test', root, 'Outfit-Frank');
    backend.addBook(sheet, 'Outfit-Frank');
    state.google.files.get(sheet).editors = [backend.env.GOOGLE_SHEETS_CLIENT_EMAIL];
    Object.assign(state.users[OWNER].app_metadata, { outfit_sheet: sheet, outfit_drive: { mode: 'link', requestedRoot: root, sheet } });
  } else backend.addWorkspace(undefined, { personal: true });
  backend.userFolder('amy-google', { name: 'Amy 的衣櫃', id: 'folder-link-closet', editors: [SERVICE_ACCOUNT] });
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
      if (req.url.startsWith('/consent')) {
        const code = 'consent-' + crypto.randomUUID();
        const account = new URL(req.url, 'http://localhost').searchParams.get('account') ?? 'frank@example.test';
        state.google.uploadGrants.set(code, { account, scope: DRIVE_FILE, picked: new Set() });
        return res.end(code);
      }
      // 啟用訂閱 Worker，並把兩台測試裝置的私鑰寫到暫存目錄：啟動 Worker 時設 OUTFIT_WORKER_KEY_FILE=<目錄>/mac.pem。
      if (req.url === '/chat/on') {
        backend.env.OUTFIT_WORKER_ENABLED = 'true';
        const folder = mkdtempSync(join(tmpdir(), 'outfit-fake-devices-'));
        for (const device of ['windows', 'mac']) {
          writeFileSync(join(folder, device + '.pem'), backend.deviceKey(device).export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
        }
        return res.end(folder);
      }
      if (req.url === '/chat/jobs') {
        const { rows } = await (await (state.chatDb ??= openChatDb())).query(
          'select model, device, state, error, wake_at from public.outfit_chat_jobs order by wake_at');
        return res.end(JSON.stringify(rows));
      }
      // 把綁定好的 Frank 改回舊版的資料夾位置，測搬移。
      if (req.url === '/legacy') return res.end(backend.useLegacyLayout());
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
