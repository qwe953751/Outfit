import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createBackend } from './support/fake-cloud.mjs';
import { DRIVE_SCOPES as BACKEND_SCOPES, folderIdFrom as backendFolderId, SHEET_NAME, TABLES } from '../supabase/functions/outfit-sync/handler.js';
import { COLUMNS, emptyRows, fromRows, indexRows, pendingOriginals, sameRows, toRows, withDriveFiles } from '../src/cloud/rows.ts';
import { DRIVE_FULL, DRIVE_SCOPES, downloadFile, folderIdFrom, originalName, redirectUri, startDriveLink, takeDriveReturn, trashFile, uploadFile } from '../src/cloud/drive.ts';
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
  assert.deepEqual(BACKEND_SCOPES, DRIVE_SCOPES);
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
  await amy.linkDrive({ code: b.googleCode({ account: 'amy-google' }), redirectUri: 'https://site.test/Outfit/', verifier: '', folder: amyFolder });
  const amyFolders = b.driveFiles('amy-google').length;
  // 她的資料夾＋三個原圖資料夾；已綁定的 AMYBOOK 沿用，不另建試算表。
  assert.equal(amyFolders, 4);

  await assert.rejects(amy.deleteAccount('wrong-pass'), { code: 'password' });
  assert.ok(b.state.users['amy@outfit.local']);
  await amy.deleteAccount('secret1');
  assert.equal(b.state.users['amy@outfit.local'], undefined);
  assert.ok([...b.state.google.refresh.values()].every((r) => r.revoked));
  assert.equal(b.driveFiles('amy-google').filter((f) => !f.trashed).length, amyFolders);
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

const SITE = 'https://site.test/Outfit/';
const folderUrl = (id) => `https://drive.google.com/drive/folders/${id}?usp=sharing`;
/** 登入、在自己的雲端硬碟建一個資料夾、貼連結並授權一次。 */
const linked = async (b, account = 'frank', password = 'correct-horse', google = 'frank-google') => {
  const api = session(await login(account, password));
  const folder = b.userFolder(google);
  const verifier = crypto.randomBytes(32).toString('base64url');
  const done = await api.linkDrive({ code: b.googleCode({ verifier, account: google, redirectUri: SITE }), redirectUri: SITE, verifier, folder: folderUrl(folder) });
  const grant = await api.driveAccess();
  return { api, folder, done, access: { ...grant, expiresAt: Date.now() + grant.expiresIn * 1000 } };
};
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

test('新使用者貼上自己的資料夾：授權一次後在那個資料夾裡建好試算表（分享給後端）與三個原圖資料夾，都是他自己的檔案', async (t) => {
  const b = createBackend();
  t.mock.method(globalThis, 'fetch', b.browserFetch);
  // 網址不是資料夾就不建立帳號。
  await assert.rejects(register({ account: 'amy', password: 'secret1', name: 'Amy', folder: 'https://docs.google.com/spreadsheets/d/X/edit', mode: 'oauth' }), { code: 'bad_request' });
  assert.equal(b.state.users['amy@outfit.local'], undefined);
  const folder = b.userFolder('amy-google', { name: 'Amy 的衣櫃' });
  const created = await register({ account: 'amy', password: 'secret1', name: 'Amy', folder: folderUrl(folder), mode: 'oauth' });
  assert.equal(created.googleClientId, 'client.test');
  assert.deepEqual(b.state.users['amy@outfit.local'].app_metadata.outfit_drive, { root: folder });
  const amy = session(await login('amy', 'secret1'));
  const me = await amy.me();
  // 還沒授權：畫面帶出註冊時貼的資料夾，等本人按「連結 Google」。
  assert.deepEqual([me.drive, me.sheetUrl], [{ linked: false, mode: '', folderUrl: `https://drive.google.com/drive/folders/${folder}`, ready: false }, '']);

  const verifier = crypto.randomBytes(32).toString('base64url');
  const done = await amy.linkDrive({ code: b.googleCode({ verifier, account: 'amy-google' }), redirectUri: SITE, verifier });
  const kids = childrenOf(b, folder);
  assert.deepEqual(kids.map((f) => [f.name, f.account]).sort(), [
    [SHEET_NAME, 'amy-google'], ['單品原圖', 'amy-google'], ['實穿原圖', 'amy-google'], ['靈感原圖', 'amy-google'],
  ]);
  const sheet = kids.find((f) => f.name === SHEET_NAME);
  // 試算表分享給 service account（編輯者、不寄信），後端才讀寫得到；分頁已建好。
  assert.deepEqual(sheet.shares, [{ type: 'user', role: 'writer', emailAddress: 'robot@google.test', notify: false }]);
  assert.ok(b.state.books[sheet.id].sheets.some((s) => s.title === 'Items'));
  assert.deepEqual([done.name, done.sheetUrl, done.folderUrl], [SHEET_NAME, `https://docs.google.com/spreadsheets/d/${sheet.id}/edit`, `https://drive.google.com/drive/folders/${folder}`]);
  const meta = b.state.users['amy@outfit.local'].app_metadata;
  assert.equal(meta.outfit_sheet, sheet.id);
  assert.deepEqual(Object.keys(meta.outfit_drive).sort(), ['inspiration', 'item', 'root', 'sheet', 'token', 'wear']);
  // refresh token 不以明文出現在帳號設定（登入憑證裡看得到 app_metadata）。
  const refresh = [...b.state.google.refresh.keys()].at(-1);
  assert.ok(!JSON.stringify(meta).includes(refresh));
  const after = await amy.me();
  assert.deepEqual([after.drive, after.sheetUrl], [{ linked: true, mode: 'oauth', folderUrl: done.folderUrl, ready: true }, done.sheetUrl]);
  assert.equal((await amy.pull()).name, SHEET_NAME);

  // 再授權一次（例如換了裝置又按連結）：沿用同一份試算表與資料夾，不會多一份。
  await amy.linkDrive({ code: b.googleCode({ verifier, account: 'amy-google' }), redirectUri: SITE, verifier });
  assert.equal(childrenOf(b, folder).length, 4);

  // 連結中不能換資料夾（使用者 2026-12-13 指定）：貼別的資料夾一律擋下，那裡什麼都不建，原本的照用。
  const other = b.userFolder('amy-google', { name: '別的資料夾' });
  await assert.rejects(amy.linkDrive({ folder: folderUrl(other) }), { code: 'drive_folder_locked', message: /不能更換/ });
  await assert.rejects(
    amy.linkDrive({ code: b.googleCode({ verifier, account: 'amy-google' }), redirectUri: SITE, verifier, folder: folderUrl(other) }),
    { code: 'drive_folder_locked' }
  );
  assert.equal(childrenOf(b, other).length, 0);
  assert.deepEqual([b.state.users['amy@outfit.local'].app_metadata.outfit_drive.root, (await amy.me()).drive.ready], [folder, true]);
  // 同一個資料夾（重新檢查）照常。
  assert.equal((await amy.linkDrive({ folder: folderUrl(folder) })).sheetUrl, done.sheetUrl);

  // 解除連結後可以改綁任意資料夾：在新資料夾建試算表與原圖資料夾，舊資料夾的檔案不動也不沿用。
  await amy.unlinkDrive();
  const moved = await amy.linkDrive({ code: b.googleCode({ verifier, account: 'amy-google' }), redirectUri: SITE, verifier, folder: folderUrl(other) });
  const kidsOther = childrenOf(b, other);
  assert.deepEqual(kidsOther.map((f) => f.name).sort(), [SHEET_NAME, '單品原圖', '實穿原圖', '靈感原圖']);
  const newSheet = kidsOther.find((f) => f.name === SHEET_NAME);
  assert.equal(moved.sheetUrl, `https://docs.google.com/spreadsheets/d/${newSheet.id}/edit`);
  assert.notEqual(moved.sheetUrl, done.sheetUrl);
  assert.equal(childrenOf(b, folder).length, 4);
  const movedMeta = b.state.users['amy@outfit.local'].app_metadata;
  assert.deepEqual([movedMeta.outfit_drive.root, movedMeta.outfit_sheet], [other, newSheet.id]);
  assert.ok(Object.values((await amy.driveAccess()).folders).every((id) => b.state.google.files.get(id).parents.includes(other)));
  assert.deepEqual((await amy.me()).drive, { linked: true, mode: 'oauth', folderUrl: `https://drive.google.com/drive/folders/${other}`, ready: true });

  // 再解除、改回原本的資料夾：接上那裡原本的試算表與原圖資料夾，不另建。
  await amy.unlinkDrive();
  const home = await amy.linkDrive({ code: b.googleCode({ verifier, account: 'amy-google' }), redirectUri: SITE, verifier, folder: folderUrl(folder) });
  assert.equal(home.sheetUrl, done.sheetUrl);
  assert.equal(childrenOf(b, folder).length, 4);
});

test('綁定的資料夾有問題時說清楚原因讓使用者排查（連結中不能換資料夾）；授權先留著，排查好按重新檢查；Frank 原本的試算表照用', async (t) => {
  const b = createBackend();
  t.mock.method(globalThis, 'fetch', b.browserFetch);
  const frank = session(await login('frank', 'correct-horse'));
  assert.deepEqual([(await frank.me()).drive, (await frank.me()).googleClientId], [{ linked: false, mode: '', folderUrl: '', ready: false }, 'client.test']);
  assert.deepEqual(await frank.driveAccess(), { linked: false, mode: '' });
  const verifier = crypto.randomBytes(32).toString('base64url');
  const code = (over = {}) => b.googleCode({ verifier, ...over });
  // 別人的資料夾，只分享「檢視」給 Frank 的 Google 帳號。
  const shared = b.userFolder('boss-google', { name: '家人共用', viewers: ['frank-google'] });

  // 授權碼、驗證碼或重新導向網址不對都不收；少勾權限不收，並撤銷那次授權。
  await assert.rejects(frank.linkDrive({ code: code(), redirectUri: SITE, verifier: 'wrong', folder: shared }), { code: 'drive_auth' });
  await assert.rejects(frank.linkDrive({ code: code(), redirectUri: 'https://evil.test/', verifier, folder: shared }), { code: 'drive_auth' });
  await assert.rejects(frank.linkDrive({ code: code({ scope: DRIVE_SCOPES[1] }), redirectUri: SITE, verifier, folder: shared }), { code: 'drive_scope' });
  assert.ok([...b.state.google.refresh.values()].every((r) => r.revoked));
  await assert.rejects(frank.linkDrive({ code: code(), redirectUri: SITE, verifier }), { code: 'bad_request', message: /資料夾的網址/ });

  // 只有檢視權限：授權和資料夾都存下來，回原因與排查方式；畫面顯示還沒設定好，資料夾裡什麼都沒建。
  await assert.rejects(frank.linkDrive({ code: code(), redirectUri: SITE, verifier, folder: folderUrl(shared) }), {
    code: 'drive_folder',
    message: /只有檢視權限.*「編輯者」.*重新檢查/,
  });
  assert.deepEqual((await frank.me()).drive, { linked: true, mode: 'oauth', folderUrl: `https://drive.google.com/drive/folders/${shared}`, ready: false });
  await assert.rejects(frank.driveAccess(), { code: 'drive_folder', message: /只有檢視權限/ });
  assert.equal(childrenOf(b, shared).length, 0);
  // 連結中不能改貼別的資料夾來繞過。
  const mine = b.userFolder('frank-google');
  await assert.rejects(frank.linkDrive({ folder: folderUrl(mine) }), { code: 'drive_folder_locked' });
  assert.equal(childrenOf(b, mine).length, 0);

  // 擁有者把 Frank 改成編輯者後按「重新檢查」：不用再授權，原圖資料夾建在同一個資料夾、是 Frank 的檔案；原本的試算表沿用。
  b.state.google.files.get(shared).editors = ['frank-google'];
  const done = await frank.linkDrive({});
  assert.deepEqual(childrenOf(b, shared).map((f) => [f.name, f.account]).sort(), [['單品原圖', 'frank-google'], ['實穿原圖', 'frank-google'], ['靈感原圖', 'frank-google']]);
  assert.deepEqual([done.name, done.sheetUrl], ['Outfit-Frank', 'https://docs.google.com/spreadsheets/d/BOOK/edit']);
  const meta = b.state.users['frank@outfit.local'].app_metadata;
  assert.deepEqual([meta.outfit_sheet, meta.outfit_drive.sheet, meta.outfit_drive.root], ['BOOK', 'BOOK', shared]);
  assert.equal((await frank.me()).drive.ready, true);

  // 資料夾被丟進垃圾桶：說要從垃圾桶還原；還原後重新檢查就好。
  b.state.google.files.get(shared).trashed = true;
  await assert.rejects(frank.linkDrive({}), { code: 'drive_folder', message: /垃圾桶.*重新檢查/ });
  b.state.google.files.get(shared).trashed = false;
  assert.equal((await frank.linkDrive({})).sheetUrl, done.sheetUrl);

  // 綁定的不是資料夾（建立帳號時貼了檔案的編號）：說清楚是網址的問題，請使用者解除連結後重新綁定。
  const file = b.userFolder('amy-google');
  b.state.google.files.get(file).mimeType = 'image/jpeg';
  await register({ account: 'cara', password: 'secret1', name: 'Cara', folder: file, mode: 'oauth' });
  const cara = session(await login('cara', 'secret1'));
  await assert.rejects(cara.linkDrive({ code: b.googleCode({ account: 'amy-google' }), redirectUri: SITE, verifier: '' }), {
    code: 'drive_folder',
    message: /不是雲端硬碟的資料夾.*解除連結/,
  });
  const right = b.userFolder('amy-google', { name: 'Cara 的衣櫃' });
  await assert.rejects(cara.linkDrive({ folder: folderUrl(right) }), { code: 'drive_folder_locked', message: /解除連結/ });
  await cara.unlinkDrive();
  await cara.linkDrive({ code: b.googleCode({ account: 'amy-google' }), redirectUri: SITE, verifier: '', folder: folderUrl(right) });
  assert.deepEqual((await cara.me()).drive, { linked: true, mode: 'oauth', folderUrl: `https://drive.google.com/drive/folders/${right}`, ready: true });

  // 建立帳號時貼的資料夾也只是預填：第一次連結時可以改貼別的。
  const first = b.userFolder('dan-google');
  const better = b.userFolder('dan-google');
  await register({ account: 'dan', password: 'secret1', name: 'Dan', folder: folderUrl(first), mode: 'oauth' });
  const dan = session(await login('dan', 'secret1'));
  await dan.linkDrive({ code: b.googleCode({ account: 'dan-google' }), redirectUri: SITE, verifier: '', folder: folderUrl(better) });
  assert.deepEqual([childrenOf(b, first).length, childrenOf(b, better).length], [0, 4]);
});

test('連結之後：原圖資料夾被丟掉會重建；使用者的資料夾不見了照片先等；撤銷授權要重新連結；解除連結停止同步，重連沿用原本的', async (t) => {
  const b = createBackend();
  t.mock.method(globalThis, 'fetch', b.browserFetch);
  const { api: frank, folder, access } = await linked(b);
  assert.ok(access.token.startsWith('ya29.') && access.expiresIn > 0);
  const saved = () => b.state.users['frank@outfit.local'].app_metadata.outfit_drive;
  const first = { ...saved() };
  assert.deepEqual(access.folders, { item: first.item, inspiration: first.inspiration, wear: first.wear });

  // 使用者把「單品原圖」丟進垃圾桶：下次發憑證時在他的資料夾裡重建，並記住新的。
  b.state.google.files.get(first.item).trashed = true;
  const again = await frank.driveAccess();
  assert.notEqual(again.folders.item, first.item);
  assert.ok(b.state.google.files.get(again.folders.item).parents.includes(folder));
  assert.equal(saved().item, again.folders.item);
  // 使用者自己的資料夾被丟進垃圾桶：照片先等、跳出原因請使用者排查，授權保留。
  b.state.google.files.get(folder).trashed = true;
  await assert.rejects(frank.driveAccess(), { code: 'drive_folder' });
  assert.equal((await frank.me()).drive.linked, true);
  b.state.google.files.get(folder).trashed = false;
  assert.equal((await frank.me()).drive.ready, true);

  // 使用者在 Google 帳號移除了網站的存取權：要重新連結；資料夾編號留著，重新連結沿用同一組。
  const refresh = [...b.state.google.refresh.keys()].at(-1);
  b.state.google.refresh.get(refresh).revoked = true;
  await assert.rejects(frank.driveAccess(), { code: 'drive_auth' });
  assert.equal((await frank.me()).drive.linked, false);
  const verifier = crypto.randomBytes(32).toString('base64url');
  await frank.linkDrive({ code: b.googleCode({ verifier }), redirectUri: SITE, verifier });
  assert.deepEqual([saved().root, saved().item], [folder, again.folders.item]);

  // 解除連結：撤銷授權、停止同步試算表；雲端硬碟的檔案不動。重新連結回到原本的試算表。
  await frank.unlinkDrive();
  const me = await frank.me();
  assert.deepEqual([me.drive.linked, me.sheetUrl], [false, '']);
  assert.ok([...b.state.google.refresh.values()].every((r) => r.revoked));
  assert.equal(childrenOf(b, folder).length, 3);
  const back = await frank.linkDrive({ code: b.googleCode({ verifier }), redirectUri: SITE, verifier });
  assert.equal(back.sheetUrl, 'https://docs.google.com/spreadsheets/d/BOOK/edit');
});

test('連結時 Google 試算表暫時故障：不會當成沒有試算表而另建一份', async (t) => {
  const b = createBackend();
  t.mock.method(globalThis, 'fetch', b.browserFetch);
  const frank = session(await login('frank', 'correct-horse'));
  const folder = b.userFolder('frank-google');
  b.state.sheetsDown = true;
  await assert.rejects(frank.linkDrive({ code: b.googleCode(), redirectUri: SITE, verifier: '', folder }));
  assert.ok(!childrenOf(b, folder).some((f) => f.name === SHEET_NAME));
  b.state.sheetsDown = false;
  // 恢復後重新檢查（不用再授權）就接上原本那份。
  assert.equal((await frank.linkDrive({ folder })).sheetUrl, 'https://docs.google.com/spreadsheets/d/BOOK/edit');
});

test('後端沒設定 Google 授權時說清楚缺什麼，不用假值繼續，也不清掉已連結的授權', async (t) => {
  const b = createBackend();
  t.mock.method(globalThis, 'fetch', b.browserFetch);
  const { api: frank, folder } = await linked(b);
  const key = b.env.OUTFIT_TOKEN_KEY;
  delete b.env.OUTFIT_TOKEN_KEY;
  await assert.rejects(frank.driveAccess(), { code: 'not_ready', message: /OUTFIT_TOKEN_KEY/ });
  await assert.rejects(frank.linkDrive({ code: b.googleCode(), redirectUri: SITE, verifier: '', folder }), { code: 'not_ready', message: /OUTFIT_TOKEN_KEY/ });
  b.env.OUTFIT_TOKEN_KEY = key;
  assert.equal((await frank.driveAccess()).linked, true);
  // 金鑰換了（舊授權解不開）才算授權失效，要重新連結。
  b.env.OUTFIT_TOKEN_KEY = crypto.randomBytes(32).toString('base64');
  await assert.rejects(frank.driveAccess(), { code: 'drive_auth' });
  assert.equal((await frank.me()).drive.linked, false);
  b.env.GOOGLE_OAUTH_CLIENT_ID = '';
  assert.equal((await frank.me()).googleClientId, '');
});

test('瀏覽器只向 Outfit 和 Google 中繼服務傳送請求，原圖分段持久化，預覽圖只供自己讀取', async (t) => {
  const b = createBackend();
  const browserHosts = new Set();
  t.mock.method(globalThis, 'fetch', (url, init) => {
    browserHosts.add(new URL(url).host);
    if (new URL(url).host === 'script.google.com') {
      assert.equal(init.headers['Content-Type'], 'text/plain');
      assert.equal(init.credentials, 'omit');
    }
    return b.browserFetch(url, init);
  });
  const { api, access } = await linked(b);
  assert.deepEqual(await api.drivePhotoStatus(), { linked: true, folderUrl: access.folderUrl });
  const content = Buffer.alloc(2 * 1024 * 1024 + 53, 37);
  const original = new File([content], 'IMG_0492.HEIC', { type: 'image/heic' });
  const key = hex('c');
  const file = { kind: 'item', name: originalName('PH-0103', original, {}), blob: original, mimeType: original.type, key };
  const id = await uploadFile(api, file);
  assert.equal(await uploadFile(api, file), id);
  const stored = b.state.google.files.get(id);
  assert.deepEqual(
    [stored.name, stored.parents, stored.mimeType, stored.data, stored.account],
    ['PH-0103.heic', [access.folders.item], 'image/heic', content, 'frank-google']
  );

  const preview = await uploadFile(api, { kind: 'preview', name: `${key}.jpg`, blob: new Blob(['small-jpeg']), mimeType: 'image/jpeg', key });
  assert.notEqual(preview, id);
  assert.equal(await (await downloadFile(api, preview, key)).text(), 'small-jpeg');
  assert.equal(await downloadFile(api, preview, hex('d')), null);
  assert.equal(await downloadFile(api, id, key), null);
  assert.deepEqual(await api.drivePhotoTrash(id, hex('d')), { trashed: false });
  assert.equal(stored.trashed, false);
  await trashFile(api, id, key);
  assert.equal(stored.trashed, true);
  assert.notEqual(await uploadFile(api, file), id);

  b.setQuota('frank-google', 1);
  const big = { ...file, key: hex('d'), blob: new File([Buffer.alloc(64)], 'IMG_1.JPG', { type: 'image/jpeg' }) };
  await assert.rejects(uploadFile(api, big), { code: 'drive_full', message: DRIVE_FULL });

  b.addUser('amy@outfit.local', 'secret1', { outfit_access: 'member' });
  const amy = await linked(b, 'amy', 'secret1', 'amy-google');
  assert.equal(await downloadFile(amy.api, preview, key), null);
  const signed = await api.drivePhotoRead(preview, key);
  const unauthenticated = await b.raw({ ...signed, action: 'drivePhotoReadGrant' });
  assert.equal(unauthenticated.status, 401);
  const forged = await b.raw({ ...signed, ticket: signed.ticket.replace(preview, id), action: 'drivePhotoReadGrant' },
    b.env.OUTFIT_DRIVE_READER_KEY);
  assert.equal(forged.status, 401);

  await api.unlinkDrive();
  const noLongerLinked = await b.raw({ ...signed, action: 'drivePhotoReadGrant' }, b.env.OUTFIT_DRIVE_READER_KEY);
  assert.equal(noLongerLinked.status, 403);
  assert.deepEqual([...browserHosts].sort(), [new URL(SUPABASE.url).host, 'script.google.com'].sort());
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

test('前端：連結雲端硬碟走 Google 授權畫面（PKCE），回到網站時核對 state 並清掉網址參數', async (t) => {
  const store = new Map();
  const loc = { origin: 'https://qwe953751.github.io', pathname: '/Outfit/index.html', search: '', hash: '' };
  // Node 沒有這幾個瀏覽器物件，暫時放上假的，測完拿掉。
  const fakes = {
    location: loc,
    sessionStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) },
    history: { replaceState: (_s, _t, url) => { loc.search = new URL(url, loc.origin).search; } },
  };
  const before = Object.fromEntries(Object.keys(fakes).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  for (const [k, v] of Object.entries(fakes)) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  t.after(() => {
    for (const [k, d] of Object.entries(before)) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete globalThis[k];
    }
  });
  assert.equal(redirectUri(), 'https://qwe953751.github.io/Outfit/');
  const owner = { profileId: 'USR-FRANK', loginId: 'L1', folder: 'https://drive.google.com/drive/folders/F1' };
  const url = new URL(await startDriveLink('client.test', owner));
  const q = url.searchParams;
  assert.deepEqual(
    [url.origin, q.get('client_id'), q.get('redirect_uri'), q.get('scope'), q.get('access_type'), q.get('code_challenge_method')],
    ['https://accounts.google.com', 'client.test', 'https://qwe953751.github.io/Outfit/', DRIVE_SCOPES.join(' '), 'offline', 'S256']
  );
  const saved = JSON.parse(store.get('outfit-drive-link'));
  assert.equal(q.get('code_challenge'), crypto.createHash('sha256').update(saved.verifier).digest('base64url'));

  loc.search = `?notesTab=x&code=4%2Fabc&state=${q.get('state')}&scope=s`;
  assert.deepEqual(takeDriveReturn(), { kind: 'code', code: '4/abc', verifier: saved.verifier, ...owner });
  assert.equal(loc.search, '?notesTab=x');
  assert.deepEqual(takeDriveReturn(), { kind: 'none' });
  // 別人偽造的回應（state 不符）不理會；按取消回來說取消了。
  await startDriveLink('client.test', owner);
  loc.search = '?code=evil&state=forged';
  assert.deepEqual(takeDriveReturn(), { kind: 'none' });
  const state = new URL(await startDriveLink('client.test', owner)).searchParams.get('state');
  loc.search = `?error=access_denied&state=${state}`;
  assert.deepEqual(takeDriveReturn(), { kind: 'cancelled' });
});

/* ---------- 只用連結（使用者 2026-12-13 指定：資料夾開「知道連結的任何人＝編輯者」，不授權 Google） ---------- */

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
  assert.deepEqual(await amy.driveAccess(), { linked: false, mode: 'link' });
  const meta = b.state.users['amy@outfit.local'].app_metadata;
  assert.deepEqual([meta.outfit_sheet, meta.outfit_drive], [blank, { root: folder, mode: 'link', sheet: blank }]);

  // 連結中不能換資料夾（授權 Google 也不能拿來換）。
  const other = b.userFolder('amy-google', { anyone: 'writer' });
  b.userSheet('amy-google', other);
  await assert.rejects(amy.linkFolder(folderUrl(other)), { code: 'drive_folder_locked' });
  await assert.rejects(amy.linkDrive({ code: b.googleCode({ account: 'amy-google' }), redirectUri: SITE, verifier: '', folder: folderUrl(other) }), {
    code: 'drive_folder_locked',
  });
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
  await assert.rejects(frank.linkFolder(folderUrl(folder)), { code: 'drive_folder', message: /打不開.*知道連結的任何人.*編輯者.*重新檢查/ });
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
  // 改好後重新檢查：Frank 原本的試算表（已分享給 service account）沿用，不另建。
  const done = await frank.linkFolder();
  assert.deepEqual([done.name, done.sheetUrl], ['Outfit-Frank', 'https://docs.google.com/spreadsheets/d/BOOK/edit']);
  assert.equal(childrenOf(b, folder).length, 0);

  // service account 建得了檔（例如舊的、有空間的）時：直接在資料夾裡建好「Outfit 衣櫃資料」。
  b.state.serviceAccountCanCreate = true;
  const own = b.userFolder('ben-google', { anyone: 'writer' });
  const ben = await register({ account: 'ben', password: 'secret1', folder: folderUrl(own), mode: 'link' });
  assert.equal(ben.link.name, SHEET_NAME);
  assert.deepEqual(childrenOf(b, own).map((f) => f.name), [SHEET_NAME]);
});

test('只用連結改授權 Google：同一個資料夾、試算表沿用，另外建原圖資料夾；選授權但後端還沒設定時改走只用連結', async (t) => {
  const b = createBackend();
  t.mock.method(globalThis, 'fetch', b.browserFetch);
  const folder = b.userFolder('amy-google', { anyone: 'writer' });
  const blank = b.userSheet('amy-google', folder);
  await register({ account: 'amy', password: 'secret1', folder: folderUrl(folder) });
  const amy = session(await login('amy', 'secret1'));
  const verifier = crypto.randomBytes(32).toString('base64url');
  const done = await amy.linkDrive({ code: b.googleCode({ verifier, account: 'amy-google' }), redirectUri: SITE, verifier, folder: folderUrl(folder) });
  assert.equal(done.sheetUrl, `https://docs.google.com/spreadsheets/d/${blank}/edit`);
  assert.deepEqual(childrenOf(b, folder).map((f) => f.name).sort(), [SHEET_NAME, '單品原圖', '實穿原圖', '靈感原圖']);
  assert.deepEqual((await amy.me()).drive, { linked: true, mode: 'oauth', folderUrl: `https://drive.google.com/drive/folders/${folder}`, ready: true });
  // 已授權就不能退回只用連結。
  await assert.rejects(amy.linkFolder(), { code: 'drive_folder_locked' });
  assert.equal((await amy.driveAccess()).linked, true);

  // 後端還沒設定 Google 授權：選了授權 Google 也先用連結接好。
  b.env.GOOGLE_OAUTH_CLIENT_ID = '';
  const own = b.userFolder('cara-google', { anyone: 'writer' });
  b.userSheet('cara-google', own);
  const cara = await register({ account: 'cara', password: 'secret1', folder: folderUrl(own), mode: 'oauth' });
  assert.deepEqual([cara.mode, cara.link.mode], ['link', 'link']);
});
