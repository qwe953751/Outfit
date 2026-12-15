import { CloudError, type DrivePhotoTicket, type session } from './client.ts';

export const GOOGLE = {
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
const CHUNK_BYTES = 2 * 1024 * 1024;

type PhotoApi = Pick<ReturnType<typeof session>, 'drivePhotoUploadStart' | 'drivePhotoRead' | 'drivePhotoTrash'>;
export type PhotoFolder = 'item' | 'inspiration' | 'wear' | 'preview';

export const DRIVE_FULL = '你的 Google 雲端硬碟空間不足，原圖先留在這台；清出空間後，下次同步會自動再傳';

function encodedChunk(bytes: Uint8Array): string {
  let text = '';
  for (let offset = 0; offset < bytes.length; offset += 8192) text += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  return btoa(text);
}

async function relay(ticket: DrivePhotoTicket, body: Record<string, unknown> = {}) {
  let data: { error?: string; offset?: number; id?: string; image?: string; mimeType?: string };
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 120_000);
  try {
    const res = await fetch(ticket.url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      body: JSON.stringify({ ticket: ticket.ticket, proof: ticket.proof, ...body }),
      signal: abort.signal,
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    data = await res.json();
  } catch {
    throw new CloudError('network', '連不到 Google 照片傳輸服務');
  } finally {
    clearTimeout(timer);
  }
  if (data.error === 'drive_full') throw new CloudError('drive_full', DRIVE_FULL);
  if (data.error === 'drive_expired') throw new CloudError('drive_expired', 'Google 雲端硬碟憑證過期');
  if (data.error === 'busy') throw new CloudError('busy', 'Google 雲端硬碟忙碌中，稍後會再試');
  return data;
}

/** Google 端接收原檔分段，Drive API 回到完整檔案後才將 ID 寫進試算表。 */
export async function uploadFile(
  api: PhotoApi,
  file: { kind: PhotoFolder; name: string; blob: Blob; mimeType: string; key: string }
): Promise<string> {
  const { blob, ...metadata } = file;
  const session = await api.drivePhotoUploadStart({ ...metadata, size: blob.size });
  if ('id' in session) return session.id;
  for (let start = 0; start < blob.size; start += CHUNK_BYTES) {
    const end = Math.min(blob.size, start + CHUNK_BYTES);
    const chunk = encodedChunk(new Uint8Array(await blob.slice(start, end).arrayBuffer()));
    const result = await relay(session, { start, chunk });
    if (result.id && end === blob.size) return result.id;
    if (result.error || result.offset !== end || end === blob.size) {
      throw new CloudError('drive', `上傳「${file.name}」失敗，下次同步會再試`);
    }
  }
  throw new CloudError('drive', '原圖沒有內容');
}

export async function downloadFile(api: PhotoApi, id: string, key: string): Promise<Blob | null> {
  const result = await relay(await api.drivePhotoRead(id, key));
  if (!result.image) return null;
  const bytes = Uint8Array.from(atob(result.image), (c) => c.charCodeAt(0));
  return new Blob([bytes], { type: result.mimeType ?? 'image/jpeg' });
}

export async function trashFile(api: PhotoApi, id: string, key: string): Promise<void> {
  await api.drivePhotoTrash(id, key);
}

/** 原圖在雲端硬碟的檔名：照片編號加原本的副檔名（v1.8 F09，例如 PH-0103.heic）。 */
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
