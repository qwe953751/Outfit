/**
 * Outfit 後端。做法同 Investment 的 asset-operation-sync：
 * 瀏覽器自己登入 Supabase Auth，帶 Authorization 標頭呼叫這裡；這裡向 Auth 查驗身分，
 * 並要求 app_metadata.outfit_access 是 owner（最高權限，Frank）或 member（使用者自己改不了 app_metadata）。
 * 每個帳號各自一份試算表（app_metadata.outfit_sheet，Frank 沒設定時用 OUTFIT_SPREADSHEET_ID），照片各自一個資料夾。
 * Google service account 金鑰只在 Edge Function secrets。
 * 文字存 Google 試算表，照片存私人 Storage bucket（service account 沒有 Drive 空間，不能替個人帳號上傳檔案）。
 */
export const TABLES = {
  Items: ['item_id', 'name', 'category', 'color', 'color_hex', 'fit', 'brand', 'size', 'material', 'location', 'ownership_status', 'wear_status', 'main_photo_id', 'tags', 'wear_count', 'last_worn', 'feedback_json'],
  Inspirations: ['inspiration_id', 'title', 'source_name', 'source_url', 'tags', 'notes', 'main_photo_id', 'created_at', 'linked_outfit_count', 'occasion'],
  Photos: ['photo_id', 'entity_type', 'entity_id', 'photo_key', 'role', 'sort', 'original_filename', 'mime_type'],
  Outfits: ['outfit_id', 'title', 'occasion', 'created_at', 'source_group', 'inspiration_id', 'notes', 'wear_count', 'slots_json', 'feedback_json'],
  WearLogs: ['wear_id', 'outfit_id', 'date', 'occasion', 'comfort', 'notes', 'item_ids', 'item_names_json', 'inspiration_id', 'outfit_title', 'unlisted_items_json'],
  Preferences: ['preference_id', 'rule', 'occasion', 'source', 'enabled', 'updated_at'],
};
const NAMES = Object.keys(TABLES);
const CHOICES = {
  category: ['上衣', '外套', '褲裙', '洋裝', '鞋', '包', '配件'],
  wear_status: ['可穿', '清洗中', '收納中', '已封存'],
};
const BUCKET = 'outfit-photos';
/** 帳號是 3～20 個英文字母或數字，登入用的 email 是「帳號@outfit.local」。 */
const ACCOUNT = /^[a-z0-9]{3,20}$/;
const ACCOUNT_DOMAIN = 'outfit.local';
const ROLES = ['owner', 'member'];
/** 帳號（含 Frank）未滿這個數量時誰都能自己註冊；滿了只有 owner 能再新增。 */
export const OPEN_SIGNUP_LIMIT = 10;
const PUBLIC_ACTIONS = ['register', 'directory'];
const MIN_PASSWORD = 6;
const MAX_PHOTO = 3 * 1024 * 1024;
const PAGE = 1000;
/** 隱藏的寫入序號。每次寫入都在同一批把它換成下一號，兩台同時寫時只有一台會成功。 */
const GENERATION = 'outfit_generation';
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

class Fail extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const bytesToBase64 = (bytes) => {
  let text = '';
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
};
const base64ToBytes = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const base64Url = (bytes) => bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const utf8 = (text) => new TextEncoder().encode(text);
const sha256 = async (bytes) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');

/** 開頭是 = + - @ ' 的文字，在試算表裡編輯或匯出時會變成公式，前面加一個看不見的字元。 */
const encode = (value) => {
  const text = String(value ?? '');
  return /^[=+\-@'​]/.test(text) ? `​${text}` : text;
};
const decode = (text) => String(text ?? '').replace(/^​/, '');

export function createHandler(env, request = fetch) {
  const need = (name) => {
    const value = env(name);
    if (!value) throw new Fail('not_ready', `後端還沒設定 ${name}`);
    return value;
  };

  /* ---------- Supabase ---------- */

  /** 平台自動提供。新版金鑰是 JSON（名稱對金鑰）；沒有才用舊版 service_role。 */
  const serviceKey = () => {
    const keys = JSON.parse(env('SUPABASE_SECRET_KEYS') || '{}');
    return keys.default || Object.values(keys)[0] || need('SUPABASE_SERVICE_ROLE_KEY');
  };

  const supabase = (path, { bearer, headers, ...options } = {}) => {
    const key = serviceKey();
    const authorization = bearer ?? (key.startsWith('sb_secret_') ? '' : key);
    return request(`${need('SUPABASE_URL')}${path}`, {
      ...options,
      headers: { apikey: key, ...(authorization ? { Authorization: `Bearer ${authorization}` } : {}), ...headers },
    });
  };
  const supabaseJson = (path, body, options = {}) =>
    supabase(path, { ...options, method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  async function currentUser(authorization) {
    if (!authorization.startsWith('Bearer ')) throw new Fail('auth', '請先登入');
    const res = await supabase('/auth/v1/user', { bearer: authorization.slice(7) });
    if (res.status >= 500 || res.status === 429) throw new Fail('server', '登入服務暫時無法使用');
    const user = res.ok ? await res.json() : null;
    if (!user) throw new Fail('auth', '登入已失效');
    if (!ROLES.includes(user.app_metadata?.outfit_access)) throw new Fail('forbidden', '這個帳號沒有 Outfit 的使用權限');
    return user;
  }

  const roleOf = (user) => user.app_metadata?.outfit_access;
  const accountOf = (user) => String(user.email ?? '').split('@')[0];
  const nameOf = (user) => {
    const account = accountOf(user);
    return String(user.user_metadata?.outfit_name ?? '') || account.charAt(0).toUpperCase() + account.slice(1);
  };
  /** 解除綁定時存成空字串；Frank 從沒設定過時，沿用原本的 OUTFIT_SPREADSHEET_ID。 */
  const sheetOf = (user) => {
    const sheet = user.app_metadata?.outfit_sheet;
    if (typeof sheet === 'string') return sheet;
    return roleOf(user) === 'owner' ? env('OUTFIT_SPREADSHEET_ID') ?? '' : '';
  };
  /** Frank 的照片沿用原本放在 bucket 最上層的位置；其他帳號各自一個資料夾，刪帳號時一起刪。 */
  const photoDir = (user) => (roleOf(user) === 'owner' ? '' : `${user.id}/`);

  /** Auth 管理 API（只有後端的 secret key 能用）。 */
  async function admin(path, method = 'GET', body) {
    const res = await supabase(`/auth/v1/admin${path}`, {
      method,
      ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
    if (res.status >= 500 || res.status === 429) throw new Fail('server', '帳號服務暫時無法使用');
    return { res, data: await res.json().catch(() => ({})) };
  }

  async function outfitUsers() {
    const users = [];
    for (let page = 1; ; page++) {
      const { res, data } = await admin(`/users?page=${page}&per_page=50`);
      if (!res.ok) throw new Fail('server', `帳號清單讀取失敗（HTTP ${res.status}）`);
      const batch = data.users ?? [];
      users.push(...batch.filter((u) => ROLES.includes(roleOf(u))));
      if (batch.length < 50) return users;
    }
  }

  async function setMeta(user, patch) {
    const { res } = await admin(`/users/${user.id}`, 'PUT', { app_metadata: { ...user.app_metadata, ...patch } });
    if (!res.ok) throw new Fail('server', `帳號設定寫入失敗（HTTP ${res.status}）`);
  }

  const checkPassword = (password) => {
    if (String(password ?? '').length < MIN_PASSWORD) throw new Fail('bad_request', `密碼至少 ${MIN_PASSWORD} 個字`);
    return String(password);
  };

  const sheetIdFrom = (text) => {
    const raw = String(text ?? '').trim();
    const id = /\/spreadsheets\/d\/([A-Za-z0-9_-]+)/.exec(raw)?.[1] ?? (/^[A-Za-z0-9_-]{20,}$/.test(raw) ? raw : '');
    if (!id) throw new Fail('bad_request', '請貼上 Google 試算表的網址');
    return id;
  };
  const sheetLink = (id) => `https://docs.google.com/spreadsheets/d/${id}/edit`;

  /* ---------- Google 試算表 ---------- */

  let googleToken = { value: '', until: 0 };

  async function accessToken() {
    if (googleToken.until > Date.now()) return googleToken.value;
    const now = Math.floor(Date.now() / 1000);
    const claim = {
      iss: need('GOOGLE_SHEETS_CLIENT_EMAIL'),
      scope: 'https://www.googleapis.com/auth/spreadsheets',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600,
    };
    const unsigned = [{ alg: 'RS256', typ: 'JWT' }, claim].map((part) => base64Url(utf8(JSON.stringify(part)))).join('.');
    const pem = need('GOOGLE_SHEETS_PRIVATE_KEY').replace(/\\n/g, '\n').replace(/-----[A-Z ]+-----/g, '').replace(/[\s"]/g, '');
    const key = await crypto.subtle.importKey('pkcs8', base64ToBytes(pem), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
    const signature = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, utf8(unsigned)));
    const res = await request('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: `${unsigned}.${base64Url(signature)}`,
      }),
    });
    if (!res.ok) throw new Fail('google', `Google 金鑰驗證失敗（HTTP ${res.status}）`);
    googleToken = { value: (await res.json()).access_token, until: Date.now() + 50 * 60_000 };
    return googleToken.value;
  }

  async function google(id, path, body) {
    const res = await request(`https://sheets.googleapis.com/v4/spreadsheets/${id}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (res.ok) return res.json();
    if (res.status === 403 || res.status === 404) {
      throw new Fail('google', `後端打不開試算表，請把它分享給 ${env('GOOGLE_SHEETS_CLIENT_EMAIL')}，權限選「編輯者」`);
    }
    if (res.status === 429) throw new Fail('busy', 'Google 試算表忙碌中，稍後會再試');
    const error = new Fail('google', `Google 試算表錯誤（HTTP ${res.status}）`);
    error.status = res.status;
    throw error;
  }
  const batch = (id, requests) => google(id, ':batchUpdate', { requests });

  const FIELDS =
    'properties.title,spreadsheetUrl,namedRanges(namedRangeId,name),sheets(properties(sheetId,title,gridProperties.rowCount),data.rowData.values.formattedValue)';

  /** 一次讀完整份試算表，序號、列位置和內容才會是同一個時間點。 */
  async function readBook(id) {
    const raw = await google(id, `?fields=${encodeURIComponent(FIELDS)}`);
    const book = { title: raw.properties.title, url: raw.spreadsheetUrl, sheets: {}, tables: {} };
    book.generation = raw.namedRanges?.find((r) => r.name === GENERATION)?.namedRangeId;
    for (const { properties, data } of raw.sheets) {
      const columns = Object.hasOwn(TABLES, properties.title) && TABLES[properties.title];
      if (!columns) continue;
      const cells = (data?.[0]?.rowData ?? []).map((r) => (r.values ?? []).map((v) => v.formattedValue ?? ''));
      if (columns.some((c, i) => cells[0]?.[i] !== c)) {
        throw new Fail('header', `試算表「${properties.title}」第 1 列的欄位名稱或順序被改過，請改回：${columns.join('、')}`);
      }
      const where = new Map();
      const rows = [];
      let last = 1;
      cells.forEach((values, index) => {
        if (index === 0) return;
        if (values.some(Boolean)) last = index + 1;
        const id = decode(values[0]);
        if (!id) return;
        // 同編號重複時只認第一列。
        if (where.has(id)) return void where.get(id).push(index);
        where.set(id, [index]);
        rows.push(Object.fromEntries(columns.map((c, i) => [c, decode(values[i])])));
      });
      book.tables[properties.title] = rows;
      book.sheets[properties.title] = { id: properties.sheetId, rowCount: properties.gridProperties.rowCount, last, where };
    }
    book.missing = NAMES.filter((name) => !book.sheets[name]);
    return book;
  }

  const textRows = (sheetId, rowIndex, rows) => ({
    updateCells: {
      start: { sheetId, rowIndex, columnIndex: 0 },
      rows: rows.map((values) => ({
        values: values.map((v) => ({
          userEnteredValue: { stringValue: encode(v) },
          userEnteredFormat: { numberFormat: { type: 'TEXT' } },
        })),
      })),
      fields: 'userEnteredValue,userEnteredFormat.numberFormat',
    },
  });

  /** 沒有的分頁自動建立；使用者原有的分頁不動。 */
  async function openBook(id) {
    const book = await readBook(id);
    if (!book.missing.length) return book;
    const requests = book.missing.flatMap((name) => {
      const sheetId = 73001 + NAMES.indexOf(name);
      const columns = TABLES[name];
      return [
        { addSheet: { properties: { sheetId, title: name, gridProperties: { rowCount: 1000, columnCount: 26, frozenRowCount: 1 } } } },
        textRows(sheetId, 0, [columns]),
        ...columns.flatMap((c, i) =>
          CHOICES[c]
            ? [{
                setDataValidation: {
                  range: { sheetId, startRowIndex: 1, startColumnIndex: i, endColumnIndex: i + 1 },
                  rule: { condition: { type: 'ONE_OF_LIST', values: CHOICES[c].map((userEnteredValue) => ({ userEnteredValue })) }, strict: true, showCustomUi: true },
                },
              }]
            : []
        ),
      ];
    });
    // 另一台可能剛好同時建好，所以失敗時先重讀再判斷。
    const error = await batch(id, requests).then(() => null, (e) => e);
    const again = await readBook(id);
    if (again.missing.length) throw error ?? new Fail('verify', '試算表分頁沒有建立成功');
    return again;
  }

  const revision = (book) => sha256(utf8(JSON.stringify(NAMES.map((name) => book.tables[name]))));

  /* ---------- 照片 ---------- */

  async function photoKeys(dir) {
    const keys = [];
    for (let offset = 0; ; offset += PAGE) {
      const res = await supabaseJson(`/storage/v1/object/list/${BUCKET}`, { prefix: dir.replace(/\/$/, ''), limit: PAGE, offset, sortBy: { column: 'name', order: 'asc' } });
      // 第一張照片上傳時才建立 bucket。
      if (!res.ok && /bucket not found/i.test(await res.clone().text())) return [];
      if (!res.ok) throw new Fail('storage', `照片清單讀取失敗（HTTP ${res.status}）`);
      const page = await res.json();
      // 最上層同時列出其他帳號的資料夾，只認照片檔。
      keys.push(...page.map((f) => f.name).filter((n) => /^[0-9a-f]{64}\.jpg$/.test(n)).map((n) => n.slice(0, 64)));
      if (page.length < PAGE) return keys;
    }
  }

  async function removePhotos(dir) {
    if (!dir) return;
    const keys = await photoKeys(dir);
    for (let i = 0; i < keys.length; i += PAGE) {
      const res = await supabase(`/storage/v1/object/${BUCKET}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prefixes: keys.slice(i, i + PAGE).map((k) => `${dir}${k}.jpg`) }),
      });
      if (!res.ok) throw new Fail('storage', `照片刪除失敗（HTTP ${res.status}）`);
    }
  }

  /** 刪帳號：先刪照片，失敗時帳號還在，可以再試一次。試算表是使用者自己的檔案，不刪。 */
  async function removeUser(user) {
    await removePhotos(photoDir(user));
    const { res } = await admin(`/users/${user.id}`, 'DELETE');
    if (!res.ok && res.status !== 404) throw new Fail('server', `刪除帳號失敗（HTTP ${res.status}）`);
  }

  const uploadPhoto = (path, bytes) =>
    supabase(`/storage/v1/object/${BUCKET}/${path}.jpg`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/jpeg', 'x-upsert': 'true' },
      body: bytes,
    });

  /* ---------- 動作 ---------- */

  const listed = (u) => ({
    id: u.id,
    account: accountOf(u),
    name: nameOf(u),
    role: roleOf(u),
    sheet: Boolean(sheetOf(u)),
    createdAt: u.created_at ?? '',
    lastSignInAt: u.last_sign_in_at ?? '',
  });
  const ownerOnly = (user) => {
    if (roleOf(user) !== 'owner') throw new Fail('denied', '只有管理者 Frank 能做這件事');
  };
  const needSheet = (ctx) => {
    if (!ctx.sheet) throw new Fail('unbound', '這個帳號還沒綁定試算表');
    return ctx.sheet;
  };

  const actions = {
    /** 建立帳號。不用登入；帳號已滿上限時只有 owner 能建。有填試算表時先確認打得開才建立。 */
    async register({ account, password, name, sheet }, ctx) {
      const id = String(account ?? '').trim().toLowerCase();
      if (!ACCOUNT.test(id)) throw new Fail('bad_request', '帳號請用 3～20 個英文字母或數字');
      checkPassword(password);
      if (!ctx.user || roleOf(ctx.user) !== 'owner') {
        if ((await outfitUsers()).length >= OPEN_SIGNUP_LIMIT) {
          throw new Fail('full', `已經有 ${OPEN_SIGNUP_LIMIT} 個帳號，只有管理者 Frank 能再新增`);
        }
      }
      const sheetId = sheet ? sheetIdFrom(sheet) : '';
      if (sheetId) await openBook(sheetId);
      const email = `${id}@${ACCOUNT_DOMAIN}`;
      const { res, data } = await admin('/users', 'POST', {
        email,
        password: String(password),
        email_confirm: true,
        app_metadata: { outfit_access: 'member', ...(sheetId ? { outfit_sheet: sheetId } : {}) },
        user_metadata: { outfit_name: String(name ?? '').trim().slice(0, 20) || id },
      });
      const code = `${data.error_code ?? ''} ${data.msg ?? data.message ?? ''}`;
      if (!res.ok && /email_exists|already/i.test(code)) throw new Fail('taken', '這個帳號已經有人用了');
      if (!res.ok && /weak_password|password/i.test(code)) throw new Fail('bad_request', '密碼太簡單，請換一個');
      if (!res.ok) throw new Fail('server', `建立帳號失敗（HTTP ${res.status}）`);
      return { account: id, email };
    },

    /** 切換使用者畫面要列出能登入的帳號：不用登入，所以只給顯示名稱、帳號與角色，不給試算表、編號或時間。 */
    async directory() {
      const users = await outfitUsers();
      const rank = (u) => (roleOf(u) === 'owner' ? 0 : 1);
      users.sort((a, b) => rank(a) - rank(b) || String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')));
      return { users: users.map((u) => ({ account: accountOf(u), name: nameOf(u), role: roleOf(u) })) };
    },

    /** 登入後問一次：角色、顯示名稱、有沒有綁定試算表。不碰 Google，沒綁定也能用。 */
    async me(_, { user, sheet }) {
      return {
        account: accountOf(user),
        email: user.email,
        name: nameOf(user),
        role: roleOf(user),
        sheetUrl: sheet ? sheetLink(sheet) : '',
        serviceAccount: env('GOOGLE_SHEETS_CLIENT_EMAIL') ?? '',
      };
    },

    /** 綁定這個帳號自己的試算表：先確認打得開並建好分頁，才存進帳號設定。 */
    async bindSheet({ url }, { user }) {
      const id = sheetIdFrom(url);
      const book = await openBook(id);
      await setMeta(user, { outfit_sheet: id });
      return { name: book.title, sheetUrl: book.url };
    },

    async unbindSheet(_, { user }) {
      await setMeta(user, { outfit_sheet: '' });
      return { ok: true };
    },

    /** 刪除自己的帳號，要再輸入一次密碼。最高權限帳號不能刪，避免沒人能管理。 */
    async deleteAccount({ password }, { user }) {
      if (roleOf(user) === 'owner') throw new Fail('denied', '管理者 Frank 的帳號不能刪除');
      const res = await supabaseJson('/auth/v1/token?grant_type=password', { email: user.email, password: String(password ?? '') });
      if (res.status >= 500 || res.status === 429) throw new Fail('server', '登入服務暫時無法使用');
      if (!res.ok) throw new Fail('password', '密碼不對');
      await removeUser(user);
      return { ok: true };
    },

    async listUsers(_, { user }) {
      ownerOnly(user);
      const users = await outfitUsers();
      return { users: users.map(listed), limit: OPEN_SIGNUP_LIMIT };
    },

    async setPassword({ userId, password }, { user }) {
      ownerOnly(user);
      const { res } = await admin(`/users/${encodeURIComponent(String(userId ?? ''))}`, 'PUT', { password: checkPassword(password) });
      if (res.status === 404) throw new Fail('bad_request', '找不到這個帳號');
      if (!res.ok) throw new Fail('server', `改密碼失敗（HTTP ${res.status}）`);
      return { ok: true };
    },

    async deleteUser({ userId }, { user }) {
      ownerOnly(user);
      if (userId === user.id) throw new Fail('denied', '管理者 Frank 的帳號不能刪除');
      const { res, data } = await admin(`/users/${encodeURIComponent(String(userId ?? ''))}`);
      if (res.status === 404 || !ROLES.includes(roleOf(data))) throw new Fail('bad_request', '找不到這個帳號');
      if (!res.ok) throw new Fail('server', `帳號讀取失敗（HTTP ${res.status}）`);
      await removeUser(data);
      return { ok: true };
    },

    /** 舊版網站登入時呼叫。 */
    async open(_, ctx) {
      const book = await openBook(needSheet(ctx));
      return { name: book.title, sheetUrl: book.url };
    },

    async pull(_, ctx) {
      const [book, photos] = await Promise.all([openBook(needSheet(ctx)), photoKeys(ctx.dir)]);
      return { name: book.title, sheetUrl: book.url, tables: book.tables, photos, rev: await revision(book) };
    },
    /** 只有試算表仍是呼叫端看過的版本才寫入；整批一次寫完，讀回核對才算成功。 */
    async push({ rev, upserts = {}, deletes = {} }, ctx) {
      const id = needSheet(ctx);
      const book = await openBook(id);
      const conflict = () => new Fail('conflict', '雲端剛被其他裝置更新');
      if ((await revision(book)) !== rev) throw conflict();

      const next = `outfit_gen_${Number(book.generation?.split('_').pop() ?? 0) + 1}`;
      const requests = [
        ...(book.generation ? [{ deleteNamedRange: { namedRangeId: book.generation } }] : []),
        {
          addNamedRange: {
            namedRange: {
              namedRangeId: next,
              name: GENERATION,
              range: { sheetId: book.sheets.Items.id, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: 1 },
            },
          },
        },
      ];
      for (const name of NAMES) {
        const columns = TABLES[name];
        const sheet = book.sheets[name];
        const added = [];
        for (const row of upserts[name] ?? []) {
          const values = columns.map((c) => row[c]);
          const at = sheet.where.get(row[columns[0]]);
          if (at) requests.push(textRows(sheet.id, at[0], [values]));
          else added.push(values);
        }
        const gone = (deletes[name] ?? []).flatMap((id) => sheet.where.get(id) ?? []).sort((a, b) => b - a);
        // 補上刪掉的列數，表格大小不變；Google 也不允許刪光標題以外的所有列。
        const extra = Math.max(0, sheet.last + added.length - sheet.rowCount) + gone.length;
        if (extra) requests.push({ appendDimension: { sheetId: sheet.id, dimension: 'ROWS', length: extra } });
        if (added.length) requests.push(textRows(sheet.id, sheet.last, added));
        for (const index of gone) {
          requests.push({ deleteDimension: { range: { sheetId: sheet.id, dimension: 'ROWS', startIndex: index, endIndex: index + 1 } } });
        }
      }
      try {
        await batch(id, requests);
      } catch (e) {
        if (e.status === 400 && (await readBook(id)).generation !== book.generation) throw conflict();
        throw e;
      }

      const after = await readBook(id);
      // 又有別台接著寫入，就請呼叫端重新比對，不拿別人的內容來核對。
      if (after.generation !== next) throw conflict();
      for (const name of NAMES) {
        const [idColumn] = TABLES[name];
        const saved = new Map((after.tables[name] ?? []).map((r) => [r[idColumn], r]));
        for (const row of upserts[name] ?? []) {
          const wrong = TABLES[name].find((c) => saved.get(row[idColumn])?.[c] !== String(row[c] ?? ''));
          if (wrong) throw new Fail('verify', `${name} ${row[idColumn]} 的 ${wrong} 寫入後核對不符`);
        }
        for (const id of deletes[name] ?? []) {
          if (saved.has(id)) throw new Fail('verify', `${name} ${id} 沒有刪除成功`);
        }
      }
      return { rev: await revision(after) };
    },

    /** 照片以內容雜湊為編號，重試或換裝置重傳都不會多出檔案。 */
    async putPhoto({ key, data }, ctx) {
      needSheet(ctx);
      const bytes = base64ToBytes(String(data ?? ''));
      if (!bytes.length || bytes.length > MAX_PHOTO || (await sha256(bytes)) !== key) throw new Fail('bad_request', '照片內容不完整');
      let res = await uploadPhoto(`${ctx.dir}${key}`, bytes);
      if (!res.ok && /bucket not found/i.test(await res.clone().text())) {
        await supabaseJson('/storage/v1/bucket', { id: BUCKET, name: BUCKET, public: false, file_size_limit: MAX_PHOTO, allowed_mime_types: ['image/jpeg'] });
        res = await uploadPhoto(`${ctx.dir}${key}`, bytes);
      }
      if (!res.ok) throw new Fail('storage', `照片上傳失敗（HTTP ${res.status}）`);
      return { ok: true };
    },

    async getPhotos({ keys }, ctx) {
      needSheet(ctx);
      const wanted = (Array.isArray(keys) ? keys : []).filter((k) => /^[0-9a-f]{64}$/.test(k)).slice(0, 8);
      const photos = await Promise.all(
        wanted.map(async (key) => {
          const res = await supabase(`/storage/v1/object/authenticated/${BUCKET}/${ctx.dir}${key}.jpg`);
          return [key, res.ok ? bytesToBase64(new Uint8Array(await res.arrayBuffer())) : null];
        })
      );
      return { photos: Object.fromEntries(photos) };
    },

  };

  return async (req) => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
    let out;
    let status = 200;
    try {
      if (req.method !== 'POST') throw new Fail('bad_request', 'Outfit 後端運作中');
      const authorization = req.headers.get('authorization') ?? '';
      const body = await req.json().catch(() => ({}));
      // 只有註冊和帳號清單不用登入；帶了憑證就一定要有效，owner 才不會被當成訪客。
      const user = PUBLIC_ACTIONS.includes(body.action) && !authorization ? null : await currentUser(authorization);
      if (!Object.hasOwn(actions, body.action)) throw new Fail('bad_request', '不認得的要求');
      out = await actions[body.action](body, user ? { user, sheet: sheetOf(user), dir: photoDir(user) } : {});
    } catch (e) {
      if (!(e instanceof Fail)) console.error(e);
      out = e instanceof Fail ? { error: e.code, message: e.message } : { error: 'server', message: '後端發生錯誤' };
      if (e instanceof Fail && e.code === 'auth') status = 401;
      if (e instanceof Fail && e.code === 'forbidden') status = 403;
    }
    return Response.json(out, { status, headers: { ...CORS, 'Cache-Control': 'no-store' } });
  };
}
