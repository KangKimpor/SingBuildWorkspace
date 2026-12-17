-- Chamkarmon Site Progress Tracker (all 12 yellow sheets from Chamkarmon_Site Progress Tracking.xlsx).
-- Staff-only access (kw_private.kw_staff(), D-37), direct editing through checked RPCs, Realtime broadcasts
-- on the existing private kw-nbc:<project_id> channel, and WK-01 / WK-02 seed data.

-- 1. Tables
create table if not exists public.kw_site_trackers (
  project_id text primary key check (length(project_id) between 1 and 60),
  info jsonb not null default '{}'::jsonb,
  structure jsonb not null default '{"floors":[]}'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by uuid
);

create table if not exists public.kw_site_weeks (
  project_id text not null references public.kw_site_trackers(project_id) on delete cascade,
  week_start date not null,
  week_no integer not null check (week_no >= 1 and week_no <= 500),
  report_no text not null default '' check (length(report_no) <= 40),
  progress jsonb not null default '{}'::jsonb,
  manpower jsonb not null default '[]'::jsonb,
  key_works jsonb not null default '[]'::jsonb,
  next_week_plan jsonb not null default '[]'::jsonb,
  planned_pct numeric check (planned_pct is null or (planned_pct >= 0 and planned_pct <= 1)),
  actual_pct numeric check (actual_pct is null or (actual_pct >= 0 and actual_pct <= 1)),
  design_pct numeric check (design_pct is null or (design_pct >= 0 and design_pct <= 1)),
  handover_pct numeric check (handover_pct is null or (handover_pct >= 0 and handover_pct <= 1)),
  updated_at timestamptz not null default now(),
  updated_by uuid,
  primary key (project_id, week_start)
);

create index if not exists kw_site_weeks_project_updated_idx
  on public.kw_site_weeks (project_id, updated_at desc);

alter table public.kw_site_trackers enable row level security;
alter table public.kw_site_weeks enable row level security;

drop policy if exists site_trackers_read on public.kw_site_trackers;
create policy site_trackers_read on public.kw_site_trackers
  for select to authenticated using ((select kw_private.kw_staff()));

drop policy if exists site_weeks_read on public.kw_site_weeks;
create policy site_weeks_read on public.kw_site_weeks
  for select to authenticated using ((select kw_private.kw_staff()));

revoke all on table public.kw_site_trackers, public.kw_site_weeks from public, anon, authenticated;
grant select on table public.kw_site_trackers, public.kw_site_weeks to authenticated;

-- 2. Realtime broadcast trigger on existing private kw-nbc:<project_id> topic
create or replace function kw_private.broadcast_site_changes() returns trigger
  language plpgsql security definer set search_path='' as $$
declare
  collection text := substr(tg_table_name, 4);
  event text := case when tg_op = 'DELETE' then 'DELETE' else 'UPSERT' end;
  r record;
begin
  for r in
    select distinct c.project_id
    from changed c
    where c.project_id is not null
  loop
    perform realtime.send(
      jsonb_build_object('collection', collection, 'refresh', true),
      event,
      'kw-nbc:' || r.project_id,
      true
    );
  end loop;
  return null;
end $$;
revoke all on function kw_private.broadcast_site_changes() from public, anon, authenticated;

do $$ declare t text; op text; begin
  foreach t in array array['kw_site_trackers','kw_site_weeks'] loop
    foreach op in array array['insert','update','delete'] loop
      execute format('drop trigger if exists kw_broadcast_%s on public.%I', op, t);
      execute format(
        'create trigger kw_broadcast_%s after %s on public.%I referencing %s table as changed for each statement execute function kw_private.broadcast_site_changes()',
        op, op, t, case when op = 'delete' then 'old' else 'new' end);
    end loop;
  end loop;
end $$;

-- 3. Validated staff-only RPCs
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

create or replace function public.kw_site_load(p_project_id text)
  returns jsonb language sql security invoker set search_path='' as $$
  select kw_private.site_load(p_project_id)
$$;
revoke all on function public.kw_site_load(text) from public, anon;
grant execute on function public.kw_site_load(text) to authenticated;

create or replace function kw_private.site_update_info(p_project_id text, p_info jsonb)
  returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_actor uuid := auth.uid();
  v_stamp timestamptz := clock_timestamp();
  v_row public.kw_site_trackers;
begin
  if v_actor is null or not kw_private.kw_staff() then
    raise exception 'Not found' using errcode='42501';
  end if;
  if jsonb_typeof(p_info) is distinct from 'object' or length(p_info::text) > 16000 then
    raise exception 'Invalid project information' using errcode='22023';
  end if;

  update public.kw_site_trackers
  set info = info || p_info,
      updated_at = v_stamp,
      updated_by = v_actor
  where project_id = p_project_id
  returning * into v_row;

  if v_row.project_id is null then
    raise exception 'Site tracker not found' using errcode='P0002';
  end if;

  return jsonb_build_object(
    'projectId', v_row.project_id,
    'info', v_row.info,
    'updatedAt', v_row.updated_at,
    'updatedBy', v_row.updated_by
  );
end $$;
revoke all on function kw_private.site_update_info(text, jsonb) from public, anon;
grant execute on function kw_private.site_update_info(text, jsonb) to authenticated;

create or replace function public.kw_site_update_info(p_project_id text, p_info jsonb)
  returns jsonb language sql security invoker set search_path='' as $$
  select kw_private.site_update_info(p_project_id, p_info)
$$;
revoke all on function public.kw_site_update_info(text, jsonb) from public, anon;
grant execute on function public.kw_site_update_info(text, jsonb) to authenticated;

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

  insert into public.kw_site_weeks (
    project_id, week_start, week_no, report_no, progress, manpower, key_works, next_week_plan,
    planned_pct, actual_pct, design_pct, handover_pct, updated_at, updated_by
  ) values (
    p_project_id, p_week_start, v_week_no, v_report_no, v_progress, v_manpower, v_key_works, v_next_plan,
    v_planned, v_actual, v_design, v_handover, v_stamp, v_actor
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
    'updatedAt', v_row.updated_at,
    'updatedBy', v_row.updated_by
  );
end $$;
revoke all on function kw_private.site_save_week(text, date, jsonb) from public, anon;
grant execute on function kw_private.site_save_week(text, date, jsonb) to authenticated;

create or replace function public.kw_site_save_week(p_project_id text, p_week_start date, p_patch jsonb)
  returns jsonb language sql security invoker set search_path='' as $$
  select kw_private.site_save_week(p_project_id, p_week_start, p_patch)
$$;
revoke all on function public.kw_site_save_week(text, date, jsonb) from public, anon;
grant execute on function public.kw_site_save_week(text, date, jsonb) to authenticated;

create or replace function kw_private.site_delete_week(p_project_id text, p_week_start date)
  returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_actor uuid := auth.uid();
  v_stamp timestamptz := clock_timestamp();
  v_count integer;
  v_latest_actual numeric;
begin
  if v_actor is null or not kw_private.kw_staff() then
    raise exception 'Not found' using errcode='42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('site-tracker:' || p_project_id, 0));

  select count(*) into v_count from public.kw_site_weeks where project_id = p_project_id;
  if v_count <= 1 then
    raise exception 'Cannot delete the only reporting week' using errcode='22023';
  end if;

  delete from public.kw_site_weeks
  where project_id = p_project_id and week_start = p_week_start;

  select coalesce(w.actual_pct, 0) into v_latest_actual
  from public.kw_site_weeks w
  where w.project_id = p_project_id
  order by w.week_start desc
  limit 1;

  update public.kw_projects
  set data = jsonb_set(data, '{progress}', to_jsonb(coalesce(v_latest_actual, 0)), true),
      updated_at = v_stamp
  where id = p_project_id;

  return jsonb_build_object('deleted', p_week_start::text, 'latestActual', coalesce(v_latest_actual, 0));
end $$;
revoke all on function kw_private.site_delete_week(text, date) from public, anon;
grant execute on function kw_private.site_delete_week(text, date) to authenticated;

create or replace function public.kw_site_delete_week(p_project_id text, p_week_start date)
  returns jsonb language sql security invoker set search_path='' as $$
  select kw_private.site_delete_week(p_project_id, p_week_start)
$$;
revoke all on function public.kw_site_delete_week(text, date) from public, anon;
grant execute on function public.kw_site_delete_week(text, date) to authenticated;

-- 4. Enable siteTracker on Chamkarmon and seed WK-01 & WK-02 from Chamkarmon_Site Progress Tracking.xlsx
update public.kw_projects
set data = data || jsonb_build_object(
      'progressTracking', true,
      'siteTracker', true,
      'progress', 0.0550118343,
      'description', 'ID & MEP fit-out · Chamkarmon, Phnom Penh'
    ),
    updated_at = now()
where id = 'chamkarmon';

insert into public.kw_site_trackers (project_id, info, structure)
select 'chamkarmon',
       $site${"projectTitle": "CHAMKARMON MIXED USE BUILDING", "location": "Chamkarmon district, Phnom Penh, Cambodia.", "architect": "Singbuild Construction", "contractor": "Singbuild Construction", "scope": "ID & MEP fit-out", "workAreas": "Ground floor, 1st - 6th floor, roof and common stair & lift lobby", "commenceDate": "2026-11-17", "completionDate": "", "preparedBy": "Kimpor Kang", "checkedBy": "Kimtong Tang", "approvedBy": "Rath Ryan", "stageWeights": {"design": 0.05, "construction": 0.9, "handover": 0.05}}$site$::jsonb,
       $site${"floors": [{"id": "ground", "sheetName": "Ground Floor", "shortLabel": "GF", "activityWeight": 14, "summaryRow": 5, "categories": [{"id": "ground-c1", "name": "Masonry Work", "weight": 0.1, "excelRow": 7, "subgroups": [], "activities": [{"id": "ground-a01", "name": "RC Curb & Brick Wall", "excelRow": 8}, {"id": "ground-a02", "name": "Plastering", "excelRow": 9}]}, {"id": "ground-c2", "name": "Wall Finish", "weight": 0.15, "excelRow": 10, "subgroups": [], "activities": [{"id": "ground-a03", "name": "Apply Skim Coat", "excelRow": 11}, {"id": "ground-a04", "name": "Apply Painting (PA-03)", "excelRow": 12}, {"id": "ground-a05", "name": "Skirting (SK-01)", "excelRow": 13}]}, {"id": "ground-c3", "name": "Ceiling", "weight": 0.15, "excelRow": 14, "subgroups": [], "activities": [{"id": "ground-a06", "name": "Exposed Ceiling Paint Finish (Black Paint)", "excelRow": 15}]}, {"id": "ground-c4", "name": "Floor Finish", "weight": 0.15, "excelRow": 16, "subgroups": [], "activities": [{"id": "ground-a07", "name": "Parking Area (TL-01: 600x600mm)", "excelRow": 17}, {"id": "ground-a08", "name": "Ground Floor finish (TL-02: 750x1500mm)", "excelRow": 18}]}, {"id": "ground-c5", "name": "Joinery Work", "weight": 0.15, "excelRow": 19, "subgroups": [], "activities": [{"id": "ground-a09", "name": "Reception counter", "excelRow": 20}]}, {"id": "ground-c6", "name": "MEP Work", "weight": 0.3, "excelRow": 21, "subgroups": [{"id": "ground-c6-s1", "name": "Electrical System", "excelRow": 22, "activities": [{"id": "ground-a10", "name": "1st Fixed (Conduit & Cable)", "excelRow": 23}, {"id": "ground-a11", "name": "Switch and Socket", "excelRow": 24}, {"id": "ground-a12", "name": "Lighting Fixture", "excelRow": 25}]}, {"id": "ground-c6-s2", "name": "Plumbing System", "excelRow": 26, "activities": [{"id": "ground-a13", "name": "Plumbing & water tank enclosure", "excelRow": 27}]}, {"id": "ground-c6-s3", "name": "MVAC System", "excelRow": 28, "activities": [{"id": "ground-a14", "name": "A/C & ventilation", "excelRow": 29}]}], "activities": []}]}, {"id": "f1", "sheetName": "1st Floor", "shortLabel": "1F", "activityWeight": 18, "summaryRow": 5, "categories": [{"id": "f1-c1", "name": "Masonry Work", "weight": 0.1, "excelRow": 7, "subgroups": [], "activities": [{"id": "f1-a01", "name": "RC Curb & Brick Wall", "excelRow": 8}, {"id": "f1-a02", "name": "Plastering", "excelRow": 9}]}, {"id": "f1-c2", "name": "Wall Finish", "weight": 0.15, "excelRow": 10, "subgroups": [], "activities": [{"id": "f1-a03", "name": "Apply Skim Coat", "excelRow": 11}, {"id": "f1-a04", "name": "Apply Painting (PA-03)", "excelRow": 12}, {"id": "f1-a05", "name": "Skirting (SK-01)", "excelRow": 13}, {"id": "f1-a06", "name": "Powder Room Wall tile (TL-05: 600x600mm)", "excelRow": 14}]}, {"id": "f1-c3", "name": "Ceiling", "weight": 0.15, "excelRow": 15, "subgroups": [], "activities": [{"id": "f1-a07", "name": "Exposed Ceiling Paint Finish (Black Paint)", "excelRow": 16}, {"id": "f1-a08", "name": "Powder room Ceiling (CF-03)", "excelRow": 17}]}, {"id": "f1-c4", "name": "Floor Finish", "weight": 0.15, "excelRow": 18, "subgroups": [], "activities": [{"id": "f1-a09", "name": "Waterproofing Work", "excelRow": 19}, {"id": "f1-a10", "name": "Powder room (TL-05: 600x600mm)", "excelRow": 20}, {"id": "f1-a11", "name": "Office space (TL-02: 750x1500mm)", "excelRow": 21}]}, {"id": "f1-c5", "name": "Joinery Work", "weight": 0.15, "excelRow": 22, "subgroups": [], "activities": [{"id": "f1-a12", "name": "Powder room Vanity counter (J-01)", "excelRow": 23}]}, {"id": "f1-c6", "name": "MEP Work", "weight": 0.3, "excelRow": 24, "subgroups": [{"id": "f1-c6-s1", "name": "Electrical System", "excelRow": 25, "activities": [{"id": "f1-a13", "name": "1st Fixed (Conduit & Cable)", "excelRow": 26}, {"id": "f1-a14", "name": "Switch and Socket", "excelRow": 27}, {"id": "f1-a15", "name": "Lighting Fixture", "excelRow": 28}]}, {"id": "f1-c6-s2", "name": "Plumbing System", "excelRow": 29, "activities": [{"id": "f1-a16", "name": "Plumbing Work", "excelRow": 30}, {"id": "f1-a17", "name": "Sanitary ware fixture", "excelRow": 31}]}, {"id": "f1-c6-s3", "name": "MVAC System", "excelRow": 32, "activities": [{"id": "f1-a18", "name": "A/C & ventilation", "excelRow": 33}]}], "activities": []}]}, {"id": "f2", "sheetName": "2nd Floor", "shortLabel": "2F", "activityWeight": 18, "summaryRow": 5, "categories": [{"id": "f2-c1", "name": "Masonry Work", "weight": 0.1, "excelRow": 7, "subgroups": [], "activities": [{"id": "f2-a01", "name": "RC Curb & Brick Wall", "excelRow": 8}, {"id": "f2-a02", "name": "Plastering", "excelRow": 9}]}, {"id": "f2-c2", "name": "Wall Finish", "weight": 0.15, "excelRow": 10, "subgroups": [], "activities": [{"id": "f2-a03", "name": "Apply Skim Coat", "excelRow": 11}, {"id": "f2-a04", "name": "Apply Painting (PA-03)", "excelRow": 12}, {"id": "f2-a05", "name": "Skirting (SK-01)", "excelRow": 13}, {"id": "f2-a06", "name": "Powder Room Wall tile (TL-05: 600x600mm)", "excelRow": 14}]}, {"id": "f2-c3", "name": "Ceiling", "weight": 0.15, "excelRow": 15, "subgroups": [], "activities": [{"id": "f2-a07", "name": "Exposed Ceiling Paint Finish (Black Paint)", "excelRow": 16}, {"id": "f2-a08", "name": "Powder room Ceiling (CF-03)", "excelRow": 17}]}, {"id": "f2-c4", "name": "Floor Finish", "weight": 0.15, "excelRow": 18, "subgroups": [], "activities": [{"id": "f2-a09", "name": "Waterproofing Work", "excelRow": 19}, {"id": "f2-a10", "name": "Powder room (TL-05: 600x600mm)", "excelRow": 20}, {"id": "f2-a11", "name": "Office room and outer space (TL-02: 750x1500mm)", "excelRow": 21}]}, {"id": "f2-c5", "name": "Joinery Work", "weight": 0.15, "excelRow": 22, "subgroups": [], "activities": [{"id": "f2-a12", "name": "Powder room Vanity counter (J-02)", "excelRow": 23}]}, {"id": "f2-c6", "name": "MEP Work", "weight": 0.3, "excelRow": 24, "subgroups": [{"id": "f2-c6-s1", "name": "Electrical System", "excelRow": 25, "activities": [{"id": "f2-a13", "name": "1st Fixed (Conduit & Cable)", "excelRow": 26}, {"id": "f2-a14", "name": "Switch and Socket", "excelRow": 27}, {"id": "f2-a15", "name": "Lighting Fixture", "excelRow": 28}]}, {"id": "f2-c6-s2", "name": "Plumbing System", "excelRow": 29, "activities": [{"id": "f2-a16", "name": "Plumbing Work", "excelRow": 30}, {"id": "f2-a17", "name": "Sanitary ware fixture", "excelRow": 31}]}, {"id": "f2-c6-s3", "name": "MVAC System", "excelRow": 32, "activities": [{"id": "f2-a18", "name": "A/C & ventilation", "excelRow": 33}]}], "activities": []}]}, {"id": "f3", "sheetName": "3rd Floor", "shortLabel": "3F", "activityWeight": 31, "summaryRow": 5, "categories": [{"id": "f3-c1", "name": "Masonry Work", "weight": 0.1, "excelRow": 7, "subgroups": [], "activities": [{"id": "f3-a01", "name": "RC Curb & Brick Wall", "excelRow": 8}, {"id": "f3-a02", "name": "Plastering", "excelRow": 9}]}, {"id": "f3-c2", "name": "Wall Finish", "weight": 0.15, "excelRow": 10, "subgroups": [], "activities": [{"id": "f3-a03", "name": "Apply Skim Coat", "excelRow": 11}, {"id": "f3-a04", "name": "Apply Painting (PA-03)", "excelRow": 12}, {"id": "f3-a05", "name": "Skirting (SK-01)", "excelRow": 13}, {"id": "f3-a06", "name": "Apply Painting (PA-01)", "excelRow": 14}, {"id": "f3-a07", "name": "Skirting (SK-02)", "excelRow": 15}, {"id": "f3-a08", "name": "Bathroom Stone (SS-01)", "excelRow": 16}, {"id": "f3-a09", "name": "Bathroom Marble (MB-01)", "excelRow": 17}, {"id": "f3-a10", "name": "Bathroom Wall tile (TL-04: 600x1200mm)", "excelRow": 18}, {"id": "f3-a11", "name": "Bedroom wall panel (WP-01)", "excelRow": 19}, {"id": "f3-a12", "name": "Bedroom wall panel by Laminet (LM-04)", "excelRow": 20}]}, {"id": "f3-c3", "name": "Ceiling", "weight": 0.15, "excelRow": 21, "subgroups": [], "activities": [{"id": "f3-a13", "name": "Exposed Ceiling Paint Finish (Black Paint)", "excelRow": 22}, {"id": "f3-a14", "name": "Bathroom and Balcony Ceiling (CF-02)", "excelRow": 23}, {"id": "f3-a15", "name": "Bedroom Ceiling (CF-01)", "excelRow": 24}]}, {"id": "f3-c4", "name": "Floor Finish", "weight": 0.15, "excelRow": 25, "subgroups": [], "activities": [{"id": "f3-a16", "name": "Waterproofing Work", "excelRow": 26}, {"id": "f3-a17", "name": "Parent bedroom floor finish (FL-01: 1288x192x8mm vinyl floor)", "excelRow": 27}, {"id": "f3-a18", "name": "Parent bathroom floor finish (TL-04: 600x1200mm)", "excelRow": 28}, {"id": "f3-a19", "name": "Balcony floor finish (TL-01: 600x600mm)", "excelRow": 29}, {"id": "f3-a20", "name": "Common area outside room floor finish (TL-02: 700x1500mm)", "excelRow": 30}]}, {"id": "f3-c5", "name": "Joinery Work", "weight": 0.15, "excelRow": 31, "subgroups": [], "activities": [{"id": "f3-a21", "name": "Parent Bedroom TV cabinet (J-03)", "excelRow": 32}, {"id": "f3-a22", "name": "Parent Make up desk and cabinet (J-04)", "excelRow": 33}, {"id": "f3-a23", "name": "Parent bathroom vanity counter (J-05)", "excelRow": 34}, {"id": "f3-a24", "name": "Display cabinet (J-06)", "excelRow": 35}, {"id": "f3-a25", "name": "Luandry cabinet (J-07)", "excelRow": 36}]}, {"id": "f3-c6", "name": "MEP Work", "weight": 0.3, "excelRow": 37, "subgroups": [{"id": "f3-c6-s1", "name": "Electrical System", "excelRow": 38, "activities": [{"id": "f3-a26", "name": "1st Fixed (Conduit & Cable)", "excelRow": 39}, {"id": "f3-a27", "name": "Switch and Socket", "excelRow": 40}, {"id": "f3-a28", "name": "Lighting Fixture", "excelRow": 41}]}, {"id": "f3-c6-s2", "name": "Plumbing System", "excelRow": 42, "activities": [{"id": "f3-a29", "name": "Plumbing Work", "excelRow": 43}, {"id": "f3-a30", "name": "Sanitary ware fixture", "excelRow": 44}]}, {"id": "f3-c6-s3", "name": "MVAC System", "excelRow": 45, "activities": [{"id": "f3-a31", "name": "A/C & ventilation", "excelRow": 46}]}], "activities": []}]}, {"id": "f4", "sheetName": "4th Floor", "shortLabel": "4F", "activityWeight": 27, "summaryRow": 5, "categories": [{"id": "f4-c1", "name": "Masonry Work", "weight": 0.1, "excelRow": 7, "subgroups": [], "activities": [{"id": "f4-a01", "name": "RC Curb & Brick Wall", "excelRow": 8}, {"id": "f4-a02", "name": "Plastering", "excelRow": 9}]}, {"id": "f4-c2", "name": "Wall Finish", "weight": 0.15, "excelRow": 10, "subgroups": [], "activities": [{"id": "f4-a03", "name": "Apply Skim Coat", "excelRow": 11}, {"id": "f4-a04", "name": "Apply Painting (PA-03)", "excelRow": 12}, {"id": "f4-a05", "name": "Skirting (SK-01)", "excelRow": 13}, {"id": "f4-a06", "name": "Apply Painting (PA-01)", "excelRow": 14}, {"id": "f4-a07", "name": "Skirting (SK-02)", "excelRow": 15}, {"id": "f4-a08", "name": "Powder room wall tile (TL-05: 500x500mm)", "excelRow": 16}, {"id": "f4-a09", "name": "Wall Marble (MB-03)", "excelRow": 17}, {"id": "f4-a10", "name": "Living room wall panel (WP-02)", "excelRow": 18}, {"id": "f4-a11", "name": "Living room wall panel by Laminet (LM-01 and LM-04)", "excelRow": 19}]}, {"id": "f4-c3", "name": "Ceiling", "weight": 0.15, "excelRow": 20, "subgroups": [], "activities": [{"id": "f4-a12", "name": "Powder room and Balcony Ceiling (CF-02)", "excelRow": 21}, {"id": "f4-a13", "name": "Living and Dinning area Ceiling (CF-01)", "excelRow": 22}]}, {"id": "f4-c4", "name": "Floor Finish", "weight": 0.15, "excelRow": 23, "subgroups": [], "activities": [{"id": "f4-a14", "name": "Waterproofing Work", "excelRow": 24}, {"id": "f4-a15", "name": "Living and Dinning area floor tile (TL-02: 700x1500mm)", "excelRow": 25}, {"id": "f4-a16", "name": "Balcony floor tile (TL-01: 600x600mm)", "excelRow": 26}, {"id": "f4-a17", "name": "Powder room floor tile (TL-04: 600x1200mm)", "excelRow": 27}]}, {"id": "f4-c5", "name": "Joinery Work", "weight": 0.15, "excelRow": 28, "subgroups": [], "activities": [{"id": "f4-a18", "name": "Powder room vanity counter (J-08)", "excelRow": 29}, {"id": "f4-a19", "name": "Altar Area and Shoes Cabinet (J-09)", "excelRow": 30}, {"id": "f4-a20", "name": "TV Cabinet (J-10)", "excelRow": 31}, {"id": "f4-a21", "name": "Cabinet (J-11)", "excelRow": 32}]}, {"id": "f4-c6", "name": "MEP Work", "weight": 0.3, "excelRow": 33, "subgroups": [{"id": "f4-c6-s1", "name": "Electrical System", "excelRow": 34, "activities": [{"id": "f4-a22", "name": "1st Fixed (Conduit & Cable)", "excelRow": 35}, {"id": "f4-a23", "name": "Switch and Socket", "excelRow": 36}, {"id": "f4-a24", "name": "Lighting Fixture", "excelRow": 37}]}, {"id": "f4-c6-s2", "name": "Plumbing System", "excelRow": 38, "activities": [{"id": "f4-a25", "name": "Plumbing Work", "excelRow": 39}, {"id": "f4-a26", "name": "Sanitary ware fixture", "excelRow": 40}]}, {"id": "f4-c6-s3", "name": "MVAC System", "excelRow": 41, "activities": [{"id": "f4-a27", "name": "A/C & ventilation", "excelRow": 42}]}], "activities": []}]}, {"id": "f5", "sheetName": "5th Floor", "shortLabel": "5F", "activityWeight": 28, "summaryRow": 5, "categories": [{"id": "f5-c1", "name": "Masonry Work", "weight": 0.1, "excelRow": 7, "subgroups": [], "activities": [{"id": "f5-a01", "name": "RC Curb & Brick Wall", "excelRow": 8}, {"id": "f5-a02", "name": "Plastering", "excelRow": 9}]}, {"id": "f5-c2", "name": "Wall Finish", "weight": 0.15, "excelRow": 10, "subgroups": [], "activities": [{"id": "f5-a03", "name": "Apply Skim Coat", "excelRow": 11}, {"id": "f5-a04", "name": "Apply Painting (PA-03)", "excelRow": 12}, {"id": "f5-a05", "name": "Skirting (SK-01)", "excelRow": 13}, {"id": "f5-a06", "name": "Apply Painting (PA-01)", "excelRow": 14}, {"id": "f5-a07", "name": "Skirting (SK-02)", "excelRow": 15}, {"id": "f5-a08", "name": "Powder room wall tile (TL-05: 600x600mm)", "excelRow": 16}, {"id": "f5-a09", "name": "Wall Marble (MB-01)", "excelRow": 17}, {"id": "f5-a10", "name": "Wall Laminated (LM-03)", "excelRow": 18}, {"id": "f5-a11", "name": "Living room wall panel (WP-02)", "excelRow": 19}, {"id": "f5-a12", "name": "Living room wall stone (SS-01)", "excelRow": 20}]}, {"id": "f5-c3", "name": "Ceiling", "weight": 0.15, "excelRow": 21, "subgroups": [], "activities": [{"id": "f5-a13", "name": "All Area Ceiling (CF-02)", "excelRow": 22}]}, {"id": "f5-c4", "name": "Floor Finish", "weight": 0.15, "excelRow": 23, "subgroups": [], "activities": [{"id": "f5-a14", "name": "Waterproofing Work", "excelRow": 24}, {"id": "f5-a15", "name": "Living and Dinning area floor tile (TL-03: 700x1500mm)", "excelRow": 25}, {"id": "f5-a16", "name": "Balcony floor tile (TL-01: 600x600mm)", "excelRow": 26}, {"id": "f5-a17", "name": "Powder room floor tile (TL-04: 600x1200mm)", "excelRow": 27}]}, {"id": "f5-c5", "name": "Joinery Work", "weight": 0.15, "excelRow": 28, "subgroups": [], "activities": [{"id": "f5-a18", "name": "Powder room vanity counter (J-12)", "excelRow": 29}, {"id": "f5-a19", "name": "Shoes Cabinet (J-13)", "excelRow": 30}, {"id": "f5-a20", "name": "Pantry Cabinet (J-14)", "excelRow": 31}, {"id": "f5-a21", "name": "Pantry Cabinet (J-15)", "excelRow": 32}, {"id": "f5-a22", "name": "TV Cabinet (J-16)", "excelRow": 33}]}, {"id": "f5-c6", "name": "MEP Work", "weight": 0.3, "excelRow": 34, "subgroups": [{"id": "f5-c6-s1", "name": "Electrical System", "excelRow": 35, "activities": [{"id": "f5-a23", "name": "1st Fixed (Conduit & Cable)", "excelRow": 36}, {"id": "f5-a24", "name": "Switch and Socket", "excelRow": 37}, {"id": "f5-a25", "name": "Lighting Fixture", "excelRow": 38}]}, {"id": "f5-c6-s2", "name": "Plumbing System", "excelRow": 39, "activities": [{"id": "f5-a26", "name": "Plumbing Work", "excelRow": 40}, {"id": "f5-a27", "name": "Sanitary ware fixture", "excelRow": 41}]}, {"id": "f5-c6-s3", "name": "MVAC System", "excelRow": 42, "activities": [{"id": "f5-a28", "name": "A/C & ventilation", "excelRow": 43}]}], "activities": []}]}, {"id": "f6", "sheetName": "6th Floor", "shortLabel": "6F", "activityWeight": 24, "summaryRow": 5, "categories": [{"id": "f6-c1", "name": "Masonry Work", "weight": 0.1, "excelRow": 7, "subgroups": [], "activities": [{"id": "f6-a01", "name": "RC Curb & Brick Wall", "excelRow": 8}, {"id": "f6-a02", "name": "Plastering", "excelRow": 9}]}, {"id": "f6-c2", "name": "Wall Finish", "weight": 0.15, "excelRow": 10, "subgroups": [], "activities": [{"id": "f6-a03", "name": "Apply Skim Coat", "excelRow": 11}, {"id": "f6-a04", "name": "Apply Painting (PA-03)", "excelRow": 12}, {"id": "f6-a05", "name": "Skirting (SK-01)", "excelRow": 13}, {"id": "f6-a06", "name": "Bathroom wall tile (TL-05: 600x600mm)", "excelRow": 14}, {"id": "f6-a07", "name": "Bathroom wall stone (SS-01)", "excelRow": 15}, {"id": "f6-a08", "name": "Make up room Wall Laminated (LM-02)", "excelRow": 16}, {"id": "f6-a09", "name": "Bedroom Wall Panel (WP-03)", "excelRow": 17}, {"id": "f6-a10", "name": "Bedroom Wall laminate (LM-02)", "excelRow": 18}, {"id": "f6-a11", "name": "Open Space Wall stone (SS-01)", "excelRow": 19}]}, {"id": "f6-c3", "name": "Ceiling", "weight": 0.15, "excelRow": 20, "subgroups": [], "activities": [{"id": "f6-a12", "name": "All Area Ceiling (CF-01)", "excelRow": 21}]}, {"id": "f6-c4", "name": "Floor Finish", "weight": 0.15, "excelRow": 22, "subgroups": [], "activities": [{"id": "f6-a13", "name": "Waterproofing Work", "excelRow": 23}, {"id": "f6-a14", "name": "Bedroom vinyl floor (FL-01)", "excelRow": 24}, {"id": "f6-a15", "name": "Bathroom floor tile (TL-04: 600x1200mm)", "excelRow": 25}]}, {"id": "f6-c5", "name": "Joinery Work", "weight": 0.15, "excelRow": 26, "subgroups": [], "activities": [{"id": "f6-a16", "name": "Powder room vanity counter (J-19)", "excelRow": 27}, {"id": "f6-a17", "name": "Make up room cabinet (J-18)", "excelRow": 28}, {"id": "f6-a18", "name": "Wardrop (J-17)", "excelRow": 29}]}, {"id": "f6-c6", "name": "MEP Work", "weight": 0.3, "excelRow": 30, "subgroups": [{"id": "f6-c6-s1", "name": "Electrical System", "excelRow": 31, "activities": [{"id": "f6-a19", "name": "1st Fixed (Conduit & Cable)", "excelRow": 32}, {"id": "f6-a20", "name": "Switch and Socket", "excelRow": 33}, {"id": "f6-a21", "name": "Lighting Fixture", "excelRow": 34}]}, {"id": "f6-c6-s2", "name": "Plumbing System", "excelRow": 35, "activities": [{"id": "f6-a22", "name": "Plumbing Work", "excelRow": 36}, {"id": "f6-a23", "name": "Sanitary ware fixture", "excelRow": 37}]}, {"id": "f6-c6-s3", "name": "MVAC System", "excelRow": 38, "activities": [{"id": "f6-a24", "name": "A/C & ventilation", "excelRow": 39}]}], "activities": []}]}, {"id": "roof", "sheetName": "Roof Floor", "shortLabel": "RF", "activityWeight": 6, "summaryRow": 5, "categories": [{"id": "roof-c1", "name": "Masonry Work", "weight": 0.1, "excelRow": 7, "subgroups": [], "activities": [{"id": "roof-a01", "name": "RC Curb & Brick Wall", "excelRow": 8}, {"id": "roof-a02", "name": "Plastering", "excelRow": 9}]}, {"id": "roof-c2", "name": "Wall Finish", "weight": 0.15, "excelRow": 10, "subgroups": [], "activities": [{"id": "roof-a03", "name": "Apply Skim Coat", "excelRow": 11}, {"id": "roof-a04", "name": "Apply Painting (PA-03)", "excelRow": 12}]}, {"id": "roof-c3", "name": "Floor Finish", "weight": 0.15, "excelRow": 13, "subgroups": [], "activities": [{"id": "roof-a05", "name": "Waterproofing Work", "excelRow": 14}, {"id": "roof-a06", "name": "Roof Floor tile (TL-01)", "excelRow": 15}]}]}, {"id": "common", "sheetName": "Common Work", "shortLabel": "CW", "activityWeight": 3, "summaryRow": 5, "categories": [{"id": "common-c1", "name": "Stair Finishes (All Floors)", "weight": 0.3333333333, "excelRow": 7, "subgroups": [], "activities": [{"id": "common-a01", "name": "Ground Floor", "excelRow": 8}, {"id": "common-a02", "name": "1st Floor", "excelRow": 9}, {"id": "common-a03", "name": "2nd Floor", "excelRow": 10}, {"id": "common-a04", "name": "3rd Floor", "excelRow": 11}, {"id": "common-a05", "name": "4th Floor", "excelRow": 12}, {"id": "common-a06", "name": "5th Floor", "excelRow": 13}, {"id": "common-a07", "name": "6th Floor", "excelRow": 14}]}, {"id": "common-c2", "name": "Doors & Ironmongery (All Floors)", "weight": 0.3333333333, "excelRow": 15, "subgroups": [], "activities": [{"id": "common-a08", "name": "Ground Floor", "excelRow": 16}, {"id": "common-a09", "name": "1st Floor", "excelRow": 17}, {"id": "common-a10", "name": "2nd Floor", "excelRow": 18}, {"id": "common-a11", "name": "3rd Floor", "excelRow": 19}, {"id": "common-a12", "name": "4th Floor", "excelRow": 20}, {"id": "common-a13", "name": "5th Floor", "excelRow": 21}, {"id": "common-a14", "name": "6th Floor", "excelRow": 22}]}, {"id": "common-c3", "name": "Glass Work (All Floors)", "weight": 0.3333333333, "excelRow": 23, "subgroups": [], "activities": [{"id": "common-a15", "name": "Ground Floor", "excelRow": 24}, {"id": "common-a16", "name": "1st Floor", "excelRow": 25}, {"id": "common-a17", "name": "2nd Floor", "excelRow": 26}, {"id": "common-a18", "name": "3rd Floor", "excelRow": 27}, {"id": "common-a19", "name": "4th Floor", "excelRow": 28}, {"id": "common-a20", "name": "5th Floor", "excelRow": 29}, {"id": "common-a21", "name": "6th Floor", "excelRow": 30}]}]}]}$site$::jsonb
where exists (select 1 from public.kw_projects where id = 'chamkarmon')
on conflict (project_id) do update set
  info = excluded.info,
  structure = excluded.structure,
  updated_at = now();

insert into public.kw_site_weeks (
  project_id, week_start, week_no, report_no, progress, manpower, key_works, next_week_plan,
  planned_pct, actual_pct, design_pct, handover_pct
)
select v.* from (values
  ('chamkarmon', '2026-11-29'::date, 1, 'WK-01', $site${"ground-a01": 0.1, "f1-a01": 0.8, "f1-a02": 0.0, "f1-a03": 0.0, "f1-a04": 0.0, "f1-a05": 0.0, "f1-a06": 0.0, "f1-a07": 0.0, "f1-a08": 0.0, "f1-a09": 0.0, "f1-a10": 0.0, "f1-a11": 0.0, "f1-a12": 0.0, "f1-a13": 0.0, "f1-a14": 0.0, "f1-a15": 0.0, "f1-a16": 0.1, "f1-a17": 0.0, "f1-a18": 0.0, "f2-a01": 0.7, "f2-a16": 0.1, "f3-a01": 0.7, "f3-a29": 0.1, "f4-a01": 0.8, "common-a01": 0.0, "common-a02": 0.0, "common-a03": 0.0, "common-a04": 0.0, "common-a05": 0.0, "common-a06": 0.0, "common-a07": 0.0, "common-a08": 0.0, "common-a09": 0.0, "common-a10": 0.0, "common-a11": 0.0, "common-a12": 0.0, "common-a13": 0.0, "common-a14": 0.0, "common-a15": 0.0, "common-a16": 0.0, "common-a17": 0.0, "common-a18": 0.0, "common-a19": 0.0, "common-a20": 0.0, "common-a21": 0.0}$site$::jsonb, $site$[{"id": "mp-01", "trade": "SB Staff", "type": "SB Staff", "days": [0, 0, 0, 0, 0, 0, 0], "remark": "", "excelRow": 7}, {"id": "mp-02", "trade": "Site Supervisor", "type": "Direct", "days": [0, 0, 0, 0, 0, 0, 0], "remark": "", "excelRow": 8}, {"id": "mp-03", "trade": "General workers", "type": "Direct", "days": [0, 0, 0, 0, 0, 0, 0], "remark": "", "excelRow": 9}, {"id": "mp-04", "trade": "Carpenter", "type": "Direct", "days": [0, 0, 0, 0, 0, 0, 0], "remark": "", "excelRow": 10}, {"id": "mp-05", "trade": "Mason / Plasterer", "type": "Direct", "days": [0, 0, 0, 0, 0, 0, 0], "remark": "", "excelRow": 11}, {"id": "mp-06", "trade": "Painter", "type": "Direct", "days": [0, 0, 0, 0, 0, 0, 0], "remark": "", "excelRow": 12}, {"id": "mp-07", "trade": "Electrician", "type": "MEP", "days": [0, 0, 0, 0, 0, 0, 0], "remark": "", "excelRow": 13}, {"id": "mp-08", "trade": "Plumber", "type": "MEP", "days": [0, 0, 0, 0, 0, 0, 0], "remark": "", "excelRow": 14}, {"id": "mp-09", "trade": "HVAC technician", "type": "MEP", "days": [0, 0, 0, 0, 0, 0, 0], "remark": "", "excelRow": 15}, {"id": "mp-10", "trade": "Cleaner", "type": "Direct", "days": [0, 0, 0, 0, 0, 0, 0], "remark": "", "excelRow": 16}, {"id": "mp-11", "trade": "Sub-Con", "type": "Sub-con", "days": [0, 0, 0, 0, 0, 0, 0], "remark": "", "excelRow": 17}]$site$::jsonb, $site$[]$site$::jsonb, $site$[]$site$::jsonb, null::numeric, 0.048::numeric, null::numeric, 0::numeric),
  ('chamkarmon', '2026-12-06'::date, 2, 'WK-02', $site${"ground-a01": 0.1, "f1-a01": 1.0, "f1-a02": 0.8, "f1-a16": 0.1, "f2-a01": 1.0, "f2-a02": 0.7, "f2-a16": 0.1, "f3-a01": 1.0, "f3-a02": 0.2, "f3-a29": 0.1, "f4-a01": 0.9, "f5-a01": 0.4, "f6-a01": 0.4, "common-a01": 0.0, "common-a02": 0.0, "common-a03": 0.0, "common-a04": 0.0, "common-a05": 0.0, "common-a06": 0.0, "common-a07": 0.0, "common-a08": 0.0, "common-a09": 0.0, "common-a10": 0.0, "common-a11": 0.0, "common-a12": 0.0, "common-a13": 0.0, "common-a14": 0.0, "common-a15": 0.0, "common-a16": 0.0, "common-a17": 0.0, "common-a18": 0.0, "common-a19": 0.0, "common-a20": 0.0, "common-a21": 0.0}$site$::jsonb, $site$[{"id": "mp-01", "trade": "SB Staff", "type": "SB Staff", "days": [1, 1, 1, 1, 1, 1, 1], "remark": "", "excelRow": 7}, {"id": "mp-02", "trade": "Site Supervisor", "type": "Direct", "days": [1, 1, 1, 1, 1, 1, 1], "remark": "", "excelRow": 8}, {"id": "mp-03", "trade": "General workers", "type": "Direct", "days": [3, 3, 4, 4, 4, 3, 10], "remark": "", "excelRow": 9}, {"id": "mp-04", "trade": "Carpenter", "type": "Direct", "days": [1, 3, 3, 1, 1, 2, 2], "remark": "", "excelRow": 10}, {"id": "mp-05", "trade": "Mason / Plasterer", "type": "Direct", "days": [0, 0, 1, 0, 0, 0, 0], "remark": "", "excelRow": 11}, {"id": "mp-06", "trade": "Painter", "type": "Direct", "days": [0, 0, 0, 0, 0, 0, 0], "remark": "", "excelRow": 12}, {"id": "mp-07", "trade": "Electrician", "type": "MEP", "days": [6, 6, 7, 6, 2, 3, 4], "remark": "", "excelRow": 13}, {"id": "mp-08", "trade": "Plumber", "type": "MEP", "days": [0, 0, 0, 0, 0, 0, 0], "remark": "", "excelRow": 14}, {"id": "mp-09", "trade": "HVAC technician", "type": "MEP", "days": [0, 0, 0, 0, 0, 0, 0], "remark": "", "excelRow": 15}, {"id": "mp-10", "trade": "Cleaner", "type": "Direct", "days": [2, 2, 2, 2, 2, 2, 2], "remark": "", "excelRow": 16}, {"id": "mp-11", "trade": "Sub-Con", "type": "Sub-con", "days": [6, 6, 9, 8, 8, 8, 10], "remark": "", "excelRow": 17}]$site$::jsonb, $site$["Brick wall installation", "Wall plastering work", "Deliver material to working area"]$site$::jsonb, $site$["Brick wall installation", "Plastering", "Running Lighting, Socket conduit + Flexible", "Water Drainage and Supply System", "Find out pipe sleeve existing and connecting"]$site$::jsonb, null::numeric, 0.0550118343::numeric, null::numeric, 0::numeric)
) as v(project_id, week_start, week_no, report_no, progress, manpower, key_works, next_week_plan, planned_pct, actual_pct, design_pct, handover_pct)
where exists (select 1 from public.kw_site_trackers where project_id = 'chamkarmon')
on conflict (project_id, week_start) do nothing;
