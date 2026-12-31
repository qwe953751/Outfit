/** Auth identifies the user. Google roles and server-side IDs bound to that user define storage access. */
import { createChatActions, isDeviceAction, workerEnabled } from './chat.mjs';
import { CHAT_CONTRACT } from './chat-contract.mjs';
import { DEVICE_KEYS, verifyDeviceLogin } from './devices.mjs';
import { createDrivePhotoActions } from './drive-photo.mjs';
import { DRIVE_WRITE, SHEETS_WRITE, serviceAccountToken } from './google-account.mjs';
import { workspaceDirectory } from './workspace-drive.mjs';
import { createPersonalDrive, privatePhotoPayload } from './personal-drive.mjs';

export const TABLES = {
  Items: ['item_id', 'name', 'category', 'color', 'color_hex', 'fit', 'brand', 'size', 'material', 'location', 'ownership_status', 'wear_status', 'main_photo_id', 'tags', 'wear_count', 'last_worn', 'feedback_json', 'official_url', 'collaboration', 'product_code'],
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
const FOLDER_TYPE = 'application/vnd.google-apps.folder';
const SHEET_TYPE = 'application/vnd.google-apps.spreadsheet';
export const SHEET_NAME = 'Outfit 衣櫃資料';
const SAVED_KEYS = ['root', 'item', 'inspiration', 'wear', 'preview', 'sheet'];
/** 只用連結時，使用者自己在資料夾裡新增、還沒改名的空白試算表也接受（改名成 SHEET_NAME）。 */
const BLANK_SHEETS = ['未命名的試算表', 'Untitled spreadsheet'];
const LINK_HELP = '請透過 Google Drive 的「共用」將這個資料夾直接分享給畫面上的 Outfit 服務帳號，權限設為編輯者，再按「重新檢查」';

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
const PUBLIC_ACTIONS = ['register', 'directory', 'deviceSession'];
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

const base64ToBytes = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const utf8 = (text) => new TextEncoder().encode(text);
const sha256 = async (bytes) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');

/** 開頭是 = + - @ ' 的文字，在試算表裡編輯或匯出時會變成公式，前面加一個看不見的字元。 */
const encode = (value) => {
  const text = String(value ?? '');
  return /^[=+\-@'​]/.test(text) ? `​${text}` : text;
};
const decode = (text) => String(text ?? '').replace(/^​/, '');

export function createHandler(env, request = fetch, { deviceKeys = DEVICE_KEYS } = {}) {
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

  const legacyToken = serviceAccountToken({
    credentials: () => ({ email: need('GOOGLE_SHEETS_CLIENT_EMAIL'), privateKey: need('GOOGLE_SHEETS_PRIVATE_KEY') }),
    scope: SHEETS_WRITE + ' ' + DRIVE_WRITE,
    request,
  });
  const accessToken = () => legacyToken().catch((error) => {
    if (error instanceof Fail) throw error;
    throw new Fail('google', 'Google 試算表服務帳號無法登入');
  });

  async function google(id, path, body, getToken = accessToken) {
    const res = await request(`https://sheets.googleapis.com/v4/spreadsheets/${id}${path}`, {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      headers: { Authorization: `Bearer ${await getToken()}`, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (res.ok) return res.json();
    if (res.status === 403 || res.status === 404) {
      const error = new Fail('google', getToken === accessToken
        ? `後端打不開試算表，請把它分享給 ${env('GOOGLE_SHEETS_CLIENT_EMAIL')}，權限選「編輯者」`
        : '網站無法存取 Outfit 工作區內的指定試算表，請檢查共用雲端硬碟的成員權限');
      // 只有這兩種才代表「這份打不開」；忙碌或伺服器錯誤時不能當成沒有試算表而另建一份。
      error.status = res.status;
      throw error;
    }
    if (res.status === 429) throw new Fail('busy', 'Google 試算表忙碌中，稍後會再試');
    const error = new Fail('google', `Google 試算表錯誤（HTTP ${res.status}）`);
    error.status = res.status;
    throw error;
  }
  const batch = (id, requests, token) => google(id, ':batchUpdate', { requests }, token);

  const FIELDS =
    'properties.title,spreadsheetUrl,namedRanges(namedRangeId,name),sheets(properties(sheetId,title,gridProperties.rowCount),data.rowData.values.formattedValue)';

  /** 一次讀完整份試算表，序號、列位置和內容才會是同一個時間點。 */
  async function readBook(id, token) {
    const raw = await google(id, `?fields=${encodeURIComponent(FIELDS)}`, undefined, token);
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
  async function openBook(id, token, book = null) {
    book ??= await readBook(id, token);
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
    const error = await batch(id, [...upgrades, ...requests], token).then(() => null, (e) => e);
    const again = await readBook(id, token);
    if (again.missing.length || again.outdated.length) throw error ?? new Fail('verify', '試算表分頁沒有建立成功');
    return again;
  }

  const revision = (book) => sha256(utf8(JSON.stringify(NAMES.map((name) => book.tables[name]))));

  /* ---------- Google 工作區與舊連結 ---------- */

  /** refresh token 用 OUTFIT_TOKEN_KEY（32 bytes，base64）加密後才存進帳號設定；app_metadata 會出現在登入憑證裡。 */
  async function tokenKey() {
    const raw = base64ToBytes(need('OUTFIT_TOKEN_KEY').trim());
    if (raw.length !== 32) throw new Fail('not_ready', '後端的 OUTFIT_TOKEN_KEY 要是 32 bytes 的 base64');
    return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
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
  const folderLink = (id) => (id ? 'https://drive.google.com/drive/folders/' + id : '');
  const fail = (code, text) => new Fail(code, text);
  const codec = privatePhotoPayload(env, fail);
  const personal = createPersonalDrive({ env, drive, request, fail, codec, sheetName: SHEET_NAME });
  const workspaces = workspaceDirectory({ env, drive, request, fail, personal });
  const usesWorkspace = (user) => driveOf(user).mode === 'workspace' || Boolean(workspaces.forUser(user));
  const workersReady = (workspace) =>
    workerEnabled(env) && Boolean(workspace?.transport === 'edge' || (workspace?.viewers.windows && workspace.viewers.mac));

  function driveStatus(user, sheet) {
    const saved = driveOf(user);
    const workspace = workspaces.linked(user);
    const mode = workspace || saved.mode === 'workspace' ? 'workspace' : saved.token ? 'legacy' : saved.mode === 'link' ? 'link' : '';
    return {
      linked: Boolean(workspace),
      mode,
      folderUrl: folderLink(saved.root || saved.requestedRoot),
      ready: Boolean(workspace) || (mode === 'link' && Boolean((saved.root || saved.requestedRoot) && saved.sheet && saved.sheet === sheet)),
    };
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
      redirect: 'error',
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
    if (reason === 'storageQuotaExceeded') throw new Fail('drive_full', 'Google 雲端硬碟空間不足，請清出空間後再試');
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

  /* ---------- 舊版只用連結 ---------- */

  /**
   * 資料夾裡的試算表：已綁定或記得的（candidates）還打得開就沿用；否則用「Outfit 衣櫃資料」，
   * 或使用者自己新增、還沒改名的空白試算表（改名後使用）。都沒有才試著自己建；
   * service account 沒有雲端硬碟空間，多半建不了，就請使用者在資料夾裡新增一份空白試算表。
   */
  async function linkSheet(root, candidates) {
    const token = await accessToken();
    const meta = await drive(token, `/files/${encodeURIComponent(root)}?fields=id,mimeType,trashed,capabilities(canAddChildren)&supportsAllDrives=true`);
    if (!meta || meta.trashed) throw new Fail('drive_folder', `網站打不開這個資料夾（可能尚未分享，或資料夾在垃圾桶）。${LINK_HELP}`);
    if (meta.mimeType !== FOLDER_TYPE) throw new Fail('drive_folder', '綁定的網址不是雲端硬碟的資料夾（可能是檔案）。請按「解除連結」，再貼資料夾的網址（https://drive.google.com/drive/folders/…）');
    if (meta.capabilities?.canAddChildren === false) throw new Fail('drive_folder', `這個資料夾的連結只能檢視，網站沒辦法寫入。${LINK_HELP}`);
    for (const id of new Set(candidates.filter(Boolean))) {
      const file = await workspaces.metadata(token, id);
      if (file?.mimeType !== SHEET_TYPE || file.trashed || !file.parents?.includes(root)) {
        throw fail('drive_migration', '帳號原有的試算表不在這個資料夾。請先確認資料的位置，系統會保留原有綁定');
      }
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
    const asked = folder ? folderIdFrom(folder) : '';
    const workspace = workspaces.forUser(user);
    if (workspace) {
      if (asked && asked !== workspace.rootId) throw fail('drive_folder_locked', '請使用管理者指定的 Outfit 資料夾連結');
      const previousSheet = sheetOf(user) || saved.sheet;
      if (previousSheet && previousSheet !== workspace.sheetId) {
        throw fail('drive_migration', '請確認原有的 Outfit 試算表和核准的試算表相同');
      }
      const book = await openBook(workspace.sheetId, () => workspaces.checkedSheetToken(workspace));
      await setMeta(user, { outfit_sheet: workspace.sheetId,
        outfit_drive: { mode: 'link', root: workspace.rootId, sheet: workspace.sheetId } });
      await revoke(saved.token);
      return { mode: 'link', folderUrl: folderLink(workspace.rootId), name: book.title, sheetUrl: book.url };
    }
    if (personal.configured(user)) {
      const root = asked || saved.root || saved.requestedRoot;
      if (!root) throw fail('bad_request', '請貼上原 Outfit 試算表所在的 Google Drive 資料夾');
      const { sheetId } = personal.recordTarget(user, root, sheetOf(user));
      const book = await openBook(sheetId, personal.sheetToken);
      await setMeta(user, { outfit_sheet: sheetId, outfit_drive: { mode: 'link', requestedRoot: root, sheet: sheetId } });
      return { mode: 'link', folderUrl: folderLink(root), name: book.title, sheetUrl: book.url };
    }
    if ((saved.mode === 'workspace' && !personal.available(user)) || saved.token) throw fail('drive_folder_locked', '請先完成指定 Outfit 資料夾的設定');
    if (saved.mode === 'link' && saved.root && asked && asked !== saved.root) {
      throw new Fail('drive_folder_locked', '連結中不能更換資料夾。資料夾有問題時請依提示排查後按「重新檢查」；要改用別的資料夾，請先「解除連結」再重新綁定');
    }
    const root = asked || saved.root || saved.requestedRoot;
    if (!root) throw new Fail('bad_request', '請貼上 Google 雲端硬碟資料夾的網址');
    const moved = Boolean(saved.root) && root !== saved.root;
    const kept = moved ? {} : foldersOf(saved);
    if (saved.mode !== 'link' || moved) await setMeta(user, { outfit_drive: { ...kept, root, mode: 'link' } });
    const sheet = await linkSheet(root, moved ? [] : [sheetOf(user), kept.sheet]);
    await setMeta(user, { outfit_sheet: sheet.id, outfit_drive: { ...kept, root, mode: 'link', sheet: sheet.id } });
    return { mode: 'link', folderUrl: folderLink(root), name: sheet.book.title, sheetUrl: sheet.book.url };
  }

  /**
   * 同步紀錄與照片：用本人的 Google 授權接好指定資料夾並存進帳號。
   * 還沒同意過或授權失效時丟 drive_auth，前端收到就開 Google 同意頁。
   */
  async function connectPersonal(user, root, sheet) {
    const { record, isPublic, finish } = await personal.connect(user, root, sheet);
    const { token } = driveOf(user);
    const existing = await readBook(record.sheetId, personal.sheetToken);
    const book = await openBook(record.sheetId, personal.sheetToken, existing);
    await setMeta(user, {
      outfit_sheet: record.sheetId,
      outfit_personal_photos: record,
      outfit_drive: { mode: 'workspace', root: record.rootId, sheet: record.sheetId, ...record.folders },
    });
    await revoke(token);
    // 舊照片不在新位置不擋綁定：紀錄照留，講清楚有幾個檔案讀不到。
    const outside = await workspaces.outsidePhotos(workspaces.requireLinked(user), existing.tables.Photos ?? []);
    const kept = await finish();
    const notice = [
      outside ? `試算表裡有 ${outside} 個舊照片檔不在照片資料夾裡，其他裝置看不到，請在拍照的裝置重新加入` : '',
      kept.length ? `照片資料夾已放在指定資料夾。「${kept.join('」「')}」裡還有其他檔案或無法確認，先保留，沒有要用可以自己刪除` : '',
      isPublic ? '照片資料夾目前是公開連結，請在 Google 雲端硬碟把一般存取權改成「限制」' : '',
    ].filter(Boolean).join('；');
    return { linked: true, folderUrl: folderLink(record.rootId), name: book.title, sheetUrl: book.url, ...(notice ? { notice } : {}) };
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
  const sheetAccess = (ctx) => {
    if (usesWorkspace(ctx.user) || personal.configured(ctx.user)) {
      const configured = workspaces.forUser(ctx.user);
      const saved = driveOf(ctx.user);
      const sheetOnly = configured && saved.mode === 'link' && (saved.root || saved.requestedRoot) === configured.rootId &&
        saved.sheet === configured.sheetId && ctx.sheet === configured.sheetId;
      if (!configured && personal.configured(ctx.user) && ctx.sheet) {
        return { id: ctx.sheet, token: personal.sheetToken };
      }
      const workspace = sheetOnly ? configured : workspaces.requireLinked(ctx.user);
      return { id: workspace.sheetId, token: () => workspaces.checkedSheetToken(workspace) };
    }
    if (!ctx.sheet) throw fail('unbound', '這個帳號還沒綁定試算表');
    const saved = driveOf(ctx.user);
    if (saved.mode !== 'link' || !saved.sheet) return { id: ctx.sheet, token: accessToken };
    return { id: ctx.sheet, token: async () => {
      const token = await accessToken();
      const file = await workspaces.metadata(token, saved.sheet);
      if (ctx.sheet !== saved.sheet || file?.mimeType !== SHEET_TYPE || file.trashed || !file.parents?.includes(saved.root)) {
        throw fail('drive_sheet', '綁定的試算表已移出指定資料夾');
      }
      return token;
    } };
  };

  const { leasedPhotoWorkspace, ...chatActions } = createChatActions({
    env, supabase, supabaseJson, readBook, fail, workspaces, admin, sheetOf, sheetAccess, deviceKeys,
  });

  const actions = {
    ...createDrivePhotoActions({ env, request, drive, workspaces, admin, roleOf, fail, codec, leasedPhotoWorkspace }),
    ...chatActions,
    /** Worker 裝置用自己的私鑰簽章換登入憑證，不設密碼。帳號名稱含「-」，一般註冊建不出來。 */
    async deviceSession({ device, time, signature }) {
      const denied = () => new Fail('device_auth', '這台裝置還沒加入信任清單，或電腦時間不正確');
      if (!(await verifyDeviceLogin({ device, time, signature }, deviceKeys))) throw denied();
      const email = `worker-${device}@${ACCOUNT_DOMAIN}`;
      const created = await admin('/users', 'POST', { email, email_confirm: true, app_metadata: { outfit_worker_device: device } });
      if (!created.res.ok && created.data.error_code !== 'email_exists') throw new Fail('server', `裝置帳號建立失敗（HTTP ${created.res.status}）`);
      const { res, data } = await admin('/generate_link', 'POST', { type: 'magiclink', email });
      if (!res.ok || !data.hashed_token) throw new Fail('server', `裝置登入失敗（HTTP ${res.status}）`);
      if (data.app_metadata?.outfit_worker_device !== device || ROLES.includes(roleOf(data))) throw denied();
      const verified = await supabaseJson('/auth/v1/verify', { type: 'magiclink', token_hash: data.hashed_token });
      const login = await verified.json().catch(() => ({}));
      if (!verified.ok || !login.access_token) throw new Fail('server', `裝置登入失敗（HTTP ${verified.status}）`);
      return { access_token: login.access_token, expires_in: login.expires_in };
    },

    /** 建立帳號。專用工作區由管理者針對新帳號 ID 設定；本人登入 Outfit 後再連結。 */
    async register({ account, password, name, sheet, folder, mode }, ctx) {
      const id = String(account ?? '').trim().toLowerCase();
      if (!ACCOUNT.test(id)) throw new Fail('bad_request', '帳號請用 3～20 個英文字母或數字');
      checkPassword(password);
      if (!ctx.user || roleOf(ctx.user) !== 'owner') {
        if ((await outfitUsers()).length >= OPEN_SIGNUP_LIMIT) {
          throw new Fail('full', `已經有 ${OPEN_SIGNUP_LIMIT} 個帳號，只有管理者 Frank 能再新增`);
        }
      }
      const workspace = mode === 'workspace' || mode === 'oauth';
      const folderId = folder ? folderIdFrom(folder) : '';
      const sheetId = !workspace && sheet ? sheetIdFrom(sheet) : '';
      if (sheetId) await openBook(sheetId);
      const email = `${id}@${ACCOUNT_DOMAIN}`;
      const { res, data } = await admin('/users', 'POST', {
        email,
        password: String(password),
        email_confirm: true,
        app_metadata: {
          outfit_access: 'member',
          ...(sheetId ? { outfit_sheet: sheetId } : {}),
          ...(workspace ? { outfit_drive: { mode: 'workspace', ...(folderId ? { requestedRoot: folderId } : {}) } }
            : folderId ? { outfit_drive: { root: folderId, mode: 'link' } } : {}),
        },
        user_metadata: { outfit_name: String(name ?? '').trim().slice(0, 20) || id },
      });
      const code = `${data.error_code ?? ''} ${data.msg ?? data.message ?? ''}`;
      if (!res.ok && /email_exists|already/i.test(code)) throw new Fail('taken', '這個帳號已經有人用了');
      if (!res.ok && /weak_password|password/i.test(code)) throw new Fail('bad_request', '密碼太簡單，請換一個');
      if (!res.ok) throw new Fail('server', `建立帳號失敗（HTTP ${res.status}）`);
      let link;
      if (folderId && !workspace) {
        try {
          link = await linkFolderOf(data, '');
        } catch (e) {
          if (!(e instanceof Fail)) console.error('Unhandled Outfit request error', e?.name ?? 'Error');
          link = { error: e instanceof Fail ? e.message : '連結資料夾時發生錯誤，請登入後在「Google 雲端」按「重新檢查」' };
        }
      }
      return {
        account: id,
        email,
        mode: workspace ? 'workspace' : folderId ? 'link' : '',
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
      const workspace = workspaces.forUser(user);
      return {
        account: accountOf(user),
        email: user.email,
        name: nameOf(user),
        role: roleOf(user),
        sheetUrl: sheet ? sheetLink(sheet) : '',
        serviceAccount: workspace?.writerEmail ?? env('GOOGLE_SHEETS_CLIENT_EMAIL') ?? '',
        drive: driveStatus(user, sheet),
        workspace: workspace ? {
          folderUrl: folderLink(workspace.rootId),
          writerEmail: workspace.writerEmail,
          type: workspace.driveId ? 'shared' : 'folder',
          requested: driveOf(user).requestedRoot === workspace.rootId && !workspaces.linked(user),
          ...(workspace.transport === 'edge' ? { ownerAuthorization: true, authorized: true } : {}),
        } : personal.available(user) ? {
          // 綁定中才鎖定資料夾；還沒綁定時由使用者貼網址。
          folderUrl: sheet ? folderLink(driveOf(user).root || driveOf(user).requestedRoot) : '',
          writerEmail: env('GOOGLE_SHEETS_CLIENT_EMAIL'),
          type: 'folder',
          ownerAuthorization: true,
          authorized: personal.granted(user),
        } : null,
        workerEnabled: workersReady(workspace),
        // 綁定試算表就能用文字提問；photos 是能不能附照片。
        chat: workerEnabled(env) && sheet ? { contract: CHAT_CONTRACT, photos: workersReady(workspaces.linked(user)) } : null,
      };
    },

    async startPersonalDrive({ folder }, { user, sheet, origin }) {
      const workspace = workspaces.forUser(user);
      if (workspace && workspace.transport !== 'edge') throw fail('drive_settings', '請使用目前工作區的連結設定');
      return personal.start(user, folder ? folderIdFrom(folder) : driveOf(user).root || driveOf(user).requestedRoot, sheet, origin);
    },

    async finishPersonalDrive({ state, code }, { user, sheet }) {
      const workspace = workspaces.forUser(user);
      if (workspace && workspace.transport !== 'edge') throw fail('drive_settings', '請使用目前工作區的連結設定');
      const granted = await personal.finish(user, state, code, sheet);
      const previous = user.app_metadata.outfit_personal_photos;
      await setMeta(user, { outfit_personal_photos: { ...(previous?.rootId === granted.rootId ? previous : {}), ...granted } });
      return connectPersonal(user, granted.rootId, sheet);
    },

    async linkDrive({ code, folder }, { user, sheet }) {
      if (code) throw fail('drive_settings', '請使用指定的 Google 照片授權流程');
      const workspace = workspaces.forUser(user);
      if ((!workspace || workspace.transport === 'edge') && personal.available(user)) {
        return connectPersonal(user, folder ? folderIdFrom(folder) : driveOf(user).root || driveOf(user).requestedRoot, sheet);
      }
      if (!workspace) throw fail('drive_settings', '後端還沒設定 Google 照片授權，請聯絡管理者');
      if (folder && folderIdFrom(folder) !== workspace.rootId) {
        throw fail('drive_folder_locked', '請使用管理者指定的 Outfit 資料夾連結');
      }
      const saved = driveOf(user);
      const previousSheet = sheetOf(user) || saved.sheet;
      if (previousSheet && previousSheet !== workspace.sheetId) {
        throw fail('drive_migration', '請先將這個帳號原有的 Outfit 試算表遷入專用工作區，再回來連結');
      }
      const token = () => workspaces.checkedSheetToken(workspace);
      await workspaces.checkWorkspace(workspace);
      const existing = await readBook(workspace.sheetId, token);
      await workspaces.checkExistingPhotos(workspace, existing.tables.Photos ?? []);
      const book = await openBook(workspace.sheetId, token, existing);
      await setMeta(user, {
        outfit_sheet: workspace.sheetId,
        outfit_drive: { mode: 'workspace', root: workspace.rootId, sheet: workspace.sheetId, ...workspace.folders },
      });
      await revoke(saved.token);
      return { linked: true, folderUrl: folderLink(workspace.rootId), name: book.title, sheetUrl: book.url };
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
      const saved = driveOf(user);
      await revoke(saved.token);
      const drive = foldersOf(saved);
      const credential = user.app_metadata.outfit_personal_photos?.credential;
      const personalGrant = credential ? await codec.open(credential, 'drive-credential', user.id).catch(() => null) : null;
      if (personalGrant?.refreshToken) {
        await request('https://oauth2.googleapis.com/revoke', {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ token: personalGrant.refreshToken }),
        }).catch(() => undefined);
      }
      await setMeta(user, { outfit_drive: !credential && saved.mode === 'workspace' ? { ...drive, mode: 'workspace' } : drive,
        outfit_sheet: '', ...(credential ? { outfit_personal_photos: null } : {}) });
      return { linked: false };
    },

    /** 只回傳狀態。Google 憑證留在後端，瀏覽器只拿照片操作票據。 */
    async driveAccess(_, { user, sheet }) {
      return driveStatus(user, sheet);
    },

    /** 綁定這個帳號自己的試算表：先確認打得開並建好分頁，才存進帳號設定。 */
    async bindSheet({ url }, { user }) {
      if (usesWorkspace(user) || personal.configured(user) || driveOf(user).mode === 'link') throw fail('drive_folder_locked', '請透過目前的 Google 雲端資料夾管理綁定的試算表');
      const id = sheetIdFrom(url);
      const book = await openBook(id);
      await setMeta(user, { outfit_sheet: id });
      return { name: book.title, sheetUrl: book.url };
    },

    async unbindSheet(_, { user }) {
      if (usesWorkspace(user) || driveOf(user).mode === 'link') throw fail('drive_folder_locked', '請在 Google 雲端使用「解除連結」');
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
      const { id, token } = sheetAccess(ctx);
      const book = await openBook(id, token);
      return { name: book.title, sheetUrl: book.url };
    },

    async pull(_, ctx) {
      const { id, token } = sheetAccess(ctx);
      const book = await openBook(id, token);
      return { name: book.title, sheetUrl: book.url, tables: book.tables, rev: await revision(book) };
    },
    /** 只有試算表仍是呼叫端看過的版本才寫入；整批一次寫完，讀回核對才算成功。 */
    async push({ rev, upserts = {}, deletes = {} }, ctx) {
      const { id, token } = sheetAccess(ctx);
      const book = await openBook(id, token);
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
        await batch(id, requests, token);
      } catch (e) {
        if (e.status === 400 && (await readBook(id, token)).generation !== book.generation) throw conflict();
        throw e;
      }

      const after = await readBook(id, token);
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
      // 只有註冊、帳號清單和裝置簽章登入不用先登入；帶了憑證就一定要有效，owner 才不會被當成訪客。
      const externalReader = body.action === 'drivePhotoReadGrant';
      const user = externalReader || (PUBLIC_ACTIONS.includes(body.action) && !authorization)
        ? null : await currentUser(authorization, isDeviceAction(body.action));
      if (!Object.hasOwn(actions, body.action)) throw new Fail('bad_request', '不認得的要求');
      out = await actions[body.action](body, user ? { user, sheet: sheetOf(user), origin: req.headers.get('origin') } : { authorization });
    } catch (e) {
      if (!(e instanceof Fail)) console.error(e);
      out = e instanceof Fail ? { error: e.code, message: e.message } : { error: 'server', message: '後端發生錯誤' };
      if (e instanceof Fail && e.code === 'auth') status = 401;
      if (e instanceof Fail && e.code === 'forbidden') status = 403;
    }
    return Response.json(out, { status, headers: { ...CORS, 'Cache-Control': 'no-store' } });
  };
}
