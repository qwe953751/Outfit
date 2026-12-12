import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createBackend } from './support/fake-cloud.mjs';
import { TABLES } from '../supabase/functions/outfit-sync/handler.js';
import { COLUMNS, emptyRows, fromRows, indexRows, sameRows, toRows } from '../src/cloud/rows.ts';
import { diffRows, forgetMissing, replaceValues, resolveCollisions, suspiciousLoss, threeWay } from '../src/cloud/merge.ts';
import { OPEN_SIGNUP_LIMIT } from '../supabase/functions/outfit-sync/handler.js';
import { CloudError, directory, login, lostLogin, register, session, SUPABASE } from '../src/cloud/client.ts';
import { applyMe, forget, needsLogin, setSheet, signIn, signOut, switcherRows } from '../src/cloud/account.ts';
import { demoWorkspace, emptyWorkspace, hasDemoContent, initialAppData } from '../src/state/workspace.ts';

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
/** 模擬瀏覽器裡存憑證的地方（IndexedDB）；同一個瀏覽器的分頁共用一份。 */
const tokenStore = (tokens) => {
  const store = {
    tokens: { access: tokens.access, refresh: tokens.refresh },
    saved: 0,
    load: async () => store.tokens,
    save: async (next) => {
      store.tokens = next;
      store.saved++;
    },
  };
  return store;
};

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
  await assert.rejects(login('frank@outfit.local', 'nope'), { code: 'password' });
  const first = await login('frank@outfit.local', 'correct-horse');
  assert.deepEqual([first.name, first.role, first.sheetUrl], ['Frank', 'owner', 'https://docs.google.com/spreadsheets/d/BOOK/edit']);
  const store = tokenStore(first);
  const api = session(first, store);
  await api.pull();
  assert.equal(store.saved, 0);
  b.state.sessions[0].access = 'expired';
  await api.pull();
  assert.equal(store.saved, 1);
  assert.notEqual(store.tokens.refresh, first.refresh);
  await api.logout();
  b.state.sessions = [];
  const lost = await api.pull().catch((e) => e);
  assert.equal(lost.code, 'auth');
  assert.match(lostLogin(lost), /登入已失效/);
});

test('前端：重新整理後用存著的憑證自動登入，不用再輸入密碼', async (t) => {
  const b = createBackend();
  t.mock.method(globalThis, 'fetch', b.browserFetch);
  const first = await login('frank@outfit.local', 'correct-horse');
  const store = tokenStore(first);
  await session(first, store).pull();
  // 過了一小時才重新整理：憑證過期，用 refresh token 換新後照常同步。
  b.state.sessions[0].access = 'expired';
  const reloaded = await session(store.tokens, store).pull();
  assert.equal(reloaded.name, 'Outfit-Frank');
  assert.equal(store.saved, 1);
  // 再重新整理一次，用剛存下的新憑證，不必再換。
  await session(store.tokens, store).pull();
  assert.equal(store.saved, 1);
});

test('前端：兩個分頁同時換憑證只換一次，不會被 Supabase 當成重複使用而整個登出', async (t) => {
  const b = createBackend();
  t.mock.method(globalThis, 'fetch', b.browserFetch);
  const first = await login('frank@outfit.local', 'correct-horse');
  const store = tokenStore(first);
  b.state.sessions[0].access = 'expired';
  const [a, c] = await Promise.all([session(first, store).pull(), session(first, store).pull()]);
  assert.equal(a.name, 'Outfit-Frank');
  assert.equal(c.name, 'Outfit-Frank');
  assert.equal(store.saved, 1);
  assert.equal(b.state.sessions.length, 1);
  // 對照組：不看存著的憑證、拿舊的 refresh token 再換一次，整個登入就作廢。
  const res = await b.browserFetch('https://project.test/auth/v1/token?grant_type=refresh_token', {
    method: 'POST',
    headers: { apikey: SUPABASE.publishableKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ refresh_token: first.refresh }),
  });
  assert.equal((await res.json()).error_code, 'refresh_token_already_used');
  assert.equal(b.state.sessions.length, 0);
  await assert.rejects(session(store.tokens, store).pull(), { code: 'auth' });
});

test('前端：別的分頁存的憑證也過期時，再真的換一次', async (t) => {
  const b = createBackend();
  t.mock.method(globalThis, 'fetch', b.browserFetch);
  const first = await login('frank@outfit.local', 'correct-horse');
  const store = tokenStore(first);
  await session(first, store).pull();
  b.state.sessions[0].access = 'expired';
  await session(first, store).pull();
  const other = { ...store.tokens };
  // 這個分頁還拿著最早的憑證；存著的（別的分頁換的）access 也過期了。
  b.state.sessions[0].access = 'expired-again';
  const result = await session(first, store).pull();
  assert.equal(result.name, 'Outfit-Frank');
  assert.notEqual(store.tokens.refresh, other.refresh);
  assert.equal(b.state.sessions.length, 1);
});

test('前端：權限被拿掉要重新登入；斷線或伺服器問題保留登入', async (t) => {
  const b = createBackend();
  t.mock.method(globalThis, 'fetch', b.browserFetch);
  const first = await login('frank@outfit.local', 'correct-horse');
  b.state.users['frank@outfit.local'].app_metadata = {};
  const denied = await session(first, tokenStore(first)).pull().catch((e) => e);
  assert.equal(denied.code, 'forbidden');
  assert.match(lostLogin(denied), /沒有 Outfit 的使用權限/);
  assert.equal(lostLogin(new CloudError('network', '連不到雲端')), undefined);
  assert.equal(lostLogin(new CloudError('server', '登入服務暫時無法使用')), undefined);
  assert.equal(lostLogin(new Error('其他')), undefined);
});

test('前端：用帳號（不用打 @outfit.local）和密碼登入；帳號錯或沒有 Outfit 權限都擋下', async (t) => {
  const b = createBackend();
  b.addUser('amy@outfit.local', 'amy-pass', { outfit_access: 'member' }, { outfit_name: 'Amy' });
  t.mock.method(globalThis, 'fetch', b.browserFetch);
  const amy = await login(' Amy ', 'amy-pass');
  assert.deepEqual([amy.email, amy.name, amy.role, amy.sheetUrl], ['amy@outfit.local', 'Amy', 'member', '']);
  assert.equal(amy.serviceAccount, 'robot@google.test');
  await assert.rejects(login('amy', 'correct-horse'), { code: 'password', message: '帳號或密碼不對' });
  await assert.rejects(login('other@project.test', 'other-password'), { code: 'forbidden' });
  // 只有管理者能做的事被拒絕時，不是登入失效，不會把人登出。
  const denied = await session(amy).listUsers().catch((e) => e);
  assert.equal(denied.code, 'denied');
  assert.equal(lostLogin(denied), undefined);
});

test('註冊：訪客能建立帳號，滿 10 個後只有管理者能新增；帳號格式、密碼長度、重複都擋下', async (t) => {
  const b = createBackend();
  t.mock.method(globalThis, 'fetch', b.browserFetch);
  await assert.rejects(register({ account: 'a!', password: 'secret1', name: '' }), { code: 'bad_request', message: /英文字母或數字/ });
  await assert.rejects(register({ account: 'amy', password: '123', name: '' }), { code: 'bad_request', message: /至少 6/ });
  await register({ account: 'Amy', password: 'secret1', name: 'Amy 的衣櫃' });
  assert.deepEqual(b.state.users['amy@outfit.local'].app_metadata, { outfit_access: 'member' });
  assert.equal(b.state.users['amy@outfit.local'].user_metadata.outfit_name, 'Amy 的衣櫃');
  await assert.rejects(register({ account: 'amy', password: 'secret1', name: '' }), { code: 'taken' });
  // Frank、amy 加上 8 個，共 10 個 Outfit 帳號；同專案沒有 Outfit 權限的帳號不算。
  for (let i = 0; i < OPEN_SIGNUP_LIMIT - 2; i++) await register({ account: `user${i}`, password: 'secret1', name: '' });
  await assert.rejects(register({ account: 'late', password: 'secret1', name: '' }), { code: 'full', message: /管理者 Frank/ });
  // 已登入的一般使用者也一樣；管理者可以。
  const amy = await login('amy', 'secret1');
  await assert.rejects(session(amy).register({ account: 'late', password: 'secret1', name: '' }), { code: 'full' });
  const frank = await login('frank', 'correct-horse');
  await session(frank).register({ account: 'late', password: 'secret1', name: '' });
  assert.ok(b.state.users['late@outfit.local']);
});

test('帳號清單：不用登入就能讀，只有顯示名稱、帳號與角色，管理者排第一；沒有 Outfit 權限的帳號不列', async (t) => {
  const b = createBackend();
  t.mock.method(globalThis, 'fetch', b.browserFetch);
  b.addUser('amy@outfit.local', 'amy-pass', { outfit_access: 'member', outfit_sheet: 'AMY_SECRET_BOOK' }, { outfit_name: 'Amy' });
  await register({ account: 'ben', password: 'secret1', name: '' });
  const users = await directory();
  assert.deepEqual(users, [
    { account: 'frank', name: 'Frank', role: 'owner' },
    { account: 'amy', name: 'Amy', role: 'member' },
    { account: 'ben', name: 'ben', role: 'member' },
  ]);
  assert.doesNotMatch(JSON.stringify(users), /AMY_SECRET_BOOK|other@project|@outfit\.local|"id"/);
  // 登入中呼叫也一樣能讀；帶了無效憑證則照常擋下。
  const amy = await login('amy', 'amy-pass');
  assert.equal((await b.raw({ action: 'directory' }, amy.access)).users.length, 3);
  assert.equal((await b.raw({ action: 'directory' }, 'bad-token')).status, 401);
});

test('切換畫面清單：列出訪客和每個帳號（沒在這台登入過的也有），目前使用者排第一，別人只顯示帳號', () => {
  const result = (email, over = {}) => ({
    access: `a-${email}`, refresh: `r-${email}`, email, account: email.split('@')[0], name: email.split('@')[0],
    role: 'member', sheetUrl: '', serviceAccount: '', ...over,
  });
  const dir = [
    { account: 'frank', name: 'Frank', role: 'owner' },
    { account: 'amy', name: 'Amy', role: 'member' },
  ];
  // 全新手機：只有訪客，清單裡的帳號全部列出，點了只要輸入密碼。
  let data = initialAppData();
  let rows = switcherRows(data.profiles, data.workspaces, data.currentUserId, data.cloud ?? {}, dir);
  assert.deepEqual(rows.map((r) => [r.name, r.isCurrent, r.email ?? '', r.detail]), [
    ['訪客', true, '', '不用密碼 · 只存在這台 · 11 件單品'],
    ['Frank', false, 'frank@outfit.local', '帳號 frank'],
    ['Amy', false, 'amy@outfit.local', '帳號 amy'],
  ]);
  // 讀不到清單時只列這台記得的。
  assert.deepEqual(switcherRows(data.profiles, data.workspaces, data.currentUserId, {}, null).map((r) => r.name), ['訪客']);
  // Amy 在這台登入後：她排第一、沿用本機名稱、不重複出現；登出的 Frank 不顯示件數。
  data = signIn(data, result('amy@outfit.local', { name: 'Amy' }));
  rows = switcherRows(data.profiles, data.workspaces, data.currentUserId, data.cloud ?? {}, dir);
  assert.deepEqual(rows.map((r) => [r.name, r.isCurrent]), [['Amy', true], ['訪客', false], ['Frank', false]]);
  assert.match(rows[0].detail, /^帳號 amy · \d+ 件單品 · 只存在這台$/);
  assert.equal(rows[2].role, 'owner');
  // 這台記得、但清單已經沒有的帳號（被刪了）仍列出，登入時會看到原因。
  rows = switcherRows(data.profiles, data.workspaces, data.currentUserId, data.cloud ?? {}, [dir[0]]);
  assert.deepEqual(rows.map((r) => r.name), ['Amy', '訪客', 'Frank']);
});

test('註冊時填的試算表：打不開就不建立帳號；打得開就存進帳號設定並建好分頁', async (t) => {
  const b = createBackend();
  t.mock.method(globalThis, 'fetch', b.browserFetch);
  const shut = await register({ account: 'amy', password: 'secret1', name: '', sheet: 'https://docs.google.com/spreadsheets/d/NOT_SHARED_BOOK_ID_123/edit' }).catch((e) => e);
  assert.match(shut.message, /robot@google\.test.*編輯者/);
  assert.equal(b.state.users['amy@outfit.local'], undefined);
  b.addBook('AMY_BOOK_ID_0000000000', 'Outfit-Amy');
  await register({ account: 'amy', password: 'secret1', name: '', sheet: 'https://docs.google.com/spreadsheets/d/AMY_BOOK_ID_0000000000/edit#gid=0' });
  assert.equal(b.state.users['amy@outfit.local'].app_metadata.outfit_sheet, 'AMY_BOOK_ID_0000000000');
  assert.ok(b.state.books.AMY_BOOK_ID_0000000000.sheets.some((s) => s.title === 'Items'));
  const amy = await login('amy', 'secret1');
  assert.equal(amy.sheetUrl, 'https://docs.google.com/spreadsheets/d/AMY_BOOK_ID_0000000000/edit');
});

test('每個帳號各自的試算表與照片：互相看不到；沒綁定就不同步；綁定與解除存在帳號裡', async (t) => {
  const b = createBackend();
  t.mock.method(globalThis, 'fetch', b.browserFetch);
  b.addBook('AMYBOOK', 'Outfit-Amy');
  const amyId = b.addUser('amy@outfit.local', 'secret1', { outfit_access: 'member', outfit_sheet: 'AMYBOOK' });
  b.addUser('ben@outfit.local', 'secret1', { outfit_access: 'member' });
  const frank = session(await login('frank', 'correct-horse'));
  const amy = session(await login('amy', 'secret1'));
  const ben = session(await login('ben', 'secret1'));

  const mine = { ...emptyRows(), Items: { 'ITM-1': { ...toRows(closet(item(1, 'a'))).Items['ITM-1'] } } };
  const pulled = await amy.pull();
  assert.equal(pulled.name, 'Outfit-Amy');
  await amy.push({ rev: pulled.rev, upserts: { Items: Object.values(mine.Items) }, deletes: {} });
  const bytes = Buffer.from('amy photo');
  const key = crypto.createHash('sha256').update(bytes).digest('hex');
  await amy.putPhoto(key, bytes.toString('base64'));
  assert.ok(b.state.photos.has(`${amyId}/${key}.jpg`));
  assert.deepEqual((await amy.pull()).photos, [key]);
  // Frank 的試算表和照片不受影響，也看不到 Amy 的照片。
  const franks = await frank.pull();
  assert.deepEqual([franks.name, franks.tables.Items.length, franks.photos], ['Outfit-Frank', 0, []]);
  assert.deepEqual((await frank.getPhotos([key])).photos, { [key]: null });
  // 沒綁定試算表的帳號：能登入，但不同步。
  assert.equal((await ben.me()).sheetUrl, '');
  await assert.rejects(ben.pull(), { code: 'unbound' });
  // 綁定後存在帳號設定，換裝置登入也知道；解除後清空。
  b.addBook('BENBOOK_0000000000000000', 'Outfit-Ben');
  await assert.rejects(ben.bindSheet('https://docs.google.com/spreadsheets/d/NOPE_000000000000000000/edit'), { message: /編輯者/ });
  assert.deepEqual(await ben.bindSheet('https://docs.google.com/spreadsheets/d/BENBOOK_0000000000000000/edit'), {
    name: 'Outfit-Ben',
    sheetUrl: 'https://docs.google.com/spreadsheets/d/BENBOOK_0000000000000000/edit',
  });
  assert.equal((await login('ben', 'secret1')).sheetUrl, 'https://docs.google.com/spreadsheets/d/BENBOOK_0000000000000000/edit');
  await ben.unbindSheet();
  assert.equal((await ben.me()).sheetUrl, '');
  // Frank 解除後也不會再退回原本的試算表。
  await frank.unbindSheet();
  await assert.rejects(frank.pull(), { code: 'unbound' });
});

test('刪除帳號：自己刪要再輸入密碼，照片一起刪；管理者能刪別人、改密碼，但不能刪自己', async (t) => {
  const b = createBackend();
  t.mock.method(globalThis, 'fetch', b.browserFetch);
  b.addBook('AMYBOOK', 'Outfit-Amy');
  const amyId = b.addUser('amy@outfit.local', 'secret1', { outfit_access: 'member', outfit_sheet: 'AMYBOOK' });
  const benId = b.addUser('ben@outfit.local', 'secret1', { outfit_access: 'member' });
  const frank = session(await login('frank', 'correct-horse'));
  const amy = session(await login('amy', 'secret1'));
  const bytes = Buffer.from('amy photo');
  const key = crypto.createHash('sha256').update(bytes).digest('hex');
  await amy.putPhoto(key, bytes.toString('base64'));
  await frank.putPhoto(key, bytes.toString('base64'));

  await assert.rejects(amy.deleteAccount('wrong-pass'), { code: 'password' });
  assert.ok(b.state.users['amy@outfit.local']);
  await amy.deleteAccount('secret1');
  assert.equal(b.state.users['amy@outfit.local'], undefined);
  assert.deepEqual([...b.state.photos.keys()], [`${key}.jpg`]);
  await assert.rejects(login('amy', 'secret1'), { code: 'password' });
  await assert.rejects(amy.pull(), { code: 'auth' });

  await assert.rejects(frank.deleteAccount('correct-horse'), { code: 'denied' });
  const { users, limit } = await frank.listUsers();
  assert.equal(limit, OPEN_SIGNUP_LIMIT);
  assert.deepEqual(users.map((u) => [u.account, u.role, u.sheet]), [['frank', 'owner', true], ['ben', 'member', false]]);
  // 改密碼：舊密碼不能用，已登入的裝置要重新登入。
  const benLogin = session(await login('ben', 'secret1'));
  await frank.setPassword(benId, 'new-secret');
  await assert.rejects(benLogin.me(), { code: 'auth' });
  await login('ben', 'new-secret');
  await assert.rejects(frank.setPassword(benId, '123'), { message: /至少 6/ });
  await assert.rejects(frank.deleteUser(users[0].id), { code: 'denied' });
  await frank.deleteUser(benId);
  assert.equal(b.state.users['ben@outfit.local'], undefined);
});

test('這台的使用者：一次只有一個帳號登入中，切換要密碼；沒綁定從示範資料開始；刪帳號回到訪客', () => {
  const result = (email, over = {}) => ({
    access: `a-${email}`, refresh: `r-${email}`, email, account: email.split('@')[0], name: email.split('@')[0],
    role: 'member', sheetUrl: '', serviceAccount: '', ...over,
  });
  let data = initialAppData();
  assert.equal(data.currentUserId, 'USR-GUEST');
  assert.equal(needsLogin(data), false);
  // 第一次在這台登入沒綁定的帳號：新增一位使用者，從示範資料開始。
  data = signIn(data, result('amy@outfit.local'));
  const amy = data.currentUserId;
  assert.notEqual(amy, 'USR-GUEST');
  assert.equal(hasDemoContent(data.workspaces[amy]), true);
  // 換登入 Frank（有綁定試算表）：空衣櫃等同步；Amy 被登出，切回去要再輸入密碼。
  data = signIn(data, result('frank@outfit.local', { name: 'Frank', role: 'owner', sheetUrl: 'https://docs.google.com/spreadsheets/d/BOOK/edit' }));
  const frank = data.currentUserId;
  assert.equal(hasDemoContent(data.workspaces[frank]), false);
  assert.equal(data.cloud[amy].loginId, '');
  assert.equal(data.cloud[amy].access, '');
  assert.ok(data.cloud[frank].loginId);
  // Amy 再登入：還是同一位使用者（不分大小寫），衣櫃還在。
  data = signIn(data, result('AMY@outfit.local'));
  assert.equal(data.currentUserId, amy);
  assert.equal(data.cloud[frank].loginId, '');
  assert.equal(data.profiles.length, 3);
  // Amy 綁定試算表：示範資料移除、從頭比對；同一份再問一次不重來。
  data = setSheet(data, amy, { name: 'Outfit-Amy', sheetUrl: 'https://docs.google.com/spreadsheets/d/AMYBOOK/edit' });
  assert.equal(hasDemoContent(data.workspaces[amy]), false);
  const base = { ...emptyRows(), Items: { 'ITM-1': { item_id: 'ITM-1' } } };
  data = { ...data, cloud: { ...data.cloud, [amy]: { ...data.cloud[amy], base } } };
  const me = { ...result('amy@outfit.local'), sheetUrl: 'https://docs.google.com/spreadsheets/d/AMYBOOK/edit?usp=sharing' };
  assert.equal(applyMe(data, amy, me).cloud[amy].base, base);
  assert.notEqual(applyMe(data, amy, { ...me, sheetUrl: 'https://docs.google.com/spreadsheets/d/OTHER/edit' }).cloud[amy].base, base);
  // 登入失效：目前使用者要重新登入；訪客不用。
  const lost = { ...data, cloud: { ...data.cloud, [amy]: { ...data.cloud[amy], loginId: '' } } };
  assert.equal(needsLogin(lost), true);
  // 登出：回到訪客，資料留在這台。
  const out = signOut(data);
  assert.equal(out.currentUserId, 'USR-GUEST');
  assert.ok(Object.values(out.cloud).every((l) => !l.loginId));
  assert.equal(out.workspaces[amy], data.workspaces[amy]);
  // 刪帳號：這位使用者和他在這台的資料一起移除，回到訪客。
  const gone = forget(data, amy);
  assert.equal(gone.currentUserId, 'USR-GUEST');
  assert.equal(gone.workspaces[amy], undefined);
  assert.equal(gone.cloud[amy], undefined);
  assert.deepEqual(gone.profiles.map((p) => p.profileId), ['USR-GUEST', frank]);
});

test('前端：沒有 Outfit 權限的帳號登入時就擋下', async (t) => {
  const b = createBackend();
  b.state.users['frank@outfit.local'].app_metadata = {};
  t.mock.method(globalThis, 'fetch', b.browserFetch);
  await assert.rejects(login('frank@outfit.local', 'correct-horse'), { code: 'forbidden' });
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
