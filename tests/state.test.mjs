import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSnapshot } from '../src/state/migrate.ts';
import { saveSiteNote } from '../src/state/notes.ts';
import {
  demoWorkspace,
  filterWardrobeItems,
  hasDemoContent,
  initialAppData,
  isDemoItem,
  isSafeWebUrl,
  itemMatchesQuery,
  localDate,
  nextId,
  normalizeWebUrl,
  removeDemoContent,
  removeItemPhoto,
  wardrobeFilterOptions,
} from '../src/state/workspace.ts';

const userItem = (itemId, name = '我的外套') => ({
  itemId,
  name,
  category: '外套',
  color: '黑色',
  colorHex: '#111111',
  fit: '',
  wearStatus: '可穿',
  mainPhotoId: 'PH-9001',
  photos: [{ photoId: 'PH-9001', url: 'data:image/jpeg;base64,AAAA', role: '主圖' }],
  tags: [],
  wearCount: 3,
});

const v1 = (over = {}) => ({
  schemaVersion: 1,
  savedAt: '2026-12-01T00:00:00Z',
  currentUserId: 'USR-FRANK',
  profiles: [
    { profileId: 'USR-FRANK', displayName: 'Frank', avatarInitials: 'FR', passwordDemo: 'x' },
    { profileId: 'USR-AMBER', displayName: 'Amber', avatarInitials: 'AM', passwordDemo: 'y' },
  ],
  frankItems: [userItem('TOP-0099')],
  frankInspirations: [{ inspirationId: 'INS-0009', photos: [] }],
  frankPreferences: [{ preferenceId: 'PREF-9', rule: '不要黃色' }],
  frankSavedOutfits: [{ outfitId: 'OUT-0009', title: '我的', slots: [] }],
  frankWearLogs: [{ wearId: 'WEAR-0009', itemIds: ['TOP-0099'], notes: '好穿' }],
  frankMessages: [
    { id: 'MSG-01', role: 'agent', text: '示範' },
    { id: 'MSG-777', role: 'user', text: '我寫的' },
  ],
  amberItems: [{ itemId: 'AMB-0001' }, { itemId: 'AMB-0002' }],
  amberMessages: [{ id: 'AMB-MSG-1' }],
  ...over,
});

test('舊版資料遷移：單品、靈感、搭配、實穿、偏好與自己寫的訊息都保留，密碼欄位不帶過來', () => {
  const data = normalizeSnapshot(v1());
  const ws = data.workspaces['USR-FRANK'];
  assert.deepEqual(ws.items, [userItem('TOP-0099')]);
  assert.equal(ws.inspirations.length, 1);
  assert.equal(ws.savedOutfits.length, 1);
  assert.equal(ws.wearLogs.length, 1);
  assert.equal(ws.preferences.length, 1);
  assert.deepEqual(ws.messages.map((m) => m.id), ['MSG-777']);
  assert.ok(!JSON.stringify(data).includes('passwordDemo'));
});

test('舊版升級：預設使用者對應到帳號 frank，其他沒有帳號的使用者連同資料移除，沒登入就先當訪客', () => {
  const data = normalizeSnapshot(v1({ amberItems: [{ itemId: 'AMB-0001' }, userItem('AMB-0003')] }));
  assert.deepEqual(data.profiles.map((p) => p.profileId), ['USR-GUEST', 'USR-FRANK']);
  assert.deepEqual(Object.keys(data.workspaces), ['USR-GUEST', 'USR-FRANK']);
  assert.equal(data.currentUserId, 'USR-GUEST');
  assert.ok(hasDemoContent(data.workspaces['USR-GUEST']));
  assert.ok(!data.workspaces['USR-FRANK'].items.some((i) => i.itemId === 'AMB-0003'));
  assert.deepEqual(
    [data.cloud['USR-FRANK'].email, data.cloud['USR-FRANK'].role, data.cloud['USR-FRANK'].loginId, data.cloud['USR-FRANK'].sheetUrl],
    ['frank@outfit.local', 'owner', '', '']
  );
});

test('備份來回不變；認不得的格式回 null，不會拿來覆蓋資料', () => {
  const data = initialAppData();
  const again = normalizeSnapshot(JSON.parse(JSON.stringify(data)));
  assert.deepEqual(JSON.parse(JSON.stringify(again)), JSON.parse(JSON.stringify(data)));
  for (const bad of [null, [], 'x', {}, { schemaVersion: 3 }, { schemaVersion: 2 }, { schemaVersion: 1 }]) {
    assert.equal(normalizeSnapshot(bad), null);
  }
});

test('舊衣櫃升級後保留原資料；共用筆記隨備份還原，拒絕覆蓋較新的異常紀錄', () => {
  const original = initialAppData();
  const { notes: unusedNotes, ...previous } = original;
  const restored = normalizeSnapshot({ ...previous, schemaVersion: 3 });
  assert.equal(restored.schemaVersion, 8);
  assert.deepEqual(restored.workspaces, original.workspaces);
  assert.deepEqual(restored.notes, []);
  const content = {
    section: 'incidents', title: '發佈流程中斷', body: '工作未完成',
    status: '待處理', source: 'GitHub Pages', occurredAt: '2026-12-09T09:00:00Z',
  };
  const first = saveSiteNote(restored.notes, content, 'Frank');
  const updated = saveSiteNote(first, { ...content, status: '已完成' }, 'Amber', first[0]);
  assert.deepEqual(normalizeSnapshot(JSON.parse(JSON.stringify({ ...restored, notes: updated }))).notes, updated);
  assert.equal(updated[0].author, 'Frank');
  assert.throws(() => saveSiteNote(updated, content, 'Amber', first[0]), /重新開啟/);
});

test('清空示範資料：只留使用者自己的內容，以及自己的紀錄引用到的單品', () => {
  const ws = demoWorkspace();
  const [renamed, worn] = ws.items;
  const cleaned = removeDemoContent({
    ...ws,
    items: [{ ...renamed, name: '我改過名字' }, ...ws.items.slice(1), userItem('TOP-0099')],
    wearLogs: [...ws.wearLogs, { wearId: 'WEAR-0999', itemIds: [worn.itemId], notes: '我的紀錄' }],
  });
  assert.deepEqual(
    cleaned.items.map((i) => i.itemId).sort(),
    [renamed.itemId, worn.itemId, 'TOP-0099'].sort()
  );
  assert.deepEqual(cleaned.wearLogs.map((w) => w.wearId), ['WEAR-0999']);
  assert.equal(cleaned.savedOutfits.length, 0);
  assert.equal(hasDemoContent(removeDemoContent(demoWorkspace())), false);
});

test('編號取最大值 +1，刪掉中間的不撞號；日期用本地時區', () => {
  assert.equal(nextId('TOP', ['TOP-0001', 'TOP-0007', 'BAG-0020']), 'TOP-0008');
  assert.equal(nextId('TOP', ['TOP-0007'], 2), 'TOP-0010');
  assert.equal(nextId('TOP', []), 'TOP-0001');
  assert.equal(localDate(new Date(2026, 11, 8, 0, 5)), '2026-12-08');
});

test('v2 評價移到當時顯示的搭配版本；再次匯入不會覆蓋各版本的評價', () => {
  const old = initialAppData();
  old.schemaVersion = 2;
  const workspace = old.workspaces[old.currentUserId];
  const feedback = { sentiment: 'like', reasons: ['配色協調'], note: '穿搭留存' };
  workspace.proposals = [{ proposalId: 'P1', currentVersion: 2, versions: [{ version: 1 }, { version: 2 }], feedback }];
  const migrated = normalizeSnapshot(old);
  assert.equal(migrated.schemaVersion, 8);
  const proposal = migrated.workspaces[old.currentUserId].proposals[0];
  assert.equal(proposal.versions[0].feedback, undefined);
  assert.deepEqual(proposal.versions[1].feedback, feedback);
  assert.equal(proposal.feedback, undefined);
  assert.deepEqual(normalizeSnapshot(migrated).workspaces[old.currentUserId].proposals, [proposal]);
});

test('清空示範保留修改過或實穿用過的原卡與靈感關聯', () => {
  const ws = structuredClone(demoWorkspace());
  ws.items[0].fit = '使用者調整的版型';
  ws.inspirations[0].notes = '自己的收藏心得';
  const original = ws.savedOutfits[0];
  ws.wearLogs.push({ wearId: 'WEAR-1000', outfitId: original.outfitId, itemIds: [], notes: '自己的實穿' });
  const cleaned = removeDemoContent(ws);
  assert.equal(cleaned.items.find((item) => item.itemId === ws.items[0].itemId).fit, '使用者調整的版型');
  assert.equal(cleaned.inspirations.find((ins) => ins.inspirationId === ws.inspirations[0].inspirationId).notes, '自己的收藏心得');
  assert.ok(cleaned.savedOutfits.some((outfit) => outfit.outfitId === original.outfitId));
});

const v4 = (currentUserId, cloud) => ({
  schemaVersion: 4,
  savedAt: '',
  currentUserId,
  profiles: [
    { profileId: 'USR-FRANK', displayName: 'Frank', avatarInitials: 'FR' },
    { profileId: 'USR-0001', displayName: '1111', avatarInitials: '11' },
  ],
  workspaces: { 'USR-FRANK': { ...demoWorkspace(), items: [userItem('ITM-0100')] }, 'USR-0001': demoWorkspace() },
  notes: [],
  cloud,
});

test('v4 升級：登入中的 Frank 繼續登入；沒有帳號的使用者移除；之後每次讀都不變', () => {
  const link = { loginId: 'L1', access: 'a', refresh: 'r', name: 'Outfit-Frank', sheetUrl: 'u', base: {} };
  const migrated = normalizeSnapshot(v4('USR-FRANK', { 'USR-FRANK': link, 'USR-GONE': link }));
  assert.equal(migrated.schemaVersion, 8);
  assert.deepEqual(migrated.profiles.map((p) => p.profileId), ['USR-GUEST', 'USR-FRANK']);
  assert.deepEqual(Object.keys(migrated.cloud), ['USR-FRANK']);
  assert.equal(migrated.currentUserId, 'USR-FRANK');
  assert.deepEqual([migrated.cloud['USR-FRANK'].email, migrated.cloud['USR-FRANK'].role, migrated.cloud['USR-FRANK'].loginId], ['frank@outfit.local', 'owner', 'L1']);
  assert.deepEqual(migrated.workspaces['USR-FRANK'].items.map((i) => i.itemId), ['ITM-0100']);
  const json = (v) => JSON.parse(JSON.stringify(v));
  assert.deepEqual(json(normalizeSnapshot(json(migrated))), json(migrated));
});

test('v4 升級：沒連結雲端時預設使用者仍對應 frank，但要輸入密碼，先當訪客', () => {
  const migrated = normalizeSnapshot(v4('USR-0001', undefined));
  assert.equal(migrated.currentUserId, 'USR-GUEST');
  assert.deepEqual(Object.keys(migrated.workspaces), ['USR-GUEST', 'USR-FRANK']);
  assert.equal(migrated.cloud['USR-FRANK'].loginId, '');
  // v5 裡同一個帳號只對應一位使用者；登入失效的目前使用者保留，畫面才會請他重新登入。
  const twice = normalizeSnapshot({
    ...migrated,
    profiles: [...migrated.profiles, { profileId: 'USR-0002', displayName: '複本', avatarInitials: '複' }],
    workspaces: { ...migrated.workspaces, 'USR-0002': demoWorkspace() },
    cloud: { ...migrated.cloud, 'USR-0002': { ...migrated.cloud['USR-FRANK'], email: 'FRANK@outfit.local' } },
    currentUserId: 'USR-FRANK',
  });
  assert.deepEqual(Object.keys(twice.cloud), ['USR-FRANK']);
  assert.equal(twice.currentUserId, 'USR-FRANK');
});

test('雲端硬碟連結狀態每次讀資料都保留；格式不對就丟掉，等後端確認', () => {
  const link = { loginId: 'L1', access: 'a', refresh: 'r', name: 'Outfit-Frank', sheetUrl: 'u', base: {} };
  const migrated = normalizeSnapshot(v4('USR-FRANK', { 'USR-FRANK': link }));
  const drive = { linked: true, mode: 'workspace', folderUrl: 'https://drive.google.com/drive/folders/F1', ready: true };
  const saved = { ...migrated, cloud: { 'USR-FRANK': { ...migrated.cloud['USR-FRANK'], drive } } };
  const json = (v) => JSON.parse(JSON.stringify(v));
  assert.deepEqual(normalizeSnapshot(json(saved)).cloud['USR-FRANK'].drive, drive);
  // 照片的雲端硬碟編號在衣櫃資料裡，一起保留。
  const ws = saved.workspaces['USR-FRANK'];
  const withIds = { ...saved, workspaces: { ...saved.workspaces, 'USR-FRANK': { ...ws, items: ws.items.map((i) => ({ ...i, photos: i.photos.map((p) => ({ ...p, driveFileId: 'D1', previewFileId: 'P1' })) })) } } };
  assert.equal(normalizeSnapshot(json(withIds)).workspaces['USR-FRANK'].items[0].photos[0].driveFileId, 'D1');
  // 舊個人授權保留遷移提示，禁止被當成工作區或啟用 Worker。
  const older = { ...saved, cloud: { 'USR-FRANK': { ...saved.cloud['USR-FRANK'], drive: { linked: true, mode: 'oauth', folderUrl: '', ready: true } } } };
  assert.deepEqual(normalizeSnapshot(json(older)).cloud['USR-FRANK'].drive, { linked: false, mode: 'legacy', folderUrl: '', ready: false });
  // 只用連結的帳號：連結方式要留著，重新整理後面板才知道是哪一種。
  const linkOnly = { linked: false, mode: 'link', folderUrl: 'https://drive.google.com/drive/folders/F2', ready: true };
  const withMode = { ...saved, cloud: { 'USR-FRANK': { ...saved.cloud['USR-FRANK'], drive: linkOnly } } };
  assert.deepEqual(normalizeSnapshot(json(withMode)).cloud['USR-FRANK'].drive, linkOnly);
  const odd = { ...saved, cloud: { 'USR-FRANK': { ...saved.cloud['USR-FRANK'], drive: { ...linkOnly, mode: 'weird' } } } };
  assert.equal(normalizeSnapshot(json(odd)).cloud['USR-FRANK'].drive.mode, '');
  const broken = { ...saved, cloud: { 'USR-FRANK': { ...saved.cloud['USR-FRANK'], drive: 'yes' } } };
  assert.equal('drive' in normalizeSnapshot(json(broken)).cloud['USR-FRANK'], false);
});

test('單品官網連結驗證、搜尋與示範卡異動保留', () => {
  assert.equal(normalizeWebUrl('  ', '官網連結'), '');
  assert.equal(normalizeWebUrl(' https://example.com/item?id=1 ', '官網連結'), 'https://example.com/item?id=1');
  assert.equal(normalizeWebUrl('http://shop.example.org/p', '官網連結'), 'http://shop.example.org/p');
  assert.throws(() => normalizeWebUrl('example.com/item', '官網連結'), /https:\/\/ 或 http:\/\//);
  assert.throws(() => normalizeWebUrl('javascript:alert(1)', '官網連結'), /https:\/\/ 或 http:\/\//);
  assert.throws(() => normalizeWebUrl('https://', '官網連結'), /格式不正確/);
  assert.equal(isSafeWebUrl('https://example.com/a'), true);
  assert.equal(isSafeWebUrl('javascript:alert(1)'), false);
  assert.equal(isSafeWebUrl(undefined), false);

  const ws = structuredClone(demoWorkspace());
  ws.items[0].officialUrl = 'https://auralee.jp/item/123';
  assert.equal(isDemoItem(ws.items[0]), false);
  assert.equal(itemMatchesQuery(ws.items[0], 'auralee.jp'), true);
  const cleaned = removeDemoContent(ws);
  assert.equal(cleaned.items.find((i) => i.itemId === ws.items[0].itemId)?.officialUrl, 'https://auralee.jp/item/123');
});

test('刪除單品照片：可刪副圖與主圖（自動遞補新主圖）、禁止刪光最後一張、示範卡異動保留', () => {
  const base = {
    ...userItem('ITM-0002', '橄欖綠針織開襟衫'),
    mainPhotoId: 'PH-0105',
    photos: [
      { photoId: 'PH-0105', entityType: 'item', entityId: 'ITM-0002', url: 'idb:a', originalFilename: 'a.jpg', mimeType: 'image/jpeg', role: '主圖' },
      { photoId: 'PH-0106', entityType: 'item', entityId: 'ITM-0002', url: 'idb:b', originalFilename: 'b.jpg', mimeType: 'image/jpeg', role: '細節' },
      { photoId: 'PH-0107', entityType: 'item', entityId: 'ITM-0002', url: 'idb:c', originalFilename: 'c.jpg', mimeType: 'image/jpeg', role: '細節' },
    ],
  };

  // 刪除副圖：主圖不變
  const dropDetail = removeItemPhoto(base, 'PH-0106');
  assert.equal(dropDetail.mainPhotoId, 'PH-0105');
  assert.deepEqual(
    dropDetail.photos.map((p) => [p.photoId, p.role]),
    [['PH-0105', '主圖'], ['PH-0107', '細節']]
  );

  // 刪除主圖：剩餘第一張自動接替為主圖並更新 role
  const dropMain = removeItemPhoto(dropDetail, 'PH-0105');
  assert.equal(dropMain.mainPhotoId, 'PH-0107');
  assert.deepEqual(
    dropMain.photos.map((p) => [p.photoId, p.role]),
    [['PH-0107', '主圖']]
  );

  // 僅剩最後一張時拒絕刪除
  assert.throws(() => removeItemPhoto(dropMain, 'PH-0107'), /至少須保留 1 張照片/);

  // 不存在的照片編號回傳原物件（不異動）
  assert.equal(removeItemPhoto(dropMain, 'PH-9999'), dropMain);

  // 示範卡補照或刪照後不再視為未改動的示範卡
  const ws = structuredClone(demoWorkspace());
  const demo = ws.items[0];
  assert.equal(isDemoItem(demo), true);
  const withExtra = {
    ...demo,
    photos: [...demo.photos, { ...demo.photos[0], photoId: 'PH-9998', role: '細節' }],
  };
  assert.equal(isDemoItem(withExtra), false);
});

test('衣櫃篩選：可依品牌、聯名、顏色、版型、類別、可穿狀態與關鍵字組合篩選，並去除空白與重複', () => {
  const items = [
    { ...userItem('ITM-0101', '羊毛大衣'), category: '外套', color: '黑色', fit: '寬鬆', brand: ' UNIQLO ', collaboration: ' JWA ', wearStatus: '可穿' },
    { ...userItem('ITM-0102', '法蘭絨襯衫'), category: '上衣', color: '米白', fit: '合身', brand: 'UNIQLO', collaboration: 'JWA', wearStatus: '可穿' },
    { ...userItem('ITM-0103', '西裝寬褲'), category: '褲裙', color: '黑色', fit: '寬鬆', brand: "FREAK'S STORE", collaboration: 'McGREGOR COLLECTION', wearStatus: '清洗中' },
    { ...userItem('ITM-0104', '素面帆布包'), category: '包', color: '米白', fit: '', brand: '   ', collaboration: '   ', wearStatus: '可穿' },
  ];

  assert.deepEqual(wardrobeFilterOptions(items, 'brand'), ["FREAK'S STORE", 'UNIQLO']);
  assert.deepEqual(wardrobeFilterOptions(items, 'collaboration'), ['JWA', 'McGREGOR COLLECTION']);
  assert.deepEqual(wardrobeFilterOptions(items, 'color'), ['米白', '黑色']);
  assert.deepEqual(wardrobeFilterOptions(items, 'fit'), ['合身', '寬鬆']);

  const base = { categories: [], status: '全部', query: '', color: '', fit: '', brand: '', collaboration: '' };
  assert.deepEqual(
    filterWardrobeItems(items, { ...base, brand: 'UNIQLO' }).map((i) => i.itemId),
    ['ITM-0101', 'ITM-0102']
  );
  assert.deepEqual(
    filterWardrobeItems(items, { ...base, collaboration: 'McGREGOR COLLECTION' }).map((i) => i.itemId),
    ['ITM-0103']
  );
  assert.deepEqual(
    filterWardrobeItems(items, { ...base, query: 'mcgregor' }).map((i) => i.itemId),
    ['ITM-0103']
  );
  assert.deepEqual(
    filterWardrobeItems(items, { ...base, brand: 'UNIQLO', collaboration: 'JWA', color: '黑色', fit: '寬鬆' }).map((i) => i.itemId),
    ['ITM-0101']
  );
  assert.deepEqual(
    filterWardrobeItems(items, { ...base, brand: "FREAK'S STORE", status: '可穿' }).map((i) => i.itemId),
    []
  );
  assert.deepEqual(
    filterWardrobeItems(items, { ...base, brand: "FREAK'S STORE", status: '清洗中', categories: ['褲裙'] }).map((i) => i.itemId),
    ['ITM-0103']
  );

  // 示範卡填入聯名或貨號後不再視為未改動的示範卡，且關鍵字可搜尋貨號
  const ws = structuredClone(demoWorkspace());
  ws.items[0].collaboration = 'McGREGOR COLLECTION';
  assert.equal(isDemoItem(ws.items[0]), false);
  assert.equal(itemMatchesQuery(ws.items[0], 'McGREGOR'), true);
  const ws2 = structuredClone(demoWorkspace());
  ws2.items[0].productCode = '479616／標籤編號 241-479616(54-31)';
  assert.equal(isDemoItem(ws2.items[0]), false);
  assert.equal(itemMatchesQuery(ws2.items[0], '241-479616'), true);
  assert.equal(itemMatchesQuery(ws2.items[0], '479616'), true);
  const cleaned = removeDemoContent(ws);
  assert.equal(cleaned.items.find((i) => i.itemId === ws.items[0].itemId)?.collaboration, 'McGREGOR COLLECTION');
  const cleaned2 = removeDemoContent(ws2);
  assert.equal(cleaned2.items.find((i) => i.itemId === ws2.items[0].itemId)?.productCode, '479616／標籤編號 241-479616(54-31)');
});
