import { DRIVE_FILE, DRIVE_READ, DRIVE_WRITE, SHEETS_WRITE, isGoogleUserEmail, isServiceEmail, serviceAccountToken, uploadAccountToken } from './google-account.mjs';
import { isDriveId } from './chat-contract.mjs';

/** Outfit 在使用者指定的資料夾裡自己建立的資料夾，四個照片資料夾都在裡面。 */
export const APP_FOLDER_NAME = 'Outfit 雲端資料';
const STAGING_NAME = 'Outfit 設定中（完成後自動移除）';
export const PHOTO_FOLDER_NAMES = { item: '單品原圖', inspiration: '靈感原圖', wear: '實穿原圖', preview: '預覽' };
export const PHOTO_FOLDER_TYPE = 'application/vnd.google-apps.folder';
export const SHEET_TYPE = 'application/vnd.google-apps.spreadsheet';
const LEGACY_PHOTO_RETURN = 'https://qwe953751.github.io/Outfit/';
const PUBLIC_SITE_ORIGIN = 'https://frank-outfit.github.io';
const OWNER = 'frank@outfit.local';
const DRIVE = 'https://www.googleapis.com/drive/v3';
const FOLDER_KINDS = Object.keys(PHOTO_FOLDER_NAMES);
/** 標在 Outfit 建立的項目上，重新綁定時沿用，不靠名稱認。 */
const TAG = 'outfit_place';
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const b64 = (bytes) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const bytes = (text) => Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (char) => char.charCodeAt(0));

export function privatePhotoPayload(env, fail) {
  let keyPromise;
  const key = () => {
    if (!keyPromise) {
      const raw = bytes(env('OUTFIT_TOKEN_KEY') || '');
      if (raw.length !== 32) throw fail('not_ready', '照片授權加密設定不完整，請聯絡管理者');
      keyPromise = crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
    }
    return keyPromise;
  };
  const params = (iv, purpose, owner) => ({ name: 'AES-GCM', iv, additionalData: encoder.encode('outfit:' + purpose + ':' + owner) });
  return {
    async seal(value, purpose, owner) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const data = new Uint8Array(await crypto.subtle.encrypt(params(iv, purpose, owner), await key(), encoder.encode(JSON.stringify(value))));
      return b64(Uint8Array.from([...iv, ...data]));
    },
    async open(value, purpose, owner) {
      if (typeof value !== 'string' || !/^[\w-]{39,8192}$/.test(value)) return null;
      const secret = await key();
      try {
        const data = bytes(value);
        return JSON.parse(decoder.decode(await crypto.subtle.decrypt(params(data.subarray(0, 12), purpose, owner), secret, data.subarray(12))));
      } catch {
        return null;
      }
    },
  };
}

/**
 * 「同步紀錄與照片」：使用者在 Google 同意頁按一次允許就綁定，不用選檔案，也不用管理者逐一核准。
 *
 * 只要求 drive.file：App 只碰得到自己建立的檔案，碰不到使用者硬碟的其他東西。代價是 App 也打不開使用者
 * 指定的資料夾，所以由它建立「Outfit 雲端資料」，再由對指定資料夾有編輯權的服務帳號移進去。
 */
export function createPersonalDrive({ env, request, drive, fail, codec, sheetName }) {
  const oauth = () => ({ clientId: env('GOOGLE_OAUTH_CLIENT_ID'), clientSecret: env('GOOGLE_OAUTH_CLIENT_SECRET') });
  const writerEmail = env('GOOGLE_SHEETS_CLIENT_EMAIL');
  // An existing explicit binding is authoritative. The default is only for
  // accounts that were never bound to another Outfit sheet.
  const fixedSheet = (user) => user.app_metadata?.outfit_personal_photos?.sheetId ||
    user.app_metadata?.outfit_sheet || user.app_metadata?.outfit_drive?.sheet || env('OUTFIT_SPREADSHEET_ID');
  const matchesOwner = (user) => user?.email === OWNER && user.app_metadata?.outfit_access === 'owner';
  /** 後端的 Google 設定齊全，每個 Outfit 帳號就能自己授權。 */
  const available = (user) => ['owner', 'member'].includes(user?.app_metadata?.outfit_access) && isServiceEmail(writerEmail) &&
    Boolean(oauth().clientId && oauth().clientSecret && env('OUTFIT_TOKEN_KEY'));
  /** Frank 固定沿用原試算表。 */
  const configured = (user) => available(user) && matchesOwner(user) && isDriveId(fixedSheet(user) ?? '');
  const serviceToken = (scope) => {
    const load = serviceAccountToken({
      credentials: () => ({ email: writerEmail, privateKey: env('GOOGLE_SHEETS_PRIVATE_KEY') }), scope, request,
    });
    return () => load().catch(() => { throw fail('google', 'Outfit 試算表服務帳號無法登入'); });
  };
  const sheetToken = serviceToken(SHEETS_WRITE + ' ' + DRIVE_READ);
  /** 只用來把 Outfit 自己的資料夾移進指定資料夾。 */
  const moverToken = serviceToken(DRIVE_WRITE);
  const getFile = (token, id) => drive(token, '/files/' + encodeURIComponent(id) +
    '?supportsAllDrives=true&fields=id,name,mimeType,parents,owners(emailAddress),driveId,trashed,capabilities(canAddChildren,canEdit,canShare)');
  const isFolder = (file, id) => file?.id === id && file.mimeType === PHOTO_FOLDER_TYPE && !file.driveId && file.trashed === false;
  const denied = () => fail('drive_auth', '請在 Google 同意頁按「允許」，Outfit 才能同步照片');
  const accountChanged = () => fail('drive_folder_locked', '請沿用目前綁定的資料夾與試算表；要換資料夾請先解除綁定');
  const needShare = () => fail('drive_share',
    `Google 授權已完成，還差一步：請在 Google 雲端硬碟把這個資料夾分享給 ${writerEmail}，權限選「編輯者」，再回來按一次「確認授權並綁定」`);
  /** 權限不足時改走下一個辦法；忙碌、空間不足、授權失效照樣往外丟。 */
  const refused = (error) => { if (error.code !== 'drive') throw error; return null; };

  /** 這個帳號要綁的資料夾與試算表。sheetId 空白＝還沒有試算表，綁定時建立。 */
  function recordTarget(user, rootId, currentSheet) {
    if (!available(user)) throw fail('drive_settings', '後端還沒設定 Google 照片授權，請聯絡管理者');
    if (!isDriveId(rootId ?? '')) throw fail('bad_request', '請貼上 Google 雲端硬碟資料夾的網址');
    const saved = user.app_metadata.outfit_drive;
    const bound = saved?.root || saved?.requestedRoot;
    if (currentSheet && bound && bound !== rootId) throw accountChanged();
    if (configured(user)) {
      const sheetId = fixedSheet(user);
      if (currentSheet && currentSheet !== sheetId) throw accountChanged();
      return { rootId, sheetId };
    }
    return { rootId, sheetId: currentSheet || (bound === rootId && saved.sheet) || '' };
  }

  async function readSheet(sheetId) {
    const sheet = await getFile(await sheetToken(), sheetId);
    if (sheet?.id !== sheetId || sheet.mimeType !== SHEET_TYPE || sheet.trashed !== false) {
      throw fail('drive_sheet', 'Outfit 服務帳號無法讀取原試算表');
    }
    return sheet;
  }

  /** 開 Google 同意頁。已有試算表時要用它的擁有者帳號同意，照片才會存進同一個雲端硬碟。 */
  async function start(user, rootId, currentSheet, origin) {
    const target = recordTarget(user, rootId, currentSheet);
    const owner = target.sheetId ? (await readSheet(target.sheetId)).owners?.[0]?.emailAddress : '';
    const setup = { ...target, email: isGoogleUserEmail(owner) ? owner.toLowerCase() : '' };
    const verifier = b64(crypto.getRandomValues(new Uint8Array(32)));
    const challenge = b64(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(verifier))));
    const redirectUri = origin === PUBLIC_SITE_ORIGIN ? PUBLIC_SITE_ORIGIN + '/' : LEGACY_PHOTO_RETURN;
    const state = await codec.seal({ setup, verifier, redirectUri, expires: Date.now() + 10 * 60_000 }, 'drive-consent', user.id);
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search = new URLSearchParams({
      client_id: oauth().clientId, redirect_uri: redirectUri, response_type: 'code', scope: DRIVE_FILE,
      state, code_challenge: challenge, code_challenge_method: 'S256', ...(setup.email ? { login_hint: setup.email } : {}),
      access_type: 'offline', prompt: 'consent', include_granted_scopes: 'false',
    });
    return { state, url: url.href };
  }

  /** 用同意頁給的授權碼換長期授權，並確認範圍只有 drive.file、帳號是試算表的擁有者。 */
  async function exchange(code, verifier, expected, redirectUri) {
    const client = oauth();
    const response = await request('https://oauth2.googleapis.com/token', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20_000),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', client_id: client.clientId,
        client_secret: client.clientSecret, redirect_uri: redirectUri, code_verifier: verifier, code }),
    });
    const grant = await response.json().catch(() => null);
    if (!response.ok || !grant?.access_token || typeof grant.refresh_token !== 'string' || !grant.refresh_token ||
        String(grant.scope ?? '').trim() !== DRIVE_FILE) throw denied();
    const email = (await drive(grant.access_token, '/about?fields=user(emailAddress)'))?.user?.emailAddress?.toLowerCase();
    if (!isGoogleUserEmail(email)) throw denied();
    if (expected && email !== expected) {
      throw fail('drive_auth', `剛才同意的不是這個資料夾的 Google 帳號，請改用 ${expected} 按「允許」`);
    }
    return { refreshToken: grant.refresh_token, email };
  }

  /** 從同意頁回來：換到授權就先存，後面的步驟失敗時再按一次即可，不用重新同意。 */
  async function finish(user, state, code, currentSheet) {
    const entry = await codec.open(state, 'drive-consent', user.id);
    if (!entry?.setup || !(entry.expires > Date.now()) || typeof code !== 'string' || !code || code.length > 2048) throw denied();
    // 部署前已發出的 state 沒有 redirectUri，仍使用當時的回呼換取權杖。
    const { setup, verifier, redirectUri = LEGACY_PHOTO_RETURN } = entry;
    const current = recordTarget(user, setup.rootId, currentSheet);
    if (current.sheetId !== setup.sheetId) throw accountChanged();
    const credential = await codec.seal(await exchange(code, verifier, setup.email, redirectUri), 'drive-credential', user.id);
    return { rootId: setup.rootId, sheetId: setup.sheetId, credential };
  }

  /* ---------- 建立並定位 Outfit 自己的資料夾 ---------- */

  const tagged = async (token, value, mimeType = PHOTO_FOLDER_TYPE) => (await drive(token, '/files?' + new URLSearchParams({
    q: `appProperties has { key='${TAG}' and value='${value}' } and mimeType = '${mimeType}' and trashed = false`,
    corpora: 'user', fields: 'files(id,parents,appProperties)', pageSize: '10',
  })))?.files?.[0];
  const create = (token, name, tag, parent, mimeType = PHOTO_FOLDER_TYPE) => drive(token, '/files?fields=id,parents', {
    name, mimeType, appProperties: { [TAG]: tag }, ...(parent ? { parents: [parent] } : {}),
  });
  const patch = (token, id, body, query = {}) =>
    request(DRIVE + '/files/' + encodeURIComponent(id) + '?' + new URLSearchParams({ fields: 'id', ...query }), {
      method: 'PATCH', redirect: 'error', signal: AbortSignal.timeout(20_000),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });

  async function shareWithWriter(token, id) {
    const { permissions = [] } = await drive(token, '/files/' + id + '/permissions?fields=permissions(type,role,emailAddress)') ?? {};
    if (permissions.some((entry) => entry.role === 'writer' && entry.emailAddress?.toLowerCase() === writerEmail.toLowerCase())) return;
    if (!await drive(token, '/files/' + id + '/permissions?sendNotificationEmail=false',
      { type: 'user', role: 'writer', emailAddress: writerEmail })) throw fail('drive_folder', 'Google 未能分享 Outfit 的雲端資料夾');
  }

  /** 「Outfit 雲端資料」的編號，沒有就建立並放進使用者指定的資料夾。Google 不給看上層時，視為還在原位。 */
  async function appFolder(token, rootId) {
    let [folder, staging] = await Promise.all([tagged(token, 'data:' + rootId), tagged(token, 'staging:' + rootId)]);
    // 資料夾已經到位，暫存資料夾就不留在使用者的雲端硬碟；清不掉也不影響綁定。
    const placed = async (id) => {
      if (staging) await patch(token, staging.id, { trashed: true }).catch(() => undefined);
      return id;
    };
    if (folder && (!folder.parents?.length || folder.parents[0] === rootId)) return placed(folder.id);
    if (folder && folder.parents[0] !== staging?.id) {
      throw fail('drive_folder', `「${APP_FOLDER_NAME}」已被移出指定資料夾，請在 Google 雲端硬碟移回後再按一次`);
    }
    if (!folder) {
      // Google 若肯讓 App 直接放進指定資料夾，一步就完成。
      const direct = await create(token, APP_FOLDER_NAME, 'data:' + rootId, rootId).catch(refused);
      if (direct?.parents?.[0] === rootId) return placed(direct.id);
      if (direct) await patch(token, direct.id, { trashed: true });
    }
    // 先確認服務帳號放得進去，才在使用者的雲端硬碟建立東西。
    const mover = await moverToken();
    const root = await getFile(mover, rootId).catch(refused);
    if (!isFolder(root, rootId) || root.capabilities?.canAddChildren !== true) throw needShare();
    staging ??= await create(token, STAGING_NAME, 'staging:' + rootId);
    folder ??= await create(token, APP_FOLDER_NAME, 'data:' + rootId, staging.id);
    await shareWithWriter(token, staging.id);
    let moved;
    for (const wait of [0, 700, 1500, 3000]) {
      // 剛分享的權限要一點時間才生效，這段期間 Google 回 404。
      if (wait) await pause(wait);
      moved = await patch(mover, folder.id, {}, { addParents: rootId, removeParents: staging.id, fields: 'id,parents' });
      if (moved.status !== 404) break;
    }
    const parent = moved.ok ? (await moved.json()).parents?.[0] ?? rootId : '';
    if (parent !== rootId) {
      console.error('Outfit folder placement failed: HTTP ' + moved.status);
      throw fail('drive_folder', `Google 沒有把「${APP_FOLDER_NAME}」放進指定資料夾。請在 Google 雲端硬碟打開「${STAGING_NAME}」，把裡面的「${APP_FOLDER_NAME}」拖進指定資料夾，再回來按一次「確認授權並綁定」`);
    }
    return placed(folder.id);
  }

  async function photoFolders(token, rootId, photoRoot) {
    return Object.fromEntries(await Promise.all(FOLDER_KINDS.map(async (kind) => {
      const existing = await tagged(token, kind + ':' + rootId);
      if (existing?.parents?.[0] === photoRoot) return [kind, existing.id];
      const { id } = await create(token, PHOTO_FOLDER_NAMES[kind], kind + ':' + rootId, photoRoot);
      // 指定資料夾若開了連結共用，照片資料夾不跟著公開；照片只由 Outfit 後端用本人授權讀寫。
      await patch(token, id, { inheritedPermissionsDisabled: true });
      return [kind, id];
    })));
  }

  async function ownSheet(token, rootId, photoRoot) {
    const { id } = await tagged(token, 'sheet:' + rootId, SHEET_TYPE) ??
      await create(token, sheetName, 'sheet:' + rootId, photoRoot, SHEET_TYPE);
    await shareWithWriter(token, id);
    for (const wait of [700, 1500, 3000]) {
      if (await getFile(await sheetToken(), id)) break;
      await pause(wait);
    }
    return id;
  }

  /** 用存好的授權綁定；還沒授權或授權失效時丟 drive_auth，前端就開同意頁。可以重複執行。 */
  async function connect(user, rootId, currentSheet) {
    const target = recordTarget(user, rootId, currentSheet);
    const credential = user.app_metadata.outfit_personal_photos?.credential;
    if (!credential) throw denied();
    const token = await userToken(user, credential);
    const sheet = target.sheetId ? await readSheet(target.sheetId) : null;
    const photoRoot = await appFolder(token, rootId);
    if (sheet?.parents?.length && ![rootId, photoRoot].includes(sheet.parents[0])) {
      throw fail('drive_sheet', '原試算表不在這個資料夾裡，請把它移進來，或改貼試算表所在的資料夾');
    }
    const [folders, sheetId] = await Promise.all([
      photoFolders(token, rootId, photoRoot), target.sheetId || ownSheet(token, rootId, photoRoot),
    ]);
    const { permissions = [] } = await drive(token, '/files/' + folders.item + '/permissions?fields=permissions(type)') ?? {};
    return {
      record: { rootId, sheetId, photoRoot, folders, credential },
      isPublic: permissions.some((entry) => ['anyone', 'domain'].includes(entry.type)),
    };
  }

  let cached;
  function userToken(user, credential) {
    if (cached?.credential !== credential || cached?.owner !== user.id) {
      const load = codec.open(credential, 'drive-credential', user.id).then((stored) => {
        if (!isGoogleUserEmail(stored?.email) || !stored.refreshToken) throw denied();
        return uploadAccountToken({ credentials: { ...stored, ...oauth() }, request });
      });
      cached = { credential, owner: user.id, load };
      load.catch(() => { if (cached?.load === load) cached = undefined; });
    }
    return cached.load.then((get) => get()).catch(() => { throw denied(); });
  }

  /** 已同意過 Google 授權（不代表已綁定）。 */
  const granted = (user) => available(user) && typeof user.app_metadata.outfit_personal_photos?.credential === 'string';

  function workspace(user) {
    const record = user?.app_metadata?.outfit_personal_photos;
    if (!granted(user) || ![record.sheetId, record.rootId, record.photoRoot, ...FOLDER_KINDS.map((kind) => record.folders?.[kind])]
      .every((id) => isDriveId(id ?? ''))) return;
    const token = () => userToken(user, record.credential);
    return {
      rootId: record.rootId, photoRoot: record.photoRoot, driveId: null, sheetId: record.sheetId, folders: record.folders,
      writerEmail, viewers: {}, transport: 'edge', uploadToken: token, readToken: token, writeToken: sheetToken,
    };
  }
  return { available, configured, granted, recordTarget, sheetToken, start, finish, connect, workspace };
}
