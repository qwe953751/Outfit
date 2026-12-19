import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackend } from './support/fake-cloud.mjs';
import { recordsThenPhotos } from '../src/cloud/photoQueue.ts';
import { diffRows, resolveCollisions, threeWay } from '../src/cloud/merge.ts';
import { TABLE_NAMES, emptyRows, fromRows, indexRows, sameRows, toRows, withDriveFiles } from '../src/cloud/rows.ts';
import { emptyWorkspace } from '../src/state/workspace.ts';

const hex = (c) => c.repeat(64);
const coat = (n, ...keys) => ({
  itemId: `ITM-${n}`, name: `外套${n}`, category: '外套', color: '橄欖綠', colorHex: '#5b5544', fit: '', brand: '', size: '',
  material: '', location: '', ownershipStatus: '已擁有', wearStatus: '可穿', mainPhotoId: `PH-${n}0`, tags: [], wearCount: 0,
  photos: keys.map((key, i) => ({ photoId: `PH-${n}${i}`, entityType: 'item', entityId: `ITM-${n}`, url: `idb:${hex(key)}`,
    originalFilename: 'a.jpg', mimeType: 'image/jpeg', role: i ? '細節' : '主圖' })),
});

/** 一台裝置，用真正的合併函式和假試算表同步；upload 由各測試決定。 */
async function phone(items, upload) {
  const b = createBackend();
  const access = await b.login();
  const call = (action, body = {}) => b.raw({ ...body, action }, access);
  const me = { ws: { ...emptyWorkspace(), items }, base: emptyRows(), exchanges: 0, sent: [] };
  me.cloud = async () => indexRows((await call('pull')).tables);
  me.sync = () => recordsThenPhotos({
    async exchange() {
      me.exchanges++;
      const pulled = await call('pull');
      const remote = indexRows(pulled.tables);
      me.ws = resolveCollisions(me.ws, me.base, remote);
      const merged = threeWay(me.base, toRows(me.ws), remote);
      const { upserts, deletes, changes } = diffRows(merged, remote);
      if (changes) assert.equal((await call('push', { rev: pulled.rev, upserts, deletes })).error, undefined);
      me.ws = fromRows(merged, me.ws);
      me.base = merged;
      return true;
    },
    collect: async (tried) => Object.values(toRows(me.ws).Photos)
      .filter((p) => !p.drive_file_id && !tried.has(p.photo_key)).map((p) => ({ key: p.photo_key })),
    async upload(photo, n, total) {
      me.sent.push(`${n}/${total}`);
      const result = await upload(photo, me);
      if (result === 'done') {
        me.ws = withDriveFiles(me.ws, photo.key, { driveFileId: 'D-' + photo.key[0], previewFileId: 'P-' + photo.key[0] });
      }
      return result;
    },
    hasNewRecords: () => TABLE_NAMES.some((t) => t !== 'Photos' && !sameRows({ ...me.base, [t]: toRows(me.ws)[t] }, me.base)),
  });
  return me;
}

test('照片上傳卡住（手機鎖屏、切走）時，單品紀錄已經在試算表', async () => {
  let started;
  const uploading = new Promise((resolve) => { started = resolve; });
  const me = await phone([coat(1, 'a', 'b')], () => { started(); return new Promise(() => {}); });
  void me.sync();
  await uploading;
  const cloud = await me.cloud();
  assert.equal(cloud.Items['ITM-1'].name, '外套1');
  assert.equal(Object.keys(cloud.Photos).length, 2);
  assert.equal(cloud.Photos['PH-10'].drive_file_id, '');
});

test('照片傳完後，檔案編號補進試算表', async () => {
  const me = await phone([coat(1, 'a', 'b')], async () => 'done');
  assert.equal(await me.sync(), true);
  const { Photos } = await me.cloud();
  assert.deepEqual([Photos['PH-10'].drive_file_id, Photos['PH-11'].preview_file_id], ['D-a', 'P-b']);
  assert.deepEqual([me.exchanges, me.sent], [2, ['1/2', '2/2']]);
});

test('上傳失敗就先停，已傳完的照片編號仍寫上雲端', async () => {
  const me = await phone([coat(1, 'a', 'b', 'c')], async ({ key }) => (key === hex('b') ? 'failed' : 'done'));
  await me.sync();
  const { Photos } = await me.cloud();
  assert.deepEqual(['PH-10', 'PH-11', 'PH-12'].map((id) => Photos[id].drive_file_id), ['D-a', '', '']);
  assert.equal(me.sent.length, 2);
});

test('上傳期間又入庫一件：先寫紀錄再繼續傳，每張只傳一次；沒地方放照片時不會一直重試', async () => {
  let seen;
  const me = await phone([coat(1, 'a', 'b')], async ({ key }, self) => {
    if (key === hex('a')) self.ws = { ...self.ws, items: [coat(2, 'c'), ...self.ws.items] };
    else seen ??= Object.keys((await self.cloud()).Items).sort();
    return 'done';
  });
  await me.sync();
  assert.deepEqual(seen, ['ITM-1', 'ITM-2']);
  assert.equal(me.sent.length, 3);
  assert.ok(Object.values((await me.cloud()).Photos).every((p) => p.drive_file_id));

  const unlinked = await phone([coat(1, 'a', 'b')], async () => 'skip');
  await unlinked.sync();
  assert.deepEqual([unlinked.exchanges, unlinked.sent.length], [1, 2]);
});

test('雲端少掉大半資料時先停，不上傳照片', async () => {
  const calls = [];
  const done = await recordsThenPhotos({
    exchange: async () => false, collect: async () => calls.push('collect'), upload: async () => calls.push('upload'), hasNewRecords: () => false,
  });
  assert.deepEqual([done, calls], [false, []]);
});

test('同步途中剛入庫、還沒換成內容編號的照片，重建衣櫃後仍找得到', () => {
  const item = coat(1, 'a');
  item.photos[0].url = 'idb:5f0c7a52-1d7e-4c56-9d0e-0a6f3f1f2b11';
  const bundled = { ...coat(2, 'b') };
  bundled.photos[0].url = 'images/beige-jacket.jpg';
  const back = fromRows(toRows({ ...emptyWorkspace(), items: [item, bundled] }), emptyWorkspace());
  const url = (id) => back.items.find((i) => i.itemId === id).photos[0].url;
  assert.deepEqual([url('ITM-1'), url('ITM-2')], [item.photos[0].url, 'images/beige-jacket.jpg']);
});
