import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createBackend } from './support/fake-cloud.mjs';
import { TABLES } from '../supabase/functions/outfit-sync/handler.js';
import { COLUMNS, emptyRows, fromRows, indexRows, sameRows, toRows } from '../src/cloud/rows.ts';
import { diffRows, forgetMissing, replaceValues, resolveCollisions, suspiciousLoss, threeWay } from '../src/cloud/merge.ts';
import { login, session } from '../src/cloud/client.ts';
import { demoWorkspace, emptyWorkspace } from '../src/state/workspace.ts';

const hex = (c) => c.repeat(64);
const item = (n, key, over = {}) => ({
  itemId: `ITM-${n}`, name: `單品${n}`, category: '上衣', color: '白', colorHex: '#ffffff', fit: '', brand: '',
  size: '', material: '', location: '', ownershipStatus: '已擁有', wearStatus: '可穿', mainPhotoId: `PH-${n}`,
  photos: [{ photoId: `PH-${n}`, entityType: 'item', entityId: `ITM-${n}`, url: `idb:${hex(key)}`, originalFilename: 'a.jpg', mimeType: 'image/jpeg', role: '主圖' }],
  tags: [], wearCount: 0, ...over,
});
const closet = (...items) => ({ ...emptyWorkspace(), items });
const ready = async () => {
  const b = createBackend();
  const access = await b.login();
  return { ...b, access, call: (action, body = {}) => b.raw({ ...body, action }, access) };
};
/** 一台裝置同步一次（不含照片檔），和 useCloudSync 走同一組函式。 */
const syncDevice = async (b, device) => {
  const pulled = await b.call('pull');
  const remote = indexRows(pulled.tables);
  device.ws = resolveCollisions(device.ws, device.base, remote);
  const merged = threeWay(device.base, toRows(device.ws), remote);
  const { upserts, deletes, changes } = diffRows(merged, remote);
  if (changes) {
    const r = await b.call('push', { rev: pulled.rev, upserts, deletes });
    assert.equal(r.error, undefined, r.message);
  }
  device.ws = fromRows(merged, device.ws);
  device.base = merged;
  return changes;
};
const device = (ws = emptyWorkspace()) => ({ ws, base: emptyRows() });

test('前後端欄位一致', () => {
  assert.deepEqual(TABLES, Object.fromEntries(Object.entries(COLUMNS).map(([k, v]) => [k, [...v]])));
});

test('衣櫃轉成表格再轉回來，內容不變', () => {
  const rows = toRows(demoWorkspace());
  assert.ok(sameRows(rows, toRows(fromRows(rows, emptyWorkspace()))));
});

test('評價、靈感場合、實穿的搭配名稱與清單外單品也會同步', () => {
  const like = { sentiment: 'like', reasons: ['顯瘦'], note: '再穿' };
  const ws = {
    ...closet(item(1, 'a', { feedback: like })),
    inspirations: [{ inspirationId: 'INS-1', title: '靈感', sourceName: '', sourceUrl: '', tags: [], notes: '', occasion: '商務會議', mainPhotoId: '', photos: [], createdAt: '2026-12-01', linkedOutfitCount: 0 }],
    savedOutfits: [{ outfitId: 'OUT-1', title: '週一', occasion: '上班', createdAt: '2026-12-01', sourceGroup: 'my_wardrobe', slots: [], notes: '', wearCount: 1, feedback: { sentiment: 'dislike', reasons: ['太熱'] } }],
    wearLogs: [{ wearId: 'WEAR-1', outfitId: 'OUT-1', outfitTitle: '週一', date: '2026-12-02', occasion: '上班', comfort: '舒適', notes: '', itemIds: ['ITM-1'], unlistedItems: ['借來的圍巾'] }],
  };
  const back = fromRows(toRows(ws), emptyWorkspace());
  assert.deepEqual(back.items[0].feedback, like);
  assert.equal(back.inspirations[0].occasion, '商務會議');
  assert.deepEqual(back.savedOutfits[0].feedback, { sentiment: 'dislike', reasons: ['太熱'] });
  assert.equal(back.wearLogs[0].outfitTitle, '週一');
  assert.deepEqual(back.wearLogs[0].unlistedItems, ['借來的圍巾']);
  assert.ok(sameRows(toRows(back), toRows(ws)));
});

test('權限：沒登入、憑證無效回 401；同專案其他帳號回 403；錯誤訊息不含金鑰', async () => {
  const b = await ready();
  for (const access of [undefined, 'x']) {
    const r = await b.raw({ action: 'pull' }, access);
    assert.deepEqual([r.status, r.error], [401, 'auth']);
  }
  const other = await b.login('other@project.test', 'other-password');
  for (const action of ['open', 'pull', 'push', 'putPhoto', 'getPhotos']) {
    const r = await b.raw({ action }, other);
    assert.deepEqual([r.status, r.error], [403, 'forbidden']);
  }
  assert.equal((await b.call('constructor')).error, 'bad_request');
  b.env.OUTFIT_SPREADSHEET_ID = 'NOT_SHARED';
  const denied = await b.call('open');
  assert.match(denied.message, /編輯者/);
  assert.ok(!JSON.stringify(denied).includes('PRIVATE'));
});

test('前端：密碼直接登入 Supabase Auth，憑證到期自動換新並存下，換不了就要求重新登入', async (t) => {
  const b = createBackend();
  t.mock.method(globalThis, 'fetch', b.browserFetch);
  await assert.rejects(login('nope'), { code: 'password' });
  const first = await login('correct-horse');
  assert.equal(first.name, 'Outfit-Frank');
  const renewed = [];
  const api = session(first, (next) => renewed.push(next));
  await api.pull();
  assert.equal(renewed.length, 0);
  b.state.sessions[0].access = 'expired';
  await api.pull();
  assert.equal(renewed.length, 1);
  assert.notEqual(renewed[0].refresh, first.refresh);
  await api.logout();
  b.state.sessions = [];
  await assert.rejects(api.pull(), { code: 'auth' });
});

test('前端：沒有 Outfit 權限的帳號登入時就擋下', async (t) => {
  const b = createBackend();
  b.state.users['frank@outfit.local'].app_metadata = {};
  t.mock.method(globalThis, 'fetch', b.browserFetch);
  await assert.rejects(login('correct-horse'), { code: 'forbidden' });
});

test('兩台同時寫入只有一台成功，另一台重新比對後補上', async () => {
  const b = await ready();
  const pc = device(closet(item('0001', 'a')));
  const phone = device(closet(item('0002', 'b')));
  await b.call('pull');
  const { rev } = await b.call('pull');
  const { upserts, deletes } = diffRows(toRows(phone.ws), emptyRows());
  b.state.beforeWrite = () => syncDevice(b, pc);
  assert.equal((await b.call('push', { rev, upserts, deletes })).error, 'conflict');
  assert.deepEqual((await b.call('pull')).tables.Items.map((r) => r.item_id), ['ITM-0001']);
  await syncDevice(b, phone);
  assert.equal((await b.call('pull')).tables.Items.length, 2);
  assert.equal(b.state.named.length, 1);
});

test('像公式、數字或日期的文字原樣存回；使用者原有分頁與右側欄位不動', async () => {
  const b = await ready();
  const names = ['=1+1', '+886', '-5', "'引號", '@home', '007', '2026-12-08', '第一行\n第二行', '"雙引號"'];
  const a = device(closet(...names.map((name, i) => item(`000${i + 1}`, String(i + 1), { name }))));
  await syncDevice(b, a);
  b.sheet('Items').cells[1][20] = '我的備註';
  const c = device();
  await syncDevice(b, c);
  assert.deepEqual(c.ws.items.map((i) => i.name).sort(), [...names].sort());
  a.ws = closet(...a.ws.items.map((i) => ({ ...i, brand: 'X' })));
  await syncDevice(b, a);
  assert.equal(b.sheet('Items').cells[1][20], '我的備註');
  assert.equal(b.state.sheets[0].title, '工作表1');
});

test('兩台離線各自新增同編號：兩件都留下，引用跟著改', async () => {
  const b = await ready();
  const pc = device(closet(item('0001', 'a')));
  const phone = device({
    ...closet(item('0001', 'b', { name: '手機的' })),
    wearLogs: [{ wearId: 'WEAR-0001', date: '2026-12-08', occasion: '', comfort: '舒適', notes: '', itemIds: ['ITM-0001'], itemNames: { 'ITM-0001': '手機的' } }],
    constraints: [{ itemId: 'ITM-0001', role: 'must' }],
  });
  await syncDevice(b, pc);
  await syncDevice(b, phone);
  await syncDevice(b, pc);
  assert.equal(pc.ws.items.length, 2);
  const mine = phone.ws.items.find((i) => i.name === '手機的');
  assert.equal(mine.itemId, 'ITM-0002');
  assert.equal(mine.photos[0].url, `idb:${hex('b')}`);
  assert.deepEqual(phone.ws.wearLogs[0].itemIds, ['ITM-0002']);
  assert.deepEqual(phone.ws.wearLogs[0].itemNames, { 'ITM-0002': '手機的' });
  assert.equal(phone.ws.constraints[0].itemId, 'ITM-0002');
  assert.ok(sameRows(toRows(pc.ws), toRows(phone.ws)));
  assert.equal((await syncDevice(b, pc)) + (await syncDevice(b, phone)), 0, '同步完不會一直重寫');
});

test('兩台改同一件：不同欄位都保留、穿著次數相加；刪除與修改相撞時保留單品和照片', async () => {
  const b = await ready();
  const pc = device(closet(item('0001', 'a', { wearCount: 3 }), item('0002', 'b'), item('0003', 'c')));
  await syncDevice(b, pc);
  const phone = device();
  await syncDevice(b, phone);
  const edit = (d, id, patch) => (d.ws = { ...d.ws, items: d.ws.items.map((i) => (i.itemId === id ? { ...i, ...patch } : i)) });
  edit(pc, 'ITM-0001', { brand: 'COS', wearCount: 4 });
  edit(phone, 'ITM-0001', { size: 'M', wearCount: 4 });
  pc.ws = { ...pc.ws, items: pc.ws.items.filter((i) => i.itemId === 'ITM-0001') };
  edit(phone, 'ITM-0002', { name: '改過的' });
  await syncDevice(b, pc);
  await syncDevice(b, phone);
  await syncDevice(b, pc);
  for (const d of [pc, phone]) {
    assert.deepEqual(d.ws.items.map((i) => i.itemId), ['ITM-0002', 'ITM-0001']);
    const one = d.ws.items[1];
    assert.deepEqual([one.brand, one.size, one.wearCount], ['COS', 'M', 5]);
    assert.equal(d.ws.items[0].photos.length, 1);
  }
});

test('舊版本不能覆蓋新資料；重試不會重複', async () => {
  const b = await ready();
  const { rev } = await b.call('pull');
  const { upserts, deletes } = diffRows(toRows(closet(item('0001', 'a'))), emptyRows());
  assert.ok((await b.call('push', { rev, upserts, deletes })).rev);
  assert.equal((await b.call('push', { rev, upserts, deletes })).error, 'conflict');
  assert.equal((await b.call('pull')).tables.Items.length, 1);
});

test('試算表被清空時能察覺，並可從裝置補回', async () => {
  const b = await ready();
  const pc = device(closet(item('0001', 'a'), item('0002', 'b')));
  await syncDevice(b, pc);
  b.sheet('Items').cells.length = 1;
  const remote = indexRows((await b.call('pull')).tables);
  assert.equal(suspiciousLoss(pc.base, toRows(pc.ws), remote), 2);
  pc.base = forgetMissing(pc.base, remote);
  await syncDevice(b, pc);
  assert.equal((await b.call('pull')).tables.Items.length, 2);
});

test('全部刪光也能寫入；標題列被改時停下來', async () => {
  const b = await ready();
  const pc = device(closet(...Array.from({ length: 30 }, (_, i) => item(String(i + 1).padStart(4, '0'), (i % 16).toString(16)))));
  await syncDevice(b, pc);
  pc.ws = emptyWorkspace();
  await syncDevice(b, pc);
  assert.equal((await b.call('pull')).tables.Items.length, 0);
  b.sheet('Items').cells[0][1] = '名稱';
  assert.equal((await b.call('pull')).error, 'header');
});

test('照片：內容與編號相符才收，重傳不重複，沒有的照片回空值', async () => {
  const b = await ready();
  assert.deepEqual((await b.call('pull')).photos, []);
  const bytes = Buffer.from('jpeg');
  const key = crypto.createHash('sha256').update(bytes).digest('hex');
  const data = bytes.toString('base64');
  assert.equal((await b.call('putPhoto', { key: hex('a'), data })).error, 'bad_request');
  assert.equal((await b.call('putPhoto', { key, data })).ok, true);
  assert.equal((await b.call('putPhoto', { key, data })).ok, true);
  assert.deepEqual((await b.call('pull')).photos, [key]);
  assert.deepEqual((await b.call('getPhotos', { keys: [key, hex('f'), '../x'] })).photos, { [key]: data, [hex('f')]: null });
});

test('改編號只換完整相符的值', () => {
  const ws = { ...emptyWorkspace(), occasion: '說到 ITM-0001 "x"', selectedProposalId: 'ITM-0001' };
  const out = replaceValues(ws, new Map([['ITM-0001', 'ITM-0002']]));
  assert.deepEqual([out.occasion, out.selectedProposalId], ['說到 ITM-0001 "x"', 'ITM-0002']);
});
