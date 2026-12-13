import { CloudError, type DriveGrant } from './client.ts';

/**
 * 瀏覽器直接和 Google 雲端硬碟往來：原圖上傳、預覽圖上傳與下載、刪除時移到垃圾桶。
 * 憑證由後端 driveAccess 發（使用者本人的授權），原圖存在他自己的雲端硬碟、佔他自己的容量，不經過 Supabase。
 */
export const GOOGLE = {
  api: import.meta.env?.VITE_GOOGLE_API_URL || 'https://www.googleapis.com',
  auth: import.meta.env?.VITE_GOOGLE_AUTH_URL || 'https://accounts.google.com/o/oauth2/v2/auth',
};
/** 和後端 DRIVE_SCOPES 相同（tests/cloud.test.mjs 會比對）：整個雲端硬碟，才能在使用者貼上的資料夾裡建檔。 */
export const DRIVE_SCOPES = ['https://www.googleapis.com/auth/drive', 'https://www.googleapis.com/auth/drive.appdata'];

/** 和後端 folderIdFrom 相同的規則；不是資料夾網址時回空字串，在跳去 Google 授權之前就先擋下來。 */
export function folderIdFrom(text: string): string {
  const raw = String(text ?? '').trim();
  return (
    /\/folders\/([A-Za-z0-9_-]{10,})/.exec(raw)?.[1] ??
    /[?&]id=([A-Za-z0-9_-]{10,})/.exec(raw)?.[1] ??
    (/^[A-Za-z0-9_-]{20,}$/.test(raw) ? raw : '')
  );
}
/** 預覽圖放在 App 專屬空間：使用者在雲端硬碟看不到，不會和原圖混在一起。 */
export const PREVIEW_SPACE = 'appDataFolder';

export type DriveAccess = Extract<DriveGrant, { linked: true }> & { expiresAt: number };

const failed = (status: number, what: string) =>
  status === 401
    ? new CloudError('drive_expired', 'Google 雲端硬碟憑證過期')
    : status === 429 || status >= 500
      ? new CloudError('busy', 'Google 雲端硬碟忙碌中，稍後會再試')
      : new CloudError('drive', `${what}失敗（HTTP ${status}）`);

/** 使用者自己的雲端硬碟滿了：Google 回 403，理由是 storageQuotaExceeded。 */
export const DRIVE_FULL = '你的 Google 雲端硬碟空間不足，原圖先留在這台；清出空間後，下次同步會自動再傳';
async function uploadFailed(res: Response, what: string): Promise<CloudError> {
  if (res.status === 403) {
    const reason = ((await res.json().catch(() => ({}))) as { error?: { errors?: { reason?: string }[] } }).error?.errors?.[0]?.reason;
    if (reason === 'storageQuotaExceeded') return new CloudError('drive_full', DRIVE_FULL);
  }
  return failed(res.status, what);
}

async function send(url: string, init: RequestInit = {}): Promise<Response> {
  try {
    return await fetch(url, { ...init, cache: 'no-store' });
  } catch {
    throw new CloudError('network', navigator.onLine === false ? '目前沒有網路' : '連不到 Google 雲端硬碟');
  }
}
const auth = (access: DriveAccess, headers: Record<string, string> = {}) => ({ Authorization: `Bearer ${access.token}`, ...headers });

/** 用照片內容編號找已經傳過的檔案（上傳到一半斷線、重試時不會多一份）。 */
export async function findFile(access: DriveAccess, parent: string, key: string): Promise<string | undefined> {
  const q = `appProperties has { key='outfit_key' and value='${key}' } and '${parent}' in parents and trashed = false`;
  const params = new URLSearchParams({
    q,
    spaces: parent === PREVIEW_SPACE ? PREVIEW_SPACE : 'drive',
    fields: 'files(id)',
    pageSize: '1',
    // 使用者的資料夾可能在共用雲端硬碟裡。
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
  });
  const res = await send(`${GOOGLE.api}/drive/v3/files?${params}`, { headers: auth(access) });
  if (!res.ok) throw failed(res.status, '查詢雲端硬碟');
  return ((await res.json()) as { files?: { id: string }[] }).files?.[0]?.id;
}

/** 可續傳上傳（大檔也行）：先建立上傳工作，再把整個檔案送過去。回傳雲端硬碟的檔案編號。 */
export async function uploadFile(
  access: DriveAccess,
  file: { parent: string; name: string; blob: Blob; mimeType: string; key: string }
): Promise<string> {
  const existing = await findFile(access, file.parent, file.key);
  if (existing) return existing;
  const start = await send(`${GOOGLE.api}/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id`, {
    method: 'POST',
    headers: auth(access, { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': file.mimeType }),
    body: JSON.stringify({ name: file.name, parents: [file.parent], mimeType: file.mimeType, appProperties: { outfit_key: file.key } }),
  });
  const location = start.headers.get('Location');
  if (!start.ok || !location) throw await uploadFailed(start, `上傳「${file.name}」`);
  const done = await send(location, { method: 'PUT', headers: { 'Content-Type': file.mimeType }, body: file.blob });
  if (!done.ok) throw await uploadFailed(done, `上傳「${file.name}」`);
  return ((await done.json()) as { id: string }).id;
}

/** 下載檔案內容；檔案已不存在或沒有權限時回 null。 */
export async function downloadFile(access: DriveAccess, id: string): Promise<Blob | null> {
  const res = await send(`${GOOGLE.api}/drive/v3/files/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`, { headers: auth(access) });
  if (res.status === 404 || res.status === 403) return null;
  if (!res.ok) throw failed(res.status, '下載照片');
  return res.blob();
}

/** 移到雲端硬碟的垃圾桶（30 天內可救回）；已經不在的當作完成。 */
export async function trashFile(access: DriveAccess, id: string): Promise<void> {
  const res = await send(`${GOOGLE.api}/drive/v3/files/${encodeURIComponent(id)}?fields=id&supportsAllDrives=true`, {
    method: 'PATCH',
    headers: auth(access, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ trashed: true }),
  });
  if (!res.ok && res.status !== 404) throw failed(res.status, '移到垃圾桶');
}

/** 原圖在雲端硬碟的檔名：照片編號加原本的副檔名（v1.7 F09，例如 PH-0103.heic）。 */
export function originalName(photoId: string, original: Blob, fallback: { name?: string; mimeType?: string }): string {
  const name = (original as File).name || fallback.name || '';
  const ext =
    /\.([A-Za-z0-9]{1,5})$/.exec(name)?.[1] ??
    /^image\/([a-z0-9]+)/.exec(original.type || fallback.mimeType || '')?.[1]?.replace('jpeg', 'jpg') ??
    'jpg';
  return `${photoId}.${ext.toLowerCase()}`;
}

/* ---------- 連結雲端硬碟（Google 授權畫面，授權碼流程＋PKCE） ---------- */

const LINK_KEY = 'outfit-drive-link';
const base64Url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = () => base64Url(crypto.getRandomValues(new Uint8Array(32)));

/** Google 授權完會回到這個網址；必須和 Google Cloud 用戶端設定的「已授權的重新導向 URI」完全一樣。 */
export const redirectUri = (loc: Pick<Location, 'origin' | 'pathname'> = location) =>
  `${loc.origin}${loc.pathname.replace(/index\.html$/, '')}`;

/** 記下這次授權要核對的值與要用的資料夾，再把整頁導到 Google 授權畫面。 */
export async function startDriveLink(
  clientId: string,
  owner: { profileId: string; loginId: string; folder?: string }
): Promise<string> {
  const state = random();
  const verifier = random();
  const challenge = base64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  sessionStorage.setItem(LINK_KEY, JSON.stringify({ state, verifier, ...owner }));
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri(),
    response_type: 'code',
    scope: DRIVE_SCOPES.join(' '),
    access_type: 'offline',
    // 每次都要同意畫面，Google 才會再給 refresh token。
    prompt: 'consent',
    include_granted_scopes: 'false',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  });
  return `${GOOGLE.auth}?${params}`;
}

export type DriveReturn =
  | { kind: 'none' }
  | { kind: 'cancelled' }
  | { kind: 'code'; code: string; verifier: string; profileId: string; loginId: string; folder: string };

/** 從 Google 授權畫面回來時讀出授權碼，並把網址上的參數清掉；不是這台這次發起的不理會。 */
export function takeDriveReturn(): DriveReturn {
  const params = new URLSearchParams(location.search);
  const state = params.get('state');
  const code = params.get('code');
  if (!state || !(code || params.has('error'))) return { kind: 'none' };
  const saved = JSON.parse(sessionStorage.getItem(LINK_KEY) || 'null') as
    | { state: string; verifier: string; profileId: string; loginId: string; folder?: string }
    | null;
  sessionStorage.removeItem(LINK_KEY);
  for (const k of ['code', 'state', 'scope', 'error', 'authuser', 'prompt', 'hd', 'iss']) params.delete(k);
  const rest = params.toString();
  history.replaceState(null, '', `${location.pathname}${rest ? `?${rest}` : ''}${location.hash}`);
  if (!saved || saved.state !== state) return { kind: 'none' };
  if (!code) return { kind: 'cancelled' };
  return { kind: 'code', code, verifier: saved.verifier, profileId: saved.profileId, loginId: saved.loginId, folder: saved.folder ?? '' };
}
