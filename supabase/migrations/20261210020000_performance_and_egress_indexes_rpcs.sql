-- Performance & Supabase Free Plan efficiency migration (D-134).
--
-- 1. Covering indexes for global delta pulls on kw_nbc_activities, kw_nbc_submissions, and kw_nbc_summaries
--    (eliminating 17k-row heap scans + sorts on startup/reconnect pulls), plus delta/netting indexes for the
--    Material tracker (kw_mat_remarks, kw_mat_items hidden rows, kw_private.mat_log).
-- 2. kw_private.nbc_submission_write: store compacted changed-only entries on Confirm (compacted: true,
--    needsReview: false), drop dead re-validation passes, unpack nbc_applied once per submission, and skip
--    recomputing last week's summary when confirming the current week and its summary already exists.
--    kw_private.kw_nbc_reassign_activities flips needsReview on affected editable-window compacted submissions.
-- 3. kw_private.mat_load / public.kw_mat_load: inline removed-id lookup (1 access check instead of 2),
--    short-circuit remarks window scans on unchanged deltas (and scope windowing to touched items), and skip
--    people resolution on empty deltas.

-- ---------------------------------------------------------------------------
-- 1. Indexes
-- ---------------------------------------------------------------------------

create index if not exists kw_nbc_activities_user_sync_idx
  on public.kw_nbc_activities (user_id, updated_at, id);

create index if not exists kw_nbc_submissions_user_sync_idx
  on public.kw_nbc_submissions (user_id, updated_at, id);

create index if not exists kw_nbc_summaries_user_sync_idx
  on public.kw_nbc_summaries (user_id, updated_at, id);

create index if not exists kw_mat_remarks_updated_item_idx
  on public.kw_mat_remarks (updated_at desc, item_id);

create index if not exists kw_mat_items_package_hidden_updated_idx
  on public.kw_mat_items (package, updated_at)
  where hidden;

create index if not exists mat_log_item_id_desc_idx
  on kw_private.mat_log (item_id, id desc);
drop index if exists kw_private.mat_log_item_idx;

-- ---------------------------------------------------------------------------
-- 2. Optimized & compacted NBC submission writer + reassignment needsReview
-- ---------------------------------------------------------------------------

create or replace function kw_private.nbc_submission_write(
  operation text,
  payload jsonb,
  expected timestamp with time zone default null::timestamp with time zone
)
  returns jsonb
  language plpgsql
  security definer
  set search_path to ''
as $function$
declare
  owner_id uuid;
  actor uuid := auth.uid();
  pid text := payload->>'projectId';
  h text := payload->>'handler';
  week date := (payload->>'weekStart')::date;
  current_week date := (date_trunc('week', (clock_timestamp() at time zone 'Asia/Phnom_Penh') + interval '1 day')::date - 1);
  stamp timestamptz := clock_timestamp();
  rid text;
  old public.kw_nbc_submissions;
  proposal jsonb;
  entries jsonb;
  applied jsonb;
  previous_map jsonb := '{}';
  s record;
  w date;
  weeks_to_update date[];
  overall numeric;
  previous numeric;
  contributions jsonb;
begin
  if actor is null then raise exception 'Authentication required'; end if;
  owner_id = public.kw_nbc_owner();
  if owner_id is null or not exists (
    select 1 from public.kw_projects where user_id = owner_id and id = pid and data->>'nbcBp03' = 'true'
  ) then
    raise exception 'Company NBC project required';
  end if;
  if h is null or not (h = any(kw_private.nbc_project_handlers(pid))) then
    raise exception 'Invalid handler';
  end if;
  if week is null or extract(dow from week) <> 0 or week not in (current_week, current_week - 7) then
    raise exception 'Only this week and last week can be changed';
  end if;
  if operation not in ('save', 'confirm', 'reopen', 'delete', 'undo') or operation is null then
    raise exception 'Invalid operation';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(owner_id::text || 'nbc-bp03', 0));
  rid = pid || ':' || week || ':' || h;
  select * into old from public.kw_nbc_submissions where user_id = owner_id and id = rid for update;

  if operation = 'save' and (
    (old.id is not null and (expected is null or old.updated_at <> expected))
    or (old.id is null and expected is not null)
  ) then
    return jsonb_build_object('conflict', true, 'row', case when old.id is null then null else to_jsonb(old) end);
  end if;

  if operation = 'save' then
    if old.data->>'status' = 'confirmed' then raise exception 'Reopen this confirmed update before editing'; end if;
    if jsonb_typeof(payload->'entries') is distinct from 'array'
      or jsonb_array_length(payload->'entries') > 10000
      or length(coalesce(payload->>'note', '')) > 4000
    then
      raise exception 'Invalid draft';
    end if;
    if exists (
      select 1 from jsonb_array_elements(payload->'entries') e
      left join public.kw_nbc_activities a on a.user_id = owner_id and a.id = e->>'activityId' and a.project_id = pid
      where a.id is not null and a.data->>'baselineResetAt' is not null
        and (nullif(e->>'baseRevision', '') is null or (e->>'baseRevision')::timestamptz < (a.data->>'baselineResetAt')::timestamptz)
    ) then
      raise exception 'BP03 baseline was reset. Reload before updating progress';
    end if;
    if exists (
      select 1 from jsonb_array_elements(payload->'entries') e
      left join public.kw_nbc_activities a on a.user_id = owner_id and a.id = e->>'activityId' and a.project_id = pid
      where a.id is null or a.data->>'editable' <> 'true' or (a.data->>'handler' <> h and a.data->>'wbs' <> 'GR&P')
    ) then
      raise exception 'Update only your activities or shared GR&P';
    end if;
    if exists (
      select 1 from jsonb_array_elements(payload->'entries') e
      where jsonb_typeof(e->'progress') is distinct from 'number'
         or (e->>'progress')::numeric not between 0 and 1
         or jsonb_typeof(e->'remark') is distinct from 'string'
         or length(e->>'remark') > 4000
    ) then
      raise exception 'Invalid progress or remark';
    end if;
    if (select count(*) <> count(distinct e->>'activityId') from jsonb_array_elements(payload->'entries') e) then
      raise exception 'Duplicate activity';
    end if;
    select coalesce(jsonb_object_agg(e->>'activityId', e->'previous'), '{}'::jsonb)
      into previous_map
      from jsonb_array_elements(kw_private.nbc_applied(old.data)) e;
    select coalesce(jsonb_agg(jsonb_build_object(
      'activityId', a.id,
      'progress', x.elem->'progress',
      'remark', x.elem->>'remark',
      'previous', coalesce(previous_map->a.id, a.data->'progress'),
      'baseRevision', coalesce(x.elem->>'baseRevision', '')
    ) order by x.ord), '[]'::jsonb) into entries
    from jsonb_array_elements(payload->'entries') with ordinality x(elem, ord)
    join public.kw_nbc_activities a on a.user_id = owner_id and a.id = x.elem->>'activityId' and a.project_id = pid;
    proposal = coalesce(old.data, '{}') || jsonb_build_object(
      'id', rid, 'projectId', pid, 'weekStart', week, 'handler', h, 'status', 'draft',
      'confirmedAt', old.data->'confirmedAt', 'confirmedBy', old.data->'confirmedBy',
      'late', coalesce(old.data->'late', 'false'::jsonb), 'entries', entries,
      'note', coalesce(payload->>'note', ''), 'updatedAt', stamp
    );
    insert into public.kw_nbc_submissions(user_id, id, data, updated_at) values (owner_id, rid, proposal, stamp)
      on conflict (user_id, id) do update set data = excluded.data, updated_at = excluded.updated_at;
    return jsonb_build_object('conflict', false, 'row', jsonb_build_object('id', rid, 'updated_at', stamp));
  end if;

  if old.id is null then raise exception 'Update not found'; end if;

  create temp table if not exists nbc_chain(activity_id text primary key, progress jsonb, remark text) on commit drop;
  truncate pg_temp.nbc_chain;

  with sb as materialized (
    select week_start, id, data->>'confirmedAt' confirmed_at, kw_private.nbc_applied(data) applied
      from public.kw_nbc_submissions
      where user_id = owner_id and project_id = pid and week_start >= (current_week - 7)::text
  )
  insert into pg_temp.nbc_chain(activity_id, progress, remark)
    select distinct on (x.elem->>'activityId')
      x.elem->>'activityId', x.elem->'previous', coalesce(x.elem->>'previousRemark', '')
      from sb, lateral jsonb_array_elements(sb.applied) with ordinality x(elem, ord)
      order by x.elem->>'activityId', sb.week_start, sb.confirmed_at, sb.id, x.ord;

  proposal = old.data;
  if operation = 'confirm' then
    if proposal->>'status' <> 'draft' then raise exception 'Already confirmed'; end if;
    entries = coalesce(proposal->'entries', '[]'::jsonb);

    -- Validate all draft entries before compacting away unchanged ones.
    if exists (
      select 1 from jsonb_array_elements(entries) x(elem)
      left join public.kw_nbc_activities a on a.user_id = owner_id and a.id = x.elem->>'activityId' and a.project_id = pid
      where a.id is null or a.data->>'editable' <> 'true' or (a.data->>'handler' <> h and a.data->>'wbs' <> 'GR&P')
    ) then
      raise exception 'Assignments changed. Reload before confirming';
    end if;
    if exists (
      select 1 from jsonb_array_elements(entries) x(elem)
      join public.kw_nbc_activities a on a.user_id = owner_id and a.id = x.elem->>'activityId' and a.project_id = pid
      where a.data->>'wbs' = 'GR&P' and coalesce(a.data->>'updatedAt', '') <> coalesce(x.elem->>'baseRevision', '')
    ) then
      raise exception 'GR&P changed in another update. Reload it before confirming';
    end if;

    -- Keep only entries that change progress or remark relative to their pre-chain baseline.
    select coalesce(jsonb_agg(x.elem order by x.ord), '[]'::jsonb) into entries
      from jsonb_array_elements(entries) with ordinality x(elem, ord)
      join public.kw_nbc_activities a on a.user_id = owner_id and a.id = x.elem->>'activityId' and a.project_id = pid
      left join pg_temp.nbc_chain c on c.activity_id = a.id
      where abs((x.elem->>'progress')::numeric - coalesce((coalesce(c.progress, a.data->'progress') #>> '{}')::numeric, 0)) > 1e-12
         or coalesce(x.elem->>'remark', '') <> coalesce(c.remark, coalesce(a.data->>'remark', ''));

    insert into pg_temp.nbc_chain(activity_id, progress, remark)
      select a.id, a.data->'progress', coalesce(a.data->>'remark', '')
        from jsonb_array_elements(entries) x(elem)
        join public.kw_nbc_activities a on a.user_id = owner_id and a.id = x.elem->>'activityId' and a.project_id = pid
      on conflict (activity_id) do nothing;

    proposal = (proposal - 'appliedEntries') || jsonb_build_object(
      'entries', entries,
      'compacted', true,
      'needsReview', false,
      'status', 'confirmed',
      'confirmedAt', stamp,
      'confirmedBy', actor,
      'late', stamp >= kw_private.nbc_deadline(week),
      'undoUntil', stamp + interval '10 seconds'
    );
  elsif operation = 'reopen' then
    if proposal->>'status' <> 'confirmed' then raise exception 'Only confirmed updates can be edited'; end if;
    select coalesce(jsonb_agg(e || jsonb_build_object('baseRevision', a.data->>'updatedAt')), '[]'::jsonb) into entries
      from jsonb_array_elements(coalesce(proposal->'entries', '[]'::jsonb)) e
      join public.kw_nbc_activities a on a.id = e->>'activityId' and a.user_id = owner_id and a.project_id = pid
      where a.data->>'handler' = h or a.data->>'wbs' = 'GR&P';
    -- Preserve compacted/needsReview so submissionStatus() does not falsely flag a reopened compacted update.
    proposal = proposal || jsonb_build_object(
      'status', 'draft',
      'appliedEntries', coalesce(proposal->'entries', '[]'::jsonb),
      'entries', entries,
      'undoUntil', null
    );
  elsif operation = 'undo' then
    if proposal->>'status' <> 'confirmed'
      or proposal->>'confirmedBy' <> actor::text
      or stamp > (proposal->>'undoUntil')::timestamptz
      or proposal->>'undoUntil' is null
    then
      raise exception 'The undo window has expired';
    end if;
    proposal = (proposal - 'appliedEntries' - 'compacted' - 'needsReview') || jsonb_build_object(
      'status', 'draft', 'confirmedAt', null, 'confirmedBy', null, 'undoUntil', null
    );
  end if;

  if operation = 'delete' then
    delete from public.kw_nbc_submissions where user_id = owner_id and id = rid;
  else
    update public.kw_nbc_submissions
      set data = proposal || jsonb_build_object('updatedAt', stamp), updated_at = stamp
      where user_id = owner_id and id = rid;
  end if;

  for s in
    select * from public.kw_nbc_submissions
      where user_id = owner_id and project_id = pid and week_start >= (current_week - 7)::text
      order by week_start, data->>'confirmedAt', id
  loop
    if s.data->>'status' = 'draft' and jsonb_array_length(coalesce(s.data->'entries', '[]'::jsonb)) > 0 then
      select coalesce(jsonb_agg(
        case when c.activity_id is not null then x.elem || jsonb_build_object('previous', c.progress) else x.elem end
        order by x.ord
      ), '[]'::jsonb) into entries
        from jsonb_array_elements(s.data->'entries') with ordinality x(elem, ord)
        left join pg_temp.nbc_chain c on c.activity_id = x.elem->>'activityId';
      if entries is distinct from s.data->'entries' then
        s.data = jsonb_set(s.data, '{entries}', entries) || jsonb_build_object('updatedAt', stamp);
        update public.kw_nbc_submissions set data = s.data, updated_at = stamp where user_id = owner_id and id = s.id;
      end if;
    end if;

    applied := kw_private.nbc_applied(s.data);
    if jsonb_array_length(applied) > 0 then
      select coalesce(jsonb_agg(
        case when c.activity_id is not null
          then x.elem || jsonb_build_object('previous', c.progress, 'previousRemark', c.remark)
          else x.elem end
        order by x.ord
      ), '[]'::jsonb) into entries
        from jsonb_array_elements(applied) with ordinality x(elem, ord)
        left join pg_temp.nbc_chain c on c.activity_id = x.elem->>'activityId';
      update pg_temp.nbc_chain c
        set progress = x.elem->'progress', remark = coalesce(x.elem->>'remark', '')
        from jsonb_array_elements(applied) x(elem)
        where c.activity_id = x.elem->>'activityId';
      if entries is distinct from applied then
        update public.kw_nbc_submissions
          set data = jsonb_set(s.data, array[case when s.data->>'status' = 'confirmed' then 'entries' else 'appliedEntries' end], entries)
                     || jsonb_build_object('updatedAt', stamp),
              updated_at = stamp
          where user_id = owner_id and id = s.id;
      end if;
    end if;
  end loop;

  update public.kw_nbc_activities a
    set data = a.data || jsonb_build_object('progress', c.progress, 'remark', coalesce(c.remark, ''))
    from pg_temp.nbc_chain c
    where a.user_id = owner_id and a.project_id = pid and a.data->>'editable' = 'true' and a.id = c.activity_id
      and (a.data->'progress', coalesce(a.data->>'remark', '')) is distinct from (c.progress, coalesce(c.remark, ''));

  if operation = 'undo' then
    select jsonb_agg(e || jsonb_build_object('baseRevision', a.data->>'updatedAt')) into entries
      from jsonb_array_elements(coalesce(proposal->'entries', '[]'::jsonb)) e
      join public.kw_nbc_activities a on a.id = e->>'activityId' and a.user_id = owner_id;
    update public.kw_nbc_submissions
      set data = jsonb_set(data, '{entries}', coalesce(entries, '[]'::jsonb))
      where user_id = owner_id and id = rid;
  end if;

  if week = current_week and exists (
    select 1 from public.kw_nbc_summaries where user_id = owner_id and id = pid || ':' || (current_week - 7)
  ) then
    weeks_to_update := array[current_week];
  else
    weeks_to_update := array[current_week - 7, current_week];
  end if;

  foreach w in array weeks_to_update loop
    with sbx as materialized (
      select week_start, id, data->>'confirmedAt' confirmed_at, kw_private.nbc_applied(data) applied
        from public.kw_nbc_submissions
        where user_id = owner_id and project_id = pid and week_start >= w::text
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
      select (a.data->>'globalWeight')::numeric gw,
        case when n.aid is not null then (n.prev #>> '{}')::numeric else (a.data->>'progress')::numeric end v,
        case when t.aid is not null then (t.prev #>> '{}')::numeric
             when n.aid is not null then (n.prev #>> '{}')::numeric else (a.data->>'progress')::numeric end vb,
        case when a.data->>'wbs' = 'GR&P' then 'GR&P' else a.data->>'handler' end owner_key
      from public.kw_nbc_activities a
      left join newer n on n.aid = a.id
      left join this_week t on t.aid = a.id
      where a.user_id = owner_id and a.project_id = pid and a.data->>'editable' = 'true'
    )
    select (select coalesce(sum(gw * v), 0) from vals),
      (select coalesce(sum(gw * vb), 0) from vals),
      (select jsonb_object_agg(owner_key, contribution) from (select owner_key, sum(gw * v) contribution from vals group by owner_key) cc)
      into overall, previous, contributions;
    proposal = jsonb_build_object(
      'id', pid || ':' || w, 'projectId', pid, 'weekStart', w,
      'overall', overall, 'previous', previous, 'contributions', contributions, 'updatedAt', stamp
    );
    insert into public.kw_nbc_summaries(user_id, id, data, updated_at) values (owner_id, pid || ':' || w, proposal, stamp)
      on conflict (user_id, id) do update set data = excluded.data, updated_at = excluded.updated_at;
  end loop;

  return jsonb_build_object(
    'conflict', false,
    'row', case when operation = 'delete' then null else jsonb_build_object('id', rid, 'updated_at', stamp) end
  );
end $function$;

create or replace function kw_private.kw_nbc_reassign_activities(
  p_project_id text,
  p_activity_ids jsonb,
  p_handler text,
  p_expected jsonb
)
  returns jsonb
  language plpgsql
  security definer
  set search_path to ''
as $function$
declare
  actor uuid := auth.uid();
  owner_id uuid;
  stamp timestamptz := clock_timestamp();
  current_week date := (date_trunc('week', (clock_timestamp() at time zone 'Asia/Phnom_Penh') + interval '1 day')::date - 1);
  changed integer;
  result jsonb;
  affected_handlers text[];
begin
  if actor is null then raise exception 'Authentication required'; end if;
  owner_id := public.kw_nbc_owner();
  if owner_id is null or not exists (
    select 1 from public.kw_projects where user_id = owner_id and id = p_project_id and data->>'nbcBp03' = 'true'
  ) then
    raise exception 'Company NBC project required';
  end if;
  if p_handler is null or (not (p_handler = any(kw_private.nbc_project_handlers(p_project_id))) and p_handler <> '') then
    raise exception 'Invalid handler';
  end if;
  if jsonb_typeof(p_activity_ids) is distinct from 'array'
    or jsonb_array_length(p_activity_ids) not between 1 and 5000
    or jsonb_typeof(p_expected) is distinct from 'object'
  then
    raise exception 'Invalid activity batch';
  end if;
  if (select count(*) <> count(distinct value) from jsonb_array_elements_text(p_activity_ids)) then
    raise exception 'Duplicate activity';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(owner_id::text || p_project_id || 'reassign', 0));
  if exists (
    select 1 from jsonb_array_elements_text(p_activity_ids) ids(id)
    left join public.kw_nbc_activities a on a.user_id = owner_id and a.project_id = p_project_id and a.id = ids.id
    where a.id is null or a.data->>'editable' <> 'true' or (p_handler = '' and a.data->>'wbs' <> 'GR&P')
  ) then
    raise exception 'Choose editable activities and a valid handler.';
  end if;
  if exists (
    select 1 from jsonb_array_elements_text(p_activity_ids) ids(id)
    join public.kw_nbc_activities a on a.user_id = owner_id and a.project_id = p_project_id and a.id = ids.id
    where (p_expected->>ids.id) is null or a.updated_at <> (p_expected->>ids.id)::timestamptz
  ) then
    return jsonb_build_object('conflict', true);
  end if;

  with requested as (
    select ids.id, a.data
      from jsonb_array_elements_text(p_activity_ids) ids(id)
      join public.kw_nbc_activities a on a.user_id = owner_id and a.project_id = p_project_id and a.id = ids.id
  ), updated as (
    update public.kw_nbc_activities a set
      data = requested.data || jsonb_build_object(
        'handler', p_handler,
        'updatedAt', stamp,
        'history', coalesce(requested.data->'history', '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
          'id', gen_random_uuid()::text, 'at', stamp, 'editor', actor::text,
          'previous', requested.data->'progress', 'progress', requested.data->'progress',
          'remark', coalesce(requested.data->>'remark', ''), 'handler', p_handler
        ))
      ),
      updated_at = stamp
    from requested
    where a.user_id = owner_id and a.project_id = p_project_id and a.id = requested.id
      and a.updated_at = (p_expected->>requested.id)::timestamptz
    returning
      jsonb_build_object('id', a.id, 'updated_at', a.updated_at, 'editor', actor::text) as row_data,
      requested.data->>'handler' as old_handler
  )
  select
    count(*)::integer,
    coalesce(jsonb_agg(updated.row_data), '[]'::jsonb),
    array_agg(distinct updated.old_handler) filter (where updated.old_handler is not null and updated.old_handler <> p_handler)
    into changed, result, affected_handlers
    from updated;

  if changed <> jsonb_array_length(p_activity_ids) then
    raise exception 'Activities changed in another session. Reload and try again.';
  end if;

  -- Flag editable-window compacted confirmed submissions whose handler gained or lost assignments.
  if affected_handlers is not null and array_length(affected_handlers, 1) > 0 then
    update public.kw_nbc_submissions s
      set data = s.data || jsonb_build_object('needsReview', true, 'updatedAt', stamp),
          updated_at = stamp
      where s.user_id = owner_id
        and s.project_id = p_project_id
        and s.week_start >= (current_week - 7)::text
        and s.data->>'status' = 'confirmed'
        and coalesce((s.data->>'compacted')::boolean, false) = true
        and coalesce((s.data->>'needsReview')::boolean, false) = false
        and (s.data->>'handler' = p_handler or s.data->>'handler' = any(affected_handlers));
  end if;

  return jsonb_build_object('conflict', false, 'rows', result);
end $function$;

-- ---------------------------------------------------------------------------
-- 3. Optimized Material Tracker delta loader (single access check + remarks short-circuit)
-- ---------------------------------------------------------------------------

create or replace function kw_private.mat_load(
  p_package text,
  p_items_since timestamptz,
  p_remarks_since timestamptz
)
  returns jsonb
  language plpgsql
  security definer
  set search_path = ''
as $$
declare
  v_week date;
  v_items jsonb;
  v_remarks jsonb;
  v_log jsonb;
  v_log_ids jsonb;
  v_people jsonb;
  v_removed jsonb;
begin
  if not public.kw_mat_access() then raise exception 'Not found' using errcode = '42501'; end if;
  v_week := kw_private.mat_week();

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', i.id, 'sheet', i.sheet, 'pos', i.pos, 'kind', i.kind,
      'data', i.data, 'edits', i.edits, 'changed_week', i.changed_week, 'week_edits', i.week_edits,
      'updated_at', i.updated_at, 'updated_by', i.updated_by
    ) order by i.sheet, i.pos), '[]'::jsonb)
    into v_items
    from public.kw_mat_items i
    where i.package = p_package
      and i.sheet in ('id', 'mep')
      and not i.hidden
      and (p_items_since is null or i.updated_at > p_items_since);

  if p_items_since is null then
    v_removed := '[]'::jsonb;
  else
    select coalesce(jsonb_agg(i.id), '[]'::jsonb)
      into v_removed
      from public.kw_mat_items i
      where i.package = p_package and i.hidden and i.updated_at > p_items_since;
  end if;

  if p_remarks_since is not null and not exists (
    select 1
      from public.kw_mat_remarks r
      join public.kw_mat_items i on i.id = r.item_id
      where i.package = p_package and not i.hidden and r.updated_at > p_remarks_since
  ) then
    v_remarks := '[]'::jsonb;
  else
    select coalesce(jsonb_agg(jsonb_build_object(
        'item_id', r.item_id, 'team', r.team, 'week_start', r.week_start, 'body', r.body,
        'updated_at', r.updated_at, 'updated_by', r.updated_by
      )), '[]'::jsonb)
      into v_remarks
      from (
        select r.item_id, r.team, r.week_start, r.body, r.updated_at, r.updated_by
          from public.kw_mat_remarks r
          join public.kw_mat_items i on i.id = r.item_id
          where i.package = p_package and not i.hidden and r.week_start = v_week
            and (p_remarks_since is null or r.updated_at > p_remarks_since)
        union
        select x.item_id, x.team, x.week_start, x.body, x.updated_at, x.updated_by
          from (
            select r.*, row_number() over (partition by r.item_id, r.team order by r.week_start desc) as n
              from public.kw_mat_remarks r
              join public.kw_mat_items i on i.id = r.item_id
              where i.package = p_package and not i.hidden and r.body <> ''
                and (
                  p_remarks_since is null
                  or r.item_id in (
                    select distinct r2.item_id from public.kw_mat_remarks r2 where r2.updated_at > p_remarks_since
                  )
                )
          ) x
          where x.n <= 3
            and (p_remarks_since is null or x.updated_at > p_remarks_since)
      ) r;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', l.id, 'item_id', l.item_id, 'at', l.at, 'by', l.actor, 'kind', l.kind, 'detail', l.detail, 'before', l.before
    ) order by l.at desc), '[]'::jsonb)
    into v_log
    from (
      select l.* from kw_private.mat_log l
      join public.kw_mat_items i on i.id = l.item_id and not i.hidden
      where l.package = p_package
        and l.at > now() - interval '14 days'
        and (p_items_since is null or l.at > p_items_since)
      order by l.at desc
      limit 400
    ) l;

  select coalesce(jsonb_agg(l.id order by l.at desc), '[]'::jsonb)
    into v_log_ids
    from (
      select l.id, l.at from kw_private.mat_log l
      join public.kw_mat_items i on i.id = l.item_id and not i.hidden
      where l.package = p_package
        and l.at > now() - interval '14 days'
      order by l.at desc
      limit 400
    ) l;

  if v_items = '[]'::jsonb and v_remarks = '[]'::jsonb and v_log = '[]'::jsonb then
    v_people := '{}'::jsonb;
  else
    select coalesce(jsonb_object_agg(p.id::text, kw_private.mat_person_name(p.id)), '{}'::jsonb)
      into v_people
      from (
        select distinct (x->>'updated_by')::uuid as id from jsonb_array_elements(v_items) x where x->>'updated_by' is not null
        union
        select distinct (x->>'updated_by')::uuid from jsonb_array_elements(v_remarks) x where x->>'updated_by' is not null
        union
        select distinct (x->>'by')::uuid from jsonb_array_elements(v_log) x where x->>'by' is not null
      ) p
      where p.id is not null;
  end if;

  return jsonb_build_object(
    'week', v_week,
    'now', now(),
    'items', v_items,
    'remarks', v_remarks,
    'log', v_log,
    'log_ids', v_log_ids,
    'people', v_people,
    'removed', v_removed
  );
end $$;

create or replace function public.kw_mat_load(
  p_package text,
  p_items_since timestamptz default null,
  p_remarks_since timestamptz default null
)
  returns jsonb
  language sql
  security invoker
  set search_path = ''
as $$
  select kw_private.mat_load(p_package, p_items_since, p_remarks_since)
$$;
