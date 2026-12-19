-- Chamkarmon Site Progress Tracker: week confirmation state (matching NBC projects).
-- Adds confirmed_at, confirmed_by, confirm_note to public.kw_site_weeks and updates
-- kw_private.site_load and kw_private.site_save_week.

-- 1. Columns
alter table public.kw_site_weeks
  add column if not exists confirmed_at timestamptz,
  add column if not exists confirmed_by uuid,
  add column if not exists confirm_note text not null default '' check (length(confirm_note) <= 4000);

-- 2. Updated RPC: site_load
create or replace function kw_private.site_load(p_project_id text)
  returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_tracker jsonb;
  v_weeks jsonb;
  v_people jsonb;
begin
  if auth.uid() is null or not kw_private.kw_staff() then
    raise exception 'Not found' using errcode='42501';
  end if;

  select jsonb_build_object(
    'projectId', t.project_id,
    'info', t.info,
    'structure', t.structure,
    'updatedAt', t.updated_at,
    'updatedBy', t.updated_by
  ) into v_tracker
  from public.kw_site_trackers t
  where t.project_id = p_project_id;

  if v_tracker is null then
    raise exception 'Site tracker not found' using errcode='P0002';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'projectId', w.project_id,
    'weekStart', w.week_start::text,
    'weekNo', w.week_no,
    'reportNo', w.report_no,
    'progress', w.progress,
    'manpower', w.manpower,
    'keyWorks', w.key_works,
    'nextWeekPlan', w.next_week_plan,
    'plannedPct', w.planned_pct,
    'actualPct', w.actual_pct,
    'designPct', w.design_pct,
    'handoverPct', w.handover_pct,
    'confirmedAt', w.confirmed_at,
    'confirmedBy', w.confirmed_by,
    'confirmNote', w.confirm_note,
    'updatedAt', w.updated_at,
    'updatedBy', w.updated_by
  ) order by w.week_start asc), '[]'::jsonb)
  into v_weeks
  from public.kw_site_weeks w
  where w.project_id = p_project_id;

  select coalesce(jsonb_object_agg(u.id::text, coalesce(
    nullif(btrim(u.raw_user_meta_data->>'full_name'), ''),
    nullif(btrim(u.raw_user_meta_data->>'name'), ''),
    split_part(coalesce(u.email, ''), '@', 1)
  )), '{}'::jsonb)
  into v_people
  from auth.users u
  where u.id in (
    select updated_by from public.kw_site_trackers where project_id = p_project_id and updated_by is not null
    union
    select updated_by from public.kw_site_weeks where project_id = p_project_id and updated_by is not null
    union
    select confirmed_by from public.kw_site_weeks where project_id = p_project_id and confirmed_by is not null
  );

  return jsonb_build_object(
    'tracker', v_tracker,
    'weeks', v_weeks,
    'people', v_people,
    'now', clock_timestamp()
  );
end $$;
revoke all on function kw_private.site_load(text) from public, anon;
grant execute on function kw_private.site_load(text) to authenticated;

-- 3. Updated RPC: site_save_week
create or replace function kw_private.site_save_week(p_project_id text, p_week_start date, p_patch jsonb)
  returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_actor uuid := auth.uid();
  v_stamp timestamptz := clock_timestamp();
  v_existing public.kw_site_weeks;
  v_row public.kw_site_weeks;
  v_progress jsonb;
  v_manpower jsonb;
  v_key_works jsonb;
  v_next_plan jsonb;
  v_week_no integer;
  v_report_no text;
  v_planned numeric;
  v_actual numeric;
  v_design numeric;
  v_handover numeric;
  v_confirmed_at timestamptz;
  v_confirmed_by uuid;
  v_confirm_note text;
  v_latest_actual numeric;
  v_kv record;
begin
  if v_actor is null or not kw_private.kw_staff() then
    raise exception 'Not found' using errcode='42501';
  end if;
  if p_week_start is null or extract(dow from p_week_start) <> 0 then
    raise exception 'Reporting week must start on Sunday' using errcode='22023';
  end if;
  if jsonb_typeof(p_patch) is distinct from 'object' or length(p_patch::text) > 64000 then
    raise exception 'Invalid week payload' using errcode='22023';
  end if;
  if not exists (select 1 from public.kw_site_trackers where project_id = p_project_id) then
    raise exception 'Site tracker not found' using errcode='P0002';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('site-tracker:' || p_project_id, 0));

  select * into v_existing
  from public.kw_site_weeks
  where project_id = p_project_id and week_start = p_week_start
  for update;

  -- Merge progress map (supports full replacement via `progress` or incremental key merge via `progressPatch`, where JSON null clears a key)
  if p_patch ? 'progress' then
    if jsonb_typeof(p_patch->'progress') is distinct from 'object' then
      raise exception 'Invalid progress map' using errcode='22023';
    end if;
    v_progress := p_patch->'progress';
  else
    v_progress := coalesce(v_existing.progress, '{}'::jsonb);
  end if;

  if p_patch ? 'progressPatch' then
    if jsonb_typeof(p_patch->'progressPatch') is distinct from 'object' then
      raise exception 'Invalid progress patch' using errcode='22023';
    end if;
    for v_kv in select key, value from jsonb_each(p_patch->'progressPatch') loop
      if jsonb_typeof(v_kv.value) = 'null' then
        v_progress := v_progress - v_kv.key;
      elsif jsonb_typeof(v_kv.value) = 'number' and (v_kv.value::text)::numeric between 0 and 1 then
        v_progress := jsonb_set(v_progress, array[v_kv.key], v_kv.value, true);
      else
        raise exception 'Progress must be between 0 and 1' using errcode='22023';
      end if;
    end loop;
  end if;

  -- Validate all values in v_progress
  if exists (
    select 1 from jsonb_each(v_progress) kv
    where jsonb_typeof(kv.value) is distinct from 'number'
       or (kv.value::text)::numeric < 0
       or (kv.value::text)::numeric > 1
  ) then
    raise exception 'Progress values must be between 0 and 1' using errcode='22023';
  end if;

  if p_patch ? 'manpower' then
    if jsonb_typeof(p_patch->'manpower') is distinct from 'array' or jsonb_array_length(p_patch->'manpower') > 50 then
      raise exception 'Invalid manpower rows' using errcode='22023';
    end if;
    v_manpower := p_patch->'manpower';
  else
    v_manpower := coalesce(v_existing.manpower, '[]'::jsonb);
  end if;

  if p_patch ? 'keyWorks' then
    if jsonb_typeof(p_patch->'keyWorks') is distinct from 'array' or jsonb_array_length(p_patch->'keyWorks') > 12 then
      raise exception 'Invalid key works list' using errcode='22023';
    end if;
    v_key_works := p_patch->'keyWorks';
  else
    v_key_works := coalesce(v_existing.key_works, '[]'::jsonb);
  end if;

  if p_patch ? 'nextWeekPlan' then
    if jsonb_typeof(p_patch->'nextWeekPlan') is distinct from 'array' or jsonb_array_length(p_patch->'nextWeekPlan') > 12 then
      raise exception 'Invalid next week plan list' using errcode='22023';
    end if;
    v_next_plan := p_patch->'nextWeekPlan';
  else
    v_next_plan := coalesce(v_existing.next_week_plan, '[]'::jsonb);
  end if;

  v_week_no := coalesce(
    case when p_patch ? 'weekNo' then (p_patch->>'weekNo')::integer end,
    v_existing.week_no,
    coalesce((select max(week_no) + 1 from public.kw_site_weeks where project_id = p_project_id), 1)
  );
  v_report_no := coalesce(
    case when p_patch ? 'reportNo' then btrim(p_patch->>'reportNo') end,
    v_existing.report_no,
    'WK-' || lpad(v_week_no::text, 2, '0')
  );
  v_planned := case
    when p_patch ? 'plannedPct' then
      case when jsonb_typeof(p_patch->'plannedPct') = 'null' then null else (p_patch->>'plannedPct')::numeric end
    else v_existing.planned_pct
  end;
  v_actual := case
    when p_patch ? 'actualPct' then
      case when jsonb_typeof(p_patch->'actualPct') = 'null' then null else (p_patch->>'actualPct')::numeric end
    else v_existing.actual_pct
  end;
  v_design := case
    when p_patch ? 'designPct' then
      case when jsonb_typeof(p_patch->'designPct') = 'null' then null else (p_patch->>'designPct')::numeric end
    else v_existing.design_pct
  end;
  v_handover := case
    when p_patch ? 'handoverPct' then
      case when jsonb_typeof(p_patch->'handoverPct') = 'null' then null else (p_patch->>'handoverPct')::numeric end
    else v_existing.handover_pct
  end;

  if p_patch ? 'confirmedAt' then
    if jsonb_typeof(p_patch->'confirmedAt') = 'null' then
      v_confirmed_at := null;
      v_confirmed_by := null;
    else
      v_confirmed_at := v_stamp;
      v_confirmed_by := v_actor;
    end if;
  else
    v_confirmed_at := v_existing.confirmed_at;
    v_confirmed_by := v_existing.confirmed_by;
  end if;

  if p_patch ? 'confirmNote' then
    if jsonb_typeof(p_patch->'confirmNote') = 'null' then
      v_confirm_note := '';
    elsif jsonb_typeof(p_patch->'confirmNote') is distinct from 'string' then
      raise exception 'Invalid confirmation note' using errcode='22023';
    else
      v_confirm_note := p_patch->>'confirmNote';
      if length(v_confirm_note) > 4000 then
        raise exception 'Keep the note under 4,000 characters.' using errcode='22023';
      end if;
    end if;
  else
    v_confirm_note := coalesce(v_existing.confirm_note, '');
  end if;

  insert into public.kw_site_weeks (
    project_id, week_start, week_no, report_no, progress, manpower, key_works, next_week_plan,
    planned_pct, actual_pct, design_pct, handover_pct, confirmed_at, confirmed_by, confirm_note,
    updated_at, updated_by
  ) values (
    p_project_id, p_week_start, v_week_no, v_report_no, v_progress, v_manpower, v_key_works, v_next_plan,
    v_planned, v_actual, v_design, v_handover, v_confirmed_at, v_confirmed_by, v_confirm_note,
    v_stamp, v_actor
  )
  on conflict (project_id, week_start) do update set
    week_no = excluded.week_no,
    report_no = excluded.report_no,
    progress = excluded.progress,
    manpower = excluded.manpower,
    key_works = excluded.key_works,
    next_week_plan = excluded.next_week_plan,
    planned_pct = excluded.planned_pct,
    actual_pct = excluded.actual_pct,
    design_pct = excluded.design_pct,
    handover_pct = excluded.handover_pct,
    confirmed_at = excluded.confirmed_at,
    confirmed_by = excluded.confirmed_by,
    confirm_note = excluded.confirm_note,
    updated_at = excluded.updated_at,
    updated_by = excluded.updated_by
  returning * into v_row;

  -- Keep kw_projects.data.progress aligned with the latest week's actual_pct for sidebar & phone cards
  select coalesce(w.actual_pct, 0) into v_latest_actual
  from public.kw_site_weeks w
  where w.project_id = p_project_id
  order by w.week_start desc
  limit 1;

  update public.kw_projects
  set data = jsonb_set(data, '{progress}', to_jsonb(coalesce(v_latest_actual, 0)), true),
      updated_at = v_stamp
  where id = p_project_id
    and coalesce((data->>'progress')::numeric, -1) is distinct from coalesce(v_latest_actual, 0);

  return jsonb_build_object(
    'projectId', v_row.project_id,
    'weekStart', v_row.week_start::text,
    'weekNo', v_row.week_no,
    'reportNo', v_row.report_no,
    'progress', v_row.progress,
    'manpower', v_row.manpower,
    'keyWorks', v_row.key_works,
    'nextWeekPlan', v_row.next_week_plan,
    'plannedPct', v_row.planned_pct,
    'actualPct', v_row.actual_pct,
    'designPct', v_row.design_pct,
    'handoverPct', v_row.handover_pct,
    'confirmedAt', v_row.confirmed_at,
    'confirmedBy', v_row.confirmed_by,
    'confirmNote', v_row.confirm_note,
    'updatedAt', v_row.updated_at,
    'updatedBy', v_row.updated_by
  );
end $$;
revoke all on function kw_private.site_save_week(text, date, jsonb) from public, anon;
grant execute on function kw_private.site_save_week(text, date, jsonb) to authenticated;
