import {
  APPDATA_SCOPE, MAX_PHOTOS, MAX_PROMPT, WORKER_VERSION, consensusIndices,
  isDriveId, isPhotoHash, isReaderUrl, validateResult, validateSlots,
} from './chat-contract.mjs';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PHOTO_TYPES = { item: ['Items', 'item_id'], inspiration: ['Inspirations', 'inspiration_id'], wear: ['WearLogs', 'wear_id'] };
const DEVICE_ACTIONS = ['chatDeviceOffers', 'chatDeviceClaim', 'chatDeviceRenew', 'chatDeviceFinish'];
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
  photo_invalid: 'Drive 預覽圖讀取失敗或雜湊不符，請同步或補齊照片',
  photo_limit: '完整照片集合超過模型輸入上限',
  drive_scope: 'Google 未提供符合規格的限時照片權限',
  drive_auth: 'Google 授權已失效，請重新連結',
  lease: '裝置租約已失效',
};

export const isDeviceAction = (action) => DEVICE_ACTIONS.includes(action);
export const readerKey = (env) => env('OUTFIT_DRIVE_READER_KEY') ?? '';
export const workerEnabled = (env) => env('OUTFIT_WORKER_ENABLED') === 'true' &&
  isReaderUrl(env('OUTFIT_DRIVE_READER_URL')) && /^[0-9a-f]{64}$/.test(readerKey(env)) &&
  ['GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET', 'OUTFIT_TOKEN_KEY'].every((name) => Boolean(env(name)));

const utf8 = (text) => new TextEncoder().encode(text);
export async function readerProof(secret, ids) {
  const key = await crypto.subtle.importKey('raw', utf8(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const value = await crypto.subtle.sign('HMAC', key, utf8(ids.join(':')));
  return [...new Uint8Array(value)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function readerAuthorized(authorization, secret) {
  const expected = 'Bearer ' + secret;
  if (typeof authorization !== 'string' || authorization.length !== expected.length) return false;
  let difference = 0;
  for (let index = 0; index < expected.length; index++) difference |= authorization.charCodeAt(index) ^ expected.charCodeAt(index);
  return difference === 0;
}

export function appDataGrant(grant) {
  const scope = String(grant?.scope ?? '').trim();
  const expiresIn = Number(grant?.expires_in);
  if (scope !== APPDATA_SCOPE || !grant.access_token || !(expiresIn > 30 && expiresIn <= 3600)) return null;
  return { token: grant.access_token, expiresIn };
}

export function manifestOf(tables) {
  const entities = new Map(Object.entries(PHOTO_TYPES).map(([type, [table, id]]) => [
    type, new Set(tables[table].map((row) => row[id])),
  ]));
  return tables.Photos.map((row) => ({
    id: row.photo_id, entityType: row.entity_type, entityId: row.entity_id, role: row.role,
    fileId: row.preview_file_id, hash: row.photo_key,
  })).filter((photo) => entities.get(photo.entityType)?.has(photo.entityId)).sort((a, b) => a.id.localeCompare(b.id));
}

const photoKey = (photos) => JSON.stringify(photos.map(({ id, entityType, entityId, role, fileId, hash }) =>
  [id, entityType, entityId, role, fileId, hash]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))));

export function buildChatInput(body, tables, fail) {
  const { kind } = body;
  const prompt = str(body.prompt, MAX_PROMPT + 1);
  if (!['generate', 'followup'].includes(kind) || !prompt || prompt.length > MAX_PROMPT) {
    throw fail('bad_request', '請輸入有效的穿搭問題');
  }

  const photos = manifestOf(tables);
  if (photos.length > MAX_PHOTOS) throw fail('photo_limit', '完整照片集合超過目前的 500 張上限');
  const itemPhotos = new Set(photos.filter((photo) => photo.entityType === 'item').map((photo) => photo.entityId));
  if (!Array.isArray(body.photos) || body.photos.length !== photos.length ||
      photos.some((photo) => !isDriveId(photo.fileId) || !isPhotoHash(photo.hash)) ||
      (body.photos.length && body.photos.some((photo) => !photo || typeof photo !== 'object')) ||
      photoKey(body.photos) !== photoKey(photos) ||
      tables.Items.some((item) => item.wear_status === '可穿' && !itemPhotos.has(item.item_id))) {
    throw fail('photo_invalid', '衣櫃照片清單尚未同步完成，請同步或補齊實拍後再送出');
  }
  if (photos.length === 0) throw fail('photo_invalid', '請先入庫並同步至少一張衣櫃照片');

  const items = tables.Items.map((row) => fields(row, [
    'item_id', 'name', 'category', 'wear_status', 'color', 'fit', 'material', 'tags', 'last_worn',
  ]));
  const wearable = new Set(items.filter((item) => item.wear_status === '可穿').map((item) => item.item_id));
  const src = body.context ?? {};
  const constraints = list(src.constraints).map((entry) => ({ itemId: str(entry?.itemId, 100), role: entry?.role }));
  if (constraints.length > 60 || new Set(constraints.map(({ itemId }) => itemId)).size !== constraints.length ||
      constraints.some(({ itemId, role }) => !wearable.has(itemId) || !['must', 'candidate', 'layer'].includes(role))) {
    throw fail('photo_invalid', '指定單品已變更或不可穿，請同步衣櫃並確認本輪條件');
  }
  const target = kind === 'followup' && src.target ? {
    slots: list(src.target.slots).map((entry) => ({ slot: str(entry?.slot, 12), itemId: str(entry?.itemId, 100) })),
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
    inspirationId: str(src.inspirationId, 100),
    history: list(src.history).slice(-8).map((entry) => ({
      role: entry?.role === 'user' ? 'user' : 'agent', text: str(entry?.text, 1800),
    })),
    target: target ? { ...target, slots: retained ? target.slots : [] } : null,
  };
  return {
    kind, prompt, context, items, photos,
    inspirations: tables.Inspirations.map((row) => fields(row, ['inspiration_id', 'title', 'tags', 'notes', 'occasion'])),
    wears: [...tables.WearLogs].sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 30)
      .map((row) => fields(row, ['wear_id', 'date', 'occasion', 'comfort', 'notes', 'item_ids'])),
    preferences: tables.Preferences.filter((row) => row.enabled === '是')
      .map((row) => fields(row, ['rule', 'occasion'])),
  };
}

export function createPreviewGrant({ driveOf, googleGrant, unseal, fail }) {
  const grants = new Map();
  const readGrant = async (user) => {
    const sealed = driveOf(user).token;
    const stored = grants.get(user.id);
    if (stored?.sealed === sealed && stored.until > Date.now()) return stored.promise;
    if (grants.size >= 32) grants.delete(grants.keys().next().value);
    const promise = fetchAppDataGrant(sealed);
    const entry = { sealed, until: Date.now() + 30_000, promise };
    grants.set(user.id, entry);
    try {
      const grant = await promise;
      entry.until = Date.now() + Math.min(180, grant.expiresIn - 25) * 1000;
      return grant;
    } catch (error) {
      if (grants.get(user.id) === entry) grants.delete(user.id);
      throw error;
    }
  };
  const fetchAppDataGrant = async (sealed) => {
    const raw = await googleGrant({
      grant_type: 'refresh_token', refresh_token: await unseal(sealed), scope: APPDATA_SCOPE,
    }).catch((error) => { throw fail(error?.code === 'drive_auth' ? 'drive_auth' : 'drive_scope',
      error?.code === 'drive_auth' ? retryable.drive_auth : retryable.drive_scope); });
    const grant = appDataGrant(raw);
    if (!grant) throw fail('drive_scope', retryable.drive_scope);
    return grant;
  };
  return readGrant;
}

export function createChatActions({ env, supabase, supabaseJson, readBook, fail, driveOf, sheetOf, admin, readGrant }) {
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
  const getRun = async (id) => (await rows('runs', { id: eq(requireId(id)) }))[0];
  const getJobs = (id) => rows('jobs', { run_id: eq(id) });
  const sameBinding = (run, user) => run && run.sheet_id === sheetOf(user) && run.drive_root === driveOf(user).root;
  async function linkedOwner(run) {
    const { res, data: owner } = await admin('/users/' + encodeURIComponent(run.owner_id));
    if (!res.ok || !['owner', 'member'].includes(owner?.app_metadata?.outfit_access) ||
        !sameBinding(run, owner) || !driveOf(owner).token) throw fail('drive_auth', retryable.drive_auth);
    return owner;
  }

  function checkDevice(body, user) {
    enabled();
    if (body.version !== WORKER_VERSION) throw fail('worker_version', 'Worker 版本不符，請更新至 v' + WORKER_VERSION);
    return user.app_metadata.outfit_worker_device;
  }
  const transition = (action, id, model, device, key, extra) => rpc('transition', {
    p_action: action, p_run: id, p_model: model, p_device: device, p_key: key, ...extra,
  });
  const identity = (body) => {
    if (!['gpt', 'gemini'].includes(body.model)) throw fail('bad_request', '模型識別碼無效');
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
    const gpt = visible('gpt');
    const gemini = visible('gemini');
    const consensus = gpt?.result && gemini?.result
      ? consensusIndices(gpt.result.proposals, gemini.result.proposals, run.input.context.constraints) : [];
    // Gemini is used for comparison only. Never expose its standalone candidate text.
    if (gemini) delete gemini.result;
    return { id: run.id, gpt, gemini, consensus };
  }

  return {
    async chatStart(body, { user, sheet }) {
      enabled();
      const saved = driveOf(user);
      if (!saved.token || !saved.root || saved.mode === 'link' || !sheet || saved.sheet !== sheet) {
        throw fail('worker_google', '請先授權 Google 並完成衣櫃同步');
      }
      const id = requireId(body.id);
      const existing = await getRun(id);
      if (existing?.owner_id === user.id && sameBinding(existing, user)) return status(existing);
      const book = await readBook(sheet);
      const input = buildChatInput(body, book.tables, fail);
      await readGrant(user);
      if (!(await rpc('enqueue', { p_id: id, p_owner: user.id, p_sheet: sheet, p_root: saved.root, p_input: input }))) {
        throw fail('worker_busy', '此帳號已有一輪穿搭任務，請等它完成再送出');
      }
      return status(await getRun(id));
    },

    async chatStatus(body, { user }) {
      enabled();
      const run = await getRun(body.id);
      if (run?.owner_id !== user.id || !sameBinding(run, user)) throw fail('worker_run', '這輪任務已過期或無法讀取');
      return status(run);
    },

    async chatDeviceOffers(body, { user }) {
      const device = checkDevice(body, user);
      const jobs = await rows('jobs', {
        device: eq(device), state: eq('queued'), wake_at: 'gt.' + new Date().toISOString(),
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
        await linkedOwner(run);
        const proof = await readerProof(readerKey(env), [id, model, device, job.lease]);
        const reader = { url: env('OUTFIT_DRIVE_READER_URL'), runId: id, model, device, lease: job.lease, proof };
        return { claim: { lease: job.lease, input: run.input, reader } };
      } catch (error) {
        await transition('finish', id, model, device, job.lease, {
          p_error: retryable[error?.code] ?? '照片授權暫時無法使用',
        });
        return { claim: null };
      }
    },

    // Apps Script can exchange a live lease for a Drive credential. The worker never calls this route with its own credentials.
    async chatPhotoReadGrant(body, { authorization }) {
      if (!workerEnabled(env) || !readerAuthorized(authorization, readerKey(env))) {
        throw fail('auth', '照片讀取服務無法驗證');
      }
      const [id, model] = identity(body);
      const lease = requireId(body.lease);
      if (!['windows', 'mac'].includes(body.device) || !isDriveId(body.fileId)) throw fail('bad_request', '照片識別碼無效');
      const job = (await getJobs(id)).find((entry) => entry.model === model && entry.device === body.device);
      if (job?.state !== 'working' || job.lease !== lease || !(Date.parse(job.wake_at) > Date.now())) {
        throw fail('forbidden', '照片已不在有效租約內');
      }
      const run = await getRun(id);
      if (!run || !(Date.parse(run.deadline) > Date.now()) || !run.input.photos.some((photo) => photo.fileId === body.fileId)) {
        throw fail('forbidden', '照片不在本輪清單');
      }
      const grant = await readGrant(await linkedOwner(run));
      return { token: grant.token, fileId: body.fileId };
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
      const photoCount = run?.input.photos.length;
      const result = body.photoCount === photoCount && run && validateResult(body.result, run.input);
      const modelName = str(body.modelName, 80);
      const extra = result && modelName
        ? { p_result: { ...result, photoCount, modelName } }
        : { p_error: Object.hasOwn(retryable, body.error) ? retryable[body.error] : retryable.model_invalid };
      return { accepted: Boolean(await transition('finish', id, model, device, lease, extra)) };
    },
  };
}
