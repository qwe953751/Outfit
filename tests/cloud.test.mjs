import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createBackend } from './support/fake-cloud.mjs';
import { WORKER_VERSION } from '../supabase/functions/outfit-sync/chat-contract.mjs';
import { folderIdFrom as backendFolderId, SHEET_NAME, TABLES } from '../supabase/functions/outfit-sync/handler.js';
import { COLUMNS, emptyRows, fromRows, indexRows, pendingOriginals, sameRows, toRows, withDriveFiles } from '../src/cloud/rows.ts';
import { canApplyPlan, clearRetiredDriveReturn, DRIVE_FULL, downloadFile, folderIdFrom, originalName, trashFile, uploadFile } from '../src/cloud/drive.ts';
import { diffRows, forgetMissing, replaceValues, resolveCollisions, suspiciousLoss, threeWay } from '../src/cloud/merge.ts';
import { DRIVE_READ, DRIVE_WRITE, serviceAccountToken } from '../supabase/functions/outfit-sync/google-account.mjs';
import { OPEN_SIGNUP_LIMIT } from '../supabase/functions/outfit-sync/handler.js';
import { CloudError, directory, login, lostLogin, register, session, SUPABASE } from '../src/cloud/client.ts';
import { applyMe, forget, needsLogin, setSheet, signIn, signOut, switcherRows } from '../src/cloud/account.ts';
import { demoWorkspace, emptyWorkspace, hasDemoContent, initialAppData, removeItemPhoto } from '../src/state/workspace.ts';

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

test('評價、靈感場合、實穿的搭配名稱、官網連結、聯名、貨號與清單外單品也會同步', async () => {
  const like = { sentiment: 'like', reasons: ['顯瘦'], note: '再穿' };
  const url = 'https://example.com/coat?id=1';
  const collab = 'McGREGOR COLLECTION';
  const productCode = '479616／標籤編號 241-479616(54-31)';
  const ws = {
    ...closet(item(1, 'a', { feedback: like, officialUrl: url, brand: "FREAK'S STORE", collaboration: collab, productCode })),
    inspirations: [{ inspirationId: 'INS-1', title: '靈感', sourceName: '', sourceUrl: '', tags: [], notes: '', occasion: '商務會議', mainPhotoId: '', photos: [], createdAt: '2026-12-01', linkedOutfitCount: 0 }],
    savedOutfits: [{ outfitId: 'OUT-1', title: '週一', occasion: '上班', createdAt: '2026-12-01', sourceGroup: 'my_wardrobe', slots: [], notes: '', wearCount: 1, feedback: { sentiment: 'dislike', reasons: ['太熱'] } }],
    wearLogs: [{ wearId: 'WEAR-1', outfitId: 'OUT-1', outfitTitle: '週一', date: '2026-12-02', occasion: '上班', comfort: '舒適', notes: '', itemIds: ['ITM-1'], unlistedItems: ['借來的圍巾'] }],
  };
  const back = fromRows(toRows(ws), emptyWorkspace());
  assert.deepEqual(back.items[0].feedback, like);
  assert.equal(back.items[0].officialUrl, url);
  assert.equal(back.items[0].collaboration, collab);
  assert.equal(back.items[0].productCode, productCode);
  assert.equal(back.inspirations[0].occasion, '商務會議');
  assert.deepEqual(back.savedOutfits[0].feedback, { sentiment: 'dislike', reasons: ['太熱'] });
  assert.equal(back.wearLogs[0].outfitTitle, '週一');
  assert.deepEqual(back.wearLogs[0].unlistedItems, ['借來的圍巾']);
  assert.ok(sameRows(toRows(back), toRows(ws)));

  // 舊版試算表缺少最後的 official_url、collaboration、product_code 欄位標題時，開啟會自動補上並正常雙向同步。
  const b = await ready();
  await b.call('pull');
  b.sheet('Items').cells = b.sheet('Items').cells.map((row) => row.slice(0, -3));
  const photoFree = item(2, 'b', { color: '', colorHex: '#888888', mainPhotoId: '', photos: [] });
  const pc = device(closet(item(1, 'a', { officialUrl: url, brand: "FREAK'S STORE", collaboration: collab, productCode }), photoFree));
  await syncDevice(b, pc);
  assert.deepEqual(b.sheet('Items').cells[0], TABLES.Items);
  const phone = device();
  await syncDevice(b, phone);
  const catalogItem = phone.ws.items.find((entry) => entry.itemId === 'ITM-1');
  assert.equal(catalogItem.officialUrl, url);
  assert.equal(catalogItem.collaboration, collab);
  assert.equal(catalogItem.productCode, productCode);
  // 只建單品紀錄時，其他裝置也能收到單品，並保留空的主圖與照片清單。
  const received = phone.ws.items.find((entry) => entry.itemId === photoFree.itemId);
  assert.equal(received.name, photoFree.name);
  assert.equal(received.mainPhotoId, '');
  assert.deepEqual(received.photos, []);
  assert.equal(received.color, '');
});

test('權限：沒登入、憑證無效回 401；同專案其他帳號回 403；錯誤訊息不含金鑰', async () => {
  const b = await ready();
  for (const access of [undefined, 'x']) {
    const r = await b.raw({ action: 'pull' }, access);
    assert.deepEqual([r.status, r.error], [401, 'auth']);
  }
  const other = await b.login('other@project.test', 'other-password');
  for (const action of ['open', 'pull', 'push', 'driveAccess', 'linkDrive', 'unlinkDrive']) {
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

test('每個帳號各自的試算表：互相看不到；沒綁定就不同步；綁定與解除存在帳號裡', async (t) => {
  const b = createBackend();
  t.mock.method(globalThis, 'fetch', b.browserFetch);
  b.addBook('AMYBOOK', 'Outfit-Amy');
  b.addUser('amy@outfit.local', 'secret1', { outfit_access: 'member', outfit_sheet: 'AMYBOOK' });
  b.addUser('ben@outfit.local', 'secret1', { outfit_access: 'member' });
  const frank = session(await login('frank', 'correct-horse'));
  const amy = session(await login('amy', 'secret1'));
  const ben = session(await login('ben', 'secret1'));

  const mine = { ...emptyRows(), Items: { 'ITM-1': { ...toRows(closet(item(1, 'a'))).Items['ITM-1'] } } };
  const pulled = await amy.pull();
  assert.equal(pulled.name, 'Outfit-Amy');
  await amy.push({ rev: pulled.rev, upserts: { Items: Object.values(mine.Items) }, deletes: {} });
  assert.equal((await amy.pull()).tables.Items.length, 1);
  // Frank 的試算表不受影響。
  const franks = await frank.pull();
  assert.deepEqual([franks.name, franks.tables.Items.length], ['Outfit-Frank', 0]);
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

test('刪除帳號：自己刪要再輸入密碼，Google 授權一起撤銷、雲端硬碟的檔案不刪；管理者能刪別人、改密碼，但不能刪自己', async (t) => {
  const b = createBackend();
  t.mock.method(globalThis, 'fetch', b.browserFetch);
  b.addBook('AMYBOOK', 'Outfit-Amy');
  b.addUser('amy@outfit.local', 'secret1', { outfit_access: 'member', outfit_sheet: 'AMYBOOK' });
  const benId = b.addUser('ben@outfit.local', 'secret1', { outfit_access: 'member' });
  const frank = session(await login('frank', 'correct-horse'));
  const amy = session(await login('amy', 'secret1'));
  const amyFolder = b.userFolder('amy-google');
  const legacy = b.seedLegacyAuthorization('amy@outfit.local', amyFolder);

  await assert.rejects(amy.deleteAccount('wrong-pass'), { code: 'password' });
  assert.ok(b.state.users['amy@outfit.local']);
  await amy.deleteAccount('secret1');
  assert.equal(b.state.users['amy@outfit.local'], undefined);
  assert.equal(b.state.google.refresh.get(legacy).revoked, true);
  assert.equal(b.state.google.files.get(amyFolder).trashed, false);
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

test('改編號只換完整相符的值', () => {
  const ws = { ...emptyWorkspace(), occasion: '說到 ITM-0001 "x"', selectedProposalId: 'ITM-0001' };
  const out = replaceValues(ws, new Map([['ITM-0001', 'ITM-0002']]));
  assert.deepEqual([out.occasion, out.selectedProposalId], ['說到 ITM-0001 "x"', 'ITM-0002']);
});

/* ---------- 原圖存使用者本人的 Google 雲端硬碟；Supabase 只做權限 ---------- */

const folderUrl = (id) => 'https://drive.google.com/drive/folders/' + id + '?usp=sharing';
const childrenOf = (b, folder) => [...b.state.google.files.values()].filter((f) => f.parents.includes(folder) && !f.trashed);

test('資料夾網址：前後端用同一套規則認出資料夾編號，不是資料夾網址的擋下', () => {
  const back = (text) => { try { return backendFolderId(text); } catch { return ''; } };
  for (const [text, id] of [
    ['https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUvWxYz?usp=sharing', '1AbCdEfGhIjKlMnOpQrStUvWxYz'],
    ['https://drive.google.com/drive/u/0/folders/1AbCdEfGhIjK_-x', '1AbCdEfGhIjK_-x'],
    ['https://drive.google.com/open?id=1AbCdEfGhIjKlMn', '1AbCdEfGhIjKlMn'],
    ['  1AbCdEfGhIjKlMnOpQrStUvWxYz  ', '1AbCdEfGhIjKlMnOpQrStUvWxYz'],
    ['https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit', ''],
    ['我的衣櫃', ''],
    ['', ''],
  ]) {
    assert.equal(folderIdFrom(text), id, text);
    assert.equal(back(text), id, text);
  }
});

test('授權 Google 只接受帳號的專用工作區，Sheets 按固定 ID 讀寫，舊 OAuth 遷移後撤銷', async (t) => {
  const b = createBackend();
  const workspace = b.addWorkspace();
  const other = b.userFolder();
  const legacy = b.seedLegacyAuthorization('frank@outfit.local', other);
  t.mock.method(globalThis, 'fetch', b.browserFetch);
  const loginResult = await login('frank', 'correct-horse');
  const api = session(loginResult);
  const me = await api.me();
  assert.deepEqual(me.workspace, {
    folderUrl: 'https://drive.google.com/drive/folders/' + workspace.driveId,
    writerEmail: workspace.writer.email,
    type: 'shared', requested: false,
  });
  assert.equal(me.drive.mode, 'legacy');
  assert.ok(!JSON.stringify(me).includes('PRIVATE KEY'));
  const before = b.state.users['frank@outfit.local'].app_metadata;
  await assert.rejects(api.linkDrive(folderUrl(other)), { code: 'drive_folder_locked' });
  const retired = await b.raw({ action: 'linkDrive', code: 'old-oauth-code', folder: folderUrl(other) }, loginResult.access);
  assert.equal(retired.error, 'drive_settings');
  assert.equal(b.state.users['frank@outfit.local'].app_metadata, before);
  assert.equal(b.state.google.refresh.get(legacy).revoked, false);
  assert.equal(b.state.google.grants.size, 0);
  await assert.rejects(api.pull(), { code: 'drive_auth' });

  const connected = await api.linkDrive(folderUrl(workspace.driveId));
  assert.equal(connected.sheetUrl, 'https://docs.google.com/spreadsheets/d/' + workspace.sheetId + '/edit');
  assert.equal(connected.name, 'Outfit-Frank');
  assert.equal(b.state.google.refresh.get(legacy).revoked, true);
  assert.deepEqual(await api.drivePhotoStatus(), {
    linked: true, mode: 'workspace', folderUrl: me.workspace.folderUrl, ready: true,
  });
  const raw = await b.raw({ action: 'driveAccess' }, loginResult.access);
  assert.equal(raw.token, undefined);
  assert.equal(raw.folders, undefined);
  const a = await api.pull();
  await api.push({ rev: a.rev, upserts: { Items: [{ item_id: 'ITM-1', name: '白襯衫' }] }, deletes: {} });
  assert.equal((await api.pull()).tables.Items[0].name, '白襯衫');
  assert.equal(b.state.books[workspace.sheetId].sheets.length, 7);
  await assert.rejects(api.bindSheet('https://docs.google.com/spreadsheets/d/EXTERNAL_BOOK/edit'), { code: 'drive_folder_locked' });
  await assert.rejects(api.linkFolder(folderUrl(other)), { code: 'drive_folder_locked' });
  const book = b.state.google.files.get(workspace.sheetId);
  book.parents = [other];
  await assert.rejects(api.pull(), { code: 'drive_sheet' });
  book.parents = [workspace.driveId];
  await api.unlinkDrive();
  await assert.rejects(api.pull(), { code: 'drive_auth' });
  assert.equal((await api.linkDrive()).sheetUrl, connected.sheetUrl);
  assert.equal((await api.pull()).tables.Items[0].name, '白襯衫');
});

test('Google 工作區限制變更、內容移出或遺留照片時，綁定失敗並保留原紀錄', async (t) => {
  const b = createBackend();
  const workspace = b.addWorkspace();
  t.mock.method(globalThis, 'fetch', b.browserFetch);
  const api = session(await login('frank', 'correct-horse'));
  const shared = b.state.google.drives.get(workspace.driveId);
  shared.membersOnly = false;
  await assert.rejects(api.linkDrive(), { code: 'drive_folder' });
  shared.membersOnly = true;
  const folder = b.state.google.files.get(workspace.folders.item);
  folder.parents = ['moved-elsewhere'];
  await assert.rejects(api.linkDrive(), { code: 'drive_folder' });
  folder.parents = [workspace.driveId];
  b.state.sheetsDown = true;
  await assert.rejects(api.linkDrive(), { code: 'google', message: /503/ });
  assert.equal(b.state.sheetWrites, 0);
  b.state.sheetsDown = false;

  await api.linkDrive();
  const a = await api.pull();
  await api.push({ rev: a.rev, upserts: { Photos: [{
    photo_id: 'PH-1', entity_type: 'item', photo_key: hex('b'), preview_file_id: 'private_personal_photo',
  }] }, deletes: {} });
  const saved = structuredClone(b.state.users['frank@outfit.local'].app_metadata);
  await assert.rejects(api.linkDrive(), { code: 'drive_migration' });
  assert.deepEqual(b.state.users['frank@outfit.local'].app_metadata, saved);
  const file = { id: 'private_personal_photo', mimeType: 'image/jpeg', trashed: false, driveId: 'outside-private-drive',
    parents: [workspace.folders.preview], account: 'outside-drive-owner', viewers: [workspace.writer.email] };
  b.state.google.files.set(file.id, file);
  await assert.rejects(api.linkDrive(), { code: 'drive_migration' });
  file.driveId = workspace.driveId;
  assert.equal((await api.linkDrive()).linked, true);
});

test('瀏覽器只經 Outfit 與照片中繼，原圖與預覽限同一工作區，解除連結後舊票據失效', async (t) => {
  const b = createBackend();
  b.addUser('amy@outfit.local', 'secret1', { outfit_access: 'member' });
  const workspace = b.addWorkspace();
  b.addWorkspace('amy@outfit.local');
  const hosts = new Set();
  t.mock.method(globalThis, 'fetch', (url, init) => {
    hosts.add(new URL(url).hostname);
    return b.browserFetch(url, init);
  });
  const api = session(await login('frank', 'correct-horse'));
  await api.linkDrive();
  const content = Buffer.alloc(2 * 1024 * 1024 + 53, 37);
  const original = new File([content], 'IMG_0492.HEIC', { type: 'image/heic' });
  const image = Buffer.from('example-preview');
  const key = crypto.createHash('sha256').update(image).digest('hex');
  const file = { kind: 'item', name: originalName('PH-0103', original, {}), blob: original, mimeType: original.type, key };
  const id = await uploadFile(api, file);
  assert.equal(await uploadFile(api, file), id);
  const stored = b.state.google.files.get(id);
  assert.deepEqual([stored.driveId, stored.parents, stored.name, stored.data], [
    workspace.driveId, [workspace.folders.item], 'PH-0103.heic', content,
  ]);
  const preview = await uploadFile(api, { kind: 'preview', name: key + '.jpg', blob: new Blob([image]), mimeType: 'image/jpeg', key });
  assert.deepEqual(b.state.google.files.get(preview).parents, [workspace.folders.preview]);
  assert.equal(await (await downloadFile(api, preview, key)).text(), image.toString());
  assert.equal(await downloadFile(api, id, key), null);
  assert.equal(await downloadFile(api, preview, hex('d')), null);
  const amy = session(await login('amy', 'secret1'));
  await amy.linkDrive();
  assert.equal(await downloadFile(amy, preview, key), null);
  await amy.drivePhotoTrash(id, key);
  assert.equal(stored.trashed, false);

  const directory = b.state.google.files.get(workspace.folders.item);
  directory.parents = ['private_moved_folder'];
  await assert.rejects(uploadFile(api, { ...file, key: hex('f') }), { code: 'drive_folder' });
  directory.parents = [workspace.driveId];
  b.setQuota(workspace.writer.email, 1);
  await assert.rejects(uploadFile(api, { ...file, key: hex('d'), blob: new Blob([Buffer.alloc(64)]) }), { message: DRIVE_FULL });
  await trashFile(api, id, key);
  assert.equal(stored.trashed, true);

  const signed = await api.drivePhotoRead(preview, key);
  assert.equal((await b.raw({ ...signed, action: 'drivePhotoReadGrant' })).status, 401);
  const forged = await b.raw({ ...signed, ticket: signed.ticket.replace(preview, id), action: 'drivePhotoReadGrant' }, b.env.OUTFIT_DRIVE_READER_KEY);
  assert.equal(forged.status, 401);
  await api.unlinkDrive();
  assert.equal((await b.raw({ ...signed, action: 'drivePhotoReadGrant' }, b.env.OUTFIT_DRIVE_READER_KEY)).status, 403);
  assert.ok(!hosts.has('www.googleapis.com') && !hosts.has('accounts.google.com'));
});

test('兩個 Worker 檢視者可直接列出指定 Drive，Google 拒絕修改與讀取另一份私人資料', async () => {
  const b = createBackend();
  const workspace = b.addWorkspace();
  const outside = b.userFolder();
  const google = 'https://www.googleapis.com/drive/v3';
  for (const key of workspace.viewerKeys) {
    // 即使裝置以測試憑證要求寫入 scope，仍無法越過 Google Viewer 角色。
    const getToken = serviceAccountToken({ credentials: () => key, scope: DRIVE_READ + ' ' + DRIVE_WRITE, request: b.request });
    const headers = { Authorization: 'Bearer ' + await getToken() };
    const result = await b.request(google + '/files?corpora=drive&driveId=' + workspace.driveId, { headers });
    assert.ok((await result.json()).files.some((file) => file.id === workspace.sheetId));
    assert.equal((await b.request(google + '/files/' + outside + '?supportsAllDrives=true', { headers })).status, 404);
    assert.equal((await b.request(google + '/files/' + workspace.sheetId + '?supportsAllDrives=true', {
      method: 'PATCH', headers, body: JSON.stringify({ name: 'low permission' }),
    })).status, 403);
  }
  const getWriter = serviceAccountToken({ credentials: () => workspace.writer, scope: DRIVE_WRITE, request: b.request });
  const writerHeaders = { Authorization: 'Bearer ' + await getWriter() };
  assert.equal((await b.request(google + '/files/' + outside, { headers: writerHeaders })).status, 404);
  assert.equal((await b.request(google + '/files/' + outside, {
    method: 'PATCH', headers: writerHeaders, body: JSON.stringify({ name: 'outside' }),
  })).status, 404);
});

test('原圖檔名：照片編號加原本的副檔名', () => {
  assert.equal(originalName('PH-0103', new File(['x'], 'IMG_0492.jpeg', { type: 'image/jpeg' }), {}), 'PH-0103.jpeg');
  assert.equal(originalName('PH-0001', new Blob(['x'], { type: 'image/heic' }), {}), 'PH-0001.heic');
  assert.equal(originalName('PH-0002', new Blob(['x'], { type: 'image/jpeg' }), {}), 'PH-0002.jpg');
  assert.equal(originalName('PH-0003', new Blob(['x']), { name: 'ref.PNG' }), 'PH-0003.png');
  assert.equal(originalName('PH-0004', new Blob(['x']), {}), 'PH-0004.jpg');
});

test('照片的雲端硬碟編號跟著同步（單品、靈感、實穿）；上傳後記到所有用同一張照片的地方', () => {
  const key = hex('d');
  const ws = {
    ...closet(item(1, 'd'), item(2, 'e')),
    wearLogs: [{ wearId: 'WEAR-1', date: '2026-12-02', occasion: '上班', comfort: '舒適', notes: '', itemIds: ['ITM-1'], photoUrl: `idb:${key}`, photoOriginalFilename: 'IMG_1.HEIC', photoMimeType: 'image/heic' }],
  };
  const done = withDriveFiles(ws, key, { driveFileId: 'D1', previewFileId: 'P1' });
  assert.deepEqual([done.items[0].photos[0].driveFileId, done.items[0].photos[0].previewFileId], ['D1', 'P1']);
  assert.equal(done.items[1].photos[0].driveFileId, undefined);
  assert.deepEqual([done.wearLogs[0].photoDriveFileId, done.wearLogs[0].photoPreviewFileId], ['D1', 'P1']);
  const rows = toRows(done);
  assert.deepEqual(
    [rows.Photos['PH-1'].drive_file_id, rows.Photos['PH-WEAR-1'].drive_file_id, rows.Photos['PH-WEAR-1'].original_filename, rows.Photos['PH-WEAR-1'].mime_type],
    ['D1', 'D1', 'IMG_1.HEIC', 'image/heic']
  );
  const back = fromRows(rows, emptyWorkspace());
  assert.ok(sameRows(toRows(back), rows));
  assert.equal(back.wearLogs[0].photoPreviewFileId, 'P1');
  // 沒有雲端硬碟編號的照片，轉回來不會多出空欄位。
  assert.deepEqual(Object.keys(fromRows(toRows(closet(item(3, 'f'))), emptyWorkspace()).items[0].photos[0]).sort(),
    ['entityId', 'entityType', 'mimeType', 'originalFilename', 'photoId', 'role', 'url']);

  // 這台要留著原圖的：還沒上傳的照片與草稿；已上傳的不用留。
  const draft = { ...emptyWorkspace(), intakeDraft: { id: 'D', mode: 'single', entries: [{ fields: {}, photos: [{ url: 'idb:draft-key', originalFilename: '', mimeType: '' }] }] } };
  assert.deepEqual([...pendingOriginals([done, draft])].sort(), ['draft-key', hex('e')]);
});

test('試算表的 Photos 是舊版欄位時自動補上新欄位；那幾欄已有別的內容時停下來', async () => {
  const b = await ready();
  const pc = device(closet(item(1, 'a')));
  await syncDevice(b, pc);
  // 退回舊版：只有前 8 欄的標題與資料（每次寫入後分頁物件會換新，所以每次重新取）。
  b.sheet('Photos').cells = b.sheet('Photos').cells.map((row) => row.slice(0, 8));
  const pulled = await b.call('pull');
  assert.equal(pulled.error, undefined, pulled.message);
  assert.deepEqual(b.sheet('Photos').cells[0], TABLES.Photos);
  assert.equal(pulled.tables.Photos[0].drive_file_id, '');
  // 使用者在舊版第 9 欄寫了自己的備註：不覆蓋，請他往右移。
  b.sheet('Photos').cells = b.sheet('Photos').cells.map((row) => row.slice(0, 8));
  b.sheet('Photos').cells[1][8] = '我的備註';
  const stopped = await b.call('pull');
  assert.deepEqual([stopped.error, /往右移/.test(stopped.message)], ['header', true]);
});

test('還開著舊版網頁的裝置寫入時，它不認得的新欄位保留試算表上的值', async () => {
  const b = await ready();
  const pc = device(withDriveFiles(closet(item(1, 'a')), hex('a'), { driveFileId: 'D1', previewFileId: 'P1' }));
  await syncDevice(b, pc);
  const pulled = await b.call('pull');
  const { drive_file_id: _d, preview_file_id: _p, ...old } = pulled.tables.Photos[0];
  const r = await b.call('push', { rev: pulled.rev, upserts: { Photos: [{ ...old, role: '細節' }] }, deletes: {} });
  assert.equal(r.error, undefined, r.message);
  const after = (await b.call('pull')).tables.Photos[0];
  assert.deepEqual([after.role, after.drive_file_id, after.preview_file_id], ['細節', 'D1', 'P1']);
});

test('前端清除尚未返回的舊 Google OAuth 交易，保留網站其他查詢參數', (t) => {
  const store = new Map([['outfit-drive-link', '{}']]);
  const loc = { pathname: '/Outfit/index.html', search: '?code=retired&state=state&scope=drive&tab=account', hash: '#cloud' };
  let replaced = '';
  const fakes = {
    location: loc,
    history: { replaceState: (_, __, url) => { replaced = url; } },
    sessionStorage: { getItem: (k) => store.get(k), removeItem: (k) => store.delete(k) },
  };
  const before = Object.fromEntries(Object.keys(fakes).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  for (const [k, value] of Object.entries(fakes)) Object.defineProperty(globalThis, k, { value, configurable: true });
  t.after(() => {
    for (const [k, desc] of Object.entries(before)) if (desc) Object.defineProperty(globalThis, k, desc); else delete globalThis[k];
  });
  assert.equal(clearRetiredDriveReturn(), true);
  assert.equal(clearRetiredDriveReturn(), false);
  assert.equal(replaced, '/Outfit/index.html?tab=account#cloud');
});

test('只用連結：建立帳號只填帳號、密碼、資料夾；service account 建不了檔時請使用者放一份空白試算表，放好按重新檢查就接上', async (t) => {
  const b = createBackend();
  t.mock.method(globalThis, 'fetch', b.browserFetch);
  // 別人的 Google 帳號的資料夾，開了「知道連結的任何人＝編輯者」，沒有分享給 service account。
  const folder = b.userFolder('amy-google', { name: 'Amy 的衣櫃', anyone: 'writer' });
  const created = await register({ account: 'amy', password: 'secret1', folder: folderUrl(folder) });
  assert.equal(created.mode, 'link');
  // 正式 Google 的 service account 沒有雲端硬碟空間，自己建不了試算表：帳號照樣建立，回原因。
  assert.match(created.link.error, /新增.*Google 試算表.*空白.*重新檢查/);
  assert.equal(childrenOf(b, folder).length, 0);
  // 帳號就是顯示的名字。
  assert.deepEqual(await directory(), [
    { account: 'frank', name: 'Frank', role: 'owner' },
    { account: 'amy', name: 'amy', role: 'member' },
  ]);
  const amy = session(await login('amy', 'secret1'));
  const link = `https://drive.google.com/drive/folders/${folder}`;
  assert.deepEqual([(await amy.me()).drive, (await amy.me()).sheetUrl], [{ linked: false, mode: 'link', folderUrl: link, ready: false }, '']);

  // 使用者在資料夾裡按「新增 → Google 試算表」（沒改名）：重新檢查時接上，並改名成「Outfit 衣櫃資料」。
  const blank = b.userSheet('amy-google', folder);
  const done = await amy.linkFolder();
  assert.deepEqual([done.mode, done.name, done.sheetUrl, done.folderUrl], ['link', SHEET_NAME, `https://docs.google.com/spreadsheets/d/${blank}/edit`, link]);
  assert.equal(b.state.google.files.get(blank).name, SHEET_NAME);
  assert.ok(b.state.books[blank].sheets.some((s) => s.title === 'Items'));
  assert.deepEqual([(await amy.me()).drive, (await amy.me()).sheetUrl], [{ linked: false, mode: 'link', folderUrl: link, ready: true }, done.sheetUrl]);
  // 沒有直接分享給 service account，也沒有 Google 授權：試算表照常讀寫，原圖沒有地方放。
  assert.deepEqual(b.state.google.files.get(blank).shares, undefined);
  const pulled = await amy.pull();
  const row = Object.fromEntries(TABLES.Items.map((c) => [c, '']));
  await amy.push({ rev: pulled.rev, upserts: { Items: [{ ...row, item_id: 'ITM-1', name: '白襯衫' }] }, deletes: {} });
  assert.equal((await amy.pull()).tables.Items[0].name, '白襯衫');
  assert.deepEqual(await amy.drivePhotoStatus(), { linked: false, mode: 'link', folderUrl: link, ready: true });
  const meta = b.state.users['amy@outfit.local'].app_metadata;
  assert.deepEqual([meta.outfit_sheet, meta.outfit_drive], [blank, { root: folder, mode: 'link', sheet: blank }]);

  // 連結中不能換資料夾（授權 Google 也不能拿來換）。
  const other = b.userFolder('amy-google', { anyone: 'writer' });
  b.userSheet('amy-google', other);
  await assert.rejects(amy.linkFolder(folderUrl(other)), { code: 'drive_folder_locked' });
  await assert.rejects(amy.linkDrive(folderUrl(other)), { code: 'drive_settings' });
  // 重新檢查同一個資料夾：沿用同一份，不會多一份。
  assert.equal((await amy.linkFolder(folderUrl(folder))).sheetUrl, done.sheetUrl);

  // 解除連結後可以改綁任意資料夾：用新資料夾裡的試算表，舊的不動。
  await amy.unlinkDrive();
  assert.deepEqual((await amy.me()).drive, { linked: false, mode: '', folderUrl: link, ready: false });
  const moved = await amy.linkFolder(folderUrl(other));
  assert.notEqual(moved.sheetUrl, done.sheetUrl);
  assert.equal(b.state.users['amy@outfit.local'].app_metadata.outfit_drive.root, other);
});

test('只用連結：資料夾沒開連結共用或只開檢視時說清楚怎麼改；service account 建得了檔時自動建好試算表；Drive API 沒啟用時明講', async (t) => {
  const b = createBackend();
  t.mock.method(globalThis, 'fetch', b.browserFetch);
  const frank = session(await login('frank', 'correct-horse'));
  const folder = b.userFolder('frank-google', { name: 'Frank' });
  // 沒開連結共用：service account 看不到。
  await assert.rejects(frank.linkFolder(folderUrl(folder)), { code: 'drive_folder', message: /打不開.*服務帳號.*編輯者.*重新檢查/ });
  // 記下資料夾，畫面顯示還沒接好；連結中不能改貼別的。
  assert.deepEqual((await frank.me()).drive, { linked: false, mode: 'link', folderUrl: `https://drive.google.com/drive/folders/${folder}`, ready: false });
  await assert.rejects(frank.linkFolder(folderUrl(b.userFolder('frank-google', { anyone: 'writer' }))), { code: 'drive_folder_locked' });
  // 只開「檢視者」。
  b.state.google.files.get(folder).anyone = 'reader';
  await assert.rejects(frank.linkFolder(), { code: 'drive_folder', message: /只能檢視/ });
  // Google Cloud 專案還沒啟用 Drive API。
  b.state.google.files.get(folder).anyone = 'writer';
  b.state.driveApiOff = true;
  await assert.rejects(frank.linkFolder(), { code: 'not_ready', message: /Drive API/ });
  b.state.driveApiOff = false;
  // 已綁定的試算表必須實際位於所選資料夾。
  await assert.rejects(frank.linkFolder(), { code: 'drive_migration' });
  b.state.google.files.set('BOOK', { id: 'BOOK', name: 'Outfit-Frank', account: 'frank-google', parents: [folder],
    mimeType: 'application/vnd.google-apps.spreadsheet', trashed: false });
  const done = await frank.linkFolder();
  assert.deepEqual([done.name, done.sheetUrl], ['Outfit-Frank', 'https://docs.google.com/spreadsheets/d/BOOK/edit']);
  assert.deepEqual(childrenOf(b, folder).map((file) => file.id), ['BOOK']);

  // service account 建得了檔（例如舊的、有空間的）時：直接在資料夾裡建好「Outfit 衣櫃資料」。
  b.state.serviceAccountCanCreate = true;
  const own = b.userFolder('ben-google', { anyone: 'writer' });
  const ben = await register({ account: 'ben', password: 'secret1', folder: folderUrl(own), mode: 'link' });
  assert.equal(ben.link.name, SHEET_NAME);
  assert.deepEqual(childrenOf(b, own).map((f) => f.name), [SHEET_NAME]);
});

test('後端沒設定 Google 授權時，選照片同步的新帳號仍可在本機使用', async (t) => {
  const b = createBackend();
  t.mock.method(globalThis, 'fetch', b.browserFetch);
  const personal = b.userFolder('amy-google', { anyone: 'writer' });
  const created = await register({ account: 'amy', password: 'secret1', folder: folderUrl(personal), mode: 'workspace' });
  assert.equal(created.mode, 'workspace');
  assert.equal(created.link, undefined);
  assert.deepEqual(b.state.users['amy@outfit.local'].app_metadata.outfit_drive, { mode: 'workspace', requestedRoot: personal });
  const api = session(await login('amy', 'secret1'));
  const me = await api.me();
  assert.equal(me.sheetUrl, '');
  assert.equal(me.workspace, null);
  await assert.rejects(api.linkDrive(folderUrl(personal)), { code: 'drive_settings' });
});

test('沿用個人 Frank 資料夾時，只有核准的上傳帳號和子資料夾能建立原圖與預覽', async (t) => {
  const b = createBackend();
  const workspace = b.addWorkspace(undefined, { personal: true, uploaderOwnsFolder: true });
  const root = b.state.google.files.get(workspace.rootId);
  const book = b.state.google.files.get(workspace.sheetId);
  const uploaderGrant = b.state.google.uploadGrants.get(workspace.uploader.refreshToken);
  t.mock.method(globalThis, 'fetch', b.browserFetch);
  const frank = session(await login('frank', 'correct-horse'));
  const previous = b.state.users['frank@outfit.local'].app_metadata;
  assert.equal((await frank.me()).workspace.type, 'folder');
  root.anyone = 'writer';
  await assert.rejects(frank.linkDrive(folderUrl(workspace.rootId)), { code: 'drive_folder' });
  delete root.anyone;
  book.anyone = 'reader';
  await assert.rejects(frank.linkDrive(folderUrl(workspace.rootId)), { code: 'drive_folder' });
  delete book.anyone;
  await assert.rejects(frank.linkDrive(folderUrl(b.userFolder())), { code: 'drive_folder_locked' });
  uploaderGrant.account = 'other-account@example.test';
  await assert.rejects(frank.linkDrive(folderUrl(workspace.rootId)), { code: 'drive_auth' });
  uploaderGrant.account = workspace.uploader.email;
  uploaderGrant.scope = DRIVE_WRITE;
  await assert.rejects(frank.linkDrive(folderUrl(workspace.rootId)), { code: 'drive_auth' });
  uploaderGrant.scope = 'https://www.googleapis.com/auth/drive.file';
  uploaderGrant.picked.delete(workspace.folders.preview);
  await assert.rejects(frank.linkDrive(folderUrl(workspace.rootId)), { code: 'drive_auth' });
  assert.deepEqual(b.state.users['frank@outfit.local'].app_metadata, previous);
  uploaderGrant.picked.add(workspace.folders.preview);

  const records = await frank.linkFolder(folderUrl(workspace.rootId));
  assert.equal(records.name, 'Outfit-Frank');
  assert.equal((await frank.drivePhotoStatus()).linked, false);
  assert.equal((await frank.drivePhotoStatus()).ready, true);
  await assert.rejects(frank.drivePhotoUploadStart({ kind: 'preview' }), { code: 'drive_auth' });
  assert.equal((await frank.pull()).name, 'Outfit-Frank');
  const result = await frank.linkDrive(folderUrl(workspace.rootId));
  assert.equal(result.sheetUrl, records.sheetUrl);
  assert.equal(result.name, 'Outfit-Frank');
  const pulled = await frank.pull();
  await frank.push({ rev: pulled.rev, upserts: { Items: [{ item_id: 'ITM-1', name: '藍外套' }] }, deletes: {} });
  assert.equal((await frank.pull()).tables.Items[0].name, '藍外套');
  const image = Buffer.from('ffd8ff0101', 'hex');
  const key = crypto.createHash('sha256').update(image).digest('hex');
  const preview = await uploadFile(frank, { kind: 'preview', name: key + '.jpg',
    blob: new Blob([image]), mimeType: 'image/jpeg', key });
  const stored = b.state.google.files.get(preview);
  assert.equal(stored.account, workspace.uploader.email);
  assert.equal(stored.driveId, null);
  assert.deepEqual(stored.parents, [workspace.folders.preview]);
  assert.deepEqual(Buffer.from(await (await downloadFile(frank, preview, key)).arrayBuffer()), image);

  const previewFolder = b.state.google.files.get(workspace.folders.preview);
  previewFolder.parents = [b.userFolder()];
  assert.equal(await downloadFile(frank, preview, key), null);
  await assert.rejects(uploadFile(frank, { kind: 'preview', name: key + '.jpg', blob: new Blob([image]),
    mimeType: 'image/jpeg', key }), { code: 'drive_folder' });
  await trashFile(frank, preview, key);
  assert.equal(stored.trashed, false);
  await frank.linkFolder(folderUrl(workspace.rootId));
  assert.equal((await frank.pull()).tables.Items[0].name, '藍外套');
  assert.equal((await frank.drivePhotoStatus()).linked, false);
});

test('名稱、密碼與連結只會提出綁定請求，後端仍要求經核准帳號與根目錄', async (t) => {
  const b = createBackend();
  t.mock.method(globalThis, 'fetch', b.browserFetch);
  const created = await register({ account: 'alex', password: 'local-secret', mode: 'workspace',
    folder: 'https://drive.google.com/drive/folders/personal-alex' });
  assert.equal(created.mode, 'workspace');
  b.addWorkspace('alex@outfit.local', { personal: true });
  const alex = session(await login('alex', 'local-secret'));
  const me = await alex.me();
  assert.equal(me.workspace.requested, true);
  assert.equal((await alex.linkDrive(me.workspace.folderUrl)).linked, true);
  assert.equal((await alex.me()).workspace.requested, false);
});

/** 正式站現況：資料夾只開連結共用，服務帳號只有試算表的具名權限，帳號沒有任何照片授權紀錄。 */
function photoBackend(t, { anyone = 'writer', ...google } = {}) {
  const b = createBackend();
  const { env, state } = b;
  Object.assign(state, google);
  env.GOOGLE_SHEETS_CLIENT_EMAIL = 'writer@project-test.iam.gserviceaccount.com';
  env.GOOGLE_OAUTH_CLIENT_ID = 'photo-client';
  env.GOOGLE_OAUTH_CLIENT_SECRET = 'photo-client-secret';
  env.OUTFIT_WORKER_ENABLED = 'true';
  env.OUTFIT_SPREADSHEET_ID = 'unused-default-sheet';
  const gmail = 'frank@example.test';
  const root = b.userFolder(gmail, { name: 'Frank', anyone });
  const sheet = b.userSheet(gmail, root, 'Outfit-Frank');
  state.users['frank@outfit.local'].app_metadata.outfit_sheet = sheet;
  b.addBook(sheet, 'Outfit-Frank');
  Object.assign(state.google.files.get(sheet), { editors: [env.GOOGLE_SHEETS_CLIENT_EMAIL], hideParentUntilNamed: true });
  /** 使用者在同意頁按「允許」：只給 drive.file，沒有挑任何檔案。 */
  const consent = (account = gmail, scope = 'https://www.googleapis.com/auth/drive.file') => {
    const code = 'consent-' + crypto.randomUUID();
    state.google.uploadGrants.set(code, { account, scope, picked: new Set() });
    return code;
  };
  t.mock.method(globalThis, 'fetch', (url, init) => b.browserFetch(url, init));
  return { b, env, state, gmail, root, sheet, consent, files: state.google.files,
    frank: async () => session({ access: await b.login(), refresh: '' }) };
}

test('照片同意頁與換權杖使用發起授權時的正式站回呼', async (t) => {
  const { b, state, root, consent, frank: signIn } = photoBackend(t);
  const frank = await signIn();
  const publicOrigin = 'https://frank-outfit.github.io';
  const legacyOrigin = 'https://qwe953751.github.io';
  let origin = publicOrigin;
  t.mock.method(globalThis, 'fetch', (url, init) => b.browserFetch(url, {
    ...init, headers: { ...init?.headers, Origin: origin },
  }));

  const pending = await frank.startPersonalDrive(folderUrl(root));
  assert.equal(new URL(pending.url).searchParams.get('redirect_uri'), publicOrigin + '/');
  const code = consent();
  state.google.uploadGrants.get(code).redirectUri = publicOrigin + '/';

  origin = legacyOrigin;
  const legacy = await frank.startPersonalDrive(folderUrl(root));
  assert.equal(new URL(legacy.url).searchParams.get('redirect_uri'), legacyOrigin + '/Outfit/');
  assert.equal((await frank.finishPersonalDrive({ state: pending.state, code })).linked, true);
});

for (const google of [
  {},
  { hideForeignParents: true },
  { appMayUseForeignParent: true },
  { appMayUseForeignParent: true, hideForeignParents: true },
]) {
  test('從沒授權過的 Frank：按一次、Google 同意後就綁定，不用選檔案也不用管理者 ' + JSON.stringify(google), async (t) => {
    const { b, env, state, gmail, root, sheet, consent, files, frank: signIn } = photoBackend(t, google);
    const frank = await signIn();
    const wrongRoot = b.userFolder(gmail, { name: '其他位置', anyone: 'writer' });
    const untouched = b.userFolder(gmail, { name: '單品原圖', parent: root });

    const records = await frank.linkFolder(folderUrl(root));
    assert.equal((await frank.pull()).name, 'Outfit-Frank');
    const me = await frank.me();
    assert.deepEqual([me.workspace.ownerAuthorization, me.workspace.authorized, me.workspace.folderUrl], [true, false, 'https://drive.google.com/drive/folders/' + root]);
    // 還沒授權時按鈕就要能按：按下去才會開同意頁。
    assert.equal(canApplyPlan('workspace', me.workspace.folderUrl, me.workspace), true);
    assert.deepEqual([canApplyPlan('workspace', ' ', me.workspace), canApplyPlan('workspace', folderUrl(root), null)], [false, false]);
    await assert.rejects(frank.linkDrive(folderUrl(root)), { code: 'drive_auth' });
    await assert.rejects(frank.startPersonalDrive(folderUrl(wrongRoot)), { code: 'drive_folder_locked' });

    const pending = await frank.startPersonalDrive(folderUrl(root));
    const page = new URL(pending.url);
    assert.equal(page.origin + page.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
    assert.equal(page.searchParams.get('scope'), 'https://www.googleapis.com/auth/drive.file');
    assert.equal(page.searchParams.get('login_hint'), gmail);
    for (const name of ['trigger_onepick', 'file_ids', 'allow_folder_selection', 'allow_multiple', 'mimetypes']) {
      assert.equal(page.searchParams.has(name), false);
    }
    const before = [...files.keys()];
    const linked = await frank.finishPersonalDrive({ state: pending.state, code: consent() });
    assert.deepEqual([linked.linked, linked.sheetUrl, linked.notice], [true, records.sheetUrl, undefined]);
    assert.equal((await frank.drivePhotoStatus()).linked, true);

    const saved = state.users['frank@outfit.local'].app_metadata;
    const { photoRoot, folders } = saved.outfit_personal_photos;
    assert.ok(!JSON.stringify(saved).includes('consent-'));
    assert.deepEqual(files.get(photoRoot).parents, [root]);
    for (const id of Object.values(folders)) {
      assert.deepEqual([files.get(id).parents, files.get(id).account], [[photoRoot], gmail]);
    }
    const made = [...files.values()].filter((file) => !before.includes(file.id) && !file.trashed);
    assert.deepEqual(made.map((file) => file.id).sort(), [photoRoot, ...Object.values(folders)].sort());
    assert.deepEqual([files.get(root).anyone, files.get(sheet).parents, files.get(untouched).parents], ['writer', [root], [root]]);

    // 指定資料夾開著連結共用，照片資料夾仍只有本人能開。
    const stranger = serviceAccountToken({ credentials: () => ({ email: 'stranger@project-test.iam.gserviceaccount.com',
      privateKey: env.GOOGLE_SHEETS_PRIVATE_KEY }), scope: DRIVE_READ, request: b.request });
    const open = async (id) => (await b.request('https://www.googleapis.com/drive/v3/files/' + id, {
      headers: { Authorization: 'Bearer ' + (await stranger()) } })).status;
    assert.deepEqual([await open(root), await open(folders.item)], [200, 404]);

    // 兩種模式來回切換、重按一次，都沿用同一份資料夾，不用重新同意。
    await frank.linkFolder(folderUrl(root));
    assert.equal((await frank.drivePhotoStatus()).mode, 'link');
    assert.equal((await frank.linkDrive(folderUrl(root))).sheetUrl, records.sheetUrl);
    assert.deepEqual(state.users['frank@outfit.local'].app_metadata.outfit_personal_photos.folders, folders);
  });
}

test('照片同步：原試算表可讀寫，原圖與預覽只進指定資料夾，其他裝置讀得到，沒有租約的 Worker 讀不到', async (t) => {
  const { b, state, gmail, root, consent, files, frank: signIn } = photoBackend(t);
  const frank = await signIn();
  const wrongRoot = b.userFolder(gmail, { name: '其他位置', anyone: 'writer' });
  b.addUser('windows@outfit.local', 'worker-test', { outfit_worker_device: 'windows' });
  const worker = await b.login('windows@outfit.local', 'worker-test');
  b.addUser('amy@outfit.local', 'secret1', { outfit_access: 'member' });
  const other = await b.login('amy@outfit.local', 'secret1');
  const ownerId = state.users['frank@outfit.local'].id;
  const { state: pending } = await frank.startPersonalDrive(folderUrl(root));
  await assert.rejects(frank.finishPersonalDrive({ state: pending.slice(1), code: consent() }), { code: 'drive_auth' });
  assert.equal((await b.raw({ action: 'finishPersonalDrive', state: pending, code: consent() }, other)).error, 'drive_auth');
  await frank.finishPersonalDrive({ state: pending, code: consent() });
  const { photoRoot, folders } = state.users['frank@outfit.local'].app_metadata.outfit_personal_photos;

  const before = await frank.pull();
  await frank.push({ rev: before.rev, upserts: { Items: [{ item_id: 'ITM-999', name: '只在原試算表寫入的測試單品' }] }, deletes: {} });
  assert.equal((await frank.pull()).tables.Items[0].item_id, 'ITM-999');

  const previewBits = Buffer.from('private Outfit preview');
  const key = crypto.createHash('sha256').update(previewBits).digest('hex');
  const previewId = await uploadFile(frank, { kind: 'preview', blob: new Blob([previewBits]),
    mimeType: 'image/jpeg', name: key + '.jpg', key });
  const original = Buffer.alloc(2 * 1024 * 1024 + 17, 37);
  const originalId = await uploadFile(frank, { kind: 'item', blob: new Blob([original]),
    mimeType: 'image/heic', name: 'PH-999.heic', key });
  const otherDevice = await signIn();
  assert.equal(await (await downloadFile(otherDevice, previewId, key)).text(), previewBits.toString());
  assert.equal(await downloadFile(otherDevice, originalId, key), null);
  assert.deepEqual([files.get(previewId).parents, files.get(originalId).parents], [[folders.preview], [folders.item]]);
  assert.equal(files.get(originalId).data.length, original.length);
  const frankAccess = await b.login();
  // 知道檔案編號還不夠：Worker 要有這一輪的有效租約，一般帳號完全不能走這條路。有租約的讀取見 chat-flow.test.mjs。
  const read = { action: 'chatDevicePhotoRead', id: previewId, key, rootId: root, ownerId, version: WORKER_VERSION,
    runId: crypto.randomUUID(), model: 'gpt', lease: crypto.randomUUID() };
  assert.equal((await b.raw(read, worker)).error, 'lease');
  for (const access of [frankAccess, other]) assert.equal((await b.raw(read, access)).status, 403);
  assert.equal(await downloadFile(frank, b.userFolder(gmail, { name: '非 Outfit', parent: wrongRoot }), key), null);

  const upload = { kind: 'item', size: 3, mimeType: 'image/jpeg', name: 'PH-pending.jpg', key: hex('f') };
  const ticket = await frank.drivePhotoUploadStart(upload);
  assert.ok(!JSON.stringify(ticket).includes('upload_id'));
  files.get(photoRoot).parents = [wrongRoot];
  await assert.rejects(frank.drivePhotoUploadStart(upload), { code: 'drive_folder' });
  await assert.rejects(frank.linkDrive(folderUrl(root)), { code: 'drive_folder', message: /移回/ });
  files.get(photoRoot).parents = [root];
  await frank.linkFolder(folderUrl(root));
  await assert.rejects(frank.drivePhotoUploadChunk({ ticket: ticket.ticket, start: 0, chunk: 'YWJj' }), { code: 'drive_auth' });
});

test('指定資料夾還沒分享給網站：同意過的授權留著，分享後再按一次就綁定，不用重新同意', async (t) => {
  const { b, env, state, gmail, root, consent, frank: signIn } = photoBackend(t, { anyone: 'reader' });
  const frank = await signIn();
  await frank.linkFolder(folderUrl(root));
  const owned = b.driveFiles(gmail).length;
  const pending = await frank.startPersonalDrive(folderUrl(root));
  await assert.rejects(frank.finishPersonalDrive({ state: pending.state, code: consent() }),
    (error) => error.code === 'drive_share' && error.message.includes(env.GOOGLE_SHEETS_CLIENT_EMAIL));
  assert.equal(b.driveFiles(gmail).length, owned);
  assert.equal((await frank.me()).workspace.authorized, true);
  assert.equal((await frank.drivePhotoStatus()).mode, 'link');
  assert.equal((await frank.pull()).name, 'Outfit-Frank');

  state.google.files.get(root).editors = [env.GOOGLE_SHEETS_CLIENT_EMAIL];
  assert.equal((await frank.linkDrive(folderUrl(root))).linked, true);
});

for (const moves of ['deny', 'ignore']) {
  test('Google 沒把資料夾移到位時不算綁定，手動拖進指定資料夾後再按一次就完成 ' + moves, async (t) => {
    const { env, state, gmail, root, consent, files, frank: signIn } = photoBackend(t);
    files.get(root).editors = [env.GOOGLE_SHEETS_CLIENT_EMAIL];
    const frank = await signIn();
    await frank.linkFolder(folderUrl(root));
    state.moves = moves;
    const pending = await frank.startPersonalDrive(folderUrl(root));
    await assert.rejects(frank.finishPersonalDrive({ state: pending.state, code: consent() }),
      (error) => error.code === 'drive_folder' && /拖/.test(error.message) && !/分享給/.test(error.message));
    assert.equal((await frank.drivePhotoStatus()).mode, 'link');
    const [waiting, ...more] = [...files.values()].filter((file) => file.name === 'Outfit 雲端資料' && !file.trashed);
    assert.equal(more.length, 0);
    assert.equal(files.get(waiting.parents[0]).trashed, false);
    await assert.rejects(frank.linkDrive(folderUrl(root)), { code: 'drive_folder' });

    waiting.parents = [root];
    assert.equal((await frank.linkDrive(folderUrl(root))).linked, true);
    assert.equal(state.users['frank@outfit.local'].app_metadata.outfit_personal_photos.photoRoot, waiting.id);
    assert.deepEqual([...files.values()].filter((file) => file.account === gmail && !file.trashed && file.parents[0] === 'root')
      .map((file) => file.id), [root]);
  });
}

test('同意錯帳號、權限範圍不對、授權被撤銷時不綁定，並能重新同意', async (t) => {
  const { b, state, gmail, root, consent, frank: signIn } = photoBackend(t);
  const frank = await signIn();
  await frank.linkFolder(folderUrl(root));
  const finish = async (code) => frank.finishPersonalDrive({ state: (await frank.startPersonalDrive(folderUrl(root))).state, code });
  await assert.rejects(finish(consent('someone-else@example.test')), (error) => error.code === 'drive_auth' && error.message.includes(gmail));
  await assert.rejects(finish(consent(gmail, DRIVE_WRITE)), { code: 'drive_auth' });
  assert.equal((await frank.me()).workspace.authorized, false);
  const code = consent();
  await finish(code);
  state.google.uploadGrants.delete(code);
  b.restart();
  await assert.rejects(frank.drivePhotoUploadStart({ kind: 'item', size: 3, mimeType: 'image/jpeg', name: 'PH-1.jpg', key: hex('a') }), { code: 'drive_auth' });
  await assert.rejects(frank.linkDrive(folderUrl(root)), { code: 'drive_auth' });
  assert.equal((await frank.pull()).name, 'Outfit-Frank');
  assert.equal((await finish(consent())).linked, true);
});

test('試算表還引用別處的舊照片時照樣綁定，紀錄保留並說明有幾個檔案', async (t) => {
  const { root, consent, frank: signIn } = photoBackend(t);
  const frank = await signIn();
  await frank.linkFolder(folderUrl(root));
  const { rev } = await frank.pull();
  await frank.push({ rev, upserts: { Photos: [{ photo_id: 'PH-1', entity_type: 'item', photo_key: hex('b'),
    drive_file_id: 'old-original-photo', preview_file_id: 'old-preview-photo' }] }, deletes: {} });
  const pending = await frank.startPersonalDrive(folderUrl(root));
  const linked = await frank.finishPersonalDrive({ state: pending.state, code: consent() });
  assert.equal(linked.linked, true);
  assert.match(linked.notice, /2 個舊照片檔/);
  assert.equal((await frank.pull()).tables.Photos[0].drive_file_id, 'old-original-photo');
});

test('新使用者只填名稱、密碼、資料夾：登入後同意一次就有試算表與照片；解除後可重新綁定同一份', async (t) => {
  const { b, env, state, consent, files } = photoBackend(t);
  const gmail = 'amy@example.test';
  const root = b.userFolder(gmail, { name: 'Amy', editors: [env.GOOGLE_SHEETS_CLIENT_EMAIL] });
  await register({ account: 'amy', password: 'secret1', folder: folderUrl(root), mode: 'workspace' });
  const amy = session(await login('amy', 'secret1'));
  const me = await amy.me();
  assert.deepEqual([me.sheetUrl, me.drive.folderUrl, me.workspace.authorized], ['', 'https://drive.google.com/drive/folders/' + root, false]);
  const authorize = async () => amy.finishPersonalDrive({
    state: (await amy.startPersonalDrive(folderUrl(root))).state, code: consent(gmail) });
  const linked = await authorize();
  assert.equal(linked.name, SHEET_NAME);
  const record = state.users['amy@outfit.local'].app_metadata.outfit_personal_photos;
  assert.deepEqual([files.get(record.sheetId).account, files.get(record.sheetId).parents], [gmail, [record.photoRoot]]);
  assert.deepEqual(files.get(record.photoRoot).parents, [root]);
  const { rev } = await amy.pull();
  await amy.push({ rev, upserts: { Items: [{ item_id: 'ITM-1', name: 'Amy 的外套' }] }, deletes: {} });

  await amy.unlinkDrive();
  await assert.rejects(amy.linkDrive(folderUrl(root)), { code: 'drive_auth' });
  assert.equal((await authorize()).sheetUrl, linked.sheetUrl);
  assert.equal((await amy.pull()).tables.Items[0].name, 'Amy 的外套');
  assert.deepEqual(state.users['amy@outfit.local'].app_metadata.outfit_personal_photos.folders, record.folders);
});

test('刪除單品主圖後同步：試算表移除舊照片列並更新主圖編號，另一台裝置同步後一致', async () => {
  const b = await ready();
  const multi = item('0002', 'a', {
    mainPhotoId: 'PH-0002',
    photos: [
      { photoId: 'PH-0002', entityType: 'item', entityId: 'ITM-0002', url: `idb:${hex('a')}`, originalFilename: 'a.jpg', mimeType: 'image/jpeg', role: '主圖' },
      { photoId: 'PH-0003', entityType: 'item', entityId: 'ITM-0002', url: `idb:${hex('b')}`, originalFilename: 'b.jpg', mimeType: 'image/jpeg', role: '細節' },
    ],
  });
  const pc = device(closet(multi));
  await syncDevice(b, pc);
  const phone = device();
  await syncDevice(b, phone);

  // 手機刪掉原本的主圖 PH-0002
  phone.ws = { ...phone.ws, items: phone.ws.items.map((i) => (i.itemId === 'ITM-0002' ? removeItemPhoto(i, 'PH-0002') : i)) };
  await syncDevice(b, phone);
  await syncDevice(b, pc);

  const pulled = await b.call('pull');
  assert.deepEqual(pulled.tables.Photos.map((p) => [p.photo_id, p.role]), [['PH-0003', '主圖']]);
  assert.equal(pulled.tables.Items[0].main_photo_id, 'PH-0003');
  for (const d of [pc, phone]) {
    assert.equal(d.ws.items[0].mainPhotoId, 'PH-0003');
    assert.deepEqual(d.ws.items[0].photos.map((p) => [p.photoId, p.role]), [['PH-0003', '主圖']]);
  }
});
