-- Only outfit-sync (service_role) can read or write the queue.
create table if not exists public.outfit_chat_runs (
  id uuid primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  sheet_id text not null,
  drive_root text not null,
  input jsonb not null,
  created_at timestamptz not null default now(),
  deadline timestamptz not null default now() + interval '18 minutes'
);

create table if not exists public.outfit_chat_jobs (
  run_id uuid not null references public.outfit_chat_runs(id) on delete cascade,
  model text not null check (model in ('gpt', 'gemini')),
  device text not null check (device in ('windows', 'mac')),
  state text not null default 'queued' check (state in ('queued', 'working', 'ok', 'error')),
  offer uuid not null default gen_random_uuid(),
  lease uuid,
  wake_at timestamptz not null,
  result jsonb,
  error text,
  primary key (run_id, model)
);
create index if not exists outfit_chat_job_queue on public.outfit_chat_jobs (device, wake_at) where state = 'queued';
create index if not exists outfit_chat_owner_runs on public.outfit_chat_runs (owner_id, created_at);
alter table public.outfit_chat_runs enable row level security;
alter table public.outfit_chat_jobs enable row level security;
revoke all on public.outfit_chat_runs, public.outfit_chat_jobs from public, anon, authenticated;
grant select, insert, update, delete on public.outfit_chat_runs, public.outfit_chat_jobs to service_role;

-- Workers subscribe to their device's private channel. The wake-up contains no outfit or account data.
drop policy if exists outfit_chat_device_receives_offers on realtime.messages;
-- Keep these two topics private even in a project with other Realtime policies.
drop policy if exists outfit_chat_restrict_device_topics on realtime.messages;
create policy outfit_chat_restrict_device_topics on realtime.messages as restrictive for select to authenticated
  using (realtime.topic() not in ('outfit-chat-windows', 'outfit-chat-mac') or (
    extension = 'broadcast'
    and (auth.jwt() -> 'app_metadata' ->> 'outfit_worker_device') in ('windows', 'mac')
    and realtime.topic() = 'outfit-chat-' || (auth.jwt() -> 'app_metadata' ->> 'outfit_worker_device')));
create policy outfit_chat_device_receives_offers on realtime.messages for select to authenticated
  using (extension = 'broadcast'
    and (auth.jwt() -> 'app_metadata' ->> 'outfit_worker_device') in ('windows', 'mac')
    and realtime.topic() = 'outfit-chat-' || (auth.jwt() -> 'app_metadata' ->> 'outfit_worker_device'));

create or replace function public.outfit_chat_broadcast() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.state = 'queued' and (tg_op = 'INSERT' or old.offer is distinct from new.offer) then
    perform realtime.send(
      jsonb_build_object('runId', new.run_id, 'model', new.model, 'offer', new.offer),
      'offer', 'outfit-chat-' || new.device, true
    );
  end if;
  return new;
exception when others then
  -- The persisted offer is also available when the device reconnects.
  return new;
end
$$;
drop trigger if exists outfit_chat_offer on public.outfit_chat_jobs;
create trigger outfit_chat_offer after insert or update of offer on public.outfit_chat_jobs
  for each row execute function public.outfit_chat_broadcast();

create or replace function public.outfit_chat_enqueue(
  p_id uuid, p_owner uuid, p_sheet text, p_root text, p_input jsonb
) returns boolean language plpgsql set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(p_owner::text, 0));
  if exists (select 1 from public.outfit_chat_runs
    where id = p_id and owner_id = p_owner and sheet_id = p_sheet and drive_root = p_root) then
    return true;
  end if;
  if exists (
    select 1 from public.outfit_chat_runs r join public.outfit_chat_jobs j on r.id = j.run_id
    where r.owner_id = p_owner and r.deadline > now() and j.state in ('queued', 'working')
  ) then
    return false;
  end if;
  insert into public.outfit_chat_runs (id, owner_id, sheet_id, drive_root, input)
    values (p_id, p_owner, p_sheet, p_root, p_input)
    on conflict (id) do nothing;
  if not found then return false; end if;
  insert into public.outfit_chat_jobs (run_id, model, device, wake_at)
    values (p_id, 'gpt', 'windows', now() + interval '90 seconds');
  if p_input ->> 'kind' = 'generate' then
    insert into public.outfit_chat_jobs (run_id, model, device, wake_at)
      values (p_id, 'gemini', 'mac', now() + interval '120 seconds');
  end if;
  return true;
end
$$;

-- An expired or unsuccessful Windows offer is the only route to Mac for GPT.
create or replace function public.outfit_chat_retry(
  p_run uuid, p_model text, p_error text
) returns void language sql set search_path = '' as $$
  update public.outfit_chat_jobs as j set
    state = case when j.device = 'windows' and r.deadline > now() then 'queued' else 'error' end,
    device = case when j.device = 'windows' and r.deadline > now() then 'mac' else j.device end,
    offer = gen_random_uuid(), lease = null,
    wake_at = least(now() + interval '120 seconds', r.deadline), error = p_error
  from public.outfit_chat_runs r
  where r.id = j.run_id and j.run_id = p_run and j.model = p_model
$$;

create or replace function public.outfit_chat_tick()
returns void language plpgsql set search_path = '' as $$
declare job record;
begin
  for job in select j.run_id, j.model, j.state
    from public.outfit_chat_jobs j join public.outfit_chat_runs r on r.id = j.run_id
    where j.state in ('queued', 'working') and least(j.wake_at, r.deadline) <= now()
    for update of j skip locked
  loop
    perform public.outfit_chat_retry(job.run_id, job.model,
      case when job.state = 'queued' then '裝置未在時間內領件' else '裝置逾時，未完成回寫' end);
  end loop;
  delete from public.outfit_chat_runs where created_at < now() - interval '24 hours';
end
$$;

create or replace function public.outfit_chat_transition(
  p_action text, p_run uuid, p_model text, p_device text, p_key uuid,
  p_result jsonb default null, p_error text default null
) returns jsonb language plpgsql set search_path = '' as $$
declare job public.outfit_chat_jobs;
declare run_deadline timestamptz;
begin
  select j.* into job from public.outfit_chat_jobs j
    where j.run_id = p_run and j.model = p_model and j.device = p_device
    for update;
  if not found then return null; end if;
  select deadline into run_deadline from public.outfit_chat_runs where id = job.run_id;
  if least(job.wake_at, run_deadline) <= now() then return null; end if;

  if p_action = 'claim' then
    if job.state <> 'queued' or job.offer is distinct from p_key then return null; end if;
    update public.outfit_chat_jobs set state = 'working', lease = gen_random_uuid(),
      wake_at = least(now() + interval '120 seconds', run_deadline)
      where run_id = p_run and model = p_model returning * into job;
    return to_jsonb(job);
  end if;

  if job.state <> 'working' or job.lease is distinct from p_key or p_key is null then return null; end if;
  if p_action = 'renew' then
    update public.outfit_chat_jobs set wake_at = least(now() + interval '120 seconds', run_deadline)
      where run_id = p_run and model = p_model;
  elsif p_action = 'finish' and p_result is not null then
    update public.outfit_chat_jobs set state = 'ok', result = p_result, error = null, lease = null
      where run_id = p_run and model = p_model;
  elsif p_action = 'finish' and p_error is not null then
    perform public.outfit_chat_retry(p_run, p_model, p_error);
  else
    return null;
  end if;
  return jsonb_build_object('ok', true);
end
$$;

revoke all on function public.outfit_chat_broadcast(),
  public.outfit_chat_enqueue(uuid, uuid, text, text, jsonb),
  public.outfit_chat_retry(uuid, text, text), public.outfit_chat_tick(),
  public.outfit_chat_transition(text, uuid, text, text, uuid, jsonb, text)
  from public, anon, authenticated;
grant execute on function public.outfit_chat_enqueue(uuid, uuid, text, text, jsonb),
  public.outfit_chat_tick(), public.outfit_chat_retry(uuid, text, text),
  public.outfit_chat_transition(text, uuid, text, text, uuid, jsonb, text) to service_role;

create extension if not exists pg_cron with schema pg_catalog;
-- A named schedule is updated in place when this migration is reapplied.
select cron.schedule('outfit-chat-expired-leases', '* * * * *', 'select public.outfit_chat_tick()');
