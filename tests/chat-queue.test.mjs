import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { MIGRATIONS, openChatDb } from './support/chat-db.mjs';

test('PostgreSQL 任務佇列可重複部署，雙模型獨立、完整租約驗證、逾期改派與保留時間', async () => {
  const pg = await openChatDb();
  try {
    await pg.exec(MIGRATIONS.join('\n'));
    const user1 = randomUUID();
    const user2 = randomUUID();
    const main = randomUUID();
    const followup = randomUUID();
    const other = randomUUID();
    await pg.query('insert into auth.users values ($1), ($2)', [user1, user2]);

    const enqueue = async (id, owner, kind) => (await pg.query(
      'select public.outfit_chat_enqueue($1, $2, $3, $4, $5) as queued',
      [id, owner, 'synthetic-sheet', 'synthetic-root', { kind }],
    )).rows[0].queued;
    const jobs = async (id) => (await pg.query(
      'select * from public.outfit_chat_jobs where run_id = $1 order by model', [id],
    )).rows;
    const move = async (act, id, model, device, key, result = null, error = null) => (await pg.query(
      'select public.outfit_chat_transition($1,$2,$3,$4,$5,$6,$7) as state',
      [act, id, model, device, key, result, error],
    )).rows[0].state;
    assert.equal(await enqueue(main, user1, 'generate'), true);
    assert.equal(await enqueue(main, user1, 'generate'), true);
    assert.equal(await enqueue(main, user2, 'generate'), false);
    assert.equal(await enqueue(followup, user1, 'followup'), false);
    assert.equal(await enqueue(other, user2, 'followup'), true);
    assert.equal((await jobs(other)).length, 1);

    const [gemini, gpt] = await jobs(main);
    assert.equal(gpt.device, 'mac');
    assert.equal(gemini.device, 'mac');
    const broadcasts = (await pg.query('select topic, private, payload from realtime.messages')).rows;
    assert.equal(broadcasts.length, 3);
    assert.ok(broadcasts.every((row) => row.private && Object.keys(row.payload).sort().join() === 'model,offer,runId'));

    assert.equal(await move('claim', main, 'gpt', 'windows', gpt.offer), null);
    const claims = await Promise.all([
      move('claim', main, 'gpt', 'mac', gpt.offer),
      move('claim', main, 'gpt', 'mac', gpt.offer),
    ]);
    assert.equal(claims.filter(Boolean).length, 1);
    const first = claims.find(Boolean);
    assert.equal(await move('claim', main, 'gemini', 'windows', gemini.offer), null);
    const gem = await move('claim', main, 'gemini', 'mac', gemini.offer);
    assert.deepEqual(await move('finish', main, 'gemini', 'mac', gem.lease, { good: true }), { ok: true });
    assert.deepEqual(await move('renew', main, 'gpt', 'mac', first.lease), { ok: true });

    await pg.query("update public.outfit_chat_jobs set wake_at = now() - interval '1 second' where run_id = $1 and model = 'gpt'", [main]);
    await pg.exec('select public.outfit_chat_tick()');
    const [done, rerouted] = await jobs(main);
    assert.equal(done.state, 'ok');
    assert.equal(rerouted.device, 'windows');
    assert.equal(rerouted.state, 'queued');
    assert.notEqual(rerouted.offer, gpt.offer);
    assert.equal(await move('finish', main, 'gpt', 'mac', first.lease, { stale: true }), null);
    const backupClaim = await move('claim', main, 'gpt', 'windows', rerouted.offer);
    assert.deepEqual(await move('finish', main, 'gpt', 'windows', backupClaim.lease, { first: true }), { ok: true });
    assert.equal(await move('finish', main, 'gpt', 'windows', backupClaim.lease, { replay: true }), null);
    assert.equal(await enqueue(followup, user1, 'followup'), true);

    const [offline] = await jobs(followup);
    await move('claim', followup, 'gpt', 'mac', offline.offer).then((claim) =>
      move('finish', followup, 'gpt', 'mac', claim.lease, null, 'CLI failure'));
    const [backup] = await jobs(followup);
    assert.equal(backup.device, 'windows');
    await move('claim', followup, 'gpt', 'windows', backup.offer).then((claim) =>
      move('finish', followup, 'gpt', 'windows', claim.lease, null, 'CLI failure'));
    assert.equal((await jobs(followup))[0].state, 'error');

    await pg.query("update public.outfit_chat_runs set created_at = now() - interval '25 hours' where id = $1", [main]);
    await pg.exec('select public.outfit_chat_tick()');
    assert.deepEqual(await jobs(main), []);
    await pg.exec('set role authenticated');
    await assert.rejects(pg.exec('select * from public.outfit_chat_runs'), { code: '42501' });
    await assert.rejects(pg.exec('select public.outfit_chat_tick()'), { code: '42501' });
  } finally {
    await pg.close();
  }
});

test('活動查證先派單一任務，完成或兩台都失敗才派搭配；升級時進行中的任務照常完成', async () => {
  const pg = await openChatDb();
  try {
    const owner = randomUUID();
    await pg.query('insert into auth.users values ($1)', [owner]);
    const enqueue = async (event, kind = 'generate') => {
      const id = randomUUID();
      assert.equal((await pg.query('select public.outfit_chat_enqueue($1, $2, $3, $4, $5) as ok',
        [id, owner, 'sheet', '', { kind, event }])).rows[0].ok, true);
      return id;
    };
    const jobs = async (id) => Object.fromEntries((await pg.query(
      'select * from public.outfit_chat_jobs where run_id = $1', [id])).rows.map((job) => [job.model, job]));
    const evidence = async (id) => (await pg.query('select evidence from public.outfit_chat_runs where id = $1', [id])).rows[0].evidence;
    const move = async (act, id, job, key, result = null, error = null) => (await pg.query(
      'select public.outfit_chat_transition($1,$2,$3,$4,$5,$6,$7) as state',
      [act, id, job.model, job.device, key, result, error])).rows[0].state;
    const finish = async (id, job, result, error) => {
      const claim = await move('claim', id, job, job.offer);
      return move('finish', id, job, claim.lease, result, error);
    };

    const found = await enqueue(true);
    let state = await jobs(found);
    assert.deepEqual(Object.keys(state), ['research']);
    assert.equal(state.research.device, 'mac');
    await pg.query("update public.outfit_chat_runs set deadline = now() + interval '1 minute' where id = $1", [found]);
    assert.deepEqual(await finish(found, state.research, { state: 'ok', event: '測試活動' }), { ok: true });
    state = await jobs(found);
    assert.deepEqual([state.research.state, state.research.result, state.gpt.state, state.gemini.state], ['ok', null, 'queued', 'queued']);
    assert.equal((await evidence(found)).event, '測試活動');
    const { rows: [{ fresh }] } = await pg.query(
      "select deadline > now() + interval '17 minutes' as fresh from public.outfit_chat_runs where id = $1", [found]);
    assert.equal(fresh, true);
    await finish(found, state.gpt, { ok: 1 });
    await finish(found, state.gemini, { ok: 1 });

    const missing = await enqueue(true);
    state = await jobs(missing);
    await finish(missing, state.research, null, 'CLI failure');
    state = await jobs(missing);
    assert.deepEqual([state.research.device, state.research.state, state.gpt], ['windows', 'queued', undefined]);
    await pg.query("update public.outfit_chat_jobs set wake_at = now() - interval '1 second' where run_id = $1", [missing]);
    await pg.exec('select public.outfit_chat_tick()');
    state = await jobs(missing);
    assert.deepEqual([state.research.state, state.gpt.state, state.gemini.state], ['error', 'queued', 'queued']);
    assert.deepEqual(await evidence(missing), { state: 'unavailable' });
    await finish(missing, state.gemini, { ok: 1 });
    await finish(missing, state.gpt, { ok: 1 });

    // 部署時還有舊版派出的任務：重新套用全部 migration 後租約仍有效。
    const running = await enqueue(false);
    state = await jobs(running);
    assert.deepEqual(Object.keys(state).sort(), ['gemini', 'gpt']);
    const claim = await move('claim', running, state.gpt, state.gpt.offer);
    await pg.exec(MIGRATIONS.join('\n'));
    assert.deepEqual(await move('finish', running, state.gpt, claim.lease, { ok: 1 }), { ok: true });

    await pg.exec('set role authenticated');
    await assert.rejects(pg.query('select public.outfit_chat_dispatch($1)', [running]), { code: '42501' });
  } finally {
    await pg.close();
  }
});

test('私人 Mac 優先、公司 Windows 備援：Mac 30 秒沒領或失敗改派 Windows，每件只換一次；某台未登記時只派另一台', async () => {
  const pg = await openChatDb();
  try {
    const owner = randomUUID();
    await pg.query('insert into auth.users values ($1)', [owner]);
    const enqueue = async (input) => {
      const id = randomUUID();
      assert.equal((await pg.query('select public.outfit_chat_enqueue($1, $2, $3, $4, $5) as ok',
        [id, owner, 'sheet', '', input])).rows[0].ok, true);
      return id;
    };
    const jobs = async (id) => Object.fromEntries((await pg.query(
      "select *, extract(epoch from wake_at - now())::int as wait from public.outfit_chat_jobs where run_id = $1", [id],
    )).rows.map((job) => [job.model, job]));
    const move = async (act, id, job, key, result = null, error = null) => (await pg.query(
      'select public.outfit_chat_transition($1,$2,$3,$4,$5,$6,$7) as state',
      [act, id, job.model, job.device, key, result, error])).rows[0].state;
    const finish = async (id, job, result, error) => {
      const claim = await move('claim', id, job, job.offer);
      return move('finish', id, job, claim.lease, result, error);
    };
    const expire = async (id) => {
      await pg.query("update public.outfit_chat_jobs set wake_at = now() - interval '1 second' where run_id = $1", [id]);
      await pg.exec('select public.outfit_chat_tick()');
    };

    // Mac 在線時幾秒內就會領件，只等 30 秒；Mac 的 Gemini 失敗改派 Windows 完成。
    const chat = await enqueue({ kind: 'generate' });
    let state = await jobs(chat);
    assert.deepEqual([state.gpt.device, state.gemini.device], ['mac', 'mac']);
    assert.ok(state.gpt.wait <= 30 && state.gemini.wait <= 30 && state.gemini.wait >= 25);
    assert.deepEqual(await finish(chat, state.gemini, null, 'CLI failure'), { ok: true });
    state = await jobs(chat);
    assert.deepEqual([state.gemini.device, state.gemini.state, state.gemini.error], ['windows', 'queued', 'CLI failure']);
    assert.ok(state.gemini.wait > 60);
    assert.deepEqual(await finish(chat, state.gemini, { ok: 1 }), { ok: true });
    assert.deepEqual(await finish(chat, state.gpt, { ok: 1 }), { ok: true });

    // Mac 離線沒領入庫搜尋，排程改派 Windows；Windows 也沒領就結束，不會再丟回 Mac。
    const search = await enqueue({ kind: 'similarity' });
    state = await jobs(search);
    assert.equal(state.similarity.device, 'mac');
    await expire(search);
    state = await jobs(search);
    assert.deepEqual([state.similarity.device, state.similarity.state, state.similarity.error], ['windows', 'queued', '裝置未在時間內領件']);
    await expire(search);
    state = await jobs(search);
    assert.deepEqual([state.similarity.device, state.similarity.state], ['windows', 'error']);

    // 部署前還在 Windows 排隊的舊任務，第一次失敗仍改派 Mac。
    const legacy = await enqueue({ kind: 'followup' });
    await pg.query("update public.outfit_chat_jobs set device = 'windows' where run_id = $1", [legacy]);
    await expire(legacy);
    assert.deepEqual([(await jobs(legacy)).gpt.device, (await jobs(legacy)).gpt.state], ['mac', 'queued']);
    await expire(legacy);

    // Windows 沒登記金鑰：全部只派 Mac、等 120 秒，失敗不改派。
    const unregistered = await enqueue({ kind: 'generate', onlyDevice: 'mac' });
    state = await jobs(unregistered);
    assert.deepEqual([state.gpt.device, state.gemini.device], ['mac', 'mac']);
    assert.ok(state.gpt.wait > 100);
    await finish(unregistered, state.gemini, null, 'CLI failure');
    assert.deepEqual([(await jobs(unregistered)).gemini.device, (await jobs(unregistered)).gemini.state], ['mac', 'error']);
    await finish(unregistered, state.gpt, { ok: 1 });

    // Mac 沒登記金鑰：全部只派 Windows。
    const macless = await enqueue({ kind: 'similarity', onlyDevice: 'windows' });
    state = await jobs(macless);
    assert.equal(state.similarity.device, 'windows');
    await expire(macless);
    assert.deepEqual([(await jobs(macless)).similarity.device, (await jobs(macless)).similarity.state], ['windows', 'error']);
  } finally {
    await pg.close();
  }
});
