-- 活動查證階段：有具體活動的新一輪先派 research，查完（或查不到）才派 GPT 與 Gemini，兩者讀同一份 evidence。
-- 只加欄位與放寬檢查，既有任務不受影響。可重複套用。
alter table public.outfit_chat_runs add column if not exists evidence jsonb;
alter table public.outfit_chat_jobs drop constraint if exists outfit_chat_jobs_model_check;
-- CI 每次從頭重放 migration，已存在的入庫搜尋任務也要通過此檢查。
alter table public.outfit_chat_jobs add constraint outfit_chat_jobs_model_check
  check (model in ('gpt', 'gemini', 'research', 'similarity'));

-- 查證佔用的時間不算進搭配的期限，所以派搭配任務時重新起算。
create or replace function public.outfit_chat_dispatch(p_run uuid) returns void
language plpgsql set search_path = '' as $$
begin
  update public.outfit_chat_runs set deadline = now() + interval '18 minutes' where id = p_run;
  insert into public.outfit_chat_jobs (run_id, model, device, wake_at)
    values (p_run, 'gpt', 'windows', now() + interval '90 seconds') on conflict do nothing;
  insert into public.outfit_chat_jobs (run_id, model, device, wake_at)
    select id, 'gemini', 'mac', now() + interval '120 seconds'
      from public.outfit_chat_runs where id = p_run and input ->> 'kind' = 'generate'
    on conflict do nothing;
end
$$;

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
  if p_input -> 'event' = 'true'::jsonb then
    insert into public.outfit_chat_jobs (run_id, model, device, wake_at)
      values (p_id, 'research', 'windows', now() + interval '60 seconds');
  else
    perform public.outfit_chat_dispatch(p_id);
  end if;
  return true;
end
$$;

-- Windows 失敗才改派 Mac。查證兩台都失敗時仍派搭配任務，並讓模型知道沒有查到。
create or replace function public.outfit_chat_retry(
  p_run uuid, p_model text, p_error text
) returns void language plpgsql set search_path = '' as $$
declare final_state text;
begin
  update public.outfit_chat_jobs as j set
    state = case when j.device = 'windows' and r.deadline > now() then 'queued' else 'error' end,
    device = case when j.device = 'windows' and r.deadline > now() then 'mac' else j.device end,
    offer = gen_random_uuid(), lease = null,
    wake_at = least(now() + interval '120 seconds', r.deadline), error = p_error
  from public.outfit_chat_runs r
  where r.id = j.run_id and j.run_id = p_run and j.model = p_model
  returning j.state into final_state;
  if p_model = 'research' and final_state = 'error' then
    update public.outfit_chat_runs set evidence = jsonb_build_object('state', 'unavailable') where id = p_run;
    perform public.outfit_chat_dispatch(p_run);
  end if;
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
    if p_model = 'research' then
      -- 證據放在 run，兩個模型領件時讀同一份。任務列只留狀態。
      update public.outfit_chat_runs set evidence = p_result where id = p_run;
      update public.outfit_chat_jobs set state = 'ok', error = null, lease = null
        where run_id = p_run and model = p_model;
      perform public.outfit_chat_dispatch(p_run);
    else
      update public.outfit_chat_jobs set state = 'ok', result = p_result, error = null, lease = null
        where run_id = p_run and model = p_model;
    end if;
  elsif p_action = 'finish' and p_error is not null then
    perform public.outfit_chat_retry(p_run, p_model, p_error);
  else
    return null;
  end if;
  return jsonb_build_object('ok', true);
end
$$;

revoke all on function public.outfit_chat_dispatch(uuid) from public, anon, authenticated;
grant execute on function public.outfit_chat_dispatch(uuid) to service_role;
