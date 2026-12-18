import { CloudError, type DrivePhotoTicket, type GoogleWorkspace, type session } from './client.ts';

/** 和後端 folderIdFrom 使用相同的規則。 */
export function folderIdFrom(text: string): string {
  const raw = String(text ?? '').trim();
  return (
    /\/folders\/([A-Za-z0-9_-]{10,})/.exec(raw)?.[1] ??
    /[?&]id=([A-Za-z0-9_-]{10,})/.exec(raw)?.[1] ??
    (/^[A-Za-z0-9_-]{20,}$/.test(raw) ? raw : '')
  );
}
const CHUNK_BYTES = 2 * 1024 * 1024;

type PhotoApi = Pick<ReturnType<typeof session>, 'drivePhotoUploadStart' | 'drivePhotoUploadChunk' | 'drivePhotoRead' | 'drivePhotoTrash'>;
export type PhotoFolder = 'item' | 'inspiration' | 'wear' | 'preview';

export const DRIVE_FULL = 'Outfit 工作區的雲端空間不足。原圖先留在這台，清出空間後會在下次同步重傳';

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
    const result = 'transport' in session
      ? await api.drivePhotoUploadChunk({ ticket: session.ticket, start, chunk })
      : await relay(session, { start, chunk });
    if (result.id && end === blob.size) return result.id;
    if (result.error || result.offset !== end || end === blob.size) {
      throw new CloudError('drive', `上傳「${file.name}」失敗，下次同步會再試`);
    }
  }
  throw new CloudError('drive', '原圖沒有內容');
}

export async function downloadFile(api: PhotoApi, id: string, key: string): Promise<Blob | null> {
  const ticket = await api.drivePhotoRead(id, key);
  const result = 'transport' in ticket ? ticket : await relay(ticket);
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

/**
 * 「確認授權並綁定」能不能按。還沒授權時也要能按，因為按下去才會開 Google 同意頁；
 * 拿「已授權」當條件會讓按鈕永遠是灰的（2026-12-18 正式站發生過）。
 */
export const canApplyPlan = (mode: 'link' | 'workspace', folder: string, workspace: GoogleWorkspace | null | undefined): boolean =>
  Boolean(folder.trim()) && (mode === 'link' || Boolean(workspace));

const PERSONAL_LINK_KEY = 'outfit-photo-oauth';

export function redirectToPhotoAuthorization(result: { state: string; url: string }, loginId: string): void {
  const url = new URL(result.url);
  if (url.origin !== 'https://accounts.google.com' || url.pathname !== '/o/oauth2/v2/auth' ||
      url.searchParams.get('state') !== result.state ||
      url.searchParams.getAll('scope').join(' ') !== 'https://www.googleapis.com/auth/drive.file' ||
      ['trigger_onepick', 'file_ids', 'allow_folder_selection', 'allow_multiple', 'mimetypes'].some((key) => url.searchParams.has(key))) {
    throw new CloudError('drive_auth', 'Google 照片授權入口無法核對');
  }
  sessionStorage.setItem(PERSONAL_LINK_KEY, JSON.stringify({ state: result.state, loginId }));
  location.assign(url.href);
}

export function takePhotoAuthorization(loginId: string) {
  const pending = sessionStorage.getItem(PERSONAL_LINK_KEY);
  const params = new URLSearchParams(location.search);
  const state = params.get('state');
  const code = params.get('code');
  if (!pending || !state || (!code && !params.has('error'))) return null;
  sessionStorage.removeItem(PERSONAL_LINK_KEY);
  const stored = JSON.parse(pending) as { state: string; loginId: string };
  const oldPicker = params.has('picked_file_ids');
  for (const name of ['code', 'state', 'scope', 'error', 'error_description', 'picked_file_ids', 'authuser', 'prompt', 'hd', 'iss']) {
    params.delete(name);
  }
  const remaining = params.toString();
  history.replaceState(null, '', location.pathname + (remaining ? '?' + remaining : '') + location.hash);
  if (stored.state !== state || stored.loginId !== loginId || !code || oldPicker) {
    throw new CloudError('drive_auth', 'Google 照片授權未完成，請從 Outfit 重新開啟同意頁');
  }
  return { state, code };
}

/** 已開啟的舊 OAuth 頁面可能在改版後才返回。清除舊交易與授權碼。 */
export function clearRetiredDriveReturn(): boolean {
  const params = new URLSearchParams(location.search);
  const key = 'outfit-drive-link';
  const pending = sessionStorage.getItem(key);
  if (!pending) return false;
  sessionStorage.removeItem(key);
  if (!params.has('state') || !(params.has('code') || params.has('error'))) return false;
  for (const name of ['code', 'state', 'scope', 'error', 'authuser', 'prompt', 'hd', 'iss']) params.delete(name);
  const rest = params.toString();
  history.replaceState(null, '', location.pathname + (rest ? '?' + rest : '') + location.hash);
  return true;
}
