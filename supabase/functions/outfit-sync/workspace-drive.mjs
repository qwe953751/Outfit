import { DRIVE_READ, DRIVE_WRITE, SHEETS_WRITE, isGoogleUserEmail, isServiceEmail, serviceAccountToken, uploadAccountToken } from './google-account.mjs';
import { isDriveId } from './chat-contract.mjs';

const FOLDER = 'application/vnd.google-apps.folder';
const SHEET = 'application/vnd.google-apps.spreadsheet';
export const ORIGINAL_KINDS = ['item', 'inspiration', 'wear'];
const FILE_KINDS = [...ORIGINAL_KINDS, 'preview'];
const FIELDS = 'id,mimeType,parents,driveId,trashed,capabilities(canEdit,canAddChildren)';
const filePath = (id) => '/files/' + encodeURIComponent(id);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const allDifferent = (values) => new Set(values).size === values.length;
const isId = (value) => typeof value === 'string' && isDriveId(value);

export function workspaceDirectory({ env, drive, request, fail, personal }) {
  let entries;
  function configured() {
    if (entries) return entries;
    const found = new Map();
    const distinctDrives = new Set();
    const distinctIdentities = new Set([env('GOOGLE_SHEETS_CLIENT_EMAIL')?.toLowerCase()]);
    try {
      for (const [ownerId, record] of Object.entries(JSON.parse(env('OUTFIT_WORKSPACES') || '{}'))) {
        const { mode = 'shared', sheetId, writer, viewers = {}, uploader } = record;
        const personal = mode === 'folder';
        const rootId = personal ? record.rootId : record.driveId;
        const driveId = personal ? null : rootId;
        const folders = Object.fromEntries(FILE_KINDS.map((kind) => [kind, record.folders?.[kind]]));
        const ids = [rootId, sheetId, ...Object.values(folders)];
        const serviceEmails = [writer?.email, ...Object.values(viewers)];
        const identities = [...serviceEmails, ...(personal ? [uploader?.email] : [])].map((email) => email?.toLowerCase());
        const uploaderRole = uploader?.role ?? 'writer';
        const uploadReady = !personal || (['owner', 'writer'].includes(uploaderRole) && isGoogleUserEmail(uploader?.email) &&
          ['clientId', 'clientSecret', 'refreshToken'].every((key) => typeof uploader[key] === 'string' && uploader[key].trim()));
        if (!['shared', 'folder'].includes(mode) || !uploadReady || !UUID.test(ownerId) ||
            !ids.every(isId) || !allDifferent(ids) || distinctDrives.has(rootId) ||
            !serviceEmails.every(isServiceEmail) || !allDifferent(identities) || identities.some((email) => distinctIdentities.has(email)) ||
            typeof writer.privateKey !== 'string' || !writer.privateKey.includes('PRIVATE KEY') ||
            Object.keys(viewers).some((key) => !['windows', 'mac'].includes(key))) throw new Error();
        distinctDrives.add(rootId);
        identities.forEach((email) => distinctIdentities.add(email));
        const credentials = () => writer;
        const tokenFor = (scope) => serviceAccountToken({ credentials, scope, request });
        const safeToken = (getToken) => () => getToken().catch(() => {
          throw fail('drive_auth', 'Outfit 專用工作區的 Google 服務帳號暫時無法使用');
        });
        const writeToken = safeToken(tokenFor(SHEETS_WRITE + ' ' + DRIVE_WRITE));
        const uploadToken = personal
          ? () => personalToken().catch(() => { throw fail('drive_auth', '請管理者重新授權 Outfit 專用上傳帳號'); })
          : writeToken;
        const personalToken = personal ? uploadAccountToken({ credentials: uploader, request }) : null;
        found.set(ownerId, {
          rootId, photoRoot: rootId, driveId, sheetId, folders, viewers, writerEmail: writer.email,
          uploaderEmail: personal ? uploader.email : '', uploaderRole, uploadToken, writeToken,
          readToken: safeToken(tokenFor(DRIVE_READ)),
        });
      }
    } catch {
      throw fail('drive_settings', 'Outfit 工作區的後端設定不完整，請聯絡管理者');
    }
    entries = found;
    return entries;
  }

  const forUser = (user) => configured().get(user?.id) ?? personal?.workspace(user);
  const registered = (user) => user?.app_metadata?.outfit_drive;
  const linked = (user) => {
    const workspace = forUser(user);
    const saved = registered(user);
    return workspace && saved?.mode === 'workspace' && saved.root === workspace.rootId &&
      saved.sheet === workspace.sheetId && user.app_metadata.outfit_sheet === workspace.sheetId &&
      FILE_KINDS.every((kind) => saved[kind] === workspace.folders[kind]) ? workspace : undefined;
  };
  const requireLinked = (user) => {
    const workspace = linked(user);
    if (!workspace) throw fail('drive_auth', '請先授權 Outfit 專用 Google 工作區');
    return workspace;
  };
  const metadata = (token, id) => drive(token, filePath(id) + '?fields=' + FIELDS + '&supportsAllDrives=true');
  const child = (file, id, parent, driveId, mimeType) =>
    file?.id === id && (file.driveId ?? null) === driveId && file.trashed === false &&
    file.parents?.length === 1 && file.parents[0] === parent && (!mimeType || file.mimeType === mimeType);

  async function permissions(token, id) {
    const out = [];
    let pageToken = '';
    do {
      const query = new URLSearchParams({
        fields: 'nextPageToken,permissions(type,role,emailAddress)', supportsAllDrives: 'true',
        ...(pageToken ? { pageToken } : {}),
      });
      const page = await drive(token, filePath(id) + '/permissions?' + query);
      if (!Array.isArray(page?.permissions) || page.permissions.length === 0) {
        throw fail('drive_folder', '無法核對 Frank 資料夾的 Google 共用設定');
      }
      out.push(...page.permissions);
      pageToken = page.nextPageToken;
    } while (pageToken);
    if (out.some((permission) => permission.type === 'anyone' || permission.type === 'domain')) {
      throw fail('drive_folder', '請將指定資料夾及試算表的「一般存取權」改成「限制」');
    }
    return out;
  }

  async function checkPersonalFolder(workspace, token) {
    const { rootId, writerEmail, uploaderEmail, uploaderRole, viewers, sheetId, folders } = workspace;
    const root = await metadata(token, rootId);
    if (root?.id !== rootId || root.driveId || root.mimeType !== FOLDER || root.trashed !== false ||
        root.capabilities?.canAddChildren !== true) throw fail('drive_folder', '請直接將指定的 Frank 資料夾分享給網站服務帳號');
    const rootPermissions = await permissions(token, rootId);
    const role = (email) => rootPermissions.find((entry) =>
      entry.type === 'user' && entry.emailAddress?.toLowerCase() === email.toLowerCase())?.role;
    if (role(writerEmail) !== 'writer' || role(uploaderEmail) !== uploaderRole ||
        Object.values(viewers).some((email) => role(email) !== 'reader')) {
      throw fail('drive_folder', '請核對 Frank 的上傳帳號角色、網站編輯權及 Worker 檢視權');
    }
    await Promise.all([sheetId, ...Object.values(folders)].map((id) => permissions(token, id)));
    const uploadToken = await workspace.uploadToken();
    const picked = await Promise.all(FILE_KINDS.map((kind) => metadata(uploadToken, folders[kind])));
    if (picked.some((file, index) => !child(file, folders[FILE_KINDS[index]], rootId, null, FOLDER) ||
        file.capabilities?.canAddChildren !== true)) {
      throw fail('drive_auth', '請用指定的上傳 Gmail 授權四個照片資料夾');
    }
  }

  async function checkWorkspace(workspace) {
    const token = await workspace.writeToken();
    const { rootId, driveId, folders, sheetId } = workspace;
    if (driveId) {
      const driveInfo = await drive(token, '/drives/' + encodeURIComponent(driveId) +
        '?fields=id,capabilities(canAddChildren,canTrashChildren,canManageMembers),restrictions(driveMembersOnly)');
      if (driveInfo?.id !== driveId || driveInfo.capabilities?.canAddChildren !== true ||
          driveInfo.capabilities?.canTrashChildren !== true || driveInfo.capabilities?.canManageMembers === true ||
          driveInfo.restrictions?.driveMembersOnly !== true) {
        throw fail('drive_folder', '請將工作區限於共用雲端硬碟成員，並把 Outfit 服務帳號設為內容管理員');
      }
    }
    const [book, ...directory] = await Promise.all([metadata(token, sheetId), ...FILE_KINDS.map((kind) => metadata(token, folders[kind]))]);
    if (!child(book, sheetId, rootId, driveId, SHEET) || book.capabilities?.canEdit !== true) {
      throw fail('drive_sheet', '請確認既有 Outfit 試算表位在指定工作區根目錄，且網站可以編輯');
    }
    if (directory.some((file, index) => !child(file, folders[FILE_KINDS[index]], rootId, driveId, FOLDER) ||
        file.capabilities?.canAddChildren !== true)) {
      throw fail('drive_folder', '請確認三個原圖資料夾與預覽資料夾都在指定的 Outfit 工作區根目錄');
    }
    if (!driveId) await checkPersonalFolder(workspace, token);
  }

  /** 服務帳號只有檔案本身的具名權限時，Google 不回傳上層編號；看得到而且不對才算移走。 */
  const inside = (file, parents) => !file.parents?.length || parents.includes(file.parents[0]);

  /**
   * 照片資料夾還在這個工作區。本人授權的資料夾直接放在 rootId；photoRoot 不同時是還沒搬完的舊位置，兩邊都算。
   * 其他工作區的 photoRoot 就是 rootId，上層一定看得到，要完全相符。
   */
  const photoFolder = (workspace, file, id) => {
    const { rootId, photoRoot, driveId } = workspace;
    if (workspace.transport !== 'edge') return child(file, id, photoRoot, driveId, FOLDER);
    return file?.id === id && !file.driveId && file.trashed === false && file.mimeType === FOLDER && inside(file, [rootId, photoRoot]);
  };

  async function checkedSheetToken(workspace) {
    const token = await workspace.writeToken();
    const { rootId, photoRoot, driveId, sheetId } = workspace;
    const file = await metadata(token, sheetId);
    const valid = workspace.transport === 'edge'
      ? file?.id === sheetId && file.mimeType === SHEET && file.trashed === false && inside(file, [rootId, photoRoot])
      : child(file, sheetId, rootId, driveId, SHEET);
    if (!valid) {
      throw fail('drive_sheet', '綁定的試算表已移出 Outfit 工作區');
    }
    return token;
  }

  /** 還沒搬完的帳號：舊的那一層還在使用者指定的資料夾裡，才繼續上傳。 */
  async function checkPhotoRoot(workspace, token) {
    const { rootId, photoRoot } = workspace;
    if (photoRoot === rootId) return;
    const file = await metadata(token, photoRoot);
    if (file?.id !== photoRoot || file.trashed !== false || !inside(file, [rootId])) {
      throw fail('drive_folder', 'Outfit 的雲端資料夾已移出指定位置，請在 Google 雲端硬碟移回後再同步');
    }
  }

  /** 試算表引用、但不在這個工作區照片資料夾裡的檔案數。 */
  async function outsidePhotos(workspace, rows) {
    const originals = new Set(rows.map((row) => row.drive_file_id).filter(Boolean));
    const previews = new Set(rows.map((row) => row.preview_file_id).filter(Boolean));
    const left = () => originals.size + previews.size;
    if (!left() || ![...originals, ...previews].every(isId) || [...previews].some((id) => originals.has(id))) return left();
    const token = await (workspace.transport === 'edge' ? workspace.readToken() : workspace.writeToken());
    const { folders, driveId } = workspace;
    await Promise.all(FILE_KINDS.map(async (kind) => {
      const missing = kind === 'preview' ? previews : originals;
      if (!missing.size) return;
      const allowedMime = kind === 'preview' ? /^image\/(jpeg|png|webp)$/ : /^(image\/|application\/octet-stream$)/;
      let pageToken;
      do {
        const query = new URLSearchParams({
          q: "'" + folders[kind] + "' in parents and trashed = false",
          ...(driveId ? { driveId, corpora: 'drive' } : { corpora: 'user' }),
          includeItemsFromAllDrives: 'true', supportsAllDrives: 'true',
          fields: 'nextPageToken,files(id,mimeType,parents,driveId,trashed)', pageSize: '1000',
          ...(pageToken ? { pageToken } : {}),
        });
        const result = await drive(token, '/files?' + query);
        for (const photo of result?.files ?? []) {
          if (allowedMime.test(photo.mimeType) && child(photo, photo.id, folders[kind], driveId)) missing.delete(photo.id);
        }
        pageToken = result?.nextPageToken;
      } while (pageToken && missing.size);
    }));
    return left();
  }

  async function checkExistingPhotos(workspace, rows) {
    if (await outsidePhotos(workspace, rows)) throw fail('drive_migration', '試算表仍引用舊工作區的照片，請先完成照片遷移');
  }

  return { forUser, linked, requireLinked, checkWorkspace, checkedSheetToken, checkPhotoRoot, checkExistingPhotos, outsidePhotos, metadata, child, photoFolder };
}
