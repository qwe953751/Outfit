import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import test from 'node:test';
import { DEFAULT_OUTFIT_PROMPT, MAX_OUTFIT_PROMPT } from '../src/state/outfitPrompt.ts';
import { emptyWorkspace, startConversation } from '../src/state/workspace.ts';
import { appendChatMessage, applyChatStatus, chatInput, chatProgress, evidenceText, failChat, retryChat } from '../src/cloud/chat.ts';
import { describeRound, planRound, roundBlock } from '../src/cloud/round.ts';
import { fromRows, toRows } from '../src/cloud/rows.ts';
import { normalizeSnapshot, backupContents } from '../src/state/migrate.ts';
import {
  WORKER_VERSION, consensusIndices, mentionsEvent, normalizeEvidence, validateResult,
} from '../supabase/functions/outfit-sync/chat-contract.mjs';
import { buildChatInput, createChatActions } from '../supabase/functions/outfit-sync/chat.mjs';
import { outfitInstructions, processClaim, workOffer, workspaceReader } from '../worker/worker.mjs';
import { createBackend } from './support/fake-cloud.mjs';

const shirts = { item_id: 'top', category: '上衣', wear_status: '可穿', name: '白上衣' };
const pants = { item_id: 'bottom', category: '褲裙', wear_status: '可穿', name: '灰褲' };
const shoes = { item_id: 'shoe1', category: '鞋', wear_status: '可穿', name: '深色鞋' };
const flats = { item_id: 'shoe2', category: '鞋', wear_status: '可穿', name: '淺色鞋' };
const outer = { item_id: 'outer', category: '外套', wear_status: '可穿', name: '灰外套' };
const bag = { item_id: 'bag', category: '包', wear_status: '可穿', name: '提袋' };
const slot = (name, item) => ({ slot: name, itemId: item.item_id });
const first = [slot('上衣', shirts), slot('下身', pants), slot('鞋履', shoes), slot('外套', outer), slot('包袋', bag)];
const next = first.map((entry) => entry.slot === '鞋履' ? slot('鞋履', flats) : entry);
const card = (slots = first) => ({ title: '俐落休閒', style: '暖灰', reason: '外套敞開，比例更清楚。', slots });
const answer = (slots = first) => ({ reply: '今天可以這樣穿。', proposals: [card(slots)] });
const items = [shirts, pants, shoes, flats, outer, bag];
const makeInput = (kind = 'generate', target) => ({ kind, prompt: kind === 'generate' ? '今天怎麼穿？' : '只換鞋', items,
  photos: [], context: { constraints: [{ itemId: outer.item_id, role: 'must' }], target: target && { slots: target } },
});
const fail = (code, message) => Object.assign(new Error(message), { code });
const emptyTables = () => ({ Items: [], Photos: [], Inspirations: [], WearLogs: [], Preferences: [] });

const hex = (c) => c.repeat(64);
const photo = (id, key, over = {}) => ({ photoId: 'PH-' + id, entityType: 'item', entityId: id, url: 'idb:' + hex(key), originalFilename: 'a.jpg',
  mimeType: 'image/jpeg', role: '主圖', driveFileId: 'original_' + id, previewFileId: 'preview_file_' + id, ...over });
const owned = (id, name, category, key, over = {}) => ({
  itemId: id, name, category, color: '灰', colorHex: '#888888', fit: '', brand: '', size: '', material: '', location: '',
  ownershipStatus: '已擁有', wearStatus: '可穿', mainPhotoId: 'PH-' + id, photos: [photo(id, key)], tags: [], wearCount: 0, ...over,
});
/** 六件可穿（其中一件沒有照片）、一件清洗中、一則靈感、一筆有照片的實穿。 */
const closet = () => ({
  ...emptyWorkspace(),
  items: [
    owned('ITM-1', '白襯衫', '上衣', 'a'), owned('ITM-2', '灰長褲', '褲裙', 'b'), owned('ITM-3', '黑短靴', '鞋', 'c'),
    owned('ITM-4', '白球鞋', '鞋', 'd'), owned('ITM-5', '深藍西裝外套', '外套', 'e'),
    owned('ITM-6', '沒拍照的包', '包', 'f', { photos: [] }), owned('ITM-7', '清洗中的裙子', '褲裙', '1', { wearStatus: '清洗中' }),
  ],
  inspirations: [{ inspirationId: 'INS-1', title: '灰階層次', sourceName: '', sourceUrl: '', tags: [], notes: '', mainPhotoId: 'PH-INS-1',
    photos: [photo('INS-1', '2', { entityType: 'inspiration' })], createdAt: '2026-12-01', linkedOutfitCount: 0 }],
  wearLogs: [{ wearId: 'WEAR-1', date: '2026-12-10', occasion: '上班', comfort: '舒適', notes: '', itemIds: ['ITM-1'],
    photoUrl: 'idb:' + hex('3'), photoPreviewFileId: 'preview_file_wear' }],
});
const conditions = { occasion: '上班', temperature: 18, temperatureSource: '目前體感', precipProb: 20, weather: '多雲' };
const tablesOf = (ws) => Object.fromEntries(Object.entries(toRows(ws)).map(([name, rows]) => [name, Object.values(rows)]));
/** 走網站真正的規劃與送出內容，交給後端真正的核對。 */
const send = (ws, prompt, options = {}, sheet = ws) => {
  const round = planRound(ws, { prompt, ...options });
  const body = JSON.parse(JSON.stringify(chatInput(ws, prompt, round, conditions)));
  return { round, body, input: () => buildChatInput(body, tablesOf(sheet), fail) };
};
const online = { synced: true, photos: true };

test('文字題不帶衣櫃和照片：沒照片、有無關缺圖、還沒授權照片都能送出', () => {
  const ws = closet();
  for (const source of [ws, emptyWorkspace()]) {
    const { round, input } = send(source, '今天怎麼穿？');
    assert.deepEqual([round.scope, round.itemIds, round.photos], ['general', [], []]);
    assert.equal(roundBlock(round, { synced: false, photos: false }), undefined);
    assert.deepEqual([input().items, input().photos], [[], []]);
    assert.match(describeRound(round), /只送文字條件，不附照片/);
  }
});

test('只附本輪選定的單品與靈感，實穿照片不交出去；範圍裡缺圖才擋，並可改用文字條件', () => {
  const ws = { ...closet(), attachedInspirationId: 'INS-1', constraints: [{ itemId: 'ITM-5', role: 'must' }, { itemId: 'ITM-7', role: 'candidate' }] };
  const { round, body, input } = send(ws, '這件外套怎麼搭？');
  assert.deepEqual(input().items.map((row) => row.item_id), ['ITM-5']);
  assert.deepEqual(input().photos.map((entry) => entry.entityId).sort(), ['INS-1', 'ITM-5']);
  assert.deepEqual(input().context.constraints, [{ itemId: 'ITM-5', role: 'must' }]);
  assert.equal(roundBlock(round, online), undefined);
  assert.equal(roundBlock(round, { synced: true, photos: false }).textOnly, true);
  assert.equal(roundBlock(round, { synced: false, photos: true }).textOnly, false);

  const tampered = (change) => () => buildChatInput({ ...body, ...change }, tablesOf(ws), fail);
  assert.throws(tampered({ photos: body.photos.slice(1) }), { code: 'photo_invalid' });
  assert.throws(tampered({ photos: body.photos.map((entry) => ({ ...entry, fileId: 'another_drive_file' })) }), { code: 'photo_invalid' });
  assert.throws(tampered({ itemIds: ['ITM-7'] }), { code: 'photo_invalid' });
  assert.throws(tampered({ contract: undefined }), { code: 'client_version', message: /重新整理/ });

  const bagOnly = { ...closet(), constraints: [{ itemId: 'ITM-6', role: 'must' }] };
  const blocked = planRound(bagOnly, { prompt: '這個包怎麼搭？' });
  assert.deepEqual(blocked.missing, ['沒拍照的包']);
  assert.match(roundBlock(blocked, online).text, /沒拍照的包/);
  assert.throws(send(bagOnly, '這個包怎麼搭？').input, { code: 'photo_invalid' });
  assert.deepEqual(send(bagOnly, '這個包怎麼搭？', { textOnly: true }).input().items.map((row) => row.item_id), ['ITM-6']);
});

test('從衣櫃搭要帶完整可穿衣櫃，另一台剛改過的衣櫃會被後端擋下', () => {
  const ws = closet();
  for (const [prompt, closetOn] of [['從我的衣櫃搭一套', false], ['今天怎麼穿？', true]]) {
    assert.equal(planRound(ws, { prompt, closet: closetOn }).scope, 'closet');
  }
  for (const prompt of ['不要用我的衣櫃，給我一般建議', '不需要從衣櫃', '不用衣櫃裡的', '不要從衣櫃挑', '別穿我自己的衣服', '不一定要從衣櫃挑']) {
    assert.equal(planRound(ws, { prompt }).scope, 'general', prompt);
    assert.equal(planRound({ ...ws, constraints: [{ itemId: 'ITM-5', role: 'must' }] }, { prompt }).scope, 'selected', prompt);
  }
  for (const prompt of ['從衣櫃挑一套', '要不要從衣櫃挑一套', '從我的衣櫃搭，但不要用衣櫃裡的鞋', '不知道怎麼搭我的衣服']) {
    assert.equal(planRound(ws, { prompt }).scope, 'closet', prompt);
  }
  assert.throws(send(ws, '從我的衣櫃搭一套').input, { code: 'photo_invalid' });
  const complete = { ...ws, items: ws.items.filter((item) => item.itemId !== 'ITM-6') };
  const { input } = send(complete, '從我的衣櫃搭一套');
  assert.deepEqual([input().items.length, input().photos.length], [5, 5]);
  const changed = { ...complete, items: complete.items.map((item) => item.itemId === 'ITM-1' ? { ...item, wearStatus: '清洗中' } : item) };
  assert.throws(send(complete, '從我的衣櫃搭一套', {}, changed).input, { code: 'photo_invalid' });
  assert.match(roundBlock(planRound(emptyWorkspace(), { prompt: '今天怎麼穿？', closet: true }), online).text, /還沒有可穿的單品/);
});

test('本輪照片上限 500 張：超過時說明並可改用文字，後端也拒絕', () => {
  const many = (count) => ({ ...emptyWorkspace(), items: Array.from({ length: count }, (_, index) =>
    owned('ITM-' + index, '單品' + index, '上衣', 'a', { photos: [photo('ITM-' + index, 'a', { photoId: 'PH-' + index })] })) });
  assert.equal(send(many(500), '從我的衣櫃搭一套').input().photos.length, 500);
  const over = send(many(501), '從我的衣櫃搭一套');
  assert.match(roundBlock(over.round, online).text, /501 張照片，超過 500 張/);
  assert.throws(over.input, { code: 'photo_limit' });
  assert.equal(send(many(501), '從我的衣櫃搭一套', { textOnly: true }).input().items.length, 501);
});

test('續聊只帶需要的單品：問看法不附圖，只換鞋帶原套和鞋款，未入庫的部位由網站保留', () => {
  const ws = { ...closet(), constraints: [{ itemId: 'ITM-2', role: 'must' }, { itemId: 'ITM-5', role: 'must' }] };
  const version = { version: 3, reason: '', summary: '', timestamp: '', slots: [
    { slot: '上衣', itemId: 'ITM-1', label: '白襯衫', status: 'in_closet' }, { slot: '下身', itemId: 'ITM-2', label: '灰長褲', status: 'in_closet' },
    { slot: '鞋履', itemId: '', label: '棕色樂福鞋', status: 'unowned_pending', garment: '樂福鞋', garmentColor: '棕' },
    { slot: '包袋', label: '借來的手拿包', status: 'owned_unlisted' },
  ] };
  const target = { proposal: { proposalId: 'card', code: '今日首選' }, version };
  const opinion = send(ws, '這套下雨能穿嗎？', { target });
  assert.deepEqual([opinion.round.itemIds, opinion.round.photos, opinion.round.lookup], [['ITM-1', 'ITM-2'], [], false]);
  const { round, input } = send(ws, '只換鞋', { target });
  assert.deepEqual(round.itemIds, ['ITM-1', 'ITM-2', 'ITM-3', 'ITM-4']);
  assert.deepEqual(input().context.constraints, [{ itemId: 'ITM-2', role: 'must' }]);
  assert.deepEqual(input().context.target, { version: 3, code: '今日首選', others: ['包袋：借來的手拿包'], slots: [
    { slot: '上衣', itemId: 'ITM-1' }, { slot: '下身', itemId: 'ITM-2' },
    { slot: '鞋履', itemId: '', garment: '樂福鞋', color: '棕', label: '棕色樂福鞋' },
  ] });
  assert.deepEqual(planRound(ws, { prompt: '加上深藍西裝外套', target }).constraints.at(-1), { itemId: 'ITM-5', role: 'candidate' });
  assert.equal(planRound(ws, { prompt: '把外套換掉', target }).itemIds.includes('ITM-3'), false);
  assert.equal(planRound(ws, { prompt: '整套換成更休閒', target }).itemIds.length, 6);
  assert.deepEqual(planRound(ws, { prompt: '用這件換上', target }).itemIds, ['ITM-1', 'ITM-2', 'ITM-5']);

  // 模型只回鞋子以外的原部位加新鞋，網站把未入庫的包接回去。
  const pending = { input: send(ws, '只換鞋', { target }).body, conditionKey: '', startedAt: '2026-12-19T00:00:00Z', targetId: 'card' };
  const seed = { ...ws, workerChat: pending, proposals: [{ proposalId: 'card', code: '今日首選', currentVersion: 3, versions: [version] }] };
  const slots = [{ slot: '上衣', itemId: 'ITM-1' }, { slot: '下身', itemId: 'ITM-2' }, { slot: '鞋履', itemId: 'ITM-4' }];
  assert.equal(validateResult({ reply: '換成白球鞋。', proposals: [card(slots)] }, input()).proposals.length, 1);
  const done = applyChatStatus(seed, { id: pending.input.id, gpt: { state: 'ok', result: { reply: '換成白球鞋。', proposals: [card(slots)] } },
    gemini: null, consensus: [] }, (proposal, next) => ({ ...proposal, next }));
  assert.deepEqual(done.proposals[0].next.map((entry) => entry.slot + entry.label), ['上衣白襯衫', '下身灰長褲', '鞋履白球鞋', '包袋借來的手拿包']);
});

test('兩個模型讀同一份已儲存 Prompt 與問題，長度照上限保留全文', () => {
  const outfitPrompt = '偏'.repeat(MAX_OUTFIT_PROMPT - 1) + '好';
  const messages = [...Array.from({ length: 9 }, (_, index) => ({ id: String(index), role: 'user', text: '問題 ' + index, timestamp: '' })),
    { id: 'x/status', role: 'agent', author: 'status', text: '逾時', timestamp: '' }];
  const { input } = send({ ...emptyWorkspace(), outfitPrompt, messages }, '今天怎麼穿？');
  assert.equal(input().stylePrompt, outfitPrompt);
  assert.deepEqual(input().context.history.map((entry) => entry.text), messages.slice(1, 9).map((entry) => entry.text));
  assert.equal(send(emptyWorkspace(), '今天怎麼穿？').input().stylePrompt, DEFAULT_OUTFIT_PROMPT);
  const { body } = send(emptyWorkspace(), '穿'.repeat(1200));
  assert.equal(buildChatInput(body, emptyTables(), fail).prompt.length, 1200);
  assert.throws(() => buildChatInput({ ...body, prompt: '穿'.repeat(1201) }, emptyTables(), fail), { code: 'bad_request' });
  const instructions = outfitInstructions(input(), []);
  assert.ok(instructions.includes(outfitPrompt));
  assert.equal(instructions.split(outfitPrompt).length, 2);
});

test('講到具體活動才查證，使用者可以關掉', () => {
  for (const prompt of ['去 BABYMONSTER 台灣演唱會怎麼穿？', '這週六五月天演唱會穿什麼', '要看 Coldplay concert 怎麼搭']) {
    assert.equal(mentionsEvent(prompt), true, prompt);
    assert.equal(send(emptyWorkspace(), prompt).input().event, true);
    assert.equal(send(emptyWorkspace(), prompt, { skipLookup: true }).input().event, false);
  }
  for (const prompt of ['今天怎麼穿？', '看演唱會怎麼穿？', '明天晚上跟朋友去看展覽穿什麼', 'dress code 是 smart casual 怎麼穿']) {
    assert.equal(mentionsEvent(prompt), false, prompt);
  }
});

test('查證結果只留真的搜尋到的來源，已結束由當地日期判斷，官方與粉絲分開', () => {
  const raw = {
    identified: true, event: '測試巡迴 台北站',
    sessions: [
      { date: '2026-12-20', time: '19:30', timezone: 'Asia/Taipei', city: '台北', venue: '小巨蛋' },
      { date: '2026-12-19', time: '18:00', timezone: 'America/Los_Angeles', city: '洛杉磯', venue: '' },
      { date: '2026-12-19', time: '19:30', timezone: 'Asia/Taipei', city: '台北', venue: '小巨蛋' },
      { date: '12/21', time: '', timezone: '', city: '', venue: '' },
    ],
    rules: [
      { kind: 'official', text: '禁止高跟鞋', applies: '站席', url: 'https://tickets.example/rules?utm_source=x' },
      { kind: 'fan', text: '粉色應援', applies: '', url: 'https://fans.example/color' },
      { kind: 'official', text: '模型自己編的規定', applies: '', url: 'https://made-up.example/' },
    ],
    sources: [
      { title: '購票須知', publisher: '售票網', url: 'https://www.tickets.example/rules/' },
      { title: '應援說明', publisher: '粉絲站', url: 'https://fans.example/color' },
      { title: '沒有搜尋到', publisher: '', url: 'https://made-up.example/' },
      { title: '不安全', publisher: '', url: 'http://plain.example/' },
    ],
  };
  const seen = ['https://tickets.example/rules', 'https://fans.example/color'];
  // 台北已是 12 月 20 日凌晨，洛杉磯還在 12 月 19 日。
  const evidence = normalizeEvidence(raw, { now: new Date('2026-12-19T17:00:00Z'), seen });
  assert.deepEqual(evidence.sessions.map((entry) => [entry.date, entry.city, entry.ended]),
    [['2026-12-19', '洛杉磯', false], ['2026-12-19', '台北', true], ['2026-12-20', '台北', false]]);
  assert.deepEqual(evidence.rules.map((rule) => rule.text), ['禁止高跟鞋', '粉色應援']);
  assert.deepEqual(evidence.sources.map((source) => source.title), ['購票須知', '應援說明']);
  assert.equal(normalizeEvidence(raw, { seen: [] }).state, 'unidentified');
  assert.equal(normalizeEvidence({ ...raw, identified: false }, { seen }).state, 'unidentified');
  assert.equal(normalizeEvidence({ identified: true }), null);

  const text = evidenceText(evidence);
  assert.match(text, /2026-12-19 19:30 台北 小巨蛋，已結束/);
  assert.ok(text.indexOf('禁止高跟鞋') < text.indexOf('粉絲應援') && text.indexOf('粉絲應援') < text.indexOf('粉色應援'));
  assert.match(evidenceText({ ...evidence, rules: [] }), /沒有查到主辦或場館的服裝規定/);
  assert.match(evidenceText(normalizeEvidence({ ...raw, identified: false })), /沒有找到/);
  assert.match(evidenceText({ state: 'unavailable' }), /沒有完成/);
});

const general = (slot, garment, color, label = color + garment) => ({ slot, itemId: '', garment, color, label });
test('一般穿法以類型和色系核對：共識不看描述文字，衣櫃題不收一般穿法', () => {
  const round = { ...makeInput(), scope: 'general', items: [], context: { constraints: [] } };
  const look = [general('上衣', '襯衫', '白'), general('下身', '寬褲', '灰'), general('鞋履', '樂福鞋', '黑')];
  const reworded = look.map((entry) => ({ ...entry, label: '另一種說法' }));
  const checked = validateResult(answer(look), round);
  assert.equal(checked.proposals[0].slots[0].label, '白襯衫');
  assert.deepEqual(consensusIndices([card(look)], [card(reworded)], []), [0]);
  assert.deepEqual(consensusIndices([card(look)], [card(look.map((entry) => entry.slot === '下身' ? { ...entry, color: '黑' } : entry))], []), []);
  assert.equal(validateResult(answer([...look.slice(0, 2), general('鞋履', '托特包', '黑')]), round), null);
  assert.equal(validateResult(answer([...look.slice(0, 2), general('鞋履', '樂福鞋', '灰灰的')]), round), null);
  assert.equal(validateResult(answer(look.slice(0, 1)), round), null);
  assert.equal(validateResult(answer([general('上衣', '洋裝', '黑')]), round).proposals.length, 1);
  const mixed = [slot('上衣', shirts), general('下身', '寬褲', '灰')];
  const selected = { ...round, scope: 'selected', items };
  assert.equal(validateResult(answer(mixed), selected).proposals.length, 1);
  assert.equal(validateResult(answer(mixed), { ...selected, scope: 'closet' }), null);
});

test('共識門檻排除必穿、指定疊穿，且必須上下身一致', () => {
  assert.deepEqual(consensusIndices([card()], [card(next)], [{ itemId: outer.item_id, role: 'must' }]), [0]);
  assert.deepEqual(consensusIndices([card(), card()], [card()], []), [0]);
  assert.deepEqual(consensusIndices([card(first.slice(0, 3))], [card(next.slice(0, 3))], [
    { itemId: shirts.item_id, role: 'must' }, { itemId: pants.item_id, role: 'layer' },
  ]), []);
  const a = [slot('上衣', shirts), slot('下身', pants), slot('外套', outer), slot('包袋', bag), slot('鞋履', shoes)];
  const b = a.map((part) => part.slot === '下身' ? { ...part, itemId: 'different-pants' } : part);
  assert.deepEqual(consensusIndices([card(a)], [card(b)], []), []);
});

test('GPT 只換鞋時拒絕其他部位改動，也拒絕未知、重複、錯類別或不可穿單品', () => {
  const input = makeInput('followup', first);
  assert.equal(validateResult(answer(next), input).proposals.length, 1);
  assert.equal(validateResult(answer(first), input).proposals.length, 0);
  assert.equal(validateResult(answer(next), { ...input, prompt: '這套下雨能穿嗎？' }).proposals.length, 0);
  assert.equal(validateResult(answer(next.filter(({ slot }) => slot !== '包袋')), input), null);
  assert.equal(validateResult(answer(next.concat(slot('配件', outer))), input), null);
  assert.equal(validateResult(answer(next.map((entry) => entry.slot === '鞋履' ? { ...entry, itemId: 'missing' } : entry)), input), null);
  const invalidItems = items.map((item) => item === flats ? { ...item, wear_status: '已封存' } : item);
  assert.equal(validateResult(answer(next), { ...input, items: invalidItems }), null);
  assert.equal(validateResult(answer(first.filter(({ slot }) => slot !== '外套')), makeInput()), null);
});

test('GPT 和 Gemini 用各自的檢視者讀 Workspace 預覽，驗證檔案後才交給模型', async () => {
  const b = createBackend();
  const workspace = b.addWorkspace();
  const photo = Buffer.from('ffd8ff1d00', 'hex');
  const hash = createHash('sha256').update(photo).digest('hex');
  const input = makeInput();
  input.stylePrompt = DEFAULT_OUTFIT_PROMPT;
  const fileId = 'fixture_file_1';
  const file = { id: fileId, driveId: workspace.driveId, parents: [workspace.folders.preview],
    mimeType: 'image/jpeg', trashed: false, account: 'frank-workspace-admin', data: photo };
  b.state.google.files.set(file.id, file);
  input.photos = [{ id: 'photo1', entityType: 'item', entityId: 'top', role: '主圖', fileId, hash }];
  const claim = (device) => ({ input, workspace: {
    rootId: workspace.rootId, driveId: workspace.driveId, previewId: workspace.folders.preview, viewerEmail: workspace.viewers[device],
  } });
  const fresh = () => new AbortController().signal;
  const requests = [];
  const openReader = workspaceReader(workspace.viewerKeys, (url, init) => {
    requests.push([url, init]);
    return b.request(url, init);
  });
  for (const [model, device] of [['gpt', 'windows'], ['gemini', 'mac']]) {
    let directory;
    const provider = async (called, prompt, images, dir) => {
      assert.equal(called, model);
      assert.ok(prompt.includes(DEFAULT_OUTFIT_PROMPT.split('\n')[0]));
      assert.match(prompt, /photo1/);
      assert.ok(!prompt.includes(workspace.viewers[device]));
      assert.equal(images[0].name, '0001.jpg');
      assert.deepEqual(model === 'gpt' ? await readFile(dir + '/0001.jpg') : images[0].bytes, photo);
      directory = dir;
      return { modelName: 'synthetic', result: answer() };
    };
    const result = await processClaim(model, claim(device), fresh(), { provider, openReader });
    assert.equal(result.photoCount, 1);
    await assert.rejects(stat(directory), { code: 'ENOENT' });
  }
  assert.deepEqual([...b.state.google.grants.values()], Object.values(workspace.viewers).map((account) => ({
    account, scopes: ['https://www.googleapis.com/auth/drive.readonly'],
  })));
  assert.ok(requests.filter(([url]) => url.includes('alt=media')).every(([url, init]) =>
    url.includes('supportsAllDrives=true') && init.redirect === 'error' && /^Bearer /.test(init.headers.Authorization)));

  const options = { openReader, provider: async () => assert.fail('照片或權限核對失敗不可送模型') };
  file.driveId = 'outside_fixture_drive';
  const before = requests.filter(([url]) => url.includes('alt=media')).length;
  await assert.rejects(processClaim('gpt', claim('windows'), fresh(), options), { code: 'photo_invalid' });
  assert.equal(requests.filter(([url]) => url.includes('alt=media')).length, before);
  file.driveId = workspace.driveId;
  file.data = Buffer.from('ffd8ff1d01', 'hex');
  await assert.rejects(processClaim('gpt', claim('windows'), fresh(), options), { code: 'photo_invalid' });
  await assert.rejects(processClaim('gpt', claim('unconfigured'), fresh(), options), { code: 'drive_auth' });
  b.state.google.files.get(workspace.driveId).editors.push(workspace.viewers.windows);
  await assert.rejects(processClaim('gpt', claim('windows'), fresh(), options), { code: 'drive_auth' });
});

test('Worker 領件完成後只用該次租約回寫，租約被拒時回報未接受', async () => {
  const calls = [];
  const api = { call: async (action, body) => {
    calls.push([action, body]);
    return action === 'chatDeviceClaim' ? { claim: { lease: 'only-this-lease' } } : { accepted: false };
  } };
  const offer = { runId: 'one-run', model: 'gpt', offer: 'one-offer' };
  assert.equal(await workOffer(api, offer, new AbortController().signal, async () => ({ photoCount: 3, result: answer() })), false);
  assert.equal(calls[0][1].offer, 'one-offer');
  assert.equal(calls[1][1].lease, 'only-this-lease');
});

test('網站先顯示 GPT，重整續查遇到 Gemini 回覆時保留選卡與訊息，備份移除待處理任務', () => {
  const id = randomUUID();
  const pending = {
    input: { id, kind: 'generate', prompt: '今天怎麼穿？', context: { occasion: '聚餐' }, photos: [] },
    conditionKey: 'conditions', startedAt: new Date().toISOString(),
  };
  const seed = appendChatMessage({
    ...emptyWorkspace(), workerChat: pending,
    items: items.map((item) => ({ itemId: item.item_id, name: item.name, wearStatus: '可穿' })),
  }, pending, 'user', pending.input.prompt);
  const result = { ...answer(), reply: '**首選**是灰色針織。[主辦公告](https://example.com/rule)',
    proposals: [card(), card(next)], photoCount: 5, modelName: 'GPT' };
  const status = { id, gpt: { state: 'ok', device: 'windows', result }, gemini: { state: 'working' }, consensus: [] };
  const adjust = () => assert.fail('新一輪不改舊版');
  const primary = applyChatStatus(seed, status, adjust);
  assert.equal(primary.proposals.length, 2);
  assert.equal(primary.messages.length, 2);
  assert.equal(primary.messages[1].text, '首選是灰色針織。主辦公告', '對話框不顯示 Markdown 與網址');
  assert.equal(primary.workerChat.accepted, true);
  const chosen = primary.proposals[1].proposalId;
  // v7 升 v8：後端已接受的任務可以續查。
  const fakeSnapshot = { schemaVersion: 6, profiles: [{ profileId: 'USR-GUEST', displayName: '訪客' }],
    currentUserId: 'USR-GUEST', workspaces: { 'USR-GUEST': { ...primary, selectedProposalId: chosen } } };
  const restored = normalizeSnapshot(fakeSnapshot).workspaces['USR-GUEST'];
  assert.equal(restored.workerChat.input.id, id);
  const v7Snapshot = { ...fakeSnapshot, schemaVersion: 7, workspaces: {
    'USR-GUEST': { ...restored, outfitPrompt: '偏好深綠與米白' },
  } };
  assert.equal(normalizeSnapshot(v7Snapshot).workspaces['USR-GUEST'].outfitPrompt, '偏好深綠與米白');
  assert.equal(normalizeSnapshot(v7Snapshot).workspaces['USR-GUEST'].workerChat.input.id, id);
  assert.equal(backupContents(v7Snapshot).workspace.outfitPrompt, '偏好深綠與米白');
  assert.equal(backupContents(v7Snapshot).workspace.workerChat, undefined);
  const completeStatus = { ...status, gemini: { state: 'ok' }, consensus: [0] };
  const done = applyChatStatus(restored, completeStatus, adjust);
  assert.equal(done.selectedProposalId, chosen);
  assert.equal(done.proposals[2].group, 'consensus');
  assert.equal(done.messages.length, 3);
  assert.equal(done.workerChat, undefined);
  assert.equal(applyChatStatus(done, completeStatus, adjust), done);
});

test('續聊結果只改原版，選單切到其他版本時保留對話而不覆寫', () => {
  const id = randomUUID();
  const entry = { proposalId: 'card', currentVersion: 2 };
  const workerChat = { input: { id, kind: 'followup', context: { target: { code: '原版', version: 1 } } }, targetId: 'card' };
  const seed = { ...emptyWorkspace(), workerChat, proposals: [entry],
    items: items.map((item) => ({ itemId: item.item_id, name: item.name, wearStatus: '可穿' })) };
  const status = { id, gpt: { state: 'ok', result: answer(next) }, gemini: null, consensus: [] };
  const stale = applyChatStatus(seed, status, () => assert.fail('舊版不可再套用'));
  assert.match(stale.messages[0].text, /原搭配版本或衣櫃已變更/);
  assert.equal(stale.proposals[0].currentVersion, 2);
  const live = applyChatStatus({ ...seed, proposals: [{ ...entry, currentVersion: 1 }] }, status, (p, slots) => ({
    ...p, currentVersion: 2, slots,
  }));
  assert.equal(live.proposals[0].currentVersion, 2);
  assert.equal(live.proposals[0].slots.find(({ slot }) => slot === '鞋履').itemId, 'shoe2');
});

test('後端依帳號與裝置派工，版本不符拒收，租約只附唯讀工作區位置', async () => {
  const id = randomUUID();
  const owner = { id: randomUUID(), app_metadata: { outfit_access: 'member' } };
  const workspace = {
    rootId: 'workspace-root', driveId: 'workspace-root', sheetId: 'workspace-sheet', folders: { preview: 'workspace-previews' },
    viewers: { windows: 'windows-viewer', mac: 'mac-viewer' },
  };
  const run = { id, owner_id: owner.id, sheet_id: workspace.sheetId, drive_root: workspace.driveId,
    input: { photos: [{ fileId: 'fixture_preview' }], context: { constraints: [] } } };
  const device = { app_metadata: { outfit_worker_device: 'windows' } };
  const mac = { app_metadata: { outfit_worker_device: 'mac' } };
  const lease = randomUUID();
  let allowClaim = false;
  let stillLinked = true;
  const transitions = [];
  const actions = createChatActions({
    env: (name) => name === 'OUTFIT_WORKER_ENABLED' ? 'true' : '',
    fail,
    sheetOf: () => '',
    workspaces: { linked: (user) => stillLinked && user.id === owner.id ? workspace : undefined },
    supabase: async (path) => Response.json(path.includes('runs') ? [run] : []),
    supabaseJson: async (path, body) => {
      transitions.push(body);
      return Response.json(path.endsWith('transition') && body.p_action === 'claim' && allowClaim ? { lease } : null);
    },
    admin: async () => ({ res: { ok: true }, data: owner }),
  });
  const body = { runId: id, model: 'gpt', version: WORKER_VERSION, offer: randomUUID() };
  await assert.rejects(actions.chatStatus({ id }, { user: { ...owner, id: randomUUID() } }), { code: 'worker_run' });
  await assert.rejects(actions.chatDeviceClaim({ ...body, version: 6 }, { user: device }), { code: 'worker_version' });
  // 換版期間 v9 與 v8 照常領件，v7 不能領入庫搜尋。
  assert.deepEqual(await actions.chatDeviceClaim({ ...body, version: 9 }, { user: device }), { claim: null });
  assert.deepEqual(await actions.chatDeviceClaim({ ...body, version: 8 }, { user: device }), { claim: null });
  await assert.rejects(actions.chatDeviceClaim({ ...body, model: 'similarity', version: 7 }, { user: device }), { code: 'worker_version' });
  assert.deepEqual(await actions.chatDeviceClaim(body, { user: device }), { claim: null });
  allowClaim = true;
  const { claim } = await actions.chatDeviceClaim(body, { user: device });
  assert.deepEqual(claim, {
    lease, input: run.input,
    workspace: { rootId: workspace.rootId, driveId: workspace.driveId, previewId: workspace.folders.preview, viewerEmail: workspace.viewers.windows },
  });
  assert.equal((await actions.chatDeviceClaim({ ...body, model: 'gemini' }, { user: mac })).claim.workspace.viewerEmail, workspace.viewers.mac);
  assert.equal(transitions.at(-1).p_device, 'mac');
  assert.equal(actions.chatPhotoReadGrant, undefined);
  stillLinked = false;
  assert.deepEqual(await actions.chatDeviceClaim(body, { user: device }), { claim: null });
  assert.equal(transitions.at(-1).p_action, 'finish');
});

test('個人 Frank 的兩個檢視者能讀原位置預覽，移出後停止讀取', async () => {
  const b = createBackend();
  const workspace = b.addWorkspace(undefined, { personal: true });
  const { rootId, folders, viewers } = workspace;
  const file = { id: 'personal-preview-fixture', driveId: null, parents: [folders.preview],
    mimeType: 'image/jpeg', trashed: false, account: workspace.uploader.email, data: Buffer.from('ffd8ffAA', 'hex') };
  b.state.google.files.set(file.id, file);
  const open = workspaceReader(workspace.viewerKeys, b.request);
  for (const device of ['windows', 'mac']) {
    const signal = new AbortController().signal;
    const reader = await open({ rootId, driveId: null, previewId: folders.preview, viewerEmail: viewers[device] }, signal);
    assert.deepEqual(await reader({ fileId: file.id }, signal), file.data);
    await assert.rejects(reader({ fileId: b.userFolder() }, signal), { code: 'photo_invalid' });
  }
  b.state.google.files.get(folders.preview).parents = [b.userFolder()];
  await assert.rejects(open({ rootId, driveId: null, previewId: folders.preview, viewerEmail: viewers.windows },
    new AbortController().signal), { code: 'drive_auth' });
});

test('v7 升 v8：還沒送到後端的舊任務改成請使用者重送，資料、Prompt 與卡片都留著', () => {
  const input = { id: randomUUID(), kind: 'generate', prompt: '今天怎麼穿？', photos: [], context: {} };
  const ws = { ...closet(), outfitPrompt: '偏好深綠', proposals: [{ proposalId: 'card', versions: [], currentVersion: 1 }],
    messages: [{ id: 'm', role: 'user', text: '今天怎麼穿？', timestamp: '' }], workerChat: { input, startedAt: '2026-12-18T00:00:00Z', conditionKey: '' } };
  const raw = { schemaVersion: 7, currentUserId: 'USR-GUEST', profiles: [{ profileId: 'USR-GUEST', displayName: '訪客' }], workspaces: { 'USR-GUEST': ws } };
  const migrated = normalizeSnapshot(raw);
  const next = migrated.workspaces['USR-GUEST'];
  assert.equal(migrated.schemaVersion, 8);
  assert.deepEqual([next.items, next.outfitPrompt, next.proposals[0].proposalId, next.workerChat], [ws.items, '偏好深綠', 'card', undefined]);
  assert.match(next.messages.at(-1).text, /請重新送出/);
  assert.deepEqual(normalizeSnapshot(migrated).workspaces['USR-GUEST'].messages, next.messages);
});

test('GPT 沒完成時保留同一份內容重試：換任務編號、不重複提問、設定改了也不影響', () => {
  const ws = { ...closet(), constraints: [{ itemId: 'ITM-5', role: 'must' }], outfitPrompt: '原本的偏好' };
  const pending = { input: send(ws, '這件外套怎麼搭？').body, conditionKey: 'old', startedAt: '2026-12-19T00:00:00Z' };
  const asked = appendChatMessage({ ...ws, workerChat: pending }, pending, 'user', '這件外套怎麼搭？');
  const failed = applyChatStatus(asked, { id: pending.input.id, gpt: { state: 'error', error: '模型在時間內沒有完成' },
    gemini: { state: 'ok' }, consensus: [] }, () => assert.fail());
  assert.match(failed.messages.at(-1).text, /模型在時間內沒有完成。可以用同一份內容重試/);
  assert.equal(failed.workerChat, undefined);

  const again = retryChat({ ...failed, outfitPrompt: '後來改的偏好', constraints: [] });
  const { id, ...same } = again.workerChat.input;
  const { id: oldId, ...before } = pending.input;
  assert.notEqual(id, oldId);
  assert.deepEqual(same, before);
  assert.deepEqual([again.messages.length, again.chatRetry], [failed.messages.length, undefined]);
  assert.equal(retryChat(again), again);

  const text = retryChat(failed, true).workerChat.input;
  assert.deepEqual([text.photos, text.textOnly, text.itemIds], [[], true, ['ITM-5']]);
  assert.deepEqual(buildChatInput(text, tablesOf(ws), fail).photos, []);
  assert.equal(failChat(asked, pending, '已過期', false).chatRetry, undefined);
  assert.equal(failChat(asked, { ...pending, input: { ...pending.input, contract: undefined } }, '舊任務').chatRetry, undefined);
});

test('查證、共識暫缺與沒有共識分開說明，晚到的查證不重複顯示', () => {
  const input = send(emptyWorkspace(), '去 BABYMONSTER 台灣演唱會怎麼穿？').body;
  const pending = { input, conditionKey: '', startedAt: '2026-12-19T00:00:00Z' };
  const seed = { ...emptyWorkspace(), workerChat: pending };
  const look = [general('上衣', 'T恤', '黑'), general('下身', '工裝褲', '黑'), general('鞋履', '運動鞋', '白')];
  const status = { id: input.id, gpt: null, gemini: null, consensus: [], research: { state: 'working', device: 'windows' }, evidence: null };
  assert.match(chatProgress(status), /Windows 正在查活動場次/);
  const asked = applyChatStatus(seed, status, () => assert.fail());
  const evidence = { state: 'unavailable' };
  const ready = { ...status, research: { state: 'error', device: 'mac' }, evidence,
    gpt: { state: 'ok', result: { reply: '先給一般建議。', proposals: [card(look)] } }, gemini: { state: 'working' } };
  const first = applyChatStatus(applyChatStatus(asked, ready, () => assert.fail()), ready, () => assert.fail());
  assert.deepEqual(first.messages.map((message) => message.author), ['event', 'gpt']);
  assert.deepEqual(first.messages[0].evidence.sources, []);
  const worn = first.proposals[0].versions[0].slots[0];
  assert.deepEqual([worn.status, worn.garment, worn.garmentColor, worn.itemId], ['unowned_pending', 'T恤', '黑', undefined]);
  const close = (gemini, consensus = []) => applyChatStatus(first, { ...ready, gemini, consensus }, () => assert.fail()).messages.at(-1).text;
  assert.match(close({ state: 'error', error: '模型執行失敗，可重新送出' }), /^共識暫缺：模型執行失敗/);
  assert.match(close({ state: 'ok' }), /^本輪沒有共識/);
  assert.match(close({ state: 'ok' }, [0]), /已補上 1 套共識/);
});

test('Gemini 的回覆和搭配自成一組：誰先到都不重複，GPT 排前面，GPT 失敗時仍可用', () => {
  const input = send(emptyWorkspace(), '今天怎麼穿？').body;
  const seed = { ...emptyWorkspace(), workerChat: { input, conditionKey: '', startedAt: '2026-12-20T00:00:00Z' } };
  const look = (color) => [general('上衣', 'T恤', color), general('下身', '工裝褲', '黑'), general('鞋履', '運動鞋', '白')];
  const gpt = { state: 'ok', result: { reply: 'GPT 的建議', proposals: [card(look('黑')), card(look('灰'))] } };
  const gemini = { state: 'ok', result: { reply: 'Gemini 的建議', proposals: [card(look('白'))] } };
  const apply = (ws, status) => applyChatStatus(ws, { id: input.id, consensus: [], ...status }, () => assert.fail());
  const authors = (ws) => ws.messages.map((message) => message.author);
  const codes = (ws) => ws.proposals.map((proposal) => [proposal.group, proposal.code]);
  const all = [['gpt', '今日首選'], ['gpt', 'GPT 候選 #2'], ['gemini', 'Gemini #1']];

  const usual = apply(apply(seed, { gpt, gemini: { state: 'working' } }), { gpt, gemini });
  assert.deepEqual([authors(usual), codes(usual)], [['gpt', 'gemini', 'consensus'], all]);
  assert.equal(usual.selectedProposalId, usual.proposals[0].proposalId);

  const waiting = { gpt: { state: 'working', device: 'mac' }, gemini };
  assert.match(chatProgress({ id: input.id, consensus: [], ...waiting }), /^Gemini 已回覆，私人 Mac 正在處理 GPT/);
  const early = apply(apply(seed, waiting), waiting);
  assert.deepEqual([authors(early), early.selectedProposalId], [['gemini'], undefined]);
  const late = apply(early, { gpt, gemini });
  assert.deepEqual([authors(late), codes(late)], [['gemini', 'gpt', 'consensus'], all]);
  assert.equal(late.selectedProposalId, late.proposals[0].proposalId);
  const chosen = early.proposals[0].proposalId;
  assert.equal(apply({ ...early, selectedProposalId: chosen }, { gpt, gemini }).selectedProposalId, chosen);

  const alone = apply(seed, { gpt: { state: 'error', error: '模型逾時' }, gemini });
  assert.deepEqual([codes(alone), alone.selectedProposalId], [[['gemini', 'Gemini #1']], alone.proposals[0].proposalId]);
  assert.match(alone.messages.at(-1).text, /GPT 沒有完成（模型逾時），可以先看 Gemini 的搭配/);
  assert.equal(alone.chatRetry.input.id, input.id);

  // 後端還沒更新時沒有 Gemini 內容，照舊只顯示 GPT。
  assert.deepEqual(authors(apply(seed, { gpt, gemini: { state: 'ok' } })), ['gpt', 'consensus']);

  // 下一題分得出哪句是誰說的；網站自己寫的共識摘要不送。
  assert.deepEqual(send(usual, '再正式一點').body.context.history.map(({ text }) => text), ['GPT 的建議', 'Gemini：Gemini 的建議']);

  const saved = { ...emptyWorkspace(), savedOutfits: [{ outfitId: 'OUT-1', title: 'Gemini 的搭配', occasion: '日常', createdAt: '2026-12-20',
    sourceGroup: 'gemini', slots: [], notes: '', wearCount: 0 }] };
  assert.equal(fromRows(toRows(saved), emptyWorkspace()).savedOutfits[0].sourceGroup, 'gemini');
});

test('新對話清掉訊息與這輪搭配，保留衣櫃與條件；任務進行中不清', () => {
  const ws = {
    ...closet(), constraints: [{ itemId: 'ITM-1', role: 'must' }], occasion: '聚餐', outfitPrompt: '偏好深綠',
    messages: [{ id: 'm', role: 'user', text: '上一題', timestamp: '' }], proposals: [{ proposalId: 'p' }], selectedProposalId: 'p',
    run: { source: 'worker', createdAt: '2026-12-20' }, chatRetry: { input: { id: 'old' } },
  };
  const fresh = startConversation(ws);
  assert.deepEqual([fresh.messages, fresh.proposals, fresh.selectedProposalId, fresh.run, fresh.chatRetry],
    [[], [], undefined, undefined, undefined]);
  assert.deepEqual([fresh.items, fresh.constraints, fresh.occasion, fresh.outfitPrompt], [ws.items, ws.constraints, '聚餐', '偏好深綠']);
  assert.deepEqual(send(fresh, '今天怎麼穿？').body.context.history, []);
  const busy = { ...ws, workerChat: { input: { id: 'now' } } };
  assert.equal(startConversation(busy), busy);
});
