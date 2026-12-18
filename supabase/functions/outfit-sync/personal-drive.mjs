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
  const denied = () => fail('drive_auth', '請用 Frank 資料夾的原 Gmail 同意照片同步');
  const notGranted = () => fail('drive_not_granted', 'Google 尚未開放 Frank 的指定照片位置，請聯絡管理員完成固定資料夾的權限設定');
  const accountChanged = () => fail('drive_folder_locked', '請沿用 Frank 的原資料夾與試算表');

  function recordTarget(user, rootId, currentSheet) {
    if (!configured(user)) throw fail('drive_settings', '正式站還未設定 Frank 的 Google 照片授權');
    const sheetId = fixedSheet(user);
    const saved = user.app_metadata.outfit_drive;
    const bound = saved?.root || saved?.requestedRoot;
    if (!isDriveId(rootId) || (currentSheet && currentSheet !== sheetId) || (bound && bound !== rootId)) throw accountChanged();
    return { rootId, sheetId };
  }

  async function plan(user, rootId, currentSheet) {
    const target = recordTarget(user, rootId, currentSheet);
    const sheet = await getFile(await sheetToken(), target.sheetId);
    if (sheet?.id !== target.sheetId || sheet.mimeType !== SHEET_TYPE || sheet.trashed !== false) {
      throw fail('drive_sheet', 'Outfit 服務帳號無法讀取原試算表');
    }
    if (sheet.parents?.length && (sheet.parents.length !== 1 || sheet.parents[0] !== rootId)) throw accountChanged();
    const ownerEmail = sheet.owners?.[0]?.emailAddress;
    if (!isGoogleUserEmail(ownerEmail)) throw fail('drive_auth', '無法核對原試算表的 Google 擁有者');
    return { ...target, email: ownerEmail.toLowerCase() };
  }

  async function start(user, rootId, currentSheet) {
    const target = recordTarget(user, rootId, currentSheet);
    const prepared = workspace(user);
    if (!prepared) throw notGranted();
    if (prepared.rootId !== target.rootId || prepared.sheetId !== target.sheetId) throw accountChanged();
    const setup = await plan(user, target.rootId, target.sheetId);
    const verifier = b64(crypto.getRandomValues(new Uint8Array(32)));
    const challenge = b64(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(verifier))));
    const state = await codec.seal({ setup, verifier, expires: Date.now() + 10 * 60_000 }, 'drive-consent', user.id);
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search = new URLSearchParams({
      client_id: oauth().clientId, redirect_uri: PHOTO_RETURN, response_type: 'code', scope: DRIVE_FILE,
      state, code_challenge: challenge, code_challenge_method: 'S256', login_hint: setup.email,
      access_type: 'offline', prompt: 'consent', include_granted_scopes: 'false',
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

  async function checkPrivateShare({ rootId, sheetId, folders }, token) {
    const [root, sheet, ...photos] = await Promise.all(
      [rootId, sheetId, ...Object.values(folders)].map((id) => permissions(token, id))
    );
    if ([root, sheet, ...photos].some((entries) => entries.some(broadShare))) {
      throw fail('drive_folder', 'Frank 仍有公開或網域共用權限，請管理者檢查');
    }
    if (!['reader', 'writer'].includes(namedRole(root)?.role) || namedRole(sheet)?.role !== 'writer') {
      throw fail('drive_folder', '請為 Frank 資料夾及試算表設定 Outfit 的具名共用權限');
    }
  }

  async function checkAccess(setup, token) {
    const { rootId, sheetId, folders, email } = setup;
    const [root, sheet, ...photos] = await Promise.all(
      [rootId, sheetId, ...FOLDER_KINDS.map((kind) => folders[kind])].map((id) => getFile(token, id))
    );
    if (!isRoot(root, rootId) || root.owners?.[0]?.emailAddress?.toLowerCase() !== email || root.capabilities?.canShare !== true ||
        sheet?.id !== sheetId || sheet.mimeType !== SHEET_TYPE || !inRoot(sheet, rootId) || sheet.capabilities?.canShare !== true ||
        photos.some((file, index) => !isRoot(file, folders[FOLDER_KINDS[index]]) || !inRoot(file, rootId) || file.capabilities?.canAddChildren !== true)) {
      throw notGranted();
    }
  }

  async function finish(user, state, code, currentSheet, beforeShare) {
    const prepared = workspace(user);
    if (!prepared) throw notGranted();
    const entry = await codec.open(state, 'drive-consent', user.id);
    if (!entry || !entry.setup || !(entry.expires > Date.now()) || typeof code !== 'string' || !code || code.length > 2048) throw denied();
    const { setup, verifier } = entry;
    if (prepared.rootId !== setup.rootId || prepared.sheetId !== setup.sheetId) throw accountChanged();
    const current = await plan(user, setup.rootId, currentSheet);
    if (current.email !== setup.email || current.sheetId !== setup.sheetId) throw accountChanged();
    const client = oauth();
    const grant = await driveFileGrant({
      grant_type: 'authorization_code', client_id: client.clientId, client_secret: client.clientSecret,
      redirect_uri: PHOTO_RETURN, code_verifier: verifier, code,
    }, setup.email, request).catch(() => { throw denied(); });
    if (typeof grant.refresh_token !== 'string' || !grant.refresh_token) throw denied();
    const token = grant.access_token;
    const folders = prepared.folders;
    const approved = { ...setup, folders };
    await checkAccess(approved, token);

    // Verify original rows before making any changes to Google sharing.
    await beforeShare({ ...approved, readToken: () => Promise.resolve(token), transport: 'edge', driveId: null });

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
    await checkPrivateShare(approved, token);
    const credential = await codec.seal({ refreshToken: grant.refresh_token, email: setup.email }, 'drive-credential', user.id);
    return { rootId: setup.rootId, sheetId: setup.sheetId, folders, credential };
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
    const token = await selected.uploadToken();
    await checkAccess({ ...selected, email: stored.email }, token);
    await checkPrivateShare(selected, token);
  }
  return { configured, recordTarget, sheetToken, start, finish, workspace, recheck };
}
