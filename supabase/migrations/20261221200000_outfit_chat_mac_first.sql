-- 私人 Mac 優先，公司 Windows 備援：查證、GPT、Gemini 與入庫搜尋都先派 Mac。
-- Mac 在線時即時通知幾秒內就會領件，所以只等 30 秒；沒領、逾時或失敗時改派 Windows，Windows 也不成功才結束。
-- 每件任務只換一次裝置：第一次失敗時 error 還是空的，改派時會寫入失敗原因，再失敗就結束。
-- 後端在某台沒有登記金鑰時於 input 標 onlyDevice，只派那一台並等 120 秒，不改派。
-- 只重新定義三個函式，可重複套用；部署當下還在 Windows 排隊的舊任務第一次失敗時仍會改派 Mac。
create or replace function public.outfit_chat_first_device(p_input jsonb) returns text
language sql immutable set search_path = '' as $$
  select case when p_input ->> 'onlyDevice' = 'windows' then 'windows' else 'mac' end
$$;

create or replace function public.outfit_chat_offer_window(p_input jsonb) returns interval
language sql immutable set search_path = '' as $$
  select case when p_input ->> 'onlyDevice' in ('mac', 'windows') then interval '120 seconds' else interval '30 seconds' end
$$;

create or replace function public.outfit_chat_dispatch(p_run uuid) returns void
language plpgsql set search_path = '' as $$
begin
  update public.outfit_chat_runs set deadline = now() + interval '18 minutes' where id = p_run;
  insert into public.outfit_chat_jobs (run_id, model, device, wake_at)
    select r.id, m.model, public.outfit_chat_first_device(r.input), now() + public.outfit_chat_offer_window(r.input)
      from public.outfit_chat_runs r cross join (values ('gpt'), ('gemini')) as m(model)
      where r.id = p_run and (m.model = 'gpt' or r.input ->> 'kind' = 'generate')
    on conflict do nothing;
end
$$;

create or replace function public.outfit_chat_enqueue(
  p_id uuid, p_owner uuid, p_sheet text, p_root text, p_input jsonb
) returns boolean language plpgsql set search_path = '' as $$
declare similarity boolean := p_input ->> 'kind' = 'similarity';
declare first_device text := public.outfit_chat_first_device(p_input);
declare offer_window interval := public.outfit_chat_offer_window(p_input);
begin
  perform pg_advisory_xact_lock(hashtextextended(p_owner::text, 0));
  if exists (select 1 from public.outfit_chat_runs
    where id = p_id and owner_id = p_owner and sheet_id = p_sheet and drive_root = p_root
      and (input ->> 'kind' = 'similarity') = similarity) then
    return true;
  end if;
  if not similarity and exists (
    select 1 from public.outfit_chat_runs r join public.outfit_chat_jobs j on r.id = j.run_id
    where r.owner_id = p_owner and r.deadline > now() and j.model <> 'similarity'
      and j.state in ('queued', 'working')
  ) then
    return false;
  end if;
  insert into public.outfit_chat_runs (id, owner_id, sheet_id, drive_root, input)
    values (p_id, p_owner, p_sheet, p_root, p_input)
    on conflict (id) do nothing;
  if not found then return false; end if;
  if similarity then
    update public.outfit_chat_jobs j set state = 'error', lease = null, error = '已改用新的照片搜尋'
      from public.outfit_chat_runs r
      where j.run_id = r.id and r.owner_id = p_owner and j.model = 'similarity' and j.state in ('queued', 'working');
    update public.outfit_chat_runs set deadline = now() + interval '10 minutes' where id = p_id;
    insert into public.outfit_chat_jobs (run_id, model, device, wake_at)
      values (p_id, 'similarity', first_device, now() + offer_window);
  elsif p_input -> 'event' = 'true'::jsonb then
    insert into public.outfit_chat_jobs (run_id, model, device, wake_at)
      values (p_id, 'research', first_device, now() + offer_window);
  else
    perform public.outfit_chat_dispatch(p_id);
  end if;
  return true;
end
$$;

create or replace function public.outfit_chat_retry(
  p_run uuid, p_model text, p_error text
) returns void language plpgsql set search_path = '' as $$
declare final_state text;
begin
  update public.outfit_chat_jobs as j set
    state = case when j.error is null and r.deadline > now() and r.input ->> 'onlyDevice' is null
      then 'queued' else 'error' end,
    device = case when j.error is null and r.deadline > now() and r.input ->> 'onlyDevice' is null
      then case when j.device = 'mac' then 'windows' else 'mac' end else j.device end,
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

revoke all on function public.outfit_chat_first_device(jsonb), public.outfit_chat_offer_window(jsonb)
  from public, anon, authenticated;
grant execute on function public.outfit_chat_first_device(jsonb), public.outfit_chat_offer_window(jsonb) to service_role;
