/** 照片資料夾直接放在使用者指定的資料夾，以及把舊版包在「Outfit 雲端資料」裡的搬出來。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { photoBackend } from './support/photo-backend.mjs';
import { downloadFile, uploadFile } from '../src/cloud/drive.ts';
import { login, register, session } from '../src/cloud/client.ts';
import { DRIVE_WRITE, serviceAccountToken } from '../supabase/functions/outfit-sync/google-account.mjs';

const FOLDER = 'application/vnd.google-apps.folder';
const folderUrl = (id) => 'https://drive.google.com/drive/folders/' + id;
const recordOf = ({ state }, email = 'frank@outfit.local') => state.users[email].app_metadata.outfit_personal_photos;

async function bind(ctx, api, { root = ctx.root, account } = {}) {
  const pending = await api.startPersonalDrive(folderUrl(root));
  return api.finishPersonalDrive({ state: pending.state, code: ctx.consent(account) });
}

async function addPhoto(api, kind, text) {
  const bits = Buffer.from(text);
  const key = crypto.createHash('sha256').update(bits).digest('hex');
  const id = await uploadFile(api, { kind, blob: new Blob([bits]), mimeType: 'image/jpeg', name: kind === 'preview' ? key + '.jpg' : text + '.jpg', key });
  return { id, key, text };
}
const canRead = async (api, photo) => (await downloadFile(api, photo.id, photo.key))?.text().then((text) => text === photo.text);

/** 服務帳號能不能改照片資料夾：搬移時暫時給的權限要收回來。 */
async function writerAccess({ b, env }, id) {
  const token = await serviceAccountToken({ request: b.request, scope: DRIVE_WRITE,
    credentials: () => ({ email: env.GOOGLE_SHEETS_CLIENT_EMAIL, privateKey: env.GOOGLE_SHEETS_PRIVATE_KEY }) })();
  const headers = { Authorization: 'Bearer ' + token };
  const file = await b.request('https://www.googleapis.com/drive/v3/files/' + id + '?fields=capabilities(canEdit)', { headers });
  return file.ok && (await file.json()).capabilities.canEdit;
}

/** named：資料夾改成「限制」，服務帳號是具名編輯者；預設只靠連結共用。 */
async function setup(t, { named, ...google } = {}) {
  const ctx = photoBackend(t, google);
  if (named) Object.assign(ctx.files.get(ctx.root), { anyone: undefined, editors: [ctx.env.GOOGLE_SHEETS_CLIENT_EMAIL] });
  const frank = await ctx.frank();
  await bind(ctx, frank);
  const holder = ctx.b.useLegacyLayout();
  const original = await addPhoto(frank, 'item', 'PH-0001');
  const preview = await addPhoto(frank, 'preview', 'preview of PH-0001');
  return { ...ctx, frank, holder, original, preview, folders: { ...recordOf(ctx).folders } };
}
const parentsOf = ({ files }, folders) => Object.values(folders).map((id) => files.get(id).parents[0]);
const four = (id) => [id, id, id, id];

for (const google of [
  {},
  { hideForeignParents: true },
  { appMayUseForeignParent: true },
  { appMayUseForeignParent: true, hideForeignParents: true },
  { shareLag: 1 },
  { named: true },
  { named: true, hideForeignParents: true, shareLag: 1 },
]) {
  test('現有照片：再按一次就把四個資料夾搬到指定資料夾，檔案編號不變，不用重傳 ' + JSON.stringify(google), async (t) => {
    const { shareLag = 0, ...options } = google;
    const ctx = await setup(t, options);
    const { frank, files, root, holder, original, preview, folders } = ctx;
    // 還沒搬之前照常同步。
    assert.equal(await canRead(frank, preview), true);
    assert.deepEqual(parentsOf(ctx, folders), four(holder));
    const count = files.size;

    ctx.state.shareLag = shareLag;
    const linked = await frank.linkDrive(folderUrl(root));
    assert.deepEqual([linked.linked, linked.notice], [true, undefined]);
    assert.deepEqual(parentsOf(ctx, folders), four(root));
    assert.deepEqual([recordOf(ctx).photoRoot, recordOf(ctx).folders], [root, folders]);
    assert.equal(files.get(holder).trashed, true);
    // 舊照片留在原本的資料夾、內容讀得到；新照片進同一個資料夾。
    assert.deepEqual([files.get(original.id).parents, files.get(original.id).trashed], [[folders.item], false]);
    assert.equal(await canRead(frank, preview), true);
    assert.deepEqual(files.get((await addPhoto(frank, 'item', 'PH-0002')).id).parents, [folders.item]);
    // 除了暫存資料夾（已丟掉）沒有多出別的東西，搬移用的權限也收回了。
    assert.deepEqual([...files.values()].slice(count).filter((file) => file.mimeType === FOLDER && !file.trashed), []);
    for (const id of Object.values(folders)) {
      assert.equal(files.get(id).inheritedPermissionsDisabled, true);
      assert.equal(await writerAccess(ctx, id), false);
    }
    // 再按一次沒有變化。
    assert.equal((await frank.linkDrive(folderUrl(root))).notice, undefined);
    assert.deepEqual([recordOf(ctx).folders, parentsOf(ctx, folders)], [folders, four(root)]);
  });
}

test('搬到一半 Google 拒絕：已搬和沒搬的都還能同步，不留權限，再按一次接著搬完', async (t) => {
  const ctx = await setup(t);
  const { frank, state, files, root, holder, preview, folders } = ctx;
  state.movesLeft = 1;
  await assert.rejects(frank.linkDrive(folderUrl(root)), { code: 'drive_folder', message: /拖/ });
  assert.deepEqual(parentsOf(ctx, folders), [root, holder, holder, holder]);
  assert.equal(files.get(holder).trashed, false);
  for (const id of Object.values(folders)) assert.equal(await writerAccess(ctx, id), false);
  for (const kind of ['item', 'inspiration', 'preview']) {
    assert.deepEqual(files.get((await addPhoto(frank, kind, 'PH-half-' + kind)).id).parents, [folders[kind]]);
  }
  assert.equal(await canRead(frank, preview), true);

  state.movesLeft = Infinity;
  assert.equal((await frank.linkDrive(folderUrl(root))).linked, true);
  assert.deepEqual([parentsOf(ctx, folders), files.get(holder).trashed], [four(root), true]);
});

for (const moves of ['deny', 'ignore']) {
  test('Google 不給搬時照舊同步，手動拖進指定資料夾後再按一次就完成 ' + moves, async (t) => {
    const ctx = await setup(t);
    const { frank, state, files, root, holder, preview, folders } = ctx;
    state.moves = moves;
    await assert.rejects(frank.linkDrive(folderUrl(root)), { code: 'drive_folder', message: /「Outfit 雲端資料」.*拖/ });
    assert.deepEqual([parentsOf(ctx, folders), files.get(holder).trashed], [four(holder), false]);
    assert.equal(await canRead(frank, preview), true);

    // 拖完還沒按之前也能同步。
    for (const id of Object.values(folders)) files.get(id).parents = [root];
    assert.deepEqual(files.get((await addPhoto(frank, 'wear', 'PH-0003')).id).parents, [folders.wear]);
    assert.equal((await frank.linkDrive(folderUrl(root))).linked, true);
    assert.deepEqual([recordOf(ctx).folders, recordOf(ctx).photoRoot, files.get(holder).trashed], [folders, root, true]);
  });
}

test('「Outfit 雲端資料」裡有使用者自己放的檔案時不丟掉，並說明', async (t) => {
  const ctx = await setup(t);
  const { b, frank, files, gmail, root, holder, folders } = ctx;
  const own = b.userFolder(gmail, { name: '我自己放的', parent: holder });
  // App 看不到這個資料夾，關掉繼承後連服務帳號也打不開，只看得到名稱。
  files.get(own).inheritedPermissionsDisabled = true;
  assert.match((await frank.linkDrive(folderUrl(root))).notice, /「Outfit 雲端資料」.*保留/);
  assert.deepEqual([parentsOf(ctx, folders), files.get(holder).trashed, files.get(own).trashed], [four(root), false, false]);

  files.get(own).parents = [root];
  assert.equal((await frank.linkDrive(folderUrl(root))).notice, undefined);
  assert.equal(files.get(holder).trashed, true);
});

test('照片資料夾被移到別處時停止上傳並請使用者移回，不另外建立一份', async (t) => {
  const ctx = await setup(t);
  const { b, frank, files, gmail, root, folders } = ctx;
  await frank.linkDrive(folderUrl(root));
  const elsewhere = b.userFolder(gmail, { name: '其他位置' });
  files.get(folders.item).parents = [elsewhere];
  const count = files.size;
  await assert.rejects(addPhoto(frank, 'item', 'PH-0004'), { code: 'drive_folder' });
  await assert.rejects(frank.linkDrive(folderUrl(root)), { code: 'drive_folder', message: /「單品原圖」.*移回/ });
  assert.equal(files.size, count);
  files.get(folders.item).parents = [root];
  assert.equal((await frank.linkDrive(folderUrl(root))).linked, true);
  await addPhoto(frank, 'item', 'PH-0004');
});

test('照片資料夾變成公開連結時，四個都會檢查並提醒；只有指定資料夾開連結時不誤報', async (t) => {
  const ctx = await setup(t);
  assert.equal(ctx.files.get(ctx.root).anyone, 'writer');
  assert.equal((await ctx.frank.linkDrive(folderUrl(ctx.root))).notice, undefined);
  ctx.files.get(ctx.folders.wear).anyone = 'reader';
  assert.match((await ctx.frank.linkDrive(folderUrl(ctx.root))).notice, /公開連結/);
});

test('新使用者的試算表也直接放在指定資料夾；舊版放在「Outfit 雲端資料」裡的會一起搬', async (t) => {
  const ctx = photoBackend(t);
  const { b, env, files } = ctx;
  const account = 'amy@example.test';
  const email = 'amy@outfit.local';
  const root = b.userFolder(account, { name: 'Amy', editors: [env.GOOGLE_SHEETS_CLIENT_EMAIL] });
  await register({ account: 'amy', password: 'secret1', folder: folderUrl(root), mode: 'workspace' });
  const amy = session(await login('amy', 'secret1'));
  await bind(ctx, amy, { root, account });
  const { sheetId, folders } = recordOf(ctx, email);
  assert.deepEqual([files.get(sheetId).parents, ...parentsOf(ctx, folders)], [[root], ...four(root)]);

  const holder = b.useLegacyLayout(email);
  const { rev } = await amy.pull();
  await amy.push({ rev, upserts: { Items: [{ item_id: 'ITM-1', name: 'Amy 的外套' }] }, deletes: {} });
  assert.equal((await amy.linkDrive(folderUrl(root))).linked, true);
  assert.deepEqual([files.get(sheetId).parents, ...parentsOf(ctx, folders)], [[root], ...four(root)]);
  assert.deepEqual([recordOf(ctx, email).sheetId, files.get(holder).trashed], [sheetId, true]);
  assert.equal((await amy.pull()).tables.Items[0].name, 'Amy 的外套');
});
