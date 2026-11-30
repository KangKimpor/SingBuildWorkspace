-- BP02 Floor 13 room SK1-1318 has no "Install Carpet & Rug Including all Underlay and Accessories" scope: its cell
-- (nbc-bp02:1.8.1.11.1.6.3.22, added by 20261130084249_nbc_bp02_restore_sk1_1318) goes, so the room shows N/A there like the
-- report. The cell weighed 0 (20261130084542_nbc_bp02_sk1_1318_unweighted) and no submission refers to it, so no weight, figure
-- or summary changes. Forward-only and idempotent.

do $migration$
declare
  owner uuid;
begin
  select user_id into owner from public.kw_nbc_activities where id = 'nbc-bp02:1.8.1.11.1.6.3.22';
  if owner is null then return; end if;
  if exists (select 1 from public.kw_nbc_activities where user_id = owner and id = 'nbc-bp02:1.8.1.11.1.6.3.22'
             and (data->>'room' is distinct from 'SK1-1318' or (data->>'globalWeight')::float8 <> 0 or (data->>'relativeWeight')::float8 <> 0)) then
    raise exception 'nbc-bp02:1.8.1.11.1.6.3.22 is not the zero-weight SK1-1318 carpet cell';
  end if;

  alter table public.kw_nbc_activities disable trigger nbc_activity_guard;

  delete from public.kw_nbc_activities where user_id = owner and id = 'nbc-bp02:1.8.1.11.1.6.3.22';

  update public.kw_nbc_submissions s
  set data = s.data
        || jsonb_build_object('entries', coalesce((select jsonb_agg(e order by o) from jsonb_array_elements(coalesce(s.data->'entries', '[]')) with ordinality x(e, o)
             where e->>'activityId' <> 'nbc-bp02:1.8.1.11.1.6.3.22'), '[]'))
        || case when s.data ? 'appliedEntries' then jsonb_build_object('appliedEntries', coalesce((select jsonb_agg(e order by o) from jsonb_array_elements(s.data->'appliedEntries') with ordinality x(e, o)
             where e->>'activityId' <> 'nbc-bp02:1.8.1.11.1.6.3.22'), '[]')) else '{}'::jsonb end,
      updated_at = clock_timestamp()
  where s.project_id = 'nbc-bp02' and exists (
    select 1 from jsonb_array_elements(coalesce(s.data->'entries', '[]') || coalesce(s.data->'appliedEntries', '[]')) e
    where e->>'activityId' = 'nbc-bp02:1.8.1.11.1.6.3.22');

  set constraints all immediate;
  alter table public.kw_nbc_activities enable trigger nbc_activity_guard;
end
$migration$;
