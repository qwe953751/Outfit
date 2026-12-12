/**
 * 假的 Google Sheets、Supabase Auth（含管理 API）與 Storage，只模擬 outfit-sync 用得到的行為。
 * 測試直接呼叫；也可以 `node tests/support/fake-cloud.mjs` 起一個本機後端
 * （帳號 frank 是最高權限、amy 是一般使用者，密碼都是 outfit-local-test；分享給後端的試算表有 BOOK 和 AMYBOOK，其他編號都打不開），
 * 網站用 `VITE_SUPABASE_URL=http://localhost:5199 npm run dev` 連它。
 */
import http from 'node:http';
import crypto from 'node:crypto';
import { createHandler } from '../../supabase/functions/outfit-sync/handler.js';
import { SUPABASE } from '../../src/cloud/client.ts';

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const OWNER = 'frank@outfit.local';
/** 和前端用同一把，前端的呼叫才會被接受。 */
const PUBLISHABLE = SUPABASE.publishableKey;
const json = (body, status = 200) => Response.json(body, { status });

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
    photos: null,
    sessions: [],
    /** 換過的 refresh token → 它屬於哪一次登入。 */
    usedRefresh: new Map(),
    users: {
      [OWNER]: newUser(password, { outfit_access: 'owner' }),
      'other@project.test': newUser('other-password'),
    },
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
      const [head, claim, signature] = body.get('assertion').split('.');
      const ok = crypto.verify('RSA-SHA256', Buffer.from(`${head}.${claim}`), publicKey, Buffer.from(signature, 'base64url'));
      return ok ? json({ access_token: 'google-token' }) : json({}, 400);
    }
    if (url.host === 'sheets.googleapis.com') {
      if (bearer !== 'google-token') return json({}, 401);
      const id = /^\/v4\/spreadsheets\/([^/:?]+)/.exec(url.pathname)?.[1];
      const book = state.books[id];
      if (!book) return json({}, 404);
      if (url.pathname.endsWith(':batchUpdate')) {
        const hook = state.beforeWrite;
        state.beforeWrite = null;
        await hook?.();
        const draft = structuredClone({ sheets: book.sheets, named: book.named });
        try {
          body.requests.forEach((r) => apply(draft, r));
        } catch (e) {
          return json({ error: { message: e.message } }, 400);
        }
        Object.assign(book, draft);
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
    if (url.pathname === '/storage/v1/bucket') {
      if (body.public !== false) throw new Error('bucket 必須是私人的');
      state.photos ??= new Map();
      return json({});
    }
    if (!state.photos) return json({ statusCode: '404', error: 'Bucket not found', message: 'Bucket not found' }, 400);
    if (url.pathname.startsWith('/storage/v1/object/list/')) {
      // 同 Supabase：列出這一層的檔案，子資料夾只列名稱。
      const dir = body.prefix ? `${body.prefix}/` : '';
      const names = new Set();
      for (const path of state.photos.keys()) if (path.startsWith(dir)) names.add(path.slice(dir.length).split('/')[0]);
      return json([...names].sort().slice(body.offset, body.offset + body.limit).map((name) => ({ name })));
    }
    if (init.method === 'DELETE') {
      for (const path of body.prefixes) state.photos.delete(path);
      return json([]);
    }
    const path = url.pathname.replace(/^\/storage\/v1\/object\/(authenticated\/)?outfit-photos\//, '');
    if (init.method === 'POST') {
      state.photos.set(path, init.body);
      return json({});
    }
    return state.photos.has(path) ? new Response(state.photos.get(path)) : json({ message: 'Object not found' }, 400);
  }

  const env = {
    SUPABASE_URL: 'https://project.test',
    SUPABASE_SECRET_KEYS: '{"default":"sb_secret_test"}',
    GOOGLE_SHEETS_CLIENT_EMAIL: 'robot@google.test',
    GOOGLE_SHEETS_PRIVATE_KEY: JSON.stringify(privateKey),
    OUTFIT_SPREADSHEET_ID: 'BOOK',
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
  /** 給前端 client 用的假 fetch：函式網址交給 handler，其他交給假 Supabase。 */
  const browserFetch = async (input, init = {}) => {
    const url = new URL(input);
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
  };
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  const backend = createBackend({ password: 'outfit-local-test' });
  // 一般使用者 amy，綁定自己的試算表 AMYBOOK；另外分享一份還沒人用的 SPAREBOOK，測綁定。
  backend.state.books.AMYBOOK = newBook('Outfit-Amy');
  backend.state.books.SPAREBOOK = newBook('Outfit-Spare');
  backend.state.users['amy@outfit.local'] = newUser('outfit-local-test', { outfit_access: 'member', outfit_sheet: 'AMYBOOK' }, { outfit_name: 'Amy' });
  http
    .createServer(async (req, res) => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Headers', 'authorization, x-client-info, apikey, content-type');
      if (req.method === 'OPTIONS') return res.end();
      if (req.url === '/state') {
        const { books, sessions, photos, users } = backend.state;
        return res.end(JSON.stringify({
          books: Object.fromEntries(Object.entries(books).map(([id, b]) => [id, Object.fromEntries(b.sheets.map((s) => [s.title, s.cells.length - 1]))])),
          sessions: sessions.map((s) => s.email),
          users: Object.fromEntries(Object.entries(users).map(([e, u]) => [e, u.app_metadata])),
          photos: [...(photos ?? [])].map(([n, b]) => [n, b.length]),
        }));
      }
      if (req.url === '/wipe') return res.end(String((backend.sheet('Items').cells.length = 1)));
      // 讓憑證過期，測自動換新。
      if (req.url === '/expire') return res.end(String(backend.state.sessions.forEach((s) => { s.access = crypto.randomUUID(); })));
      if (req.url === '/signout') return res.end(String((backend.state.sessions = [])));
      const headers = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k === 'authorization' ? 'Authorization' : k, v]));
      const out = await backend.browserFetch(`https://project.test${req.url}`, {
        method: req.method,
        headers,
        ...(chunks.length ? { body: Buffer.concat(chunks).toString() } : {}),
      });
      res.statusCode = out.status;
      res.end(Buffer.from(await out.arrayBuffer()));
    })
    .listen(5199, '127.0.0.1', () => console.log('http://localhost:5199'));
}
