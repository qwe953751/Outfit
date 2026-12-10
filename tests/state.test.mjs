import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSnapshot } from '../src/state/migrate.ts';
import { saveSiteNote } from '../src/state/notes.ts';
import {
  demoWorkspace,
  hasDemoContent,
  initialAppData,
  localDate,
  nextId,
  removeDemoContent,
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

test('舊版 Amber：沒動過的測試衣櫃不帶，加過單品就保留且不混進 Frank', () => {
  assert.deepEqual(Object.keys(normalizeSnapshot(v1()).workspaces), ['USR-FRANK']);
  const data = normalizeSnapshot(v1({ amberItems: [{ itemId: 'AMB-0001' }, userItem('AMB-0003')] }));
  assert.equal(data.workspaces['USR-AMBER'].items.length, 2);
  assert.ok(!data.workspaces['USR-FRANK'].items.some((i) => i.itemId === 'AMB-0003'));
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
  assert.equal(restored.schemaVersion, 4);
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
  assert.equal(migrated.schemaVersion, 4);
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
