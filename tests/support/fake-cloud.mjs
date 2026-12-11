/**
 * 假的 Google Sheets、Supabase Auth 與 Storage，只模擬 outfit-sync 用得到的行為。
 * 測試直接呼叫；也可以 `node tests/support/fake-cloud.mjs` 起一個本機後端（密碼 outfit-local-test），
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

export function createBackend({ password = 'correct-horse' } = {}) {
  const state = {
    sheets: [{ id: 0, title: '工作表1', rowCount: 1000, cells: [] }],
    named: [],
    photos: null,
    sessions: [],
    users: {
      [OWNER]: { password, app_metadata: { outfit_access: 'owner' } },
      'other@project.test': { password: 'other-password', app_metadata: {} },
    },
    /** 測試用：在下一次寫入試算表之前插進一件事。 */
    beforeWrite: null,
    sheetWrites: 0,
  };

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

  const grant = (email) => {
    const s = { email, access: crypto.randomUUID(), refresh: crypto.randomUUID() };
    state.sessions.push(s);
    return json({ access_token: s.access, refresh_token: s.refresh, user: { email } });
  };
  const user = (email) => ({ email, app_metadata: state.users[email].app_metadata });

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
      if (!url.pathname.startsWith('/v4/spreadsheets/BOOK')) return json({}, 404);
      if (url.pathname.endsWith(':batchUpdate')) {
        const hook = state.beforeWrite;
        state.beforeWrite = null;
        await hook?.();
        const draft = structuredClone({ sheets: state.sheets, named: state.named });
        try {
          body.requests.forEach((r) => apply(draft, r));
        } catch (e) {
          return json({ error: { message: e.message } }, 400);
        }
        Object.assign(state, draft);
        state.sheetWrites++;
        return json({});
      }
      return json({
        properties: { title: 'Outfit-Frank' },
        spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/BOOK/edit',
        ...(state.named.length ? { namedRanges: state.named } : {}),
        sheets: state.sheets.map((s) => ({
          properties: { sheetId: s.id, title: s.title, gridProperties: { rowCount: s.rowCount } },
          data: [s.cells.length ? { rowData: Array.from(s.cells, (row) => (row ? { values: Array.from(row, (v) => (v ? { formattedValue: v } : {})) } : {})) } : {}],
        })),
      });
    }

    // 瀏覽器用 publishable key 只能登入；Storage 只接受後端的 secret key。
    const apikey = init.headers?.apikey;
    if (apikey !== 'sb_secret_test' && !(apikey === PUBLISHABLE && url.pathname.startsWith('/auth/'))) return json({}, 401);
    if (url.pathname === '/auth/v1/token') {
      if (url.searchParams.get('grant_type') === 'password') {
        return state.users[body.email]?.password === body.password ? grant(body.email) : json({ error_code: 'invalid_credentials' }, 400);
      }
      const i = state.sessions.findIndex((s) => s.refresh === body.refresh_token);
      return i < 0 ? json({ error_code: 'refresh_token_not_found' }, 400) : grant(state.sessions.splice(i, 1)[0].email);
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
      return json([...state.photos.keys()].sort().slice(body.offset, body.offset + body.limit).map((name) => ({ name })));
    }
    const name = url.pathname.split('/').pop();
    if (init.method === 'POST') {
      state.photos.set(name, init.body);
      return json({});
    }
    return state.photos.has(name) ? new Response(state.photos.get(name)) : json({ message: 'Object not found' }, 400);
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
    login: async (email = OWNER, pw = password) => (await (await request('https://project.test/auth/v1/token?grant_type=password', {
      method: 'POST',
      headers: { apikey: PUBLISHABLE },
      body: JSON.stringify({ email, password: pw }),
    })).json()).access_token,
    sheet: (title) => state.sheets.find((s) => s.title === title),
  };
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  const backend = createBackend({ password: 'outfit-local-test' });
  http
    .createServer(async (req, res) => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Headers', 'authorization, x-client-info, apikey, content-type');
      if (req.method === 'OPTIONS') return res.end();
      if (req.url === '/state') {
        const { sheets, sessions, photos } = backend.state;
        return res.end(JSON.stringify({ sheets, sessions: sessions.length, photos: [...(photos ?? [])].map(([n, b]) => [n, b.length]) }));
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
