import { isDriveId, isPhotoHash, isReaderUrl } from './chat-contract.mjs';
import { ORIGINAL_KINDS } from './workspace-drive.mjs';

export const DRIVE_API = 'https://www.googleapis.com';
const FOLDER = 'application/vnd.google-apps.folder';
const UPLOAD_PATH = '/upload/drive/v3/files';
const TICKET_DOMAIN = 'browser-photo-v1';
const CHUNK_BYTES = 2 * 1024 * 1024;
const MAX_PREVIEW_BYTES = 5 * 1024 * 1024;
const PREVIEW_MIME = /^image\/(jpeg|png|webp)$/;
const binaryToBase64 = (bytes) => {
  let encoded = '';
  for (let offset = 0; offset < bytes.length; offset += 8190) {
    encoded += btoa(String.fromCharCode(...bytes.subarray(offset, offset + 8190)));
  }
  return encoded;
};
const USER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FILE_NAME = /^[A-Za-z0-9_-]{1,100}\.[A-Za-z0-9]{1,16}$/;
const MIME = /^(image\/[a-z0-9.+-]{1,40}|application\/octet-stream)$/i;
const KINDS = [...ORIGINAL_KINDS, 'preview'];
const isId = (value) => typeof value === 'string' && isDriveId(value);
const isKey = (value) => typeof value === 'string' && isPhotoHash(value);
const filePath = (id) => '/files/' + encodeURIComponent(id);
const validUploadUrl = (value) => {
  try {
    const url = new URL(value);
    return url.origin === DRIVE_API && url.pathname === UPLOAD_PATH &&
      !url.username && !url.password && !url.hash && Boolean(url.searchParams.get('upload_id'));
  } catch {
    return false;
  }
};

const readerKey = (env) => env('OUTFIT_DRIVE_READER_KEY') ?? '';
const utf8 = (text) => new TextEncoder().encode(text);
export async function readerProof(secret, ids) {
  const key = await crypto.subtle.importKey('raw', utf8(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const value = await crypto.subtle.sign('HMAC', key, utf8(ids.join(':')));
  return [...new Uint8Array(value)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function readerAuthorized(authorization, secret) {
  const expected = 'Bearer ' + secret;
  if (typeof authorization !== 'string' || authorization.length !== expected.length) return false;
  let difference = 0;
  for (let index = 0; index < expected.length; index++) difference |= authorization.charCodeAt(index) ^ expected.charCodeAt(index);
  return difference === 0;
}

export function createDrivePhotoActions({ env, request, drive, workspaces, admin, roleOf, fail, codec, workerReadOwner }) {
  const configuration = () => {
    const url = env('OUTFIT_DRIVE_READER_URL');
    const secret = readerKey(env);
    if (!isReaderUrl(url) || !/^[0-9a-f]{64}$/.test(secret)) {
      throw fail('drive_relay', '照片傳輸服務暫時無法使用');
    }
    return { url, secret };
  };
  const issue = async (command, age) => {
    const { url, secret } = configuration();
    const ticket = JSON.stringify({ ...command, expires: Date.now() + age });
    return { url, ticket, proof: await readerProof(secret, [TICKET_DOMAIN, ticket]) };
  };

  async function uploadStart(body, { user }) {
    const { kind, name, mimeType, size, key } = body;
    const workspace = workspaces.requireLinked(user);
    if (!isKey(key) || !KINDS.includes(kind) ||
        typeof name !== 'string' || !FILE_NAME.test(name) ||
        typeof mimeType !== 'string' || !MIME.test(mimeType) ||
        !Number.isSafeInteger(size) || size < 1 ||
        (kind === 'preview' && (name !== key + '.jpg' || mimeType !== 'image/jpeg' || size > 5 * 1024 * 1024))) {
      throw fail('bad_request', '照片上傳資料不完整');
    }
    if (workspace.transport !== 'edge') configuration();
    const { rootId, photoRoot, driveId, folders } = workspace;
    const parent = folders[kind];
    const token = await workspace.uploadToken();
    const [folder] = await Promise.all([workspaces.metadata(token, parent), workspaces.checkPhotoRoot(workspace, token)]);
    if (!workspaces.child(folder, parent, photoRoot, driveId, FOLDER) ||
        folder.capabilities?.canAddChildren !== true) {
      throw fail('drive_folder', '照片資料夾已移出 Outfit 工作區或無法寫入');
    }
    const params = new URLSearchParams({
      q: `appProperties has { key='outfit_key' and value='${key}' } and '${parent}' in parents and mimeType = '${mimeType}' and trashed = false`,
      ...(driveId ? { driveId, corpora: 'drive' } : { corpora: 'user' }),
      fields: 'files(id,driveId,parents,mimeType,trashed)',
      pageSize: '1', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true',
    });
    const existing = (await drive(token, '/files?' + params))?.files?.[0];
    if (isId(existing?.id) && workspaces.child(existing, existing.id, parent, driveId, mimeType)) return { id: existing.id };
    const res = await request(DRIVE_API + UPLOAD_PATH + '?uploadType=resumable&supportsAllDrives=true&fields=id', {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': mimeType,
        'X-Upload-Content-Length': String(size),
      },
      body: JSON.stringify({ name, mimeType, parents: [parent], appProperties: { outfit_key: key } }),
    });
    const location = res.headers.get('location');
    if (!res.ok || !validUploadUrl(location)) {
      const detail = await res.json().catch(() => ({}));
      if (detail?.error?.errors?.some((item) => item.reason === 'storageQuotaExceeded')) {
        throw fail('drive_full', 'Outfit 工作區的雲端空間不足。原圖先留在這台，清出空間後會在下次同步重傳');
      }
      if (res.status === 401) throw fail('drive_auth', 'Google 雲端硬碟授權已失效，請重新連結');
      throw fail('drive', 'Google Drive 無法開始上傳，請稍後再試');
    }
    if (workspace.transport === 'edge') {
      const ticket = await codec.seal({
        location, mimeType, size, expires: Date.now() + 30 * 60_000, kind, parent, rootId,
      }, 'photo-upload', user.id);
      return { transport: 'edge', ticket };
    }
    return issue({ operation: 'upload', location, mimeType, size }, 30 * 60_000);
  }

  async function uploadChunk({ ticket, start, chunk }, { user }) {
    const workspace = workspaces.requireLinked(user);
    if (workspace.transport !== 'edge') throw fail('forbidden', '照片傳輸授權已失效');
    const command = await codec.open(ticket, 'photo-upload', user.id);
    if (!command || !(command.expires > Date.now()) || command.rootId !== workspace.rootId ||
        workspace.folders[command.kind] !== command.parent || !validUploadUrl(command.location)) {
      throw fail('drive_expired', '照片上傳已過期，請重新同步');
    }
    const { location, mimeType, size, parent } = command;
    if (!Number.isSafeInteger(start) || start < 0 || start >= size || start % CHUNK_BYTES !== 0) {
      throw fail('bad_request', '照片分段位置不符');
    }
    const length = Math.min(CHUNK_BYTES, size - start);
    if (typeof chunk !== 'string' || chunk.length !== Math.ceil(length / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(chunk)) {
      throw fail('bad_request', '照片分段內容不符');
    }
    const decoded = Uint8Array.from(atob(chunk), (char) => char.charCodeAt(0));
    if (decoded.length !== length) throw fail('bad_request', '照片分段大小不符');
    const token = await workspace.uploadToken();
    const meta = await workspaces.metadata(token, parent);
    if (!workspaces.child(meta, parent, workspace.photoRoot, workspace.driveId, FOLDER) ||
        meta.capabilities?.canAddChildren !== true) throw fail('drive_folder', '照片資料夾已移出 Outfit 工作區或無法寫入');
    const res = await request(location, {
      method: 'PUT', redirect: 'manual', signal: AbortSignal.timeout(60_000),
      headers: { 'Content-Type': mimeType, 'Content-Range': 'bytes ' + start + '-' + (start + length - 1) + '/' + size },
      body: decoded,
    });
    if (res.status === 308) {
      const last = /^bytes=0-(\d+)$/.exec(res.headers.get('range') ?? '');
      return { offset: last ? Number(last[1]) + 1 : 0 };
    }
    if (res.ok) {
      const { id } = await res.json();
      if (isId(id)) return { id };
    }
    if (res.status === 401 || res.status === 404 || res.status === 410) throw fail('drive_expired', '照片上傳已過期，請重新同步');
    if (res.status === 403) {
      const detail = await res.json().catch(() => ({}));
      if (detail?.error?.errors?.some((item) => item.reason === 'storageQuotaExceeded')) {
        throw fail('drive_full', 'Outfit 工作區的雲端空間不足。原圖先留在這台，清出空間後會在下次同步重傳');
      }
    }
    if (res.status === 429 || res.status >= 500) throw fail('busy', 'Google 雲端硬碟忙碌中，稍後會再試');
    throw fail('drive', 'Google Drive 無法完成這段上傳');
  }

  async function edgePreview(workspace, id, key) {
    if (!isId(id) || !isKey(key)) throw fail('bad_request', '照片識別碼無效');
    const token = await workspace.readToken();
    const { photoRoot, driveId, folders } = workspace;
    const parent = await workspaces.metadata(token, folders.preview);
    if (!workspaces.child(parent, folders.preview, photoRoot, driveId, FOLDER)) {
      throw fail('forbidden', '預覽資料夾已移出 Outfit 工作區');
    }
    const file = await drive(token, filePath(id) + '?fields=id,parents,driveId,trashed,mimeType,size&supportsAllDrives=true');
    const size = Number(file?.size);
    if (!workspaces.child(file, id, folders.preview, driveId) || !PREVIEW_MIME.test(file.mimeType) ||
        !Number.isSafeInteger(size) || size < 1 || size > MAX_PREVIEW_BYTES) return {};
    const res = await request(DRIVE_API + '/drive/v3' + filePath(id) + '?alt=media&supportsAllDrives=true', {
      redirect: 'error', signal: AbortSignal.timeout(30_000), headers: { Authorization: 'Bearer ' + token },
    });
    if (!res.ok || !res.body) return {};
    const bytes = new Uint8Array(size);
    let offset = 0;
    for await (const chunk of res.body) {
      if (offset + chunk.byteLength > size) return {};
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    if (offset !== size) return {};
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const hash = [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    if (hash !== key) return {};
    return { image: binaryToBase64(bytes), mimeType: file.mimeType };
  }

  return {
    drivePhotoUploadStart: uploadStart,
    drivePhotoUploadChunk: uploadChunk,
    async drivePhotoRead({ id, key }, { user }) {
      if (!isId(id) || !isKey(key)) throw fail('bad_request', '照片識別碼無效');
      const workspace = workspaces.requireLinked(user);
      if (workspace.transport === 'edge') return { transport: 'edge', ...(await edgePreview(workspace, id, key)) };
      const { rootId, driveId, folders } = workspace;
      return issue({ operation: 'read', id, key, owner: user.id, rootId, driveId, parent: folders.preview }, 2 * 60_000);
    },

    async chatDevicePhotoRead({ id, key, rootId, ownerId, version }, { user }) {
      const workspace = await workerReadOwner(user, ownerId, version);
      if (workspace.rootId !== rootId) throw fail('forbidden', 'Worker 只可讀取授權的 Outfit 工作區');
      return edgePreview(workspace, id, key);
    },

    async drivePhotoReadGrant({ ticket, proof }, { authorization }) {
      const { secret } = configuration();
      if (!readerAuthorized(authorization, secret) || typeof ticket !== 'string' || ticket.length > 1500 ||
          !/^[0-9a-f]{64}$/.test(proof) ||
          !readerAuthorized('Bearer ' + proof, await readerProof(secret, [TICKET_DOMAIN, ticket]))) {
        throw fail('auth', '照片傳輸服務無法驗證');
      }
      const command = JSON.parse(ticket);
      if (command.operation !== 'read' || !USER_ID.test(command.owner) || !isId(command.rootId) || !isId(command.parent) ||
          (command.driveId !== null && !isId(command.driveId)) ||
          !isId(command.id) || !isKey(command.key) || !(command.expires > Date.now())) {
        throw fail('forbidden', '照片傳輸授權已失效');
      }
      const { res, data: user } = await admin('/users/' + command.owner);
      const workspace = res.ok && ['owner', 'member'].includes(roleOf(user)) && workspaces.linked(user);
      if (!workspace || workspace.rootId !== command.rootId || workspace.driveId !== command.driveId || workspace.folders.preview !== command.parent) {
        throw fail('forbidden', '照片傳輸授權已失效');
      }
      const token = await workspace.readToken();
      if (!workspaces.child(await workspaces.metadata(token, command.parent), command.parent,
        workspace.rootId, workspace.driveId, FOLDER)) throw fail('forbidden', '預覽資料夾已移出 Outfit 工作區');
      return { token, id: command.id, key: command.key, rootId: workspace.rootId, driveId: workspace.driveId, parent: command.parent };
    },

    async drivePhotoTrash({ id, key }, { user }) {
      if (!isId(id) || !isKey(key)) throw fail('bad_request', '照片識別碼無效');
      const workspace = workspaces.requireLinked(user);
      const token = await workspace.uploadToken();
      const meta = await drive(token, filePath(id) + '?fields=id,parents,driveId,trashed,mimeType,appProperties&supportsAllDrives=true');
      if (!meta || meta.trashed) return { trashed: true };
      const parent = meta.parents?.[0];
      if (!MIME.test(meta.mimeType) || meta.appProperties?.outfit_key !== key || !Object.values(workspace.folders).includes(parent) ||
          !workspaces.child(meta, id, parent, workspace.driveId) ||
          !workspaces.child(await workspaces.metadata(token, parent), parent, workspace.photoRoot, workspace.driveId, FOLDER)) {
        return { trashed: false };
      }
      const res = await request(DRIVE_API + '/drive/v3' + filePath(id) + '?fields=id&supportsAllDrives=true', {
        method: 'PATCH',
        redirect: 'error',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ trashed: true }),
      });
      return { trashed: res.ok || res.status === 404 };
    },
  };
}
