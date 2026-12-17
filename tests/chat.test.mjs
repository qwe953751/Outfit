import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import test from 'node:test';
import { DEFAULT_OUTFIT_PROMPT, MAX_OUTFIT_PROMPT } from '../src/state/outfitPrompt.ts';
import { emptyWorkspace } from '../src/state/workspace.ts';
import { appendChatMessage, applyChatStatus, chatPhotos, outfitChatHistory } from '../src/cloud/chat.ts';
import { normalizeSnapshot, backupContents } from '../src/state/migrate.ts';
import { APPDATA_SCOPE, consensusIndices, validateResult } from '../supabase/functions/outfit-sync/chat-contract.mjs';
import { appDataGrant, buildChatInput, manifestOf, createChatActions, createPreviewGrant } from '../supabase/functions/outfit-sync/chat.mjs';
import { processClaim, workOffer } from '../worker/worker.mjs';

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

test('完整照片清單同時包含衣櫃、靈感與實穿，附圖不同或還沒上傳就拒絕', () => {
  const tables = emptyTables();
  tables.Items = [shirts];
  tables.Inspirations = [{ inspiration_id: 'inspiration' }];
  tables.WearLogs = [{ wear_id: 'wear' }];
  tables.Preferences = [{ rule: '偏好透氣', enabled: '是' }, { rule: '其他', enabled: '否' }];
  tables.Photos = [shirts.item_id, 'inspiration', 'wear'].map((id, index) => ({
    photo_id: 'PH-' + index, entity_id: id, entity_type: ['item', 'inspiration', 'wear'][index], role: '主圖',
    preview_file_id: 'fixture_file_' + index, photo_key: String(index).repeat(64),
  }));
  const body = { kind: 'generate', prompt: '今天怎麼穿？', context: { constraints: [] }, photos: manifestOf(tables) };
  assert.deepEqual(buildChatInput(body, tables, fail).context.constraints, []);
  assert.deepEqual(buildChatInput(body, tables, fail).preferences.map((row) => row.rule), ['偏好透氣']);
  assert.equal(buildChatInput(body, tables, fail).photos.length, 3);
  assert.throws(() => buildChatInput({ ...body, photos: body.photos.slice(0, 2) }, tables, fail), { code: 'photo_invalid' });
  const changed = body.photos.map((photo) => ({ ...photo, fileId: 'another_drive_file' }));
  assert.throws(() => buildChatInput({ ...body, photos: changed }, tables, fail), { code: 'photo_invalid' });
  tables.Photos[0].preview_file_id = '';
  assert.throws(() => buildChatInput({ ...body, photos: manifestOf(tables) }, tables, fail), { code: 'photo_invalid' });
  assert.equal(chatPhotos({ ...emptyWorkspace(), items: [{ itemId: 'top', photos: [], tags: [], wearStatus: '可穿' }] }), null);
});

test('新提問與續聊讀取目前衣櫃的 Prompt，經既有後端契約後仍保留全文與原問題', () => {
  const ws = { ...emptyWorkspace(), messages: Array.from({ length: 9 }, (_, i) => ({ role: 'user', text: '問題 ' + i })) };
  const tables = { ...emptyTables(), Items: [shirts], Photos: [{
    photo_id: 'PH-01', entity_id: shirts.item_id, entity_type: 'item', role: '主圖',
    preview_file_id: 'fixture_file_1', photo_key: '0'.repeat(64),
  }] };
  const outfitPrompt = '偏'.repeat(MAX_OUTFIT_PROMPT - 1) + '好';
  const before = outfitChatHistory(ws);
  const latest = outfitChatHistory({ ...ws, outfitPrompt });
  for (const [kind, prompt, history] of [['generate', '今天怎麼穿？', before], ['followup', '只換鞋', latest]]) {
    const input = buildChatInput({ kind, prompt, photos: manifestOf(tables), context: {
      history, target: { version: 1, code: '原版', slots: [] },
    } }, tables, fail);
    assert.equal(input.prompt, prompt);
    assert.deepEqual(input.context.history, history);
    assert.ok(history[0].text.endsWith(kind === 'generate' ? DEFAULT_OUTFIT_PROMPT : outfitPrompt));
    assert.deepEqual(history.slice(1), ws.messages.slice(-7));
  }
});

test('Worker 的 Google 憑證只接受單一 App 專屬空間範圍、到期時間及 access token', () => {
  const grant = { access_token: 'synthetic', scope: APPDATA_SCOPE, expires_in: 3599 };
  assert.deepEqual(appDataGrant(grant), { token: 'synthetic', expiresIn: 3599 });
  assert.equal(appDataGrant({ ...grant, scope: APPDATA_SCOPE + ' https://www.googleapis.com/auth/drive' }), null);
  assert.equal(appDataGrant({ ...grant, scope: undefined }), null);
  assert.equal(appDataGrant({ ...grant, expires_in: 100_000 }), null);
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

test('Worker 圖片逐張驗證後才執行模型，完成時刪除暫存檔，錯圖不送模型', async () => {
  const photo = Buffer.from('ffd8ff1d00', 'hex');
  const hash = createHash('sha256').update(photo).digest('hex');
  const input = makeInput();
  input.context.history = outfitChatHistory(emptyWorkspace());
  input.photos = [{ id: 'photo1', entityType: 'item', entityId: 'top', role: '主圖', fileId: 'fixture_file_1', hash }];
  const claim = { input, reader: { url: 'https://script.google.com/macros/s/synthetic/exec', proof: 'synthetic' } };
  const fresh = () => new AbortController().signal;
  const requests = [];
  let directory;
  const provider = async (model, prompt, images, dir) => {
    assert.equal(model, 'gpt');
    assert.match(prompt, /photo1/);
    assert.ok(prompt.includes(DEFAULT_OUTFIT_PROMPT.split('\n')[0]));
    assert.equal(images[0].name, '0001.jpg');
    assert.ok((await stat(dir + '/0001.jpg')).isFile());
    directory = dir;
    return { modelName: 'synthetic', result: answer() };
  };
  const request = async (url, init) => {
    requests.push([url, init]);
    return Response.json({ image: photo.toString('base64') });
  };
  const result = await processClaim('gpt', claim, fresh(), { provider, request });
  assert.equal(result.photoCount, 1);
  assert.equal(requests[0][0], claim.reader.url);
  assert.equal(JSON.parse(requests[0][1].body).fileId, 'fixture_file_1');
  assert.equal(requests[0][1].headers.Authorization, undefined);
  assert.equal(requests[0][1].redirect, 'manual');
  await assert.rejects(stat(directory), { code: 'ENOENT' });
  await assert.rejects(processClaim('gpt', claim, fresh(), {
    provider: async () => assert.fail('不可送壞圖給模型'),
    request: async () => Response.json({ image: Buffer.from('ffd8ff1d01', 'hex').toString('base64') }),
  }), { code: 'photo_invalid' });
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
  const result = { ...answer(), proposals: [card(), card(next)], photoCount: 5, modelName: 'GPT' };
  const status = { id, gpt: { state: 'ok', device: 'windows', result }, gemini: { state: 'working' }, consensus: [] };
  const adjust = () => assert.fail('新一輪不改舊版');
  const primary = applyChatStatus(seed, status, adjust);
  assert.equal(primary.proposals.length, 2);
  assert.equal(primary.messages.length, 2);
  assert.equal(primary.workerChat.accepted, true);
  const chosen = primary.proposals[1].proposalId;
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

test('後端狀態與領件分屬帳號及裝置，版本不符拒收，只有正確租約可取得照片憑證', async () => {
  const id = randomUUID();
  const owner = { id: randomUUID(), app_metadata: { outfit_access: 'member', outfit_sheet: 's1',
    outfit_drive: { root: 'drive1', sheet: 's1', token: 'sealed' } } };
  const run = { id, owner_id: owner.id, sheet_id: 's1', drive_root: 'drive1', deadline: new Date(Date.now() + 120_000).toISOString(),
    input: { photos: [{ fileId: 'fixture_preview' }], context: { constraints: [] } } };
  const device = { app_metadata: { outfit_worker_device: 'windows' } };
  const lease = randomUUID();
  let grantCalls = 0;
  let allowClaim = false;
  let wake = new Date(Date.now() + 60_000).toISOString();
  const readerKey = 'a'.repeat(64);
  const driveOf = (u) => u.app_metadata.outfit_drive ?? {};
  const readGrant = createPreviewGrant({
    fail, driveOf, unseal: async () => 'synthetic',
    googleGrant: async () => { grantCalls++; return { access_token: 'limited', scope: APPDATA_SCOPE, expires_in: 3600 }; },
  });
  const actions = createChatActions({
    env: (name) => ({ OUTFIT_DRIVE_READER_KEY: readerKey, OUTFIT_DRIVE_READER_URL: 'https://script.google.com/macros/s/fixture/exec' })[name] ?? 'true',
    fail, driveOf, readGrant,
    sheetOf: (u) => u.app_metadata.outfit_sheet,
    supabase: async (path) => Response.json(path.includes('runs') ? [run] : [{ state: 'working', model: 'gpt', device: 'windows', lease, wake_at: wake }]),
    supabaseJson: async (path, body) => Response.json(path.endsWith('transition') && body.p_action === 'claim' && allowClaim ? { lease } : null),
    admin: async () => ({ res: { ok: true }, data: owner }),
  });
  const body = { runId: id, model: 'gpt', version: 1, offer: randomUUID() };
  await assert.rejects(actions.chatStatus({ id }, { user: { ...owner, id: randomUUID() } }), { code: 'worker_run' });
  body.version = 2;
  await assert.rejects(actions.chatDeviceClaim({ ...body, version: 0 }, { user: device }), { code: 'worker_version' });
  assert.deepEqual(await actions.chatDeviceClaim(body, { user: device }), { claim: null });
  assert.equal(grantCalls, 0);
  allowClaim = true;
  const { claim } = await actions.chatDeviceClaim(body, { user: device });
  assert.match(claim.reader.proof, /^[0-9a-f]{64}$/);
  assert.equal(claim.drive, undefined);
  assert.equal(grantCalls, 0);
  const photo = { ...body, lease, device: 'windows', fileId: 'fixture_preview' };
  const authorization = 'Bearer ' + readerKey;
  await assert.rejects(actions.chatPhotoReadGrant(photo, { authorization: 'Bearer device-token' }), { code: 'auth' });
  await assert.rejects(actions.chatPhotoReadGrant({ ...photo, fileId: 'another_preview' }, { authorization }), { code: 'forbidden' });
  assert.equal((await actions.chatPhotoReadGrant(photo, { authorization })).token, 'limited');
  assert.equal(grantCalls, 1);
  wake = new Date(Date.now() - 1).toISOString();
  await assert.rejects(actions.chatPhotoReadGrant(photo, { authorization }), { code: 'forbidden' });
});
