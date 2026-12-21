import {
  CHAT_CONTRACT, MAX_LABEL, MAX_PHOTOS, MAX_PROMPT, MAX_QUERY_IMAGE, MAX_STYLE_PROMPT, WORKER_VERSION, consensusIndices,
  isDriveId, isPhotoHash, mentionsEvent, normalizeEvidence, validateResult, validateSimilarity, validateSlots,
} from './chat-contract.mjs';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MODELS = ['gpt', 'gemini', 'research', 'similarity'];
const DEVICE_ACTIONS = ['chatDeviceOffers', 'chatDeviceClaim', 'chatDeviceRenew', 'chatDeviceFinish', 'chatDevicePhotoRead'];
const list = (value) => Array.isArray(value) ? value : [];
const str = (value, length) => typeof value === 'string' ? value.trim().slice(0, length) : '';
const fields = (row, keys) => Object.fromEntries(keys.map((key) => [key, str(row[key], 1200)]));
const query = (values) => new URLSearchParams(values).toString();
const eq = (value) => 'eq.' + value;
const retryable = {
  cli_auth: 'Worker 的模型訂閱需要重新登入',
  cli_missing: 'Worker 找不到模型 CLI',
  model_timeout: '模型在時間內沒有完成',
  model_failed: '模型執行失敗，可重新送出',
  model_invalid: '模型回覆未通過衣櫃與搭配限制核對',
  model_unavailable: 'Worker 的訂閱目前無法使用指定的模型或推理強度',
  photo_invalid: 'Drive 預覽圖讀取失敗或雜湊不符，請同步或補齊照片，也可以改用文字條件',
  photo_limit: '本輪照片超過模型輸入上限，請縮小選取範圍',
  drive_auth: 'Worker 無法以檢視者身分讀取 Outfit 專用 Google 工作區',
  lease: '裝置租約已失效',
};

export const isDeviceAction = (action) => DEVICE_ACTIONS.includes(action);
export const workerEnabled = (env) => env('OUTFIT_WORKER_ENABLED') === 'true';

/** 指定單品與靈感的全部照片。實穿照片不交給模型。 */
export function manifestOf(tables, itemIds, inspirationId) {
  const items = new Set(itemIds);
  return (tables.Photos ?? []).filter((row) => row.entity_type === 'item' ? items.has(row.entity_id)
    : row.entity_type === 'inspiration' && Boolean(inspirationId) && row.entity_id === inspirationId).map((row) => ({
    id: row.photo_id, entityType: row.entity_type, entityId: row.entity_id, role: row.role,
    fileId: row.preview_file_id, hash: row.photo_key,
  })).sort((a, b) => a.id.localeCompare(b.id));
}

function buildSimilarityInput(body, tables, withPreviews, fail) {
  const image = body.image;
  // The browser sends a JPEG preview made from the upload, without the original file or its metadata.
  if (typeof image !== 'string' || image.length > MAX_QUERY_IMAGE || image.length % 4 !== 0 ||
      !/^\/9j\/[A-Za-z0-9+/]*={0,2}$/.test(image)) {
    throw fail('photo_invalid', '搜尋用照片無法讀取，請重新選擇照片');
  }
  const items = (tables.Items ?? []).filter((row) => row.item_id).map((row) => fields(row, [
    'item_id', 'name', 'category', 'color', 'fit', 'material', 'brand', 'tags',
  ]));
  const mainIds = new Map((tables.Items ?? []).map((row) => [row.item_id, row.main_photo_id]));
  const byItem = new Map();
  const available = withPreviews ? manifestOf(tables, [...mainIds.keys()]) : [];
  for (const photo of available) {
    if (!isDriveId(photo.fileId) || !isPhotoHash(photo.hash)) continue;
    if (!byItem.has(photo.entityId) || photo.id === mainIds.get(photo.entityId)) byItem.set(photo.entityId, photo);
  }
  const photos = [...byItem.values()];
  if (photos.length >= MAX_PHOTOS) throw fail('photo_limit', '這次搜尋的照片超過 500 張上限');
  return { kind: 'similarity', image, items, photos };
}

const photoKey = (photos) => JSON.stringify(photos.map((photo) =>
  ['id', 'entityType', 'entityId', 'role', 'fileId', 'hash'].map((name) => photo?.[name])).sort((a, b) => String(a[0]).localeCompare(String(b[0]))));

/**
 * 把瀏覽器送來的一輪整理成兩個模型共用的快照。單品、照片與靈感一律以試算表的內容為準，
 * 瀏覽器只決定範圍：general（不帶衣櫃）、selected（本輪選定）、closet（完整可穿衣櫃）。
 */
export function buildChatInput(body, tables, fail) {
  const { kind, scope } = body;
  if (body.contract !== CHAT_CONTRACT) throw fail('client_version', '網站已更新，請重新整理頁面後再送出');
  const prompt = str(body.prompt, MAX_PROMPT + 1);
  if (!['generate', 'followup'].includes(kind) || !['general', 'selected', 'closet'].includes(scope) ||
      !prompt || prompt.length > MAX_PROMPT) throw fail('bad_request', '請輸入有效的穿搭問題');
  const stylePrompt = str(body.stylePrompt, MAX_STYLE_PROMPT + 1);
  if (!stylePrompt || stylePrompt.length > MAX_STYLE_PROMPT) throw fail('bad_request', '穿搭 Prompt 請填 1 至 1,500 字');

  const table = (name) => tables[name] ?? [];
  const wearable = new Set(table('Items').filter((row) => row.wear_status === '可穿').map((row) => row.item_id));
  const itemIds = list(body.itemIds).map((id) => str(id, 100));
  const chosen = new Set(itemIds);
  if (chosen.size !== itemIds.length || itemIds.some((id) => !wearable.has(id)) || (scope === 'general' && itemIds.length) ||
      (scope === 'closet' && (!wearable.size || chosen.size !== wearable.size))) {
    throw fail('photo_invalid', '指定單品已變更或不可穿，請同步衣櫃並確認本輪條件');
  }
  const src = body.context ?? {};
  const inspirationId = str(src.inspirationId, 100);
  const inspiration = table('Inspirations').find((row) => row.inspiration_id === inspirationId);
  if (inspirationId && !inspiration) throw fail('photo_invalid', '帶入的靈感還沒同步，請同步後再送出');

  const textOnly = body.textOnly === true;
  const photos = textOnly ? [] : manifestOf(tables, itemIds, inspirationId);
  if (photos.length > MAX_PHOTOS) throw fail('photo_limit', '本輪照片超過 500 張上限，請縮小選取範圍');
  const pictured = new Set(photos.map((photo) => photo.entityType + '/' + photo.entityId));
  if (photoKey(list(body.photos)) !== photoKey(photos) ||
      photos.some((photo) => !isDriveId(photo.fileId) || !isPhotoHash(photo.hash)) ||
      (!textOnly && (itemIds.some((id) => !pictured.has('item/' + id)) || (inspiration && !pictured.has('inspiration/' + inspirationId))))) {
    throw fail('photo_invalid', '本輪照片還沒同步完成，請同步或補拍後再送出，也可以改用文字條件');
  }

  const items = table('Items').filter((row) => chosen.has(row.item_id)).map((row) => fields(row, [
    'item_id', 'name', 'category', 'wear_status', 'color', 'fit', 'material', 'tags', 'last_worn',
  ]));
  const constraints = list(src.constraints).map((entry) => ({ itemId: str(entry?.itemId, 100), role: entry?.role }));
  if (constraints.length > 60 || new Set(constraints.map(({ itemId }) => itemId)).size !== constraints.length ||
      constraints.some(({ itemId, role }) => !chosen.has(itemId) || !['must', 'candidate', 'layer'].includes(role))) {
    throw fail('photo_invalid', '指定單品已變更或不可穿，請同步衣櫃並確認本輪條件');
  }
  const target = kind === 'followup' && src.target ? {
    slots: list(src.target.slots).map((entry) => ({
      slot: str(entry?.slot, 12), itemId: str(entry?.itemId, 100),
      ...(entry?.itemId ? {} : { garment: str(entry?.garment, 12), color: str(entry?.color, 12), label: str(entry?.label, MAX_LABEL) }),
    })),
    // 未入庫或不可穿的部位由網站保留，模型只看文字說明。
    others: list(src.target.others).slice(0, 12).map((text) => str(text, 160)).filter(Boolean),
    version: Number(src.target.version),
    code: str(src.target.code, 100),
  } : null;
  if (kind === 'followup' && (!target || !Number.isSafeInteger(target.version) || target.version < 1)) {
    throw fail('bad_request', '請先選擇要續聊的搭配版本');
  }
  const retained = target && validateSlots(target.slots, items, []);
  const context = {
    occasion: str(src.occasion, 120),
    temperature: Number.isFinite(src.temperature) ? src.temperature : null,
    temperatureSource: str(src.temperatureSource, 24),
    precipProb: Number.isFinite(src.precipProb) ? src.precipProb : null,
    weather: str(src.weather, 120),
    constraints,
    inspirationId,
    history: list(src.history).slice(-8).map((entry) => ({
      role: entry?.role === 'user' ? 'user' : 'agent', text: str(entry?.text, 1800),
    })),
    target: target ? { ...target, slots: retained ? target.slots : [] } : null,
  };
  const worn = (row) => scope === 'closet' || String(row.item_ids).split('、').some((id) => chosen.has(id));
  return {
    kind, scope, textOnly, prompt, stylePrompt, context, items, photos,
    // 只有新一輪、講到具體活動、使用者沒有關掉時才查證。
    event: kind === 'generate' && body.lookup !== false && mentionsEvent(prompt),
    inspirations: inspiration ? [fields(inspiration, ['inspiration_id', 'title', 'tags', 'notes', 'occasion'])] : [],
    wears: table('WearLogs').filter(worn).sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 30)
      .map((row) => fields(row, ['wear_id', 'date', 'occasion', 'comfort', 'notes', 'item_ids'])),
    preferences: table('Preferences').filter((row) => row.enabled === '是')
      .map((row) => fields(row, ['rule', 'occasion'])),
  };
}

export function createChatActions({ env, supabase, supabaseJson, readBook, fail, workspaces, admin, sheetOf, sheetAccess, deviceKeys }) {
  const enabled = () => {
    if (!workerEnabled(env)) throw fail('worker_disabled', '訂閱 Worker 尚未啟用');
  };

  const checked = async (response) => {
    const res = await response;
    if (!res.ok) throw fail('worker_queue', '穿搭任務佇列暫時無法使用');
    return res.json();
  };
  const rpc = (name, body) => checked(supabaseJson('/rest/v1/rpc/outfit_chat_' + name, body));
  const rows = (table, filters) => checked(supabase('/rest/v1/outfit_chat_' + table + '?' + query(filters)));
  const requireId = (id) => {
    if (typeof id !== 'string' || !ID.test(id)) throw fail('bad_request', '任務識別碼無效');
    return id;
  };
  // 私人 Mac 優先、公司 Windows 備援。某台沒有登記金鑰就不可能領件，只派另一台，不用等它逾時。
  const routed = (input) => deviceKeys?.windows === '' ? { ...input, onlyDevice: 'mac' }
    : deviceKeys?.mac === '' ? { ...input, onlyDevice: 'windows' } : input;
  const getRun = async (id) => (await rows('runs', { id: eq(requireId(id)) }))[0];
  const getJobs = (id) => rows('jobs', { run_id: eq(id) });
  /** 一輪任務屬於送出時的帳號、試算表和照片位置。只同步紀錄的帳號沒有照片位置，rootId 是空字串。 */
  const binding = (user) => {
    const workspace = workspaces.linked(user);
    return workspace ? { workspace, sheetId: workspace.sheetId, rootId: workspace.rootId } : { sheetId: sheetOf(user), rootId: '' };
  };
  const belongs = (run, user) => {
    const { sheetId, rootId } = binding(user);
    return Boolean(run && sheetId && run.owner_id === user.id && run.sheet_id === sheetId && run.drive_root === rootId);
  };
  async function ownerWorkspace(run) {
    const { res, data: owner } = await admin('/users/' + encodeURIComponent(run.owner_id));
    if (!res.ok || !['owner', 'member'].includes(owner?.app_metadata?.outfit_access) || !belongs(run, owner)) {
      throw fail('drive_auth', retryable.drive_auth);
    }
    return binding(owner).workspace;
  }

  function checkDevice(body, user) {
    enabled();
    // 換版期間舊 Worker 照常領件：v9 的入庫搜尋還用 Medium，v8 不會在 Windows 接 Gemini，v7 不能讀入庫搜尋。
    if (![WORKER_VERSION, 9, 8].includes(body.version) && !(body.version === 7 && body.model !== 'similarity')) {
      throw fail('worker_version', 'Worker 版本不符，請更新至 v' + WORKER_VERSION);
    }
    return user.app_metadata.outfit_worker_device;
  }
  const transition = (action, id, model, device, key, extra) => rpc('transition', {
    p_action: action, p_run: id, p_model: model, p_device: device, p_key: key, ...extra,
  });
  const identity = (body) => {
    if (!MODELS.includes(body.model)) throw fail('bad_request', '模型識別碼無效');
    return [requireId(body.runId), body.model];
  };

  async function status(run) {
    let jobs = await getJobs(run.id);
    if (jobs.some((job) => ['queued', 'working'].includes(job.state) && Date.parse(job.wake_at) <= Date.now())) {
      await rpc('tick', {});
      jobs = await getJobs(run.id);
    }
    const visible = (model) => {
      const job = jobs.find((entry) => entry.model === model);
      return job ? { state: job.state, device: job.device, error: job.error, result: job.result } : null;
    };
    if (run.input.kind === 'similarity') return { id: run.id, job: visible('similarity') };
    const gpt = visible('gpt');
    const gemini = visible('gemini');
    const consensus = gpt?.result && gemini?.result
      ? consensusIndices(gpt.result.proposals, gemini.result.proposals, run.input.context.constraints) : [];
    const research = visible('research');
    if (!research) return { id: run.id, gpt, gemini, consensus };
    delete research.result;
    // 查證完成的同時才派搭配任務，所以這裡要讀任務狀態之後的 evidence。
    const evidence = run.evidence ?? (research.state === 'ok' || research.state === 'error' ? (await getRun(run.id))?.evidence : null);
    return { id: run.id, gpt, gemini, consensus, research, evidence: evidence ?? null };
  }

  return {
    async similarityStart(body, ctx) {
      enabled();
      const { user } = ctx;
      const { workspace, sheetId, rootId } = binding(user);
      if (!sheetId) throw fail('worker_google', '請先在「Google 雲端」綁定試算表');
      const id = requireId(body.id);
      const existing = await getRun(id);
      if (belongs(existing, user) && existing.input.kind === 'similarity') return status(existing);
      const sheet = sheetAccess(ctx);
      const book = await readBook(sheet.id, sheet.token);
      const input = buildSimilarityInput(body, book.tables,
        workspace?.transport === 'edge' || Boolean(workspace?.viewers.windows || workspace?.viewers.mac), fail);
      if (!input.items.length) throw fail('empty_closet', '雲端衣櫃還沒有可搜尋的單品');
      if (!(await rpc('enqueue', { p_id: id, p_owner: user.id, p_sheet: sheetId, p_root: rootId, p_input: routed(input) }))) {
        throw fail('worker_busy', '另一個分頁正在啟動搜尋，請再試一次');
      }
      return status(await getRun(id));
    },

    async similarityStatus(body, { user }) {
      enabled();
      const run = await getRun(body.id);
      if (!belongs(run, user) || run.input.kind !== 'similarity') throw fail('worker_run', '這次搜尋已過期或無法讀取');
      return status(run);
    },

    async chatStart(body, ctx) {
      enabled();
      const { user } = ctx;
      const { workspace, sheetId, rootId } = binding(user);
      if (!sheetId) throw fail('worker_google', '請先在「Google 雲端」綁定試算表，再送出穿搭問題');
      const id = requireId(body.id);
      const existing = await getRun(id);
      if (belongs(existing, user) && existing.input.kind !== 'similarity') return status(existing);
      if (list(body.photos).length &&
          (!workspace || (workspace.transport !== 'edge' && (!workspace.viewers.windows || !workspace.viewers.mac)))) {
        throw fail('worker_google', '這輪有附照片。請先在「Google 雲端」授權照片，或改用文字條件送出');
      }
      const sheet = sheetAccess(ctx);
      const book = await readBook(sheet.id, sheet.token);
      const input = buildChatInput(body, book.tables, fail);
      if (!(await rpc('enqueue', { p_id: id, p_owner: user.id, p_sheet: sheetId, p_root: rootId, p_input: routed(input) }))) {
        throw fail('worker_busy', '此帳號已有一輪穿搭任務，請等它完成再送出');
      }
      return status(await getRun(id));
    },

    async chatStatus(body, { user }) {
      enabled();
      const run = await getRun(body.id);
      if (!belongs(run, user) || run.input.kind === 'similarity') throw fail('worker_run', '這輪任務已過期或無法讀取');
      return status(run);
    },

    async chatDeviceOffers(body, { user }) {
      const device = checkDevice(body, user);
      const jobs = await rows('jobs', {
        device: eq(device), state: eq('queued'), wake_at: 'gt.' + new Date().toISOString(),
        ...(body.version === 7 ? { model: 'neq.similarity' } : {}),
        select: 'run_id,model,offer', order: 'wake_at', limit: '20',
      });
      return { offers: jobs.map((job) => ({ runId: job.run_id, model: job.model, offer: job.offer })) };
    },

    async chatDeviceClaim(body, { user }) {
      const device = checkDevice(body, user);
      const [id, model] = identity(body);
      const job = await transition('claim', id, model, device, requireId(body.offer));
      if (!job) return { claim: null };
      try {
        const run = await getRun(id);
        if (!run) throw fail('lease', retryable.lease);
        const workspace = await ownerWorkspace(run);
        // 查證只需要問題本身，衣櫃、偏好和照片都不交出去。
        if (model === 'research') return { claim: { lease: job.lease, input: { prompt: run.input.prompt }, workspace: null } };
        const { firstDevice: _, onlyDevice: __, ...asked } = run.input;
        const input = run.evidence ? { ...asked, evidence: run.evidence } : asked;
        if (!run.input.photos.length) return { claim: { lease: job.lease, input, workspace: null } };
        const viewerEmail = workspace?.viewers?.[device];
        if (!workspace || (!viewerEmail && workspace.transport !== 'edge')) throw fail('drive_auth', retryable.drive_auth);
        return { claim: {
          lease: job.lease,
          input,
          workspace: workspace.transport === 'edge'
            ? { transport: 'edge', rootId: workspace.rootId }
            : { rootId: workspace.rootId, driveId: workspace.driveId, previewId: workspace.folders.preview, viewerEmail },
        } };
      } catch (error) {
        await transition('finish', id, model, device, job.lease, {
          p_error: retryable[error?.code] ?? '照片授權暫時無法使用',
        });
        return { claim: null };
      }
    },

    async chatDeviceRenew(body, { user }) {
      const device = checkDevice(body, user);
      const [id, model] = identity(body);
      return { renewed: Boolean(await transition('renew', id, model, device, requireId(body.lease))) };
    },

    async chatDeviceFinish(body, { user }) {
      const device = checkDevice(body, user);
      const [id, model] = identity(body);
      const lease = requireId(body.lease);
      const job = (await getJobs(id)).find((entry) => entry.device === device && entry.model === model && entry.lease === lease);
      if (!job) return { accepted: false };
      const run = await getRun(id);
      if (model === 'research') {
        const evidence = !body.error && normalizeEvidence(body.result);
        return { accepted: Boolean(await transition('finish', id, model, device, lease, evidence
          ? { p_result: evidence } : { p_error: Object.hasOwn(retryable, body.error) ? retryable[body.error] : '活動查證沒有完成' })) };
      }
      const photoCount = run ? run.input.photos.length + Number(model === 'similarity') : undefined;
      const result = !body.error && body.photoCount === photoCount && run && (model === 'similarity'
        ? validateSimilarity(body.result, run.input.items) : validateResult(body.result, run.input));
      const modelName = str(body.modelName, 80);
      const extra = result && modelName
        ? { p_result: { ...result, photoCount, modelName } }
        : { p_error: Object.hasOwn(retryable, body.error) ? retryable[body.error] : retryable.model_invalid };
      return { accepted: Boolean(await transition('finish', id, model, device, lease, extra)) };
    },

    /** 中繼取圖：租約要有效，而且檔案和雜湊要在這一輪的清單裡。 */
    async leasedPhotoWorkspace(body, user) {
      const device = checkDevice(body, user);
      const [id, model] = identity(body);
      const lease = requireId(body.lease);
      const [jobs, run] = await Promise.all([getJobs(id), getRun(id)]);
      const job = jobs.find((entry) => entry.device === device && entry.model === model && entry.state === 'working' && entry.lease === lease);
      if (!job || !(Date.parse(job.wake_at) > Date.now())) throw fail('lease', retryable.lease);
      if (!run?.input.photos.some((photo) => photo.fileId === body.id && photo.hash === body.key)) {
        throw fail('forbidden', 'Worker 只可讀取本輪清單內的照片');
      }
      const workspace = await ownerWorkspace(run);
      if (workspace?.transport !== 'edge') throw fail('forbidden', 'Worker 只可讀取授權的 Outfit 工作區');
      return workspace;
    },
  };
}
