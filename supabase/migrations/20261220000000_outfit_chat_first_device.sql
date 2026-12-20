-- Windows 還沒登記金鑰時，後端在 input 標 firstDevice = 'mac'，查證與 GPT 直接派給 Mac。
-- 沒有這個標記就照舊由 Windows 優先、Mac 備援。只重新定義兩個函式，可重複套用。
create or replace function public.outfit_chat_dispatch(p_run uuid) returns void
language plpgsql set search_path = '' as $$
begin
  update public.outfit_chat_runs set deadline = now() + interval '18 minutes' where id = p_run;
  insert into public.outfit_chat_jobs (run_id, model, device, wake_at)
    select id, 'gpt', case when input ->> 'firstDevice' = 'mac' then 'mac' else 'windows' end,
        now() + case when input ->> 'firstDevice' = 'mac' then interval '120 seconds' else interval '90 seconds' end
      from public.outfit_chat_runs where id = p_run
    on conflict do nothing;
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
      values (p_id, 'research', case when p_input ->> 'firstDevice' = 'mac' then 'mac' else 'windows' end,
        now() + case when p_input ->> 'firstDevice' = 'mac' then interval '120 seconds' else interval '60 seconds' end);
  else
    perform public.outfit_chat_dispatch(p_id);
  end if;
  return true;
end
$$;
