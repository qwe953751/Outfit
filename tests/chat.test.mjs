import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import test from 'node:test';
import { DEFAULT_OUTFIT_PROMPT, MAX_OUTFIT_PROMPT } from '../src/state/outfitPrompt.ts';
import { emptyWorkspace } from '../src/state/workspace.ts';
import { appendChatMessage, applyChatStatus, chatPhotos, outfitChatHistory } from '../src/cloud/chat.ts';
import { normalizeSnapshot, backupContents } from '../src/state/migrate.ts';
import { WORKER_VERSION, consensusIndices, validateResult } from '../supabase/functions/outfit-sync/chat-contract.mjs';
import { buildChatInput, manifestOf, createChatActions } from '../supabase/functions/outfit-sync/chat.mjs';
import { processClaim, workOffer, workspaceReader } from '../worker/worker.mjs';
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
  input.context.history = outfitChatHistory(emptyWorkspace());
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
      assert.match(prompt, /photo1/);
      assert.ok(prompt.includes(DEFAULT_OUTFIT_PROMPT.split('\n')[0]));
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
  const v8Snapshot = normalizeSnapshot(v7Snapshot);
  assert.equal(v8Snapshot.schemaVersion, 8);
  assert.equal(v8Snapshot.workspaces['USR-GUEST'].outfitPrompt, '偏好深綠與米白');
  assert.equal(v8Snapshot.workspaces['USR-GUEST'].workerChat.input.id, id);
  const savedV8 = JSON.stringify(v8Snapshot);
  assert.deepEqual(JSON.parse(JSON.stringify(normalizeSnapshot(JSON.parse(savedV8)))), JSON.parse(savedV8));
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
  await assert.rejects(actions.chatDeviceClaim({ ...body, version: WORKER_VERSION - 1 }, { user: device }), { code: 'worker_version' });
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
