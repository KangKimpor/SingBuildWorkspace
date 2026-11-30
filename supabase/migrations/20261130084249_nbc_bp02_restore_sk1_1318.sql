-- BP02 Floor 13 room SK1-1318 is back (it was dropped as N/A everywhere by 20261112052435_nbc_bp02_weekly63_structure).
--
-- Superseded the same day by 20261130084542_nbc_bp02_sk1_1318_unweighted: the team wants the room's cells editable but weighing
-- nothing, so that migration restores every other weight and sets the room's leaves to 0. Applied to production on 30 November 2026
-- (dry run first: weights matched the extract of the patched report, checksums to 1e-13).
--
-- Source: 2. & 5. BP-02 Weekly 65 - 22 Nov - 28 Nov 2026.xlsx with the room's guestroom (ID) cells filled in from the team's
-- earlier Floor 13 sheet (.private/nbc-bp02-weekly/... (SK1-1318).xlsx): 'F13 (ID)' row 7 is 1/22 for all 22 rooms, so D6 = 22
-- rooms and the project holds 226 rooms (225 before). The room's cells:
--   Final Ceiling Decoration 100%, Install Carpet & Rug 0%, Install Door Frame 100%, Install Swing Door (D4) 100%,
--   Install Glass Sliding Door 0%, Install Glass Shower Screen 0%, Wardrobe/Mini Bar 85%, Loose Furniture 0%,
--   Decorative Lighting 0%, Drapery 10%.
-- Every other guestroom cell and the whole MEP column stay N/A (no leaf), as they are on the report.
--
-- Weights follow the Weekly 63 formulas (see 20261112052435): guestroom and MEP weigh each floor by n / 226 (n / 225 before);
-- a guestroom group averages the rooms that have it, so the Floor 13 groups SK1-1318 joins (Ceiling, Floor, Door, Build-in,
-- Loose, Lighting, Drapery) average 22 rooms instead of 21; a room's tasks are re-weighted over the tasks it has. So:
--   * the 10 new leaves get the weights scripts/nbc-bp02-report-extract.py derives from the patched report (literals below);
--   * existing guestroom and MEP leaves are scaled by (n_new / 226) / (n_old / 225), and Floor 13 guestroom leaves in a group the
--     room joins also by 21 / 22 (their relativeWeight too); corridor leaves do not change;
--   * parents carry the sum of their leaves; floors their own sum as relativeWeight; Floor 13 guestroom tasks the sum of their
--     room shares.
-- The extract of the patched report reproduces its recalculated P.sum!E7 (87.0262%) and Floor 13 (P.sum!Q7, 83.1380%) to 1e-15.
--
-- New leaves copy their task's SK1-1317 leaf (handler and fields) and get id <task>.18 (the room's id before Weekly 63), or the
-- next free number where .18 already belongs to another room (Final Ceiling Decoration and Carpet: .22); no existing id changes,
-- so drafts and history stay attached. Rows are placed after SK1-1317 by order (sibling + 0.5);
-- progress = baseline = sourcePrevious = the report's value, empty history. Summaries of the two editable weeks and the project
-- figure are recomputed as the confirm function does. Forward-only and idempotent; a database without BP02 rows is left alone.

do $migration$
declare
  dry constant boolean := false;
  stamp timestamptz := clock_timestamp();
  owner uuid;
  floor13 constant text := 'nbc-bp02:1.8.1.11';
  n_old constant jsonb := '{"23":13,"22":20,"21":19,"20":21,"19":21,"18":22,"17":22,"16":22,"15":22,"14":22,"13":21}';
  n_new constant jsonb := '{"23":13,"22":20,"21":19,"20":21,"19":21,"18":22,"17":22,"16":22,"15":22,"14":22,"13":22}';
  total_old constant float8 := 225;
  total_new constant float8 := 226;
  bad text; report jsonb; n int;
  w date; ov float8; prev float8; contrib jsonb;
begin
  select user_id into owner from public.kw_nbc_activities where project_id = 'nbc-bp02' and parent_id is null limit 1;
  if owner is null then return; end if;
  if exists (select 1 from public.kw_nbc_activities where user_id = owner and project_id = 'nbc-bp02' and data->>'room' = 'SK1-1318') then return; end if;

  select count(distinct data->>'room') into n from public.kw_nbc_activities
  where user_id = owner and project_id = 'nbc-bp02' and data->>'editable' = 'true' and id like floor13 || '.1.%';
  if n <> 21 then raise exception 'BP02 Floor 13 has % guestrooms, expected 21', n; end if;

  alter table public.kw_nbc_activities disable trigger nbc_activity_guard;

  -- 1. The room's cells (task, value, relativeWeight, globalWeight).
  create temp table bp02_add (task_id text primary key, progress float8, rel float8, gw float8) on commit drop;
  insert into bp02_add values
    ('nbc-bp02:1.8.1.11.1.5.4', 1.0, 0.045454545454545456, 0.00043141592920353984),
    ('nbc-bp02:1.8.1.11.1.6.3', 0.0, 0.045454545454545456, 0.000331858407079646),
    ('nbc-bp02:1.8.1.11.1.7.1', 1.0, 0.011363636363636364, 1.3827433628318584e-05),
    ('nbc-bp02:1.8.1.11.1.7.2', 1.0, 0.011363636363636364, 1.3827433628318584e-05),
    ('nbc-bp02:1.8.1.11.1.7.3', 0.0, 0.011363636363636364, 1.3827433628318584e-05),
    ('nbc-bp02:1.8.1.11.1.7.4', 0.0, 0.011363636363636364, 1.3827433628318584e-05),
    ('nbc-bp02:1.8.1.11.1.8.1', 0.85, 0.045454545454545456, 0.00011061946902654867),
    ('nbc-bp02:1.8.1.11.1.9.1', 0.0, 0.045454545454545456, 3.3185840707964604e-05),
    ('nbc-bp02:1.8.1.11.1.10.1', 0.0, 0.045454545454545456, 5.5309734513274336e-05),
    ('nbc-bp02:1.8.1.11.1.11.1', 0.1, 0.045454545454545456, 3.3185840707964604e-05);

  create temp table bp02_src on commit drop as
  select x.task_id, t.parent_id group_id, s.data sibling,
         x.task_id || '.' || case when not exists (select 1 from public.kw_nbc_activities c where c.user_id = owner and c.id = x.task_id || '.18') then 18
           else (select max(substring(c.id from '\.(\d+)$')::int) + 1 from public.kw_nbc_activities c where c.user_id = owner and c.parent_id = x.task_id) end new_id
  from bp02_add x
  join public.kw_nbc_activities t on t.user_id = owner and t.id = x.task_id
  left join public.kw_nbc_activities s on s.user_id = owner and s.parent_id = x.task_id and s.data->>'room' = 'SK1-1317';
  select string_agg(x.task_id, ' ') into bad from bp02_add x
  where not exists (select 1 from bp02_src s where s.task_id = x.task_id and s.sibling is not null)
     or exists (select 1 from bp02_src s join public.kw_nbc_activities a on a.user_id = owner and a.id = s.new_id where s.task_id = x.task_id);
  if bad is not null then raise exception 'BP02 SK1-1318 tasks without a SK1-1317 cell or with a taken id: %', bad; end if;

  -- 2. Scale the existing guestroom (section 1) and MEP (section 3) leaves before the new ones go in.
  create temp table bp02_scale on commit drop as
  with leaves as (
    select l.id, l.parent_id, (l.data->>'globalWeight')::float8 gw, (l.data->>'relativeWeight')::float8 rel,
           substring(l.id from '^nbc-bp02:\d+\.\d+\.\d+\.\d+\.(\d)\.') sec,
           regexp_replace(r.data->>'name', '\D', '', 'g') fl
    from public.kw_nbc_activities l
    join public.kw_nbc_activities r on r.user_id = owner and r.project_id = 'nbc-bp02' and r.parent_id is null
      and r.id = substring(l.id from '^(nbc-bp02:\d+\.\d+\.\d+\.\d+)\.')
    where l.user_id = owner and l.project_id = 'nbc-bp02' and l.data->>'editable' = 'true'
  ), joins as (
    select distinct t.parent_id group_id
    from bp02_add x join public.kw_nbc_activities t on t.user_id = owner and t.id = x.task_id
  ), rooms as (
    select t.parent_id group_id, count(distinct l.data->>'room')::float8 n
    from public.kw_nbc_activities l join public.kw_nbc_activities t on t.user_id = owner and t.id = l.parent_id
    where l.user_id = owner and l.project_id = 'nbc-bp02' and l.data->>'editable' = 'true' and l.id like floor13 || '.1.%'
    group by t.parent_id
  )
  select l.id,
         l.gw * ((n_new->>l.fl)::float8 / total_new) / ((n_old->>l.fl)::float8 / total_old) * coalesce(rm.n / (rm.n + 1), 1) gw,
         l.rel * coalesce(rm.n / (rm.n + 1), 1) rel
  from leaves l
  left join public.kw_nbc_activities t on t.user_id = owner and t.id = l.parent_id
  left join (rooms rm join joins j on j.group_id = rm.group_id) on rm.group_id = t.parent_id and l.id like floor13 || '.1.%'
  where l.sec in ('1', '3');

  select string_agg(id, ' ') into bad from bp02_scale where gw is null or rel is null;
  if bad is not null then raise exception 'BP02 leaves without a new weight: %', left(bad, 500); end if;

  update public.kw_nbc_activities a
  set data = a.data || jsonb_build_object('globalWeight', x.gw, 'relativeWeight', x.rel, 'updatedAt', stamp), updated_at = stamp
  from bp02_scale x
  where a.user_id = owner and a.id = x.id;

  -- 3. The new leaves.
  insert into public.kw_nbc_activities (id, user_id, data, created_at, updated_at)
  select s.new_id, owner,
         s.sibling || jsonb_build_object(
           'id', s.new_id, 'wbs', substring(s.new_id from ':(.*)$'), 'parentId', s.task_id, 'name', 'SK1-1318', 'room', 'SK1-1318',
           'order', (s.sibling->>'order')::numeric + 0.5, 'progress', x.progress, 'baseline', x.progress, 'sourcePrevious', x.progress,
           'sourceWeekly', 0, 'remark', '', 'history', '[]'::jsonb, 'relativeWeight', x.rel, 'globalWeight', x.gw, 'updatedAt', stamp),
         stamp, stamp
  from bp02_src s join bp02_add x on x.task_id = s.task_id;
  get diagnostics n = row_count;
  if n <> 10 then raise exception 'BP02 SK1-1318: % cells added, expected 10', n; end if;

  -- 4. Parents: the sum of their leaves; floors carry it as relativeWeight, Floor 13 guestroom tasks the sum of their room shares.
  create temp table bp02_parent on commit drop as
  with recursive up as (
    select a.parent_id anc, (a.data->>'globalWeight')::float8 gw from public.kw_nbc_activities a
    where a.user_id = owner and a.project_id = 'nbc-bp02' and a.data->>'editable' = 'true'
    union all
    select p.parent_id, up.gw from up join public.kw_nbc_activities p on p.user_id = owner and p.id = up.anc where p.parent_id is not null
  )
  select anc id, sum(gw) gw from up group by anc;

  update public.kw_nbc_activities a
  set data = a.data || jsonb_build_object('globalWeight', x.gw, 'updatedAt', stamp)
             || case when a.parent_id is null then jsonb_build_object('relativeWeight', x.gw) else '{}'::jsonb end
             || case when a.parent_id like floor13 || '.1.%' and a.id ~ '^nbc-bp02:\d+\.\d+\.\d+\.\d+\.1\.\d+\.\d+$'
                     then jsonb_build_object('relativeWeight', (select sum((c.data->>'relativeWeight')::float8) from public.kw_nbc_activities c where c.user_id = owner and c.parent_id = a.id))
                     else '{}'::jsonb end,
      updated_at = stamp
  from bp02_parent x
  where a.user_id = owner and a.id = x.id
    and ((a.data->>'globalWeight')::float8 is distinct from x.gw or a.parent_id is null or a.id like floor13 || '.1.%');

  -- 5. Floor 13 room list.
  update public.kw_nbc_activities
  set data = jsonb_set(data, '{roomList}', (
        select jsonb_agg(r order by o) from (
          select r, o::numeric o from jsonb_array_elements_text(data->'roomList') with ordinality x(r, o)
          union all
          select 'SK1-1318', coalesce((select o from jsonb_array_elements_text(data->'roomList') with ordinality y(r, o) where r = 'SK1-1317'), 0) + 0.5) z))
      || jsonb_build_object('updatedAt', stamp),
      updated_at = stamp
  where user_id = owner and id = floor13 and not (data->'roomList' ? 'SK1-1318');

  -- 6. Summaries of the two editable weeks, computed as the confirm function does.
  for w in select (data->>'weekStart')::date from public.kw_nbc_summaries where project_id = 'nbc-bp02'
             and (data->>'weekStart')::date >= (select max((data->>'weekStart')::date) - 7 from public.kw_nbc_summaries where project_id = 'nbc-bp02') loop
    with sbx as materialized (
      select week_start, id, data->>'confirmedAt' confirmed_at, kw_private.nbc_applied(data) applied
      from public.kw_nbc_submissions where project_id = 'nbc-bp02' and week_start >= w::text
    ), newer as (
      select distinct on (x.elem->>'activityId') x.elem->>'activityId' aid, x.elem->'previous' prev
      from sbx sb, lateral jsonb_array_elements(sb.applied) x(elem) where sb.week_start > w::text
      order by x.elem->>'activityId', sb.week_start, sb.confirmed_at, sb.id
    ), this_week as (
      select distinct on (x.elem->>'activityId') x.elem->>'activityId' aid, x.elem->'previous' prev
      from sbx sb, lateral jsonb_array_elements(sb.applied) x(elem) where sb.week_start = w::text
      order by x.elem->>'activityId', sb.confirmed_at, sb.id
    ), vals as (
      select (a.data->>'globalWeight')::float8 gw,
        case when n.aid is not null then (n.prev #>> '{}')::float8 else (a.data->>'progress')::float8 end v,
        case when t.aid is not null then (t.prev #>> '{}')::float8 when n.aid is not null then (n.prev #>> '{}')::float8 else (a.data->>'progress')::float8 end vb,
        a.data->>'handler' owner_key
      from public.kw_nbc_activities a left join newer n on n.aid = a.id left join this_week t on t.aid = a.id
      where a.user_id = owner and a.project_id = 'nbc-bp02' and a.data->>'editable' = 'true'
    )
    select (select sum(gw * v) from vals), (select sum(gw * vb) from vals),
           (select jsonb_object_agg(owner_key, c) from (select owner_key, sum(gw * v) c from vals group by owner_key) cc)
    into ov, prev, contrib;
    update public.kw_nbc_summaries
    set data = data || jsonb_build_object('overall', ov, 'previous', prev, 'contributions', contrib, 'updatedAt', stamp), updated_at = stamp
    where project_id = 'nbc-bp02' and data->>'weekStart' = w::text;
  end loop;

  select sum((data->>'globalWeight')::float8 * (data->>'progress')::float8) into ov
  from public.kw_nbc_activities where user_id = owner and project_id = 'nbc-bp02' and data->>'editable' = 'true';
  update public.kw_projects set data = jsonb_set(data, '{progress}', to_jsonb(ov)), updated_at = stamp where id = 'nbc-bp02';

  -- 7. Checks: weights total 100%, the editable rule and the hierarchy hold, Floor 13 has 22 guestrooms.
  select string_agg(a.id, ' ') into bad from public.kw_nbc_activities a
  where a.user_id = owner and a.project_id = 'nbc-bp02' and (
       (a.data->>'editable' = 'true') = exists (select 1 from public.kw_nbc_activities c where c.user_id = owner and c.parent_id = a.id)
    or (a.parent_id is not null and not exists (select 1 from public.kw_nbc_activities p where p.user_id = owner and p.id = a.parent_id)));
  if bad is not null then raise exception 'BP02 hierarchy broken: %', left(bad, 500); end if;
  select abs(sum((data->>'globalWeight')::float8) - 1) into prev
  from public.kw_nbc_activities where user_id = owner and project_id = 'nbc-bp02' and data->>'editable' = 'true';
  if prev > 1e-9 then raise exception 'BP02 leaf weights total % off 100%%', prev; end if;
  select count(distinct data->>'room') into n from public.kw_nbc_activities
  where user_id = owner and project_id = 'nbc-bp02' and data->>'editable' = 'true' and id like floor13 || '.1.%';
  if n <> 22 then raise exception 'BP02 Floor 13 has % guestrooms after the change, expected 22', n; end if;

  if dry then
    select jsonb_build_object('overall', ov, 'weightOff', prev,
      'leaves', (select count(*) from public.kw_nbc_activities where user_id = owner and project_id = 'nbc-bp02' and data->>'editable' = 'true'),
      'summaries', (select jsonb_agg(jsonb_build_object('w', data->>'weekStart', 'o', data->'overall', 'p', data->'previous')) from public.kw_nbc_summaries where project_id = 'nbc-bp02'
                    and (data->>'weekStart')::date >= (select max((data->>'weekStart')::date) - 7 from public.kw_nbc_summaries where project_id = 'nbc-bp02')),
      'rows_updated', (select count(*) from public.kw_nbc_activities where user_id = owner and project_id = 'nbc-bp02' and updated_at = stamp),
      'new', (select jsonb_agg(jsonb_build_array(id, data->>'handler', data->'order', data->'progress') order by id) from public.kw_nbc_activities
              where user_id = owner and project_id = 'nbc-bp02' and data->>'room' = 'SK1-1318'),
      'roomList', (select data->'roomList' from public.kw_nbc_activities where user_id = owner and id = floor13),
      -- Weights against the extract, as hash-weighted sums keyed by task|room (leaves) and id (parents).
      'checksums', (select jsonb_object_agg(leaf, jsonb_build_array(c, g, r, g2)) from (
          select data->>'editable' leaf, count(*) c, sum((data->>'globalWeight')::float8 * hv) g, sum((data->>'relativeWeight')::float8 * hv) r,
                 sum(((data->>'globalWeight')::float8) ^ 2) * 1e6 g2
          from (select data, ('x' || substr(md5(case when data->>'editable' = 'true'
                   then parent_id || '|' || (data->>'room') || '|' || case when data->>'coOf' is not null then 'co' else '' end else id end), 1, 8))::bit(32)::int / 2147483648.0::float8 hv
                from public.kw_nbc_activities where user_id = owner and project_id = 'nbc-bp02') x group by 1) y))
    into report;
    raise exception 'DRYRUN %', report;
  end if;

  -- Flush the deferred parent foreign keys, otherwise ALTER TABLE refuses with pending trigger events.
  set constraints all immediate;
  alter table public.kw_nbc_activities enable trigger nbc_activity_guard;
end
$migration$;
