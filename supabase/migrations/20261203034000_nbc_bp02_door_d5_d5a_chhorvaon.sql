-- Reassign BP02 guestroom Door Installation tasks D5 and D5A (Floors 13-23) from Kheng to Chhorvaon (D-121).
--
-- Scope:
--   * 20 editable leaf cells across 11 tasks on 9 floors:
--     - Install Door D5  (suffix .5): F13 HC(T)-1301, F14 HC(K)-1401, F19 SU4-1919/ES-1920, F20 SU4-2019/ES-2020 (6 cells)
--     - Install Door D5A (suffix .6): F13-F18 and F23 SU1/SU2 suites (14 cells)
--   * Weights and percentages do not change; only `handler` moves to 'Chhorvaon'.
--   * Any non-Chhorvaon open draft (`status = 'draft'`) that still lists one of those cells drops those entries from `entries`
--     so the previous handler is not blocked when confirming; confirmed submissions are left untouched.
--   * The two editable weeks' summaries are recomputed so `contributions` reflects the new handler split if any cell moved above 0%.
--
-- Forward-only and idempotent (does nothing once every D5 and D5A leaf already belongs to Chhorvaon); a database without BP02 rows
-- is left alone.

do $migration$
declare
  stamp timestamptz := clock_timestamp();
  owner uuid;
  n int;
  w date;
  ov float8;
  prev float8;
  contrib jsonb;
begin
  select user_id into owner
  from public.kw_nbc_activities
  where project_id = 'nbc-bp02' and parent_id is null
  limit 1;
  if owner is null then return; end if;

  create temp table d5_cells on commit drop as
  select a.id
  from public.kw_nbc_activities a
  join public.kw_nbc_activities p
    on p.user_id = a.user_id and p.id = a.parent_id
  where a.user_id = owner
    and a.project_id = 'nbc-bp02'
    and a.data->>'editable' = 'true'
    and p.project_id = 'nbc-bp02'
    and p.id ~ '^nbc-bp02:1\.8\.1\.\d+\.1\.7\.[56]$'
    and p.data->>'name' in ('Install Door D5', 'Install Door D5A')
    and a.data->>'handler' is distinct from 'Chhorvaon';

  select count(*) into n from d5_cells;
  if n = 0 then return; end if;

  alter table public.kw_nbc_activities disable trigger nbc_activity_guard;

  -- 1. Move D5 and D5A leaf cells to Chhorvaon.
  update public.kw_nbc_activities a
  set data = a.data || jsonb_build_object('handler', 'Chhorvaon', 'updatedAt', stamp),
      updated_at = stamp
  from d5_cells c
  where a.user_id = owner and a.id = c.id;

  -- 2. Drop reassigned cells from other handlers' open drafts so their next confirmation does not fail assignment checks.
  update public.kw_nbc_submissions s
  set data = s.data || jsonb_build_object(
        'entries',
        coalesce(
          (select jsonb_agg(e order by o)
           from jsonb_array_elements(coalesce(s.data->'entries', '[]'::jsonb)) with ordinality x(e, o)
           where not exists (select 1 from d5_cells c where c.id = e->>'activityId')),
          '[]'::jsonb
        ),
        'updatedAt', stamp
      ),
      updated_at = stamp
  where s.user_id = owner
    and s.project_id = 'nbc-bp02'
    and s.data->>'status' = 'draft'
    and s.data->>'handler' is distinct from 'Chhorvaon'
    and exists (
      select 1
      from jsonb_array_elements(coalesce(s.data->'entries', '[]'::jsonb)) e
      join d5_cells c on c.id = e->>'activityId'
    );

  -- 3. Recompute the two editable weeks' summaries so per-handler contributions match the new split.
  for w in
    select (data->>'weekStart')::date
    from public.kw_nbc_summaries
    where user_id = owner
      and project_id = 'nbc-bp02'
      and (data->>'weekStart')::date >= (
        select max((data->>'weekStart')::date) - 7
        from public.kw_nbc_summaries
        where user_id = owner and project_id = 'nbc-bp02'
      )
  loop
    with sbx as materialized (
      select week_start, id, data->>'confirmedAt' confirmed_at, kw_private.nbc_applied(data) applied
      from public.kw_nbc_submissions
      where user_id = owner and project_id = 'nbc-bp02' and week_start >= w::text
    ), newer as (
      select distinct on (x.elem->>'activityId') x.elem->>'activityId' aid, x.elem->'previous' prev
      from sbx sb, lateral jsonb_array_elements(sb.applied) x(elem)
      where sb.week_start > w::text
      order by x.elem->>'activityId', sb.week_start, sb.confirmed_at, sb.id
    ), this_week as (
      select distinct on (x.elem->>'activityId') x.elem->>'activityId' aid, x.elem->'previous' prev
      from sbx sb, lateral jsonb_array_elements(sb.applied) x(elem)
      where sb.week_start = w::text
      order by x.elem->>'activityId', sb.confirmed_at, sb.id
    ), vals as (
      select (a.data->>'globalWeight')::float8 gw,
        case when n.aid is not null then (n.prev #>> '{}')::float8 else (a.data->>'progress')::float8 end v,
        case when t.aid is not null then (t.prev #>> '{}')::float8 when n.aid is not null then (n.prev #>> '{}')::float8 else (a.data->>'progress')::float8 end vb,
        a.data->>'handler' owner_key
      from public.kw_nbc_activities a
      left join newer n on n.aid = a.id
      left join this_week t on t.aid = a.id
      where a.user_id = owner and a.project_id = 'nbc-bp02' and a.data->>'editable' = 'true'
    )
    select (select sum(gw * v) from vals),
           (select sum(gw * vb) from vals),
           (select jsonb_object_agg(owner_key, c) from (select owner_key, sum(gw * v) c from vals group by owner_key) cc)
    into ov, prev, contrib;

    update public.kw_nbc_summaries
    set data = data || jsonb_build_object('overall', ov, 'previous', prev, 'contributions', contrib, 'updatedAt', stamp),
        updated_at = stamp
    where user_id = owner and project_id = 'nbc-bp02' and data->>'weekStart' = w::text;
  end loop;

  set constraints all immediate;
  alter table public.kw_nbc_activities enable trigger nbc_activity_guard;
end
$migration$;
