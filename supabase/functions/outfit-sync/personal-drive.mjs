import { DRIVE_FILE, DRIVE_READ, DRIVE_WRITE, SHEETS_WRITE, isGoogleUserEmail, isServiceEmail, serviceAccountToken, uploadAccountToken } from './google-account.mjs';
import { isDriveId } from './chat-contract.mjs';

/** 2026-12-18 那版把四個照片資料夾包在這一層裡。現在直接放在使用者指定的資料夾，這裡只用來搬出來。 */
const LEGACY_FOLDER_NAME = 'Outfit 雲端資料';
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
 * 指定的資料夾，所以由它建立四個照片資料夾，再由對指定資料夾有編輯權的服務帳號移進去。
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
    '?supportsAllDrives=true&fields=id,name,mimeType,parents,owners(emailAddress),driveId,trashed,capabilities(canAddChildren,canEdit,canShare,canListChildren)');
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
    corpora: 'user', fields: 'files(id,name,parents,appProperties)', pageSize: '10',
  })))?.files?.[0];
  const create = (token, name, tag, parent, mimeType = PHOTO_FOLDER_TYPE) => drive(token, '/files?fields=id,parents', {
    name, mimeType, appProperties: { [TAG]: tag }, ...(parent ? { parents: [parent] } : {}),
  });
  const send = (token, path, init) => request(DRIVE + '/files/' + path, {
    redirect: 'error', signal: AbortSignal.timeout(20_000), ...init, headers: { Authorization: 'Bearer ' + token, ...init.headers },
  });
  const patch = (token, id, body, query = {}) => send(token, encodeURIComponent(id) + '?' + new URLSearchParams({ fields: 'id', ...query }), {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });

  /** 打得開這個項目的人。關掉繼承的資料夾，上層的共用對象仍會列出來（view=metadata），只看得到名稱，不算。 */
  const permissionsOf = async (token, id) =>
    ((await drive(token, '/files/' + id + '/permissions?fields=permissions(id,type,role,emailAddress,view)'))?.permissions ?? [])
      .filter((entry) => entry.view !== 'metadata');
  const isWriter = (entry) => entry.role === 'writer' && entry.emailAddress?.toLowerCase() === writerEmail.toLowerCase();
  async function shareWithWriter(token, id) {
    if ((await permissionsOf(token, id)).some(isWriter)) return;
    if (!await drive(token, '/files/' + id + '/permissions?sendNotificationEmail=false',
      { type: 'user', role: 'writer', emailAddress: writerEmail })) throw fail('drive_folder', 'Google 未能分享 Outfit 的雲端資料夾');
  }
  /** 照片資料夾只給本人：收回服務帳號搬移時用的權限，回傳其餘的共用設定。 */
  async function withdrawWriter(token, id) {
    const permissions = await permissionsOf(token, id);
    for (const entry of permissions.filter(isWriter)) {
      const res = await send(token, id + '/permissions/' + encodeURIComponent(entry.id), { method: 'DELETE' });
      if (!res.ok && res.status !== 404) console.error('Outfit folder permission cleanup failed: HTTP ' + res.status);
    }
    return permissions.filter((entry) => !isWriter(entry));
  }

  /**
   * 四個照片資料夾（還沒有試算表時連同試算表）直接放在使用者指定的資料夾 rootId。
   *
   * App 打不開指定資料夾，所以先建在暫存資料夾，再由服務帳號移進去。2026-12-18 那版把四個資料夾包在
   * 「Outfit 雲端資料」裡，走同一條路搬出來：檔案編號不變，照片不用重傳。holders 就是這兩個中途的資料夾。
   */
  function placer(token, rootId, holders) {
    let appMayPlace = true;
    let mover;
    /** 對指定資料夾有編輯權的服務帳號；沒有就先請使用者分享，不在他的雲端硬碟留下東西。 */
    async function rootMover() {
      if (!mover) {
        const service = await moverToken();
        const root = await getFile(service, rootId).catch(refused);
        if (!isFolder(root, rootId) || root.capabilities?.canAddChildren !== true) throw needShare();
        mover = service;
      }
      return mover;
    }

    /** 找到或建立這個項目。回傳的 holder 是它現在待的中途資料夾，空白＝已經在指定資料夾。 */
    async function prepare(kind, file) {
      const [name, type] = kind === 'sheet' ? [sheetName, SHEET_TYPE] : [PHOTO_FOLDER_NAMES[kind], PHOTO_FOLDER_TYPE];
      const tag = kind + ':' + rootId;
      // 指定資料夾若開了連結共用，照片資料夾不跟著公開；照片只由 Outfit 後端用本人授權讀寫。
      const ready = async (id, holder) => {
        if (type === PHOTO_FOLDER_TYPE) await patch(token, id, { inheritedPermissionsDisabled: true });
        return { kind, name, id, holder };
      };
      if (file) {
        // Google 不給看上層時，視為還在原位。
        if (!file.parents?.length || file.parents[0] === rootId) return { kind, name, id: file.id };
        const holder = holders.find((entry) => entry.id === file.parents[0]);
        if (!holder) throw fail('drive_folder', `「${name}」已被移出指定資料夾，請在 Google 雲端硬碟移回後再按一次`);
        return ready(file.id, holder);
      }
      // Google 若肯讓 App 直接放進指定資料夾，一步就完成。
      const direct = appMayPlace ? await create(token, name, tag, rootId, type).catch(refused) : null;
      if (direct?.parents?.[0] === rootId) return ready(direct.id);
      if (direct) await patch(token, direct.id, { trashed: true });
      appMayPlace = false;
      await rootMover();
      let staging = holders.find((entry) => entry.name === STAGING_NAME);
      if (!staging) {
        staging = { id: (await create(token, STAGING_NAME, 'staging:' + rootId)).id, name: STAGING_NAME };
        holders.push(staging);
      }
      return ready((await create(token, name, tag, staging.id, type)).id, staging);
    }

    /** 上層不再是中途的資料夾，就是搬走了。App 看得到中途的資料夾，看不到指定資料夾。 */
    async function moved(res, { id, holder }) {
      if (!res.ok) return false;
      const parent = (await res.json()).parents?.[0];
      return parent ? parent === rootId : (await getFile(token, id))?.parents?.[0] !== holder.id;
    }
    const move = (as, { id, holder }) => patch(as, id, {}, { addParents: rootId, removeParents: holder.id, fields: 'id,parents' });

    async function moveAsService(service, item) {
      let refusal = '';
      for (const wait of [0, 700, 1500, 3000]) {
        if (wait) await pause(wait);
        const res = await move(service, item);
        if (res.ok) return moved(res, item);
        const reason = (await res.json().catch(() => null))?.error?.errors?.[0]?.reason ?? '';
        refusal = 'HTTP ' + res.status + ' ' + reason;
        // 剛分享的權限要一點時間才生效，這段期間 Google 回 404 或權限不足。
        if (res.status !== 404 && reason !== 'insufficientFilePermissions') break;
      }
      console.error('Outfit folder placement failed: ' + refusal);
      return false;
    }

    /** 一次搬一個，第一個不成就停。已搬和沒搬的都還能同步，再按一次會接著做。 */
    async function settle(items) {
      const waiting = items.filter((item) => item.holder);
      while (appMayPlace && waiting.length) {
        if (await moved(await move(token, waiting[0]), waiting[0])) waiting.shift();
        else appMayPlace = false;
      }
      if (!waiting.length) return;
      const service = await rootMover();
      try {
        await Promise.all([...new Set(waiting.flatMap((item) => [item.holder.id, item.id]))].map((id) => shareWithWriter(token, id)));
        for (const item of waiting) {
          if (!await moveAsService(service, item)) {
            throw fail('drive_folder', `Google 沒有把「${item.name}」放進指定資料夾。請在 Google 雲端硬碟打開「${item.holder.name}」，把裡面 Outfit 的項目全部拖進指定資料夾，再回來按一次`);
          }
        }
      } catch (error) {
        await Promise.allSettled(waiting.filter((item) => item.kind !== 'sheet').map((item) => withdrawWriter(token, item.id)));
        throw error;
      }
    }
    return { prepare, settle };
  }

  /**
   * 搬空的中途資料夾丟進垃圾桶，回傳留下來的名稱。App 看不到使用者自己放進去的檔案，要由服務帳號確認是空的；
   * 不是空的或確認不了就留著，不影響綁定。
   */
  async function clearHolders(token, holders, placed) {
    const kept = [];
    for (const { id, name } of holders) {
      const cleared = await (async () => {
        await shareWithWriter(token, id);
        const service = await moverToken();
        if ((await getFile(service, id))?.capabilities?.canListChildren !== true) return false;
        const query = '/files?' + new URLSearchParams({ q: `'${id}' in parents and trashed = false`, fields: 'files(id)', pageSize: '100' });
        for (const reader of [service, token]) {
          const { files } = await drive(reader, query) ?? {};
          // 剛搬走的項目可能還在 Google 的清單裡，已經確認過位置，不算。
          if (!files || files.some((file) => !placed.includes(file.id))) return false;
        }
        return (await patch(token, id, { trashed: true })).ok;
      })().catch(() => false);
      if (!cleared) kept.push(name);
    }
    return kept;
  }

  /** 等服務帳號打得開剛建好的試算表。 */
  async function openToWriter(token, id) {
    await shareWithWriter(token, id);
    for (const wait of [700, 1500, 3000]) {
      if (await getFile(await sheetToken(), id)) break;
      await pause(wait);
    }
  }

  /**
   * 用存好的授權綁定；還沒授權或授權失效時丟 drive_auth，前端就開同意頁。可以重複執行。
   * finish 等 record 存好才呼叫：先存新位置，再丟掉搬空的舊資料夾。
   */
  async function connect(user, rootId, currentSheet) {
    const target = recordTarget(user, rootId, currentSheet);
    const credential = user.app_metadata.outfit_personal_photos?.credential;
    if (!credential) throw denied();
    const token = await userToken(user, credential);
    const [sheet, legacy, staging, ownSheet, ...existing] = await Promise.all([
      target.sheetId ? readSheet(target.sheetId) : null,
      tagged(token, 'data:' + rootId), tagged(token, 'staging:' + rootId), tagged(token, 'sheet:' + rootId, SHEET_TYPE),
      ...FOLDER_KINDS.map((kind) => tagged(token, kind + ':' + rootId)),
    ]);
    const holders = [legacy && { id: legacy.id, name: legacy.name || LEGACY_FOLDER_NAME }, staging && { id: staging.id, name: STAGING_NAME }].filter(Boolean);
    if (sheet?.parents?.length && ![rootId, ...holders.map((holder) => holder.id)].includes(sheet.parents[0])) {
      throw fail('drive_sheet', '原試算表不在這個資料夾裡，請把它移進來，或改貼試算表所在的資料夾');
    }
    const { prepare, settle } = placer(token, rootId, holders);
    const items = [];
    for (const [index, kind] of FOLDER_KINDS.entries()) items.push(await prepare(kind, existing[index]));
    // 綁定的若是使用者自己的試算表（例如 Frank 的），留在原位不動。
    if (!target.sheetId || target.sheetId === ownSheet?.id) items.push(await prepare('sheet', ownSheet));
    await settle(items);
    const { sheet: sheetId = target.sheetId, ...folders } = Object.fromEntries(items.map(({ kind, id }) => [kind, id]));
    if (!target.sheetId) await openToWriter(token, sheetId);
    const access = await Promise.all(FOLDER_KINDS.map((kind) => withdrawWriter(token, folders[kind])));
    return {
      record: { rootId, sheetId, photoRoot: rootId, folders, credential },
      isPublic: access.flat().some((entry) => ['anyone', 'domain'].includes(entry.type)),
      finish: () => clearHolders(token, holders, [...Object.values(folders), sheetId]),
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
