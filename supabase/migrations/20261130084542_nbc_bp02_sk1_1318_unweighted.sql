-- BP02 Floor 13 room SK1-1318 stays in the app as a zero-weight room: handlers can enter its percentages, but it does not move any
-- task, group, section, floor or project figure. Every other weight goes back to what it was before
-- 20261130084249_nbc_bp02_restore_sk1_1318 (Weekly 65, 225 rooms, Floor 13 with 21).
--
-- This matches the client's report, where 'F13 (ID)'!W7 (SK1-1318's room weight) stays 0: with the room's cells filled in, P.sum!E7
-- (87.0605%) and every Floor 13 figure are unchanged. scripts/nbc-bp02-report-extract.py gives a room whose row-7 weight is 0 the
-- same zero-weight leaves.
--
--   * The 10 SK1-1318 leaves: relativeWeight 0, globalWeight 0 (as the MEP corridor cells since Weekly 64). Progress is kept.
--   * The other guestroom and MEP leaves: the previous migration's factor is undone, (n_old / 225) / (n_new / 226), and for Floor 13
--     guestroom leaves in a group SK1-1318 joined also 22 / 21 (relativeWeight too). Corridor leaves were not touched by it.
--   * Parents carry the sum of their leaves again; floors that sum as relativeWeight; Floor 13 guestroom tasks the sum of their room
--     shares. Summaries of the two editable weeks and the project figure are recomputed as the confirm function does.
-- Forward-only and idempotent (does nothing once the room's leaves weigh 0); a database without SK1-1318 leaves is left alone.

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
  if not exists (select 1 from public.kw_nbc_activities where user_id = owner and project_id = 'nbc-bp02' and data->>'room' = 'SK1-1318'
                 and (data->>'globalWeight')::float8 <> 0) then return; end if;

  alter table public.kw_nbc_activities disable trigger nbc_activity_guard;

  -- 1. Undo the scaling of the other guestroom (section 1) and MEP (section 3) leaves.
  create temp table bp02_scale on commit drop as
  with leaves as (
    select l.id, l.parent_id, (l.data->>'globalWeight')::float8 gw, (l.data->>'relativeWeight')::float8 rel,
           substring(l.id from '^nbc-bp02:\d+\.\d+\.\d+\.\d+\.(\d)\.') sec,
           regexp_replace(r.data->>'name', '\D', '', 'g') fl
    from public.kw_nbc_activities l
    join public.kw_nbc_activities r on r.user_id = owner and r.project_id = 'nbc-bp02' and r.parent_id is null
      and r.id = substring(l.id from '^(nbc-bp02:\d+\.\d+\.\d+\.\d+)\.')
    where l.user_id = owner and l.project_id = 'nbc-bp02' and l.data->>'editable' = 'true' and l.data->>'room' <> 'SK1-1318'
  ), joins as (
    select distinct t.parent_id group_id
    from public.kw_nbc_activities l join public.kw_nbc_activities t on t.user_id = owner and t.id = l.parent_id
    where l.user_id = owner and l.project_id = 'nbc-bp02' and l.data->>'room' = 'SK1-1318'
  ), rooms as (
    select t.parent_id group_id, count(distinct l.data->>'room')::float8 n
    from public.kw_nbc_activities l join public.kw_nbc_activities t on t.user_id = owner and t.id = l.parent_id
    where l.user_id = owner and l.project_id = 'nbc-bp02' and l.data->>'editable' = 'true' and l.id like floor13 || '.1.%'
      and l.data->>'room' <> 'SK1-1318'
    group by t.parent_id
  )
  select l.id,
         l.gw / (((n_new->>l.fl)::float8 / total_new) / ((n_old->>l.fl)::float8 / total_old) * coalesce(rm.n / (rm.n + 1), 1)) gw,
         l.rel / coalesce(rm.n / (rm.n + 1), 1) rel
  from leaves l
  left join public.kw_nbc_activities t on t.user_id = owner and t.id = l.parent_id
  left join (rooms rm join joins j on j.group_id = rm.group_id) on rm.group_id = t.parent_id and l.id like floor13 || '.1.%'
  where l.sec in ('1', '3');

  select string_agg(id, ' ') into bad from bp02_scale where gw is null or rel is null;
  if bad is not null then raise exception 'BP02 leaves without a restored weight: %', left(bad, 500); end if;

  update public.kw_nbc_activities a
  set data = a.data || jsonb_build_object('globalWeight', x.gw, 'relativeWeight', x.rel, 'updatedAt', stamp), updated_at = stamp
  from bp02_scale x
  where a.user_id = owner and a.id = x.id;

  -- 2. The room's cells weigh nothing.
  update public.kw_nbc_activities
  set data = data || jsonb_build_object('globalWeight', 0, 'relativeWeight', 0, 'updatedAt', stamp), updated_at = stamp
  where user_id = owner and project_id = 'nbc-bp02' and data->>'room' = 'SK1-1318';
  get diagnostics n = row_count;
  if n <> 10 then raise exception 'BP02 SK1-1318: % cells, expected 10', n; end if;

  -- 3. Parents: the sum of their leaves; floors carry it as relativeWeight, Floor 13 guestroom tasks the sum of their room shares.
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

  -- 4. Summaries of the two editable weeks, computed as the confirm function does.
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

  -- 5. Checks: weights total 100% and the hierarchy holds.
  select string_agg(a.id, ' ') into bad from public.kw_nbc_activities a
  where a.user_id = owner and a.project_id = 'nbc-bp02' and (
       (a.data->>'editable' = 'true') = exists (select 1 from public.kw_nbc_activities c where c.user_id = owner and c.parent_id = a.id)
    or (a.parent_id is not null and not exists (select 1 from public.kw_nbc_activities p where p.user_id = owner and p.id = a.parent_id)));
  if bad is not null then raise exception 'BP02 hierarchy broken: %', left(bad, 500); end if;
  select abs(sum((data->>'globalWeight')::float8) - 1) into prev
  from public.kw_nbc_activities where user_id = owner and project_id = 'nbc-bp02' and data->>'editable' = 'true';
  if prev > 1e-9 then raise exception 'BP02 leaf weights total % off 100%%', prev; end if;

  if dry then
    select jsonb_build_object('overall', ov, 'weightOff', prev,
      'summaries', (select jsonb_agg(jsonb_build_object('w', data->>'weekStart', 'o', data->'overall', 'p', data->'previous')) from public.kw_nbc_summaries where project_id = 'nbc-bp02'
                    and (data->>'weekStart')::date >= (select max((data->>'weekStart')::date) - 7 from public.kw_nbc_summaries where project_id = 'nbc-bp02')),
      'rows_updated', (select count(*) from public.kw_nbc_activities where user_id = owner and project_id = 'nbc-bp02' and updated_at = stamp),
      -- Weights against the Weekly 65 extract, hash-weighted sums keyed by task|room (leaves, SK1-1318 left out) and id (parents).
      'checksums', (select jsonb_object_agg(leaf, jsonb_build_array(c, g, r, g2)) from (
          select data->>'editable' leaf, count(*) c, sum((data->>'globalWeight')::float8 * hv) g, sum((data->>'relativeWeight')::float8 * hv) r,
                 sum(((data->>'globalWeight')::float8) ^ 2) * 1e6 g2
          from (select data, ('x' || substr(md5(case when data->>'editable' = 'true'
                   then parent_id || '|' || (data->>'room') || '|' || case when data->>'coOf' is not null then 'co' else '' end else id end), 1, 8))::bit(32)::int / 2147483648.0::float8 hv
                from public.kw_nbc_activities where user_id = owner and project_id = 'nbc-bp02' and data->>'room' is distinct from 'SK1-1318') x group by 1) y))
    into report;
    raise exception 'DRYRUN %', report;
  end if;

  set constraints all immediate;
  alter table public.kw_nbc_activities enable trigger nbc_activity_guard;
end
$migration$;
