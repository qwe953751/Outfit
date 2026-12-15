import { isDriveId, isPhotoHash, isReaderUrl } from './chat-contract.mjs';
import { readerAuthorized, readerKey, readerProof } from './chat.mjs';

export const DRIVE_API = 'https://www.googleapis.com';
const UPLOAD_PATH = '/upload/drive/v3/files';
const APP_DATA = 'appDataFolder';
const TICKET_DOMAIN = 'browser-photo-v1';
const USER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FILE_NAME = /^[A-Za-z0-9_-]{1,100}\.[A-Za-z0-9]{1,16}$/;
const MIME = /^(image\/[a-z0-9.+-]{1,40}|application\/octet-stream)$/i;
const ORIGINAL = ['item', 'inspiration', 'wear'];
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

export function createDrivePhotoActions({ env, request, drive, driveOf, refreshAccess, readGrant, admin, roleOf, fail }) {
  const grants = new Map();
  const tokenOf = async (user) => {
    const { token: sealed } = driveOf(user);
    if (!sealed) throw fail('drive_auth', '請先授權 Google');
    const cached = grants.get(user.id);
    if (cached?.sealed === sealed && cached.until > Date.now()) return cached.promise;
    if (grants.size >= 32) grants.delete(grants.keys().next().value);
    const promise = refreshAccess(user).then((grant) => {
      entry.until = Date.now() + Math.max(0, Math.min(180, Number(grant.expires_in) - 30) || 0) * 1000;
      return grant.access_token;
    });
    const entry = { sealed, until: Date.now() + 15_000, promise };
    grants.set(user.id, entry);
    try {
      return await promise;
    } catch (error) {
      if (grants.get(user.id) === entry) grants.delete(user.id);
      throw error;
    }
  };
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
    const saved = driveOf(user);
    const parent = kind === 'preview' ? APP_DATA : ORIGINAL.includes(kind) && saved[kind];
    if (!isKey(key) || !(parent === APP_DATA || isId(parent)) ||
        typeof name !== 'string' || !FILE_NAME.test(name) ||
        typeof mimeType !== 'string' || !MIME.test(mimeType) ||
        !Number.isSafeInteger(size) || size < 1 ||
        (kind === 'preview' && (name !== key + '.jpg' || mimeType !== 'image/jpeg' || size > 5 * 1024 * 1024))) {
      throw fail('bad_request', '照片上傳資料不完整');
    }
    configuration();
    const token = await tokenOf(user);
    const params = new URLSearchParams({
      q: `appProperties has { key='outfit_key' and value='${key}' } and '${parent}' in parents and trashed = false`,
      spaces: parent === APP_DATA ? APP_DATA : 'drive',
      fields: 'files(id)', pageSize: '1', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true',
    });
    const existing = (await drive(token, '/files?' + params))?.files?.[0]?.id;
    if (isId(existing)) return { id: existing };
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
        throw fail('drive_full', '你的 Google 雲端硬碟空間不足，原圖先留在這台；清出空間後，下次同步會自動再傳');
      }
      if (res.status === 401) throw fail('drive_auth', 'Google 雲端硬碟授權已失效，請重新連結');
      throw fail('drive', 'Google Drive 無法開始上傳，請稍後再試');
    }
    return issue({ operation: 'upload', location, mimeType, size }, 30 * 60_000);
  }

  return {
    drivePhotoUploadStart: uploadStart,
    async drivePhotoRead({ id, key }, { user }) {
      const { root, token } = driveOf(user);
      if (!isId(id) || !isKey(key)) throw fail('bad_request', '照片識別碼無效');
      if (!root || !token) throw fail('drive_auth', '請先授權 Google');
      return issue({ operation: 'read', id, key, owner: user.id, root }, 2 * 60_000);
    },

    async drivePhotoReadGrant({ ticket, proof }, { authorization }) {
      const { secret } = configuration();
      if (!readerAuthorized(authorization, secret) || typeof ticket !== 'string' || ticket.length > 1500 ||
          !/^[0-9a-f]{64}$/.test(proof) ||
          !readerAuthorized('Bearer ' + proof, await readerProof(secret, [TICKET_DOMAIN, ticket]))) {
        throw fail('auth', '照片傳輸服務無法驗證');
      }
      const command = JSON.parse(ticket);
      if (command.operation !== 'read' || !USER_ID.test(command.owner) || !isId(command.root) ||
          !isId(command.id) || !isKey(command.key) || !(command.expires > Date.now())) {
        throw fail('forbidden', '照片傳輸授權已失效');
      }
      const { res, data: user } = await admin('/users/' + command.owner);
      if (!res.ok || !['owner', 'member'].includes(roleOf(user)) || driveOf(user).root !== command.root || !driveOf(user).token) {
        throw fail('forbidden', '照片傳輸授權已失效');
      }
      return { token: (await readGrant(user)).token, id: command.id, key: command.key };
    },

    async drivePhotoTrash({ id, key }, { user }) {
      if (!isId(id) || !isKey(key)) throw fail('bad_request', '照片識別碼無效');
      const saved = driveOf(user);
      const token = await tokenOf(user);
      const meta = await drive(token, filePath(id) + '?fields=id,parents,spaces,trashed,mimeType,appProperties&supportsAllDrives=true');
      if (!meta || meta.trashed) return { trashed: true };
      if (meta.id !== id || meta.appProperties?.outfit_key !== key || !MIME.test(meta.mimeType) ||
          !meta.parents?.some((parent) => ORIGINAL.some((kind) => saved[kind] === parent))) return { trashed: false };
      // Google does not support the trash operation in appDataFolder. A preview remains deduplicated by key.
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
