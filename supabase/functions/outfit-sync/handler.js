/**
 * Outfit 後端。做法同 Investment 的 asset-operation-sync：
 * 瀏覽器自己登入 Supabase Auth，帶 Authorization 標頭呼叫這裡；這裡向 Auth 查驗身分，
 * 並要求 app_metadata.outfit_access 是 owner（最高權限，Frank）或 member（使用者自己改不了 app_metadata）。
 * 每個帳號各自一份試算表（app_metadata.outfit_sheet，Frank 沒設定時用 OUTFIT_SPREADSHEET_ID）。
 * Google service account 金鑰只在 Edge Function secrets。
 *
 * 儲存原則（使用者 2026-12-12 定）：每個使用者的試算表與原圖都在他自己的 Google 雲端硬碟，佔他自己的容量；
 * Supabase 只做權限控管（帳號、角色、綁定與加密後的 Google 授權）與暫存，不存使用者的資料或照片。
 * 使用者貼上自己能編輯的資料夾連結、授權一次，這裡就在那個資料夾裡建好試算表「Outfit 衣櫃資料」與三個原圖資料夾（v1.8 F10／04C／04E）。
 * service account 不能擁有個人雲端硬碟的檔案（沒有儲存空間），所以檔案一律用使用者本人的授權建立；
 * 試算表建好後分享給 service account，之後照舊由它讀寫。
 * 這裡只換授權碼、建檔、發短效的存取憑證給已登入的瀏覽器；原圖由瀏覽器直接上傳到 Google，不經過 Supabase。
 *
 * 另一種「只用連結」（使用者 2026-12-13 指定）：不授權 Google，使用者把資料夾的一般存取權設成
 * 「知道連結的任何人＋編輯者」再貼連結，service account 就靠這個連結讀寫資料夾裡的試算表。
 * service account 沒有雲端硬碟空間，放不了原圖，原圖留在拍照的裝置；之後隨時可以再授權 Google。
 */
import { createChatActions, createPreviewGrant, isDeviceAction, workerEnabled } from './chat.mjs';
import { createDrivePhotoActions } from './drive-photo.mjs';

export const TABLES = {
  Items: ['item_id', 'name', 'category', 'color', 'color_hex', 'fit', 'brand', 'size', 'material', 'location', 'ownership_status', 'wear_status', 'main_photo_id', 'tags', 'wear_count', 'last_worn', 'feedback_json'],
  Inspirations: ['inspiration_id', 'title', 'source_name', 'source_url', 'tags', 'notes', 'main_photo_id', 'created_at', 'linked_outfit_count', 'occasion'],
  Photos: ['photo_id', 'entity_type', 'entity_id', 'photo_key', 'role', 'sort', 'original_filename', 'mime_type', 'drive_file_id', 'preview_file_id'],
  Outfits: ['outfit_id', 'title', 'occasion', 'created_at', 'source_group', 'inspiration_id', 'notes', 'wear_count', 'slots_json', 'feedback_json'],
  WearLogs: ['wear_id', 'outfit_id', 'date', 'occasion', 'comfort', 'notes', 'item_ids', 'item_names_json', 'inspiration_id', 'outfit_title', 'unlisted_items_json'],
  Preferences: ['preference_id', 'rule', 'occasion', 'source', 'enabled', 'updated_at'],
};
const NAMES = Object.keys(TABLES);
const CHOICES = {
  category: ['上衣', '外套', '褲裙', '洋裝', '鞋', '包', '配件'],
  wear_status: ['可穿', '清洗中', '收納中', '已封存'],
};
/**
 * 使用者本人的 Google 授權：整個雲端硬碟（才能在使用者貼上的資料夾裡建檔），加上藏預覽圖的 App 專屬空間。
 * 使用者 2026-12-12 決定只貼連結、授權一次，不要再多一步選取資料夾；代價是 Google 把它列為受限範圍，
 * 沒送審時授權畫面會顯示「Google 尚未驗證這個應用程式」，最多 100 個 Google 帳號。
 */
export const DRIVE_SCOPES = ['https://www.googleapis.com/auth/drive', 'https://www.googleapis.com/auth/drive.appdata'];
const FOLDER_TYPE = 'application/vnd.google-apps.folder';
const SHEET_TYPE = 'application/vnd.google-apps.spreadsheet';
/** 和 Photos 的 entity_type 對應（v1.8 F09）。 */
export const DRIVE_FOLDERS = { item: '單品原圖', inspiration: '靈感原圖', wear: '實穿原圖' };
/** v1.8 04C：和三個原圖資料夾放在使用者資料夾的同一層。 */
export const SHEET_NAME = 'Outfit 衣櫃資料';
/**
 * 存在帳號設定 outfit_drive 裡的編號。root 是使用者貼上的資料夾；
 * 另有加密的 token（授權 Google）或 mode: 'link'（只用連結），兩者在解除連結時都拿掉。
 */
const SAVED_KEYS = ['root', ...Object.keys(DRIVE_FOLDERS), 'sheet'];
/** 只用連結時，使用者自己在資料夾裡新增、還沒改名的空白試算表也接受（改名成 SHEET_NAME）。 */
const BLANK_SHEETS = ['未命名的試算表', 'Untitled spreadsheet'];
const LINK_HELP = '請在雲端硬碟對這個資料夾按「共用」，把「一般存取權」改成「知道連結的任何人」、角色選「編輯者」，再按「重新檢查」';

/** 使用者貼上的雲端硬碟資料夾網址（或編號）→ 資料夾編號。 */
export function folderIdFrom(text) {
  const raw = String(text ?? '').trim();
  const id =
    /\/folders\/([A-Za-z0-9_-]{10,})/.exec(raw)?.[1] ??
    /[?&]id=([A-Za-z0-9_-]{10,})/.exec(raw)?.[1] ??
    (/^[A-Za-z0-9_-]{20,}$/.test(raw) ? raw : '');
  if (!id) throw new Fail('bad_request', '請貼上 Google 雲端硬碟資料夾的網址（https://drive.google.com/drive/folders/…）');
  return id;
}
/** 帳號是 3～20 個英文字母或數字，登入用的 email 是「帳號@outfit.local」。 */
const ACCOUNT = /^[a-z0-9]{3,20}$/;
const ACCOUNT_DOMAIN = 'outfit.local';
const ROLES = ['owner', 'member'];
/** 帳號（含 Frank）未滿這個數量時誰都能自己註冊；滿了只有 owner 能再新增。 */
export const OPEN_SIGNUP_LIMIT = 10;
const PUBLIC_ACTIONS = ['register', 'directory'];
const MIN_PASSWORD = 6;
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

  async function currentUser(authorization, worker = false) {
    if (!authorization.startsWith('Bearer ')) throw new Fail('auth', '請先登入');
    const res = await supabase('/auth/v1/user', { bearer: authorization.slice(7) });
    if (res.status >= 500 || res.status === 429) throw new Fail('server', '登入服務暫時無法使用');
    const user = res.ok ? await res.json() : null;
    if (!user) throw new Fail('auth', '登入已失效');
    const allowed = worker
      ? ['windows', 'mac'].includes(user.app_metadata?.outfit_worker_device) && !ROLES.includes(user.app_metadata?.outfit_access)
      : ROLES.includes(user.app_metadata?.outfit_access);
    if (!allowed) throw new Fail('forbidden', '這個帳號沒有 Outfit 的使用權限');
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
    user.app_metadata = { ...user.app_metadata, ...patch };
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
      // drive：只用連結時要在使用者的資料夾裡找試算表（要在 Google Cloud 專案啟用 Drive API）。
      scope: 'https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/drive',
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
      const error = new Fail('google', `後端打不開試算表，請把它分享給 ${env('GOOGLE_SHEETS_CLIENT_EMAIL')}，權限選「編輯者」`);
      // 只有這兩種才代表「這份打不開」；忙碌或伺服器錯誤時不能當成沒有試算表而另建一份。
      error.status = res.status;
      throw error;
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
    const book = { title: raw.properties.title, url: raw.spreadsheetUrl, sheets: {}, tables: {}, outdated: [] };
    book.generation = raw.namedRanges?.find((r) => r.name === GENERATION)?.namedRangeId;
    for (const { properties, data } of raw.sheets) {
      const columns = Object.hasOwn(TABLES, properties.title) && TABLES[properties.title];
      if (!columns) continue;
      const cells = (data?.[0]?.rowData ?? []).map((r) => (r.values ?? []).map((v) => v.formattedValue ?? ''));
      const first = columns.findIndex((c, i) => cells[0]?.[i] !== c);
      if (first >= 0) {
        // 舊版的標題剛好停在這欄（之後是新版才有的欄位），而且那幾欄整欄空白：開啟時自動補上標題。
        const older = first > 0 && !cells[0]?.[first];
        const used = columns.slice(first).some((_, j) => cells.some((row) => row?.[first + j]));
        if (older && !used) book.outdated.push(properties.title);
        else if (older) {
          throw new Fail('header', `試算表「${properties.title}」要在第 ${first + 1} 欄起新增 ${columns.slice(first).join('、')}，但那幾欄已有內容；請把自己加的內容往右移`);
        } else {
          throw new Fail('header', `試算表「${properties.title}」第 1 列的欄位名稱或順序被改過，請改回：${columns.join('、')}`);
        }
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

  /** 沒有的分頁自動建立、舊版分頁補上新欄位的標題；使用者原有的分頁不動。 */
  async function openBook(id) {
    const book = await readBook(id);
    if (!book.missing.length && !book.outdated.length) return book;
    const upgrades = book.outdated.map((name) => textRows(book.sheets[name].id, 0, [TABLES[name]]));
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
    const error = await batch(id, [...upgrades, ...requests]).then(() => null, (e) => e);
    const again = await readBook(id);
    if (again.missing.length || again.outdated.length) throw error ?? new Fail('verify', '試算表分頁沒有建立成功');
    return again;
  }

  const revision = (book) => sha256(utf8(JSON.stringify(NAMES.map((name) => book.tables[name]))));

  /* ---------- 使用者本人的 Google 雲端硬碟 ---------- */

  /** refresh token 用 OUTFIT_TOKEN_KEY（32 bytes，base64）加密後才存進帳號設定；app_metadata 會出現在登入憑證裡。 */
  async function tokenKey() {
    const raw = base64ToBytes(need('OUTFIT_TOKEN_KEY').trim());
    if (raw.length !== 32) throw new Fail('not_ready', '後端的 OUTFIT_TOKEN_KEY 要是 32 bytes 的 base64');
    return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  }
  async function seal(text) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await tokenKey(), utf8(text)));
    const out = new Uint8Array(iv.length + data.length);
    out.set(iv);
    out.set(data, iv.length);
    return bytesToBase64(out);
  }
  async function unseal(text) {
    // 金鑰沒設定是後端設定問題（not_ready），不能當成授權失效去清掉使用者的連結。
    const key = await tokenKey();
    const bytes = base64ToBytes(String(text ?? ''));
    try {
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12) }, key, bytes.subarray(12));
      return new TextDecoder().decode(plain);
    } catch {
      throw new Fail('drive_auth', 'Google 雲端硬碟授權已失效，請重新連結');
    }
  }

  const driveOf = (user) => user.app_metadata?.outfit_drive ?? {};
  const foldersOf = (saved) => Object.fromEntries(SAVED_KEYS.filter((k) => saved[k]).map((k) => [k, saved[k]]));
  /**
   * 畫面上的連結狀態：linked＝已授權（資料夾有問題時排查好按「重新檢查」，不用再到 Google）；
   * ready＝資料夾、三個原圖資料夾和試算表都設定好了，才算真的在存。
   */
  const driveStatus = (user, sheet) => {
    const d = driveOf(user);
    // mode：oauth＝授權了 Google；link＝只用連結（試算表靠連結同步，原圖留在拍照的裝置）；''＝都沒有。
    const mode = d.token ? 'oauth' : d.mode === 'link' ? 'link' : '';
    return {
      linked: Boolean(d.token),
      mode,
      folderUrl: folderLink(d.root),
      ready:
        mode === 'oauth'
          ? Boolean(d.root && d.item && d.inspiration && d.wear && sheet)
          : mode === 'link' && Boolean(d.root && d.sheet && d.sheet === sheet),
    };
  };
  const folderLink = (id) => (id ? `https://drive.google.com/drive/folders/${id}` : '');

  /** 換授權碼或換新存取憑證。refresh token 被撤銷或過期時是 invalid_grant。 */
  async function googleGrant(params) {
    const res = await request('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: need('GOOGLE_OAUTH_CLIENT_ID'), client_secret: need('GOOGLE_OAUTH_CLIENT_SECRET'), ...params }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.access_token) return data;
    if (data.error === 'invalid_grant') throw new Fail('drive_auth', 'Google 雲端硬碟授權已失效，請重新連結');
    if (res.status === 429 || res.status >= 500) throw new Fail('busy', 'Google 授權服務暫時無法使用，稍後會再試');
    throw new Fail('google', `Google 授權失敗（${data.error ?? `HTTP ${res.status}`}）`);
  }

  async function revoke(sealed) {
    if (!sealed) return;
    const token = await unseal(sealed).catch(() => '');
    if (token) await request('https://oauth2.googleapis.com/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }),
    }).catch(() => undefined);
  }

  async function drive(token, path, body) {
    const res = await request(`https://www.googleapis.com/drive/v3${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (res.ok) return res.json();
    if (res.status === 404) return null;
    if (res.status === 401) throw new Fail('drive_auth', 'Google 雲端硬碟授權已失效，請重新連結');
    if (res.status === 429 || res.status >= 500) throw new Fail('busy', 'Google 雲端硬碟忙碌中，稍後會再試');
    const detail = await res.json().catch(() => ({}));
    const reason = detail?.error?.errors?.[0]?.reason;
    if (/accessNotConfigured|SERVICE_DISABLED/.test(JSON.stringify(detail))) {
      throw new Fail('not_ready', '後端的 Google Cloud 專案還沒啟用 Google Drive API，請管理者依「Google雲端設定」啟用');
    }
    if (reason === 'storageQuotaExceeded') throw new Fail('drive_full', '你的 Google 雲端硬碟空間不足，請清出空間後再試');
    throw new Fail('drive', `Google 雲端硬碟錯誤（HTTP ${res.status}）`);
  }

  const listChild = (root, name, mimeType) =>
    `/files?${new URLSearchParams({
      q: `name = '${name}' and '${root}' in parents and mimeType = '${mimeType}' and trashed = false`,
      fields: 'files(id)',
      pageSize: '1',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
    })}`;
  const childOf = async (token, root, name, mimeType) => (await drive(token, listChild(root, name, mimeType)))?.files?.[0]?.id ?? '';
  const createIn = async (token, root, name, mimeType) =>
    (await drive(token, '/files?fields=id&supportsAllDrives=true', { name, mimeType, parents: [root] })).id;

  /** 使用者貼上的資料夾要存在、不在垃圾桶，而且授權的 Google 帳號能在裡面新增檔案。 */
  async function checkRoot(token, root) {
    const meta = await drive(token, `/files/${encodeURIComponent(root)}?fields=id,mimeType,trashed,capabilities(canAddChildren)&supportsAllDrives=true`);
    if (!meta || meta.trashed) {
      throw new Fail(
        'drive_folder',
        '打不開綁定的雲端硬碟資料夾。請檢查：① 資料夾是否被刪除或在垃圾桶（在垃圾桶就還原）；② 授權時選的 Google 帳號是否就是能開這個資料夾的帳號；③ 別人分享的資料夾是否被取消分享。處理好後按「重新檢查」'
      );
    }
    if (meta.mimeType !== FOLDER_TYPE) throw new Fail('drive_folder', '綁定的網址不是雲端硬碟的資料夾（可能是檔案）。請按「解除連結」，再貼資料夾的網址（https://drive.google.com/drive/folders/…）重新綁定');
    if (meta.capabilities?.canAddChildren === false) {
      throw new Fail('drive_folder', '你授權的 Google 帳號對綁定的資料夾只有檢視權限。請資料夾擁有者在「共用」把你改成「編輯者」，處理好後按「重新檢查」');
    }
  }

  /**
   * 在使用者的資料夾裡準備三個原圖資料夾：記得的還在就沿用（使用者搬走也照用），
   * 不在了先找同名的，再沒有才新建。回傳每個資料夾的編號。
   */
  async function ensureFolders(token, root, saved) {
    await checkRoot(token, root);
    const alive = async (id) => Boolean(id) && (await drive(token, `/files/${encodeURIComponent(id)}?fields=id,trashed&supportsAllDrives=true`))?.trashed === false;
    const out = { root };
    for (const [key, name] of Object.entries(DRIVE_FOLDERS)) {
      out[key] = ((await alive(saved[key])) && saved[key]) || (await childOf(token, root, name, FOLDER_TYPE)) || (await createIn(token, root, name, FOLDER_TYPE));
    }
    return out;
  }

  /**
   * 這個帳號的試算表：已綁定或記得的（candidates）還打得開就沿用（不另建，資料才不會分成兩份）；
   * 否則用資料夾裡的「Outfit 衣櫃資料」，沒有就新建，再分享給 service account（不寄通知信），由它建好分頁。
   */
  async function ensureSheet(token, root, candidates) {
    for (const id of new Set(candidates.filter(Boolean))) {
      try {
        return { id, book: await openBook(id) };
      } catch (e) {
        if (e.status !== 403 && e.status !== 404) throw e;
      }
    }
    const id = (await childOf(token, root, SHEET_NAME, SHEET_TYPE)) || (await createIn(token, root, SHEET_NAME, SHEET_TYPE));
    await drive(token, `/files/${encodeURIComponent(id)}/permissions?sendNotificationEmail=false&supportsAllDrives=true&fields=id`, {
      type: 'user',
      role: 'writer',
      emailAddress: need('GOOGLE_SHEETS_CLIENT_EMAIL'),
    });
    return { id, book: await openBook(id) };
  }

  /** 用存著的授權換一張存取憑證；使用者在 Google 撤銷了授權時清掉這把，畫面請他重新連結。 */
  async function refreshAccess(user) {
    const saved = driveOf(user);
    try {
      return await googleGrant({ grant_type: 'refresh_token', refresh_token: await unseal(saved.token) });
    } catch (e) {
      if (e.code === 'drive_auth') await setMeta(user, { outfit_drive: foldersOf(saved) });
      throw e;
    }
  }

  /* ---------- 只用連結：service account 靠「知道連結的任何人＝編輯者」讀寫 ---------- */

  /**
   * 資料夾裡的試算表：已綁定或記得的（candidates）還打得開就沿用；否則用「Outfit 衣櫃資料」，
   * 或使用者自己新增、還沒改名的空白試算表（改名後使用）。都沒有才試著自己建；
   * service account 沒有雲端硬碟空間，多半建不了，就請使用者在資料夾裡新增一份空白試算表。
   */
  async function linkSheet(root, candidates) {
    const token = await accessToken();
    const meta = await drive(token, `/files/${encodeURIComponent(root)}?fields=id,mimeType,trashed,capabilities(canAddChildren)&supportsAllDrives=true`);
    if (!meta || meta.trashed) throw new Fail('drive_folder', `網站打不開這個資料夾（可能沒開連結共用，或資料夾在垃圾桶）。${LINK_HELP}`);
    if (meta.mimeType !== FOLDER_TYPE) throw new Fail('drive_folder', '綁定的網址不是雲端硬碟的資料夾（可能是檔案）。請按「解除連結」，再貼資料夾的網址（https://drive.google.com/drive/folders/…）');
    if (meta.capabilities?.canAddChildren === false) throw new Fail('drive_folder', `這個資料夾的連結只能檢視，網站沒辦法寫入。${LINK_HELP}`);
    for (const id of new Set(candidates.filter(Boolean))) {
      try {
        return { id, book: await openBook(id) };
      } catch (e) {
        if (e.status !== 403 && e.status !== 404) throw e;
      }
    }
    let id = await childOf(token, root, SHEET_NAME, SHEET_TYPE);
    let blank = false;
    for (const name of BLANK_SHEETS) {
      if (id) break;
      id = await childOf(token, root, name, SHEET_TYPE);
      blank = Boolean(id);
    }
    if (!id) {
      id = await createIn(token, root, SHEET_NAME, SHEET_TYPE).catch((e) => {
        if (e.code === 'busy' || e.code === 'not_ready') throw e;
        return '';
      });
    }
    if (!id) {
      throw new Fail('drive_sheet', '網站沒辦法自己在這個資料夾裡建立試算表。請打開資料夾，按「新增」→「Google 試算表」建一份空白的（不用改名），再按「重新檢查」');
    }
    let book;
    try {
      book = await openBook(id);
    } catch (e) {
      if (e.status === 403 || e.status === 404) throw new Fail('drive_folder', `網站不能編輯資料夾裡的試算表。${LINK_HELP}`);
      throw e;
    }
    if (blank) {
      // 改名失敗不影響使用，只是名字沒換。
      await batch(id, [{ updateSpreadsheetProperties: { properties: { title: SHEET_NAME }, fields: 'title' } }]).then(
        () => (book.title = SHEET_NAME),
        () => undefined
      );
    }
    return { id, book };
  }

  /**
   * 只用連結：記下資料夾（之後出問題按「重新檢查」就好），找好試算表後綁定。
   * 和授權 Google 一樣，連結中不能換資料夾；解除連結後可以改綁任意資料夾。已授權 Google 的帳號不用這條。
   */
  async function linkFolderOf(user, folder) {
    const saved = driveOf(user);
    if (saved.token) throw new Fail('drive_folder_locked', '這個帳號已經授權 Google，資料和原圖都存在雲端硬碟，不用再只用連結');
    const asked = folder ? folderIdFrom(folder) : '';
    if (saved.mode === 'link' && saved.root && asked && asked !== saved.root) {
      throw new Fail('drive_folder_locked', '連結中不能更換資料夾。資料夾有問題時請依提示排查後按「重新檢查」；要改用別的資料夾，請先「解除連結」再重新綁定');
    }
    const root = asked || saved.root;
    if (!root) throw new Fail('bad_request', '請貼上 Google 雲端硬碟資料夾的網址');
    const moved = Boolean(saved.root) && root !== saved.root;
    const kept = moved ? {} : foldersOf(saved);
    if (saved.mode !== 'link' || moved) await setMeta(user, { outfit_drive: { ...kept, root, mode: 'link' } });
    const sheet = await linkSheet(root, moved ? [] : [sheetOf(user), kept.sheet]);
    await setMeta(user, { outfit_sheet: sheet.id, outfit_drive: { ...kept, root, mode: 'link', sheet: sheet.id } });
    return { mode: 'link', folderUrl: folderLink(root), name: sheet.book.title, sheetUrl: sheet.book.url };
  }

  /** 刪帳號：撤銷這個帳號的 Google 授權。雲端硬碟裡的原圖與試算表是使用者自己的檔案，不刪。 */
  async function removeUser(user) {
    await revoke(driveOf(user).token);
    const { res } = await admin(`/users/${user.id}`, 'DELETE');
    if (!res.ok && res.status !== 404) throw new Fail('server', `刪除帳號失敗（HTTP ${res.status}）`);
  }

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

  const fail = (code, text) => new Fail(code, text);
  const readGrant = createPreviewGrant({ driveOf, googleGrant, unseal, fail });
  const actions = {
    ...createDrivePhotoActions({ env, request, drive, driveOf, refreshAccess, readGrant, admin, roleOf, fail }),
    ...createChatActions({ env, supabase, supabaseJson, readBook, fail,
      driveOf, sheetOf, admin, readGrant }),
    /**
     * 建立帳號。不用登入；帳號已滿上限時只有 owner 能建。帳號就是顯示的名字（使用者 2026-12-13 指定，不另填名稱）。
     * 有填雲端硬碟資料夾時看 mode：
     * - link（預設，只用連結）：馬上用 service account 在資料夾裡找好試算表並綁定；資料夾還不能編輯時帳號照樣建立，回傳原因。
     * - oauth（授權 Google）：先記下資料夾，等本人登入後授權一次，再在裡面建試算表與原圖資料夾。後端還沒設定授權時改走 link。
     * 舊版網頁會送試算表網址（sheet），照舊先確認打得開才建立。
     */
    async register({ account, password, name, sheet, folder, mode }, ctx) {
      const id = String(account ?? '').trim().toLowerCase();
      if (!ACCOUNT.test(id)) throw new Fail('bad_request', '帳號請用 3～20 個英文字母或數字');
      checkPassword(password);
      if (!ctx.user || roleOf(ctx.user) !== 'owner') {
        if ((await outfitUsers()).length >= OPEN_SIGNUP_LIMIT) {
          throw new Fail('full', `已經有 ${OPEN_SIGNUP_LIMIT} 個帳號，只有管理者 Frank 能再新增`);
        }
      }
      const folderId = folder ? folderIdFrom(folder) : '';
      const oauth = mode === 'oauth' && Boolean(env('GOOGLE_OAUTH_CLIENT_ID'));
      const sheetId = sheet ? sheetIdFrom(sheet) : '';
      if (sheetId) await openBook(sheetId);
      const email = `${id}@${ACCOUNT_DOMAIN}`;
      const { res, data } = await admin('/users', 'POST', {
        email,
        password: String(password),
        email_confirm: true,
        app_metadata: {
          outfit_access: 'member',
          ...(sheetId ? { outfit_sheet: sheetId } : {}),
          ...(folderId ? { outfit_drive: { root: folderId, ...(oauth ? {} : { mode: 'link' }) } } : {}),
        },
        user_metadata: { outfit_name: String(name ?? '').trim().slice(0, 20) || id },
      });
      const code = `${data.error_code ?? ''} ${data.msg ?? data.message ?? ''}`;
      if (!res.ok && /email_exists|already/i.test(code)) throw new Fail('taken', '這個帳號已經有人用了');
      if (!res.ok && /weak_password|password/i.test(code)) throw new Fail('bad_request', '密碼太簡單，請換一個');
      if (!res.ok) throw new Fail('server', `建立帳號失敗（HTTP ${res.status}）`);
      let link;
      if (folderId && !oauth) {
        try {
          link = await linkFolderOf(data, '');
        } catch (e) {
          if (!(e instanceof Fail)) console.error(e);
          link = { error: e instanceof Fail ? e.message : '連結資料夾時發生錯誤，請登入後在「Google 雲端」按「重新檢查」' };
        }
      }
      // 自己註冊的人選了授權 Google，建立後馬上要到 Google，那時還沒問過 me。
      return {
        account: id,
        email,
        googleClientId: env('GOOGLE_OAUTH_CLIENT_ID') ?? '',
        mode: folderId ? (oauth ? 'oauth' : 'link') : '',
        ...(link ? { link } : {}),
      };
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
        drive: driveStatus(user, sheet),
        /** 用戶端編號本來就會出現在 Google 授權網址裡，不是秘密；沒設定時網站不顯示連結按鈕。 */
        googleClientId: env('GOOGLE_OAUTH_CLIENT_ID') ?? '',
        workerEnabled: workerEnabled(env),
      };
    },

    /**
     * 連結這個帳號本人的 Google：網站把 Google 給的授權碼交給這裡換成 refresh token（加密存進帳號設定），
     * 再在使用者貼上的資料夾裡建好試算表與三個原圖資料夾，綁定到這個帳號。之後任何裝置登入都不用再授權。
     * 綁定時可以貼任意資料夾；連結中不能換（出問題時回原因讓使用者排查，排查好後不帶授權碼再呼叫一次就是「重新檢查」），
     * 要換就先解除連結，再帶新的資料夾重新連結（使用者 2026-12-13 指定）。換了資料夾就在新資料夾重建原圖資料夾與試算表。
     */
    async linkDrive({ code, redirectUri, verifier, folder }, { user }) {
      const saved = driveOf(user);
      const asked = folder ? folderIdFrom(folder) : '';
      // 只用連結的帳號改授權 Google 時也一樣：用原本的資料夾，試算表沿用。
      if ((saved.token || saved.mode === 'link') && saved.root && asked && asked !== saved.root) {
        throw new Fail('drive_folder_locked', '連結中不能更換資料夾。資料夾有問題時請依提示排查後按「重新檢查」；要改用別的資料夾，請先「解除連結」再重新綁定');
      }
      const root = asked || saved.root;
      // 解除連結後改綁別的資料夾：舊資料夾的原圖資料夾與試算表都不沿用，資料改存到新資料夾。
      const moved = Boolean(saved.root) && root !== saved.root;
      const kept = moved ? {} : foldersOf(saved);
      if (!root) throw new Fail('bad_request', '請貼上 Google 雲端硬碟資料夾的網址');
      let token = saved.token;
      let access;
      if (code) {
        if (!redirectUri) throw new Fail('bad_request', '缺少 Google 授權碼');
        const grant = await googleGrant({
          grant_type: 'authorization_code',
          code: String(code),
          redirect_uri: String(redirectUri),
          ...(verifier ? { code_verifier: String(verifier) } : {}),
        });
        const scopes = String(grant.scope ?? '').split(' ');
        if (!DRIVE_SCOPES.every((s) => scopes.includes(s))) {
          // 沒勾齊的授權用不到，撤銷掉，不留在使用者的 Google 帳號。
          if (grant.refresh_token) await revoke(await seal(grant.refresh_token));
          throw new Fail('drive_scope', '請在 Google 授權畫面勾選所有項目，網站才能在你的資料夾裡建立試算表和存放原圖');
        }
        if (!grant.refresh_token) throw new Fail('drive_auth', 'Google 沒有給長期授權，請再按一次「連結 Google」');
        token = await seal(grant.refresh_token);
        access = grant.access_token;
        // 授權和資料夾先存起來：資料夾有問題時使用者排查好按「重新檢查」就好，不用再跑一次 Google 授權。
        await setMeta(user, { outfit_drive: { ...kept, root, token } });
      } else {
        if (!token) throw new Fail('drive_auth', '請先按「連結 Google」授權');
        access = (await refreshAccess(user)).access_token;
      }
      const folders = await ensureFolders(access, root, kept);
      const sheet = await ensureSheet(access, root, moved ? [] : [sheetOf(user), kept.sheet]);
      await setMeta(user, { outfit_sheet: sheet.id, outfit_drive: { ...folders, sheet: sheet.id, token } });
      return { linked: true, folderUrl: folderLink(root), name: sheet.book.title, sheetUrl: sheet.book.url };
    },

    /** 只用連結（不授權 Google）：帶資料夾＝第一次綁定或解除後改綁；不帶＝「重新檢查」同一個資料夾。 */
    async linkFolder({ folder }, { user }) {
      return linkFolderOf(user, folder);
    },

    /**
     * 解除連結（授權 Google 或只用連結都一樣）：撤銷 Google 授權、停止同步試算表，之後衣櫃只存在這台。
     * 資料夾與試算表編號留著，重新連結同一個資料夾時沿用；改綁別的資料夾也可以。雲端硬碟裡的檔案不動。
     */
    async unlinkDrive(_, { user }) {
      await revoke(driveOf(user).token);
      await setMeta(user, { outfit_drive: foldersOf(driveOf(user)), outfit_sheet: '' });
      return { linked: false };
    },

    /**
     * 給已登入的瀏覽器一張約一小時、這個使用者本人的 Google 存取憑證，
     * 讓它直接把原圖上傳到他自己的雲端硬碟、下載預覽圖。原圖不經過 Supabase。
     * 原圖資料夾被丟掉時重建；綁定的資料夾打不開時回 drive_folder 和原因，讓使用者排查。
     */
    async driveAccess({ relay }, { user }) {
      const saved = driveOf(user);
      if (!saved.token) return { linked: false, mode: saved.mode === 'link' ? 'link' : '' };
      if (!saved.root) throw new Fail('drive_folder', '還沒設定雲端硬碟資料夾，請貼上資料夾的網址');
      const grant = await refreshAccess(user);
      const folders = await ensureFolders(grant.access_token, saved.root, saved);
      if (Object.keys(DRIVE_FOLDERS).some((k) => folders[k] !== saved[k])) await setMeta(user, { outfit_drive: { ...saved, ...folders } });
      return {
        linked: true,
        ...(relay === true ? {} : {
          token: grant.access_token, expiresIn: Number(grant.expires_in) || 3600,
          folders: { item: folders.item, inspiration: folders.inspiration, wear: folders.wear },
        }),
        folderUrl: folderLink(saved.root),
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
      const book = await openBook(needSheet(ctx));
      return { name: book.title, sheetUrl: book.url, tables: book.tables, rev: await revision(book) };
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
        const before = new Map(book.tables[name].map((r) => [r[columns[0]], r]));
        const added = [];
        for (const row of upserts[name] ?? []) {
          // 還開著舊版網頁的裝置不認得新欄位：它沒送的欄位保留試算表上原本的值。
          const values = columns.map((c) => (Object.hasOwn(row, c) ? row[c] : before.get(row[columns[0]])?.[c]));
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
          const wrong = TABLES[name].find((c) => Object.hasOwn(row, c) && saved.get(row[idColumn])?.[c] !== String(row[c] ?? ''));
          if (wrong) throw new Fail('verify', `${name} ${row[idColumn]} 的 ${wrong} 寫入後核對不符`);
        }
        for (const id of deletes[name] ?? []) {
          if (saved.has(id)) throw new Fail('verify', `${name} ${id} 沒有刪除成功`);
        }
      }
      return { rev: await revision(after) };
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
      const externalReader = ['chatPhotoReadGrant', 'drivePhotoReadGrant'].includes(body.action);
      const user = externalReader || (PUBLIC_ACTIONS.includes(body.action) && !authorization)
        ? null : await currentUser(authorization, isDeviceAction(body.action));
      if (!Object.hasOwn(actions, body.action)) throw new Fail('bad_request', '不認得的要求');
      out = await actions[body.action](body, user ? { user, sheet: sheetOf(user) } : { authorization });
    } catch (e) {
      if (!(e instanceof Fail)) console.error(e);
      out = e instanceof Fail ? { error: e.code, message: e.message } : { error: 'server', message: '後端發生錯誤' };
      if (e instanceof Fail && e.code === 'auth') status = 401;
      if (e instanceof Fail && e.code === 'forbidden') status = 403;
    }
    return Response.json(out, { status, headers: { ...CORS, 'Cache-Control': 'no-store' } });
  };
}
