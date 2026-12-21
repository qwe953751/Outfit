/** 用 PGlite 執行真正的 migration，並提供後端會呼叫的那幾個 Supabase REST 路徑。 */
import { readdirSync, readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const folder = new URL('../../supabase/migrations/', import.meta.url);
export const MIGRATIONS = readdirSync(folder).filter((name) => name.endsWith('.sql')).sort()
  // PGlite 沒有 Supabase 的 pg_cron 擴充。
  .map((name) => readFileSync(new URL(name, folder), 'utf8').replace('create extension if not exists pg_cron with schema pg_catalog;', ''));

const PLATFORM = [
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

/** 和部署流程相同：全部 migration 依序合成一次執行。 */
export async function openChatDb() {
  const pg = new PGlite();
  await pg.exec(PLATFORM);
  await pg.exec(MIGRATIONS.join('\n'));
  return pg;
}

const RPC = {
  enqueue: ['p_id', 'p_owner', 'p_sheet', 'p_root', 'p_input'],
  transition: ['p_action', 'p_run', 'p_model', 'p_device', 'p_key', 'p_result', 'p_error'],
  tick: [],
};
const OPERATORS = { eq: '=', gt: '>', neq: '<>' };

/** PostgREST 的最小替身，只支援 chat.mjs 用到的查詢；其他寫法直接丟例外，不會默默回空資料。 */
export async function chatRest(pg, url, init = {}) {
  const name = /^\/rest\/v1\/(?:rpc\/)?outfit_chat_(\w+)$/.exec(url.pathname)?.[1];
  if (url.pathname.includes('/rpc/')) {
    const body = JSON.parse(init.body);
    const names = RPC[name];
    if (Object.keys(body).some((key) => !names.includes(key))) throw new Error('未知的 RPC 參數 ' + Object.keys(body));
    if (name === 'enqueue') await pg.query('insert into auth.users values ($1) on conflict do nothing', [body.p_owner]);
    const { rows } = await pg.query('select public.outfit_chat_' + name + '(' +
      names.map((_, index) => '$' + (index + 1)).join(',') + ') as value', names.map((key) => body[key] ?? null));
    return Response.json(rows[0].value === '' ? null : rows[0].value);
  }
  if (!['runs', 'jobs'].includes(name) || (init.method ?? 'GET') !== 'GET') throw new Error('未支援的路徑 ' + url.pathname);
  const { select = '*', order, limit, ...filters } = Object.fromEntries(url.searchParams);
  if (!/^[\w,*]+$/.test(select) || (order && !/^\w+$/.test(order))) throw new Error('未支援的查詢');
  const values = [];
  const where = Object.entries(filters).map(([column, text]) => {
    const [, operator, value] = /^(eq|gt|neq)\.(.+)$/.exec(text);
    if (!/^\w+$/.test(column)) throw new Error('未支援的欄位');
    values.push(value);
    return column + ' ' + OPERATORS[operator] + ' $' + values.length;
  });
  const { rows } = await pg.query('select ' + select + ' from public.outfit_chat_' + name +
    (where.length ? ' where ' + where.join(' and ') : '') + (order ? ' order by ' + order : '') +
    (limit ? ' limit ' + Number(limit) : ''), values);
  return Response.json(rows);
}
