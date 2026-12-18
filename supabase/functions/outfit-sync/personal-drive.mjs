import { DRIVE_FILE, DRIVE_READ, SHEETS_WRITE, driveFileGrant, isGoogleUserEmail, isServiceEmail, serviceAccountToken, uploadAccountToken } from './google-account.mjs';
import { isDriveId } from './chat-contract.mjs';

export const PHOTO_FOLDER_NAMES = { item: '單品原圖', inspiration: '靈感原圖', wear: '實穿原圖', preview: '預覽' };
export const PHOTO_FOLDER_TYPE = 'application/vnd.google-apps.folder';
export const SHEET_TYPE = 'application/vnd.google-apps.spreadsheet';
export const PHOTO_RETURN = 'https://qwe953751.github.io/Outfit/';
const OWNER = 'frank@outfit.local';
const DRIVE = 'https://www.googleapis.com/drive/v3';
const FOLDER_KINDS = Object.keys(PHOTO_FOLDER_NAMES);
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

export function createPersonalDrive({ env, request, drive, fail, codec }) {
  const oauth = () => ({ clientId: env('GOOGLE_OAUTH_CLIENT_ID'), clientSecret: env('GOOGLE_OAUTH_CLIENT_SECRET') });
  const writerEmail = env('GOOGLE_SHEETS_CLIENT_EMAIL');
  // An existing explicit binding is authoritative. The default is only for
  // accounts that were never bound to another Outfit sheet.
  const fixedSheet = (user) => user.app_metadata?.outfit_personal_photos?.sheetId ||
    user.app_metadata?.outfit_sheet || user.app_metadata?.outfit_drive?.sheet || env('OUTFIT_SPREADSHEET_ID');
  const matchesOwner = (user) => user?.email === OWNER && user.app_metadata?.outfit_access === 'owner';
  const configured = (user) => matchesOwner(user) && isDriveId(fixedSheet(user) ?? '') && isServiceEmail(writerEmail) &&
    Boolean(oauth().clientId && oauth().clientSecret && env('OUTFIT_TOKEN_KEY'));
  const sheetAccount = serviceAccountToken({
    credentials: () => ({ email: writerEmail, privateKey: env('GOOGLE_SHEETS_PRIVATE_KEY') }),
    scope: SHEETS_WRITE + ' ' + DRIVE_READ,
    request,
  });
  const sheetToken = () => sheetAccount().catch(() => { throw fail('google', 'Outfit 試算表服務帳號無法登入'); });
  const getFile = (token, id) => drive(token, '/files/' + encodeURIComponent(id) +
    '?supportsAllDrives=true&fields=id,name,mimeType,parents,owners(emailAddress),driveId,trashed,capabilities(canAddChildren,canEdit,canShare)');
  const isRoot = (file, id) => file?.id === id && file.mimeType === PHOTO_FOLDER_TYPE && !file.driveId && file.trashed === false;
  const inRoot = (file, rootId) => !file?.driveId && file?.trashed === false && file.parents?.length === 1 && file.parents[0] === rootId;
  const denied = () => fail('drive_auth', '請用原 Gmail 選取 Frank 資料夾、原試算表和四個照片資料夾');
  const accountChanged = () => fail('drive_folder_locked', '請沿用 Frank 的原資料夾與試算表');

  async function recordTarget(user, rootId, currentSheet) {
    if (!configured(user)) throw fail('drive_settings', '正式站還未設定 Frank 的 Google 照片授權');
    const sheetId = fixedSheet(user);
    if (!isDriveId(rootId) || (currentSheet && currentSheet !== sheetId) ||
        (user.app_metadata.outfit_drive?.root && user.app_metadata.outfit_drive.root !== rootId)) throw accountChanged();
    const token = await sheetToken();
    const sheet = await getFile(token, sheetId);
    if (!sheet) throw fail('drive_sheet', 'Outfit 服務帳號無法讀取原試算表');
    if (sheet.id !== sheetId || sheet.mimeType !== SHEET_TYPE || !inRoot(sheet, rootId)) throw accountChanged();
    if (sheet.capabilities?.canEdit !== true) throw fail('drive_sheet', 'Outfit 服務帳號目前無法編輯原試算表');
    return { token, rootId, sheetId };
  }

  async function plan(user, rootId, currentSheet) {
    const { token, sheetId } = await recordTarget(user, rootId, currentSheet);
    const root = await getFile(token, rootId);
    const ownerEmail = root?.owners?.[0]?.emailAddress;
    if (!isRoot(root, rootId) || !isGoogleUserEmail(ownerEmail)) throw accountChanged();
    const folders = {};
    let pageToken;
    do {
      const query = new URLSearchParams({
        q: "'" + rootId + "' in parents and mimeType = '" + PHOTO_FOLDER_TYPE + "' and trashed = false and (" +
          Object.values(PHOTO_FOLDER_NAMES).map((name) => "name = '" + name + "'").join(' or ') + ')',
        fields: 'nextPageToken,files(id,name,mimeType,parents,driveId,trashed)', pageSize: '100',
        ...(pageToken ? { pageToken } : {}),
      });
      const page = await drive(token, '/files?' + query);
      for (const file of page?.files ?? []) {
        const kind = FOLDER_KINDS.find((key) => PHOTO_FOLDER_NAMES[key] === file.name);
        if (!kind || !isDriveId(file.id) || !isRoot(file, file.id) || !inRoot(file, rootId)) continue;
        if (folders[kind] && folders[kind] !== file.id) throw fail('drive_folder', 'Frank 有同名的照片資料夾，請聯絡管理者核對');
        folders[kind] = file.id;
      }
      pageToken = page?.nextPageToken;
    } while (pageToken);
    if (!FOLDER_KINDS.every((kind) => folders[kind])) throw fail('drive_folder', 'Frank 缺少指定的原圖或預覽資料夾');
    return { rootId, sheetId, email: ownerEmail.toLowerCase(), folders };
  }

  async function start(user, rootId, currentSheet) {
    const setup = await plan(user, rootId, currentSheet);
    const verifier = b64(crypto.getRandomValues(new Uint8Array(32)));
    const challenge = b64(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(verifier))));
    const state = await codec.seal({ setup, verifier, expires: Date.now() + 10 * 60_000 }, 'drive-oauth', user.id);
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search = new URLSearchParams({
      client_id: oauth().clientId, redirect_uri: PHOTO_RETURN, response_type: 'code', scope: DRIVE_FILE,
      state, code_challenge: challenge, code_challenge_method: 'S256', login_hint: setup.email,
      access_type: 'offline', prompt: 'consent', include_granted_scopes: 'false',
      trigger_onepick: 'true', allow_multiple: 'true', allow_folder_selection: 'true',
      file_ids: [setup.rootId, setup.sheetId, ...FOLDER_KINDS.map((kind) => setup.folders[kind])].join(','),
      mimetypes: [PHOTO_FOLDER_TYPE, SHEET_TYPE].join(','),
    });
    return { state, url: url.href };
  }

  async function permissions(token, id) {
    const entries = [];
    let pageToken;
    do {
      const query = new URLSearchParams({
        supportsAllDrives: 'true', fields: 'nextPageToken,permissions(id,type,role,emailAddress)', pageSize: '100',
        ...(pageToken ? { pageToken } : {}),
      });
      const result = await drive(token, '/files/' + id + '/permissions?' + query);
      if (!Array.isArray(result?.permissions)) throw denied();
      entries.push(...result.permissions);
      pageToken = result.nextPageToken;
    } while (pageToken);
    return entries;
  }

  async function changePermission(token, id, tail, method, body) {
    const result = await request(DRIVE + '/files/' + id + '/permissions' + tail, {
      method, redirect: 'error', signal: AbortSignal.timeout(20_000),
      headers: { Authorization: 'Bearer ' + token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!result.ok) throw fail('drive_folder', 'Google 未能更新 Frank 的指定共用權限');
  }

  const namedRole = (entries) => {
    const matches = entries.filter((entry) => entry.type === 'user' && entry.emailAddress?.toLowerCase() === writerEmail.toLowerCase());
    return matches.find((entry) => entry.role === 'writer') ?? matches[0];
  };
  async function ensureShare(token, id, entries, role) {
    const named = namedRole(entries);
    if (named?.role === role || (role === 'reader' && named?.role === 'writer')) return;
    await changePermission(token, id,
      named ? '/' + encodeURIComponent(named.id) + '?supportsAllDrives=true' : '?supportsAllDrives=true&sendNotificationEmail=false',
      named ? 'PATCH' : 'POST',
      named ? { role } : { type: 'user', role, emailAddress: writerEmail });
    if (namedRole(await permissions(token, id))?.role !== role) throw fail('drive_folder', 'Google 尚未確認 Outfit 的具名共用權限');
  }
  const broadShare = (entry) => ['anyone', 'domain'].includes(entry.type);

  async function checkAccess(setup, token) {
    const { rootId, sheetId, folders, email } = setup;
    const [root, sheet, ...photos] = await Promise.all(
      [rootId, sheetId, ...FOLDER_KINDS.map((kind) => folders[kind])].map((id) => getFile(token, id))
    );
    if (!isRoot(root, rootId) || root.owners?.[0]?.emailAddress?.toLowerCase() !== email || root.capabilities?.canShare !== true ||
        sheet?.id !== sheetId || sheet.mimeType !== SHEET_TYPE || !inRoot(sheet, rootId) || sheet.capabilities?.canShare !== true ||
        photos.some((file, index) => !isRoot(file, folders[FOLDER_KINDS[index]]) || !inRoot(file, rootId) || file.capabilities?.canAddChildren !== true)) {
      throw denied();
    }
  }

  async function finish(user, state, code, picked, currentSheet, beforeShare) {
    if (!configured(user)) throw denied();
    const entry = await codec.open(state, 'drive-oauth', user.id);
    if (!entry || !entry.setup || !(entry.expires > Date.now()) || typeof code !== 'string' || !code || code.length > 2048) throw denied();
    const { setup, verifier } = entry;
    const wanted = [setup.rootId, setup.sheetId, ...FOLDER_KINDS.map((kind) => setup.folders[kind])];
    if (typeof picked !== 'string' || picked.length > 1300) throw denied();
    const selected = picked.split(',');
    if (selected.length !== wanted.length || !wanted.every((id) => selected.includes(id))) throw denied();
    const current = await plan(user, setup.rootId, currentSheet);
    if (current.email !== setup.email || FOLDER_KINDS.some((kind) => current.folders[kind] !== setup.folders[kind])) throw accountChanged();
    const client = oauth();
    const grant = await driveFileGrant({
      grant_type: 'authorization_code', client_id: client.clientId, client_secret: client.clientSecret,
      redirect_uri: PHOTO_RETURN, code_verifier: verifier, code,
    }, setup.email, request).catch(() => { throw denied(); });
    if (typeof grant.refresh_token !== 'string' || !grant.refresh_token) throw denied();
    const token = grant.access_token;
    await checkAccess(setup, token);

    // Verify original rows before making any changes to Google sharing.
    await beforeShare({ ...setup, readToken: () => Promise.resolve(token), transport: 'edge', driveId: null });

    const rootPermissions = await permissions(token, setup.rootId);
    if (rootPermissions.some((entry) => entry.type === 'domain')) {
      throw fail('drive_folder', 'Frank 仍設有整個 Google 網域的共用權限，請管理者檢查');
    }
    const sheetPermissions = await permissions(token, setup.sheetId);
    await ensureShare(token, setup.rootId, rootPermissions, 'reader');
    await ensureShare(token, setup.sheetId, sheetPermissions, 'writer');
    for (const entry of rootPermissions.filter((permission) => permission.type === 'anyone')) {
      await changePermission(token, setup.rootId, '/' + encodeURIComponent(entry.id) + '?supportsAllDrives=true', 'DELETE');
    }
    for (const id of wanted) {
      if ((await permissions(token, id)).some(broadShare)) throw fail('drive_folder', 'Frank 內仍有個別檔案的公開共用權限，請管理者檢查');
    }
    const credential = await codec.seal({ refreshToken: grant.refresh_token, email: setup.email }, 'drive-credential', user.id);
    return { rootId: setup.rootId, sheetId: setup.sheetId, folders: setup.folders, credential };
  }

  let cached;
  function workspace(user) {
    const record = user?.app_metadata?.outfit_personal_photos;
    if (!configured(user) || !record || !isDriveId(record.sheetId ?? '') || !isDriveId(record.rootId ?? '') ||
        typeof record.credential !== 'string' || !FOLDER_KINDS.every((kind) => isDriveId(record.folders?.[kind] ?? ''))) return;
    const token = () => {
      if (cached?.credential !== record.credential || cached?.owner !== user.id) {
        const load = codec.open(record.credential, 'drive-credential', user.id).then((stored) => {
          if (!isGoogleUserEmail(stored?.email) || !stored.refreshToken) throw denied();
          return uploadAccountToken({ credentials: { ...stored, ...oauth() }, request });
        });
        cached = { credential: record.credential, owner: user.id, load };
        load.catch(() => { if (cached?.load === load) cached = undefined; });
      }
      return cached.load.then((get) => get()).catch(() => { throw denied(); });
    };
    return {
      rootId: record.rootId, driveId: null, sheetId: record.sheetId, folders: record.folders,
      writerEmail, viewers: {}, transport: 'edge', uploadToken: token, readToken: token, writeToken: sheetToken,
    };
  }
  async function recheck(user, selected) {
    const record = user.app_metadata.outfit_personal_photos;
    const stored = await codec.open(record.credential, 'drive-credential', user.id);
    if (!stored) throw denied();
    await checkAccess({ ...selected, email: stored.email }, await selected.uploadToken());
  }
  return { configured, recordTarget, sheetToken, start, finish, workspace, recheck };
}
