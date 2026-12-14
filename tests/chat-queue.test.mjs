import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const migration = await readFile(new URL('../supabase/migrations/20261214000000_outfit_chat_queue.sql', import.meta.url), 'utf8');
const platformStubs = [
  'create role anon; create role authenticated; create role service_role bypassrls;',
  'create schema auth; create table auth.users(id uuid primary key);',
  "create function auth.jwt() returns jsonb language sql as 'select current_setting(''test.jwt'', true)::jsonb';",
  'create schema realtime;',
  'create table realtime.messages(payload jsonb, event text, topic text, private boolean, extension text);',
  'alter table realtime.messages enable row level security;',
  "create function realtime.topic() returns text language sql as 'select current_setting(''test.topic'', true)';",
  'create function realtime.send(jsonb, text, text, boolean) returns void language sql',
  "as 'insert into realtime.messages values($1,$2,$3,$4,''broadcast'')';",
  'create schema cron;',
  "create function cron.schedule(text,text,text) returns bigint language sql as 'select 1::bigint';",
].join('\n');

test('PostgreSQL 任務佇列可重複部署，雙模型獨立、完整租約驗證、逾期改派與保留時間', async () => {
  const pg = new PGlite();
  try {
    await pg.exec(platformStubs);
    // PGlite 本身包含 PostgreSQL，但未提供 Supabase 的 pg_cron 擴充。
    const sql = migration.replace('create extension if not exists pg_cron with schema pg_catalog;', '');
    await pg.exec(sql);
    await pg.exec(sql);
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
    assert.equal(gpt.device, 'windows');
    assert.equal(gemini.device, 'mac');
    const broadcasts = (await pg.query('select topic, private, payload from realtime.messages')).rows;
    assert.equal(broadcasts.length, 3);
    assert.ok(broadcasts.every((row) => row.private && Object.keys(row.payload).sort().join() === 'model,offer,runId'));

    assert.equal(await move('claim', main, 'gpt', 'mac', gpt.offer), null);
    const claims = await Promise.all([
      move('claim', main, 'gpt', 'windows', gpt.offer),
      move('claim', main, 'gpt', 'windows', gpt.offer),
    ]);
    assert.equal(claims.filter(Boolean).length, 1);
    const win = claims.find(Boolean);
    const gem = await move('claim', main, 'gemini', 'mac', gemini.offer);
    assert.deepEqual(await move('finish', main, 'gemini', 'mac', gem.lease, { good: true }), { ok: true });
    assert.deepEqual(await move('renew', main, 'gpt', 'windows', win.lease), { ok: true });

    await pg.query("update public.outfit_chat_jobs set wake_at = now() - interval '1 second' where run_id = $1 and model = 'gpt'", [main]);
    await pg.exec('select public.outfit_chat_tick()');
    const [done, rerouted] = await jobs(main);
    assert.equal(done.state, 'ok');
    assert.equal(rerouted.device, 'mac');
    assert.equal(rerouted.state, 'queued');
    assert.notEqual(rerouted.offer, gpt.offer);
    assert.equal(await move('finish', main, 'gpt', 'windows', win.lease, { stale: true }), null);
    const mac = await move('claim', main, 'gpt', 'mac', rerouted.offer);
    assert.deepEqual(await move('finish', main, 'gpt', 'mac', mac.lease, { first: true }), { ok: true });
    assert.equal(await move('finish', main, 'gpt', 'mac', mac.lease, { replay: true }), null);
    assert.equal(await enqueue(followup, user1, 'followup'), true);

    const [offline] = await jobs(followup);
    await move('claim', followup, 'gpt', 'windows', offline.offer).then((win) =>
      move('finish', followup, 'gpt', 'windows', win.lease, null, 'CLI failure'));
    const [backup] = await jobs(followup);
    assert.equal(backup.device, 'mac');
    await move('claim', followup, 'gpt', 'mac', backup.offer).then((claim) =>
      move('finish', followup, 'gpt', 'mac', claim.lease, null, 'CLI failure'));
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
