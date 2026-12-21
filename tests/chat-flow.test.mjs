/** 網站 → 後端 → 正式的 SQL 佇列 → Worker → 網站，只有 Google、Supabase 平台與模型 CLI 是假的。 */
import assert from 'node:assert/strict';
import { createHash, sign } from 'node:crypto';
import test from 'node:test';
import { applyMe, signIn } from '../src/cloud/account.ts';
import { appendChatMessage, applyChatStatus, chatFinished, chatInput } from '../src/cloud/chat.ts';
import { login, session } from '../src/cloud/client.ts';
import { uploadFile } from '../src/cloud/drive.ts';
import { planRound, roundBlock } from '../src/cloud/round.ts';
import { emptyRows, toRows } from '../src/cloud/rows.ts';
import { diffRows } from '../src/cloud/merge.ts';
import { emptyWorkspace, initialAppData } from '../src/state/workspace.ts';
import { CHAT_CONTRACT, WORKER_VERSION, deviceLoginText } from '../supabase/functions/outfit-sync/chat-contract.mjs';
import { photoReader, processClaim, processResearch, workerApi, workOffer } from '../worker/worker.mjs';
import { MIGRATIONS, openChatDb } from './support/chat-db.mjs';
import { createBackend } from './support/fake-cloud.mjs';

const folderUrl = (id) => 'https://drive.google.com/drive/folders/' + id;

/** Frank 已授權照片，衣櫃有三件已同步的單品與一件沒拍照的包；另有只綁試算表的 Amy，兩台 Worker。 */
async function setup(t) {
  const b = createBackend();
  t.after(() => b.close());
  const { env, state } = b;
  Object.assign(env, { GOOGLE_SHEETS_CLIENT_EMAIL: 'writer@project-test.iam.gserviceaccount.com',
    GOOGLE_OAUTH_CLIENT_ID: 'photo-client', GOOGLE_OAUTH_CLIENT_SECRET: 'photo-client-secret', OUTFIT_WORKER_ENABLED: 'true' });
  t.mock.method(globalThis, 'fetch', (url, init) => b.browserFetch(url, init));
  const gmail = 'frank@example.test';
  const root = b.userFolder(gmail, { name: 'Frank', anyone: 'writer' });
  const sheet = b.userSheet(gmail, root, 'Outfit-Frank');
  b.addBook(sheet, 'Outfit-Frank');
  state.google.files.get(sheet).editors = [env.GOOGLE_SHEETS_CLIENT_EMAIL];
  state.users['frank@outfit.local'].app_metadata.outfit_sheet = sheet;
  const frank = session({ access: await b.login(), refresh: '' });
  await frank.linkFolder(folderUrl(root));
  const code = 'consent';
  state.google.uploadGrants.set(code, { account: gmail, scope: 'https://www.googleapis.com/auth/drive.file', picked: new Set() });
  await frank.finishPersonalDrive({ state: (await frank.startPersonalDrive(folderUrl(root))).state, code });

  const images = new Map();
  const items = [];
  for (const [index, [name, category]] of [['白襯衫', '上衣'], ['灰長褲', '褲裙'], ['黑短靴', '鞋'], ['沒拍照的包', '包']].entries()) {
    const itemId = 'ITM-' + index;
    const photos = [];
    if (category !== '包') {
      const bytes = Buffer.from('ffd8ff0' + index, 'hex');
      const key = createHash('sha256').update(bytes).digest('hex');
      images.set(key, bytes);
      const previewFileId = await uploadFile(frank, { kind: 'preview', blob: new Blob([bytes]), mimeType: 'image/jpeg', name: key + '.jpg', key });
      photos.push({ photoId: 'PH-' + index, entityType: 'item', entityId: itemId, url: 'idb:' + key, originalFilename: 'a.jpg',
        mimeType: 'image/jpeg', role: '主圖', previewFileId });
    }
    items.push({ itemId, name, category, color: '灰', colorHex: '#888888', fit: '', brand: '', size: '', material: '', location: '',
      ownershipStatus: '已擁有', wearStatus: '可穿', mainPhotoId: photos[0]?.photoId ?? '', photos, tags: [], wearCount: 0 });
  }
  const ws = { ...emptyWorkspace(), items };
  const { upserts, deletes } = diffRows(toRows(ws), emptyRows());
  await frank.push({ rev: (await frank.pull()).rev, upserts, deletes });

  const workers = {};
  for (const device of ['windows', 'mac']) {
    const api = workerApi({ device, url: 'https://project.test', key: (await import('../src/cloud/client.ts')).SUPABASE.publishableKey,
      privateKey: b.deviceKey(device) }, b.browserFetch);
    /** 領下一件指定模型的任務，走 Worker 正式的領件、取圖、核對和回寫。 */
    const take = async (model, provider) => {
      const { offers } = await api.call('chatDeviceOffers');
      const offer = offers.find((entry) => entry.model === model);
      if (!offer) return 'no-offer';
      return workOffer(api, offer, new AbortController().signal, (name, claim, signal) => name === 'research'
        ? processResearch(claim, signal, { provider }) : processClaim(name, claim, signal, { provider, openReader: photoReader(api, null) }));
    };
    workers[device] = { api, take };
  }
  const db = await (state.chatDb ??= openChatDb());
  return { b, env, state, frank, ws, images, workers, db };
}

const conditions = { occasion: '上班', temperature: 18, temperatureSource: '目前體感', precipProb: 20, weather: '多雲' };
/** 和 App 相同：規劃、保存派工快照、送出。 */
function ask(ws, prompt, options) {
  const round = planRound(ws, { prompt, ...options });
  const workerChat = { input: chatInput(ws, prompt, round, conditions), startedAt: new Date().toISOString(), conditionKey: '',
    originalRunAt: ws.run?.createdAt, targetId: options?.target?.proposal.proposalId };
  return appendChatMessage({ ...ws, workerChat }, workerChat, 'user', prompt);
}
const addVersion = (proposal, slots, changeNote, reason) => ({ ...proposal, currentVersion: 2,
  versions: [...proposal.versions, { version: 2, slots, changeNote, reason, summary: '', timestamp: '' }] });
const look = (garment = '運動鞋') => [
  { slot: '上衣', itemId: '', garment: 'T恤', color: '黑', label: '短版黑T' }, { slot: '下身', itemId: '', garment: '工裝褲', color: '黑', label: '寬版工裝褲' },
  { slot: '鞋履', itemId: '', garment, color: '白', label: '好走的白鞋' },
];
const reply = (slots, text = '照這套穿。') => ({ modelName: 'test-model', result: { reply: text, proposals: [{ title: '好走俐落', style: '街頭', reason: '久站不累。', slots }] } });

test('入庫搜尋只派 Gemini，與聊天室並行，並在任務結束時清除上傳圖', async (t) => {
  const { b, frank, ws, workers, db } = await setup(t);
  const image = Buffer.from('ffd8ff01', 'hex').toString('base64');
  const chat = ask(ws, '今天上班怎麼穿？').workerChat.input;
  const old = crypto.randomUUID();
  const id = crypto.randomUUID();
  await frank.similarityStart(old, image);
  assert.equal((await frank.chatStart(chat)).gpt.state, 'queued');
  assert.equal((await frank.similarityStart(id, image)).job.state, 'queued');
  assert.equal((await frank.similarityStart(id, image)).job.state, 'queued');
  assert.equal((await frank.similarityStatus(old)).job.state, 'error');
  await assert.rejects(frank.chatStatus(id), { code: 'worker_run' });
  await assert.rejects(frank.similarityStatus(chat.id), { code: 'worker_run' });
  // 私人 Mac 先接全部任務，公司 Windows 只接手它沒做完的。換版期間 v8 照常領件，v7 拿不到入庫搜尋。
  const macToken = await workers.mac.api.token();
  const offered = async (version) => (await b.raw({ action: 'chatDeviceOffers', version }, macToken)).offers.map((offer) => offer.model).sort();
  assert.deepEqual(await offered(7), ['gemini', 'gpt']);
  assert.deepEqual(await offered(8), ['gemini', 'gpt', 'similarity']);
  assert.deepEqual(await offered(9), ['gemini', 'gpt', 'similarity']);
  assert.deepEqual(await offered(WORKER_VERSION), ['gemini', 'gpt', 'similarity']);
  assert.deepEqual((await workers.windows.api.call('chatDeviceOffers')).offers, []);
  const matches = [{ itemId: 'ITM-0', reason: '立領與門襟接近' }, { itemId: 'ITM-1', reason: '材質接近' }];
  const modelName = 'Gemini 4 Hydrogen (Low)';
  const found = await workers.mac.take('similarity', async (model, prompt, images) => {
    assert.equal(model, 'similarity');
    assert.match(prompt, /附件 1 是這次上傳/);
    assert.match(prompt, /"index":2.*"entityId":"ITM-0"/);
    assert.match(prompt, /沒拍照的包/);
    assert.equal(images.length, 4);
    assert.equal(images[0].bytes.toString('base64'), image);
    return { modelName, result: { matches } };
  });
  assert.deepEqual(found.result.matches, matches);
  assert.deepEqual((await frank.similarityStatus(id)).job.result, { matches, modelName, photoCount: 4 });
  await db.exec(MIGRATIONS.join('\n'));
  assert.equal((await frank.similarityStatus(id)).job.state, 'ok');
  const cleared = await db.query("select input ? 'image' as present from public.outfit_chat_runs where id in ($1, $2)", [id, old]);
  assert.deepEqual(cleared.rows.map((row) => row.present), [false, false]);

  for (const [matchRows, expected] of [[[], 'ok'], [[...matches, { itemId: 'ITM-2', reason: '多一件' }], 'error'],
    [[matches[0], matches[0]], 'error'], [[{ itemId: 'OTHER-PROFILE', reason: '無效編號' }], 'error']]) {
    const probe = crypto.randomUUID();
    await frank.similarityStart(probe, image);
    // 不合格的結果改派 Windows 重做，兩台都不合格才結束。
    for (const device of expected === 'ok' ? ['mac'] : ['mac', 'windows']) {
      assert.ok(await workers[device].take('similarity', async () => ({ modelName, result: { matches: matchRows } })));
    }
    const { job } = await frank.similarityStatus(probe);
    assert.equal(job.state, expected);
    if (expected === 'ok') assert.deepEqual(job.result.matches, []);
  }

  // Mac 的 Gemini 失敗時改派 Windows，由 Windows 完成同一次搜尋。
  const backup = crypto.randomUUID();
  await frank.similarityStart(backup, image);
  assert.equal((await workers.mac.take('similarity', async () => { throw new Error('CLI 中斷'); })).error, 'model_failed');
  const moved = (await frank.similarityStatus(backup)).job;
  assert.deepEqual([moved.device, moved.state], ['windows', 'queued']);
  assert.ok(await workers.windows.take('similarity', async () => ({ modelName, result: { matches: [matches[0]] } })));
  assert.deepEqual((await frank.similarityStatus(backup)).job.result.matches, [matches[0]]);
});

test('活動文字題零照片：先查證一次，兩個模型讀同一份資料，GPT 先出、共識晚到', async (t) => {
  const { frank, ws, workers } = await setup(t);
  let site = ask(ws, '去 BABYMONSTER 台灣演唱會怎麼穿？');
  const input = site.workerChat.input;
  assert.equal(roundBlock(planRound(ws, { prompt: input.prompt }), { synced: false, photos: false }), undefined);
  const refresh = async () => {
    const status = await frank.chatStatus(input.id);
    site = applyChatStatus(site, status, addVersion);
    return status;
  };
  site = applyChatStatus(site, await frank.chatStart(input), addVersion);
  // 同一輪重複送出不會多派一次。
  await frank.chatStart(input);
  assert.equal((await refresh()).gpt, null);

  const today = new Date().toISOString().slice(0, 10);
  const seen = ['https://tickets.example/babymonster'];
  const evidence = { identified: true, event: 'BABYMONSTER 台北場', sources: [{ title: '購票須知', publisher: '售票網', url: seen[0] }],
    sessions: [{ date: today, time: '19:30', timezone: 'Asia/Taipei', city: '台北', venue: '小巨蛋' }],
    rules: [{ kind: 'official', text: '禁止攜帶長傘', applies: '全部場次', url: seen[0] }] };
  assert.ok(await workers.mac.take('research', async (model, prompt, images) => {
    assert.equal(model, 'research');
    assert.match(prompt, /BABYMONSTER/);
    assert.doesNotMatch(prompt, /白襯衫|ITM-/);
    assert.deepEqual(images, []);
    return { modelName: 'test-search', result: evidence, seen };
  }));

  const prompts = [];
  const answer = (slots) => async (_model, prompt, images) => {
    prompts.push(prompt);
    assert.equal(images.length, 0);
    return reply(slots);
  };
  assert.ok(await workers.mac.take('gpt', answer(look())));
  assert.equal(chatFinished(await refresh()), false);
  assert.deepEqual(site.messages.map((message) => message.author), [undefined, 'event', 'gpt']);
  assert.equal(site.messages[1].evidence.sources[0].url, seen[0]);
  assert.equal(site.proposals.length, 1);
  site = { ...site, selectedProposalId: site.proposals[0].proposalId };
  assert.ok(await workers.mac.take('gemini', answer(look())));
  const shared = (prompt) => JSON.parse(prompt.split('\n').at(-1)).evidence;
  assert.equal(shared(prompts[0]).event, 'BABYMONSTER 台北場');
  assert.deepEqual(shared(prompts[0]), shared(prompts[1]));
  const last = await refresh();
  assert.equal(last.gemini.result.reply, site.messages.find((message) => message.author === 'gemini').text);
  assert.deepEqual([site.proposals.map((proposal) => proposal.group), site.selectedProposalId, site.workerChat],
    [['gpt', 'gemini', 'consensus'], site.proposals[0].proposalId, undefined]);
});

test('從衣櫃搭：缺圖先擋；補齊後依租約取圖，別輪、過期租約或清單外的檔案都讀不到', async (t) => {
  const { b, frank, ws, images, workers, db } = await setup(t);
  assert.deepEqual(planRound(ws, { prompt: '從我的衣櫃搭一套' }).missing, ['沒拍照的包']);
  await assert.rejects(frank.chatStart(ask(ws, '從我的衣櫃搭一套').workerChat.input), { code: 'photo_invalid' });

  // 指定其中兩件，跟沒拍照的包無關，照常派工。
  const picked = { ...ws, constraints: [{ itemId: 'ITM-0', role: 'must' }, { itemId: 'ITM-1', role: 'candidate' }] };
  let site = ask(picked, '這兩件怎麼搭？');
  const { id, photos } = site.workerChat.input;
  await frank.chatStart(site.workerChat.input);
  const { api, take } = workers.mac;
  const unrelated = (await frank.pull()).tables.Photos.find((row) => row.entity_id === 'ITM-2');
  const tickets = [];
  const slots = [{ slot: '上衣', itemId: 'ITM-0', garment: '', color: '', label: '' }, { slot: '下身', itemId: 'ITM-1', garment: '', color: '', label: '' },
    { slot: '鞋履', itemId: '', garment: '樂福鞋', color: '黑', label: '黑色樂福鞋' }];
  const result = await take('gpt', async (_model, prompt, files) => {
    assert.equal(files.length, 2);
    assert.match(prompt, /白襯衫/);
    assert.doesNotMatch(prompt, /黑短靴/);
    const { rows: [{ lease }] } = await db.query("select lease from public.outfit_chat_jobs where run_id = $1 and model = 'gpt'", [id]);
    const ticket = { runId: id, model: 'gpt', lease };
    tickets.push(ticket);
    const read = (photo, over = {}) => api.call('chatDevicePhotoRead', { ...ticket, id: photo.fileId, key: photo.hash, ...over });
    assert.deepEqual(Buffer.from((await read(photos[0])).image, 'base64'), images.get(photos[0].hash));
    await assert.rejects(read({ fileId: unrelated.preview_file_id, hash: unrelated.photo_key }), { code: 'forbidden' });
    await assert.rejects(read(photos[0], { lease: crypto.randomUUID() }), { code: 'lease' });
    await assert.rejects(workers.windows.api.call('chatDevicePhotoRead', { ...ticket, id: photos[0].fileId, key: photos[0].hash }), { code: 'lease' });
    return reply(slots);
  });
  assert.equal(result.photoCount, 2);
  // 回寫後租約立刻失效。
  await assert.rejects(api.call('chatDevicePhotoRead', { ...tickets[0], id: photos[0].fileId, key: photos[0].hash }), { code: 'lease' });
  site = applyChatStatus(site, await frank.chatStatus(id), addVersion);
  assert.deepEqual(site.proposals[0].versions[0].slots.map((slot) => slot.status), ['in_closet', 'in_closet', 'unowned_pending']);
  assert.equal((await b.raw({ action: 'chatDeviceOffers', version: 6 }, await api.token())).error, 'worker_version');
});

test('Mac 離線由 Windows 接手；舊租約不能蓋掉結果；只換鞋的續聊只改鞋', async (t) => {
  const { frank, ws, workers, db } = await setup(t);
  let site = ask({ ...ws, constraints: [{ itemId: 'ITM-0', role: 'must' }, { itemId: 'ITM-1', role: 'must' }] }, '這兩件怎麼搭？');
  const { id } = site.workerChat.input;
  await frank.chatStart(site.workerChat.input);
  const offer = (await workers.mac.api.call('chatDeviceOffers')).offers.find((entry) => entry.model === 'gpt');
  const { claim } = await workers.mac.api.call('chatDeviceClaim', offer);
  // Mac 領了 GPT 後斷線（例如闔上螢幕），Gemini 也沒領。
  await db.query("update public.outfit_chat_jobs set wake_at = now() - interval '1 second' where run_id = $1", [id]);
  // 網站查詢狀態時就會改派，不用等排程。
  const moved = await frank.chatStatus(id);
  assert.deepEqual([moved.gpt.device, moved.gpt.state, moved.gemini.device, moved.gemini.state], ['windows', 'queued', 'windows', 'queued']);
  const slots = [{ slot: '上衣', itemId: 'ITM-0' }, { slot: '下身', itemId: 'ITM-1' }, { slot: '鞋履', itemId: '', garment: '樂福鞋', color: '黑', label: '黑色樂福鞋' }]
    .map((slot) => ({ garment: '', color: '', label: '', ...slot }));
  assert.ok(await workers.windows.take('gpt', async () => reply(slots, 'Windows 完成')));
  const late = await workers.mac.api.call('chatDeviceFinish', { runId: id, model: 'gpt', lease: claim.lease, photoCount: 2, ...reply(slots, '晚到') });
  assert.equal(late.accepted, false);
  assert.ok(await workers.windows.take('gemini', async () => { throw new Error('CLI 中斷'); }) );
  site = applyChatStatus(site, await frank.chatStatus(id), addVersion);
  assert.equal(site.messages.find((message) => message.author === 'gpt').text, 'Windows 完成');
  assert.match(site.messages.at(-1).text, /^共識暫缺/);
  assert.equal(site.workerChat, undefined);

  const [proposal] = site.proposals;
  site = ask(site, '只換鞋', { target: { proposal, version: proposal.versions[0] } });
  assert.deepEqual(site.workerChat.input.itemIds, ['ITM-0', 'ITM-1', 'ITM-2']);
  await frank.chatStart(site.workerChat.input);
  const boots = slots.map((slot) => slot.slot === '鞋履' ? { ...slot, itemId: 'ITM-2', garment: '', color: '', label: '' } : slot);
  // 動到鞋子以外的部位會被擋，改派另一台重做。
  assert.equal((await workers.mac.take('gpt', async () => reply(boots.slice(1)))).error, 'model_invalid');
  assert.ok(await workers.windows.take('gpt', async () => reply(boots)));
  site = applyChatStatus(site, await frank.chatStatus(site.workerChat.input.id), addVersion);
  assert.equal(site.proposals[0].currentVersion, 2);
  assert.deepEqual(site.proposals[0].versions[1].slots.map((slot) => slot.itemId ?? slot.label), ['ITM-0', 'ITM-1', 'ITM-2']);
});

test('只綁試算表的帳號能用文字提問，要附照片才請他授權；網站依後端支援的契約決定要不要派工', async (t) => {
  const { b, env, state, workers } = await setup(t);
  state.books.AMY = { title: 'Outfit-Amy', sheets: [{ id: 0, title: '工作表1', rowCount: 1000, cells: [] }], named: [] };
  env.GOOGLE_SHEETS_CLIENT_EMAIL = 'robot@google.test';
  b.restart();
  b.addUser('amy@outfit.local', 'secret1', { outfit_access: 'member', outfit_sheet: 'AMY' }, { outfit_name: 'Amy' });
  const result = await login('amy', 'secret1');
  assert.deepEqual(result.chat, { contract: CHAT_CONTRACT, photos: false });
  const amy = session(result);
  const site = ask({ ...emptyWorkspace() }, '今天怎麼穿？');
  await amy.pull();
  assert.equal((await amy.chatStart(site.workerChat.input)).gpt.state, 'queued');
  assert.ok(await workers.mac.take('gpt', async () => reply(look())));
  assert.equal((await amy.chatStatus(site.workerChat.input.id)).gpt.state, 'ok');
  await assert.rejects(session({ access: await b.login(), refresh: '' }).chatStatus(site.workerChat.input.id), { code: 'worker_run' });
  const withPhoto = { ...site.workerChat.input, id: crypto.randomUUID(), photos: [{ id: 'PH-1' }] };
  await assert.rejects(amy.chatStart(withPhoto), { code: 'worker_google', message: /文字條件/ });

  // 後端關掉 Worker，或還沒更新（沒有 chat 欄位）時，網站回到搭配規則。
  let data = signIn(initialAppData(), result);
  const link = () => data.cloud[data.currentUserId].chat;
  assert.equal(link().contract, CHAT_CONTRACT);
  env.OUTFIT_WORKER_ENABLED = 'false';
  data = applyMe(data, data.currentUserId, await amy.me());
  assert.equal(link(), undefined);
  const { chat: _, ...older } = result;
  assert.equal(applyMe(data, data.currentUserId, older).cloud[data.currentUserId].chat, undefined);
});

test('裝置用私鑰登入、不需要密碼；沒列入清單、簽錯、過期或冒名都拒絕', async (t) => {
  const { b, state, workers } = await setup(t);
  assert.deepEqual((await workers.mac.api.call('chatDeviceOffers')).offers, []);
  const device = state.users['worker-mac@outfit.local'];
  assert.deepEqual([device.password, device.app_metadata], [undefined, { outfit_worker_device: 'mac' }]);
  const sent = (name, key, time = Date.now()) => ({ action: 'deviceSession', device: name, time,
    signature: sign(null, Buffer.from(deviceLoginText(name, time)), key).toString('base64url') });
  const post = (body) => b.raw(body);
  assert.ok((await post(sent('mac', b.deviceKey('mac')))).access_token);
  const mac = b.deviceKey('mac');
  for (const bad of [sent('windows', mac), sent('mac', mac, Date.now() - 6 * 60_000), { ...sent('mac', mac), time: Date.now() - 1000 },
    { ...sent('mac', mac), signature: '' }, sent('phone', mac)]) {
    assert.equal((await post(bad)).error, 'device_auth');
  }
  // 清單拿掉公鑰就不能再登入；同名帳號若有衣櫃權限也不發憑證。
  state.deviceKeys.mac = '';
  assert.equal((await post(sent('mac', mac))).error, 'device_auth');
  state.users['worker-windows@outfit.local'] = { ...device, id: 'x', app_metadata: { outfit_worker_device: 'windows', outfit_access: 'owner' } };
  assert.equal((await post(sent('windows', b.deviceKey('windows')))).error, 'device_auth');
  // 沒登入仍不能領任務。
  assert.equal((await post({ action: 'chatDeviceOffers', version: WORKER_VERSION })).error, 'auth');
});

test('某台沒登記金鑰時只派另一台：Windows 沒登記全派 Mac、Mac 沒登記全派 Windows，不用等它逾時', async (t) => {
  const { state, frank, ws, workers } = await setup(t);
  const image = Buffer.from('ffd8ff01', 'hex').toString('base64');
  const windowsKey = state.deviceKeys.windows;
  state.deviceKeys.windows = '';
  assert.equal((await frank.similarityStart(crypto.randomUUID(), image)).job.device, 'mac');
  const { input } = ask(ws, '去 BABYMONSTER 台灣演唱會怎麼穿？').workerChat;
  assert.equal((await frank.chatStart(input)).research.device, 'mac');
  assert.ok(await workers.mac.take('research', async () => ({ modelName: 'test-search', seen: [],
    result: { identified: false, event: '', sessions: [], rules: [], sources: [] } })));
  const status = await frank.chatStatus(input.id);
  assert.deepEqual([status.gpt.device, status.gpt.state, status.gemini.device], ['mac', 'queued', 'mac']);
  let seen = '';
  assert.ok(await workers.mac.take('gpt', async (_model, prompt) => { seen = prompt; return reply(look()); }));
  assert.doesNotMatch(seen, /firstDevice|onlyDevice/);
  assert.ok(await workers.mac.take('gemini', async () => reply(look())));
  assert.equal(chatFinished(await frank.chatStatus(input.id)), true);

  // 登記之後恢復 Mac 優先、Windows 備援，Gemini 和入庫搜尋也一樣。
  state.deviceKeys.windows = windowsKey;
  const { input: next } = ask(ws, '今天怎麼穿？').workerChat;
  const started = await frank.chatStart(next);
  assert.deepEqual([started.gpt.device, started.gemini.device], ['mac', 'mac']);
  assert.equal((await frank.similarityStart(crypto.randomUUID(), image)).job.device, 'mac');

  // Mac 沒登記金鑰時只派 Windows；Windows 失敗就結束，不改派到不能領件的 Mac。
  state.deviceKeys.mac = '';
  const only = crypto.randomUUID();
  assert.equal((await frank.similarityStart(only, image)).job.device, 'windows');
  assert.equal((await workers.windows.take('similarity', async () => { throw new Error('CLI 中斷'); })).error, 'model_failed');
  assert.deepEqual([(await frank.similarityStatus(only)).job.device, (await frank.similarityStatus(only)).job.state], ['windows', 'error']);
});
