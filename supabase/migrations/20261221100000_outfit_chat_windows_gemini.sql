-- 公司 Windows 是 24 小時開著的常駐裝置：GPT、Gemini 與入庫搜尋都先派給它，
-- 沒在時間內領件、逾時或失敗時由 outfit_chat_retry 既有規則改派私人 Mac。
-- Windows 還沒登記金鑰時（input.firstDevice = 'mac'）照舊全部直接派 Mac。只重新定義兩個函式，可重複套用。
create or replace function public.outfit_chat_dispatch(p_run uuid) returns void
language plpgsql set search_path = '' as $$
begin
  update public.outfit_chat_runs set deadline = now() + interval '18 minutes' where id = p_run;
  insert into public.outfit_chat_jobs (run_id, model, device, wake_at)
    select r.id, m.model, case when r.input ->> 'firstDevice' = 'mac' then 'mac' else 'windows' end,
        now() + case when r.input ->> 'firstDevice' = 'mac' then interval '120 seconds' else interval '90 seconds' end
      from public.outfit_chat_runs r cross join (values ('gpt'), ('gemini')) as m(model)
      where r.id = p_run and (m.model = 'gpt' or r.input ->> 'kind' = 'generate')
    on conflict do nothing;
end
$$;

create or replace function public.outfit_chat_enqueue(
  p_id uuid, p_owner uuid, p_sheet text, p_root text, p_input jsonb
) returns boolean language plpgsql set search_path = '' as $$
declare similarity boolean := p_input ->> 'kind' = 'similarity';
declare first_device text := case when p_input ->> 'firstDevice' = 'mac' then 'mac' else 'windows' end;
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
      values (p_id, 'similarity', first_device,
        now() + case when first_device = 'mac' then interval '120 seconds' else interval '90 seconds' end);
  elsif p_input -> 'event' = 'true'::jsonb then
    insert into public.outfit_chat_jobs (run_id, model, device, wake_at)
      values (p_id, 'research', first_device,
        now() + case when first_device = 'mac' then interval '120 seconds' else interval '60 seconds' end);
  else
    perform public.outfit_chat_dispatch(p_id);
  end if;
  return true;
end
$$;
