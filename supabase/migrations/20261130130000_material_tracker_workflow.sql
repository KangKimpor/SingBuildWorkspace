-- Material tracker workflow improvements (D-100):
-- 1. Allow `mark` ('', 'omit', 'done', 'tracking') in `kw_mat_items.edits` so users can omit/restore items in the app.
-- 2. Add `kw_mat_revert_log(p_log_id)`: restores `before` state and deletes the reverted log row without creating a new activity entry.
-- 3. Add `kw_mat_reset_week(p_package, p_sheet)`: reverts all edits and notes made this week on a sheet back to their start-of-week values
--    and clears this week's activity log for that sheet.
-- 4. Add `kw_mat_add_item(p_package, p_sheet, p_section_id, p_cols, p_total)`: creates a new material row inside a chosen section
--    (or at the end of the sheet), keeping workbook section `pos` and `end` ranges intact.
-- 5. Return `log_ids` in `kw_mat_load` so delta loads drop reverted/reset activity entries on other open clients.

create or replace function kw_private.mat_valid_field(p_key text, p_value jsonb) returns boolean
  language plpgsql immutable set search_path='' as $$
declare
  v_is_null boolean := p_value is null or jsonb_typeof(p_value) = 'null';
begin
  if p_key is null then return false; end if;
  if p_key in ('total','po','shd','onsite','remaining','notYetPo','placed','production','waiting','shipping','arrived') then
    return v_is_null
      or jsonb_typeof(p_value) = 'number'
      or (jsonb_typeof(p_value) = 'string' and length(p_value #>> '{}') between 1 and 60);
  elsif p_key in ('no','code','pic','bp02','location','brand','source','msPlan','msActual','msApproved','msStatus','ssPlan','ssActual','ssApproved','poPlan','poActual','startPlan','prodPlan','shipPlan','arrPlan','arrActual','unit') then
    return v_is_null
      or (jsonb_typeof(p_value) = 'string' and length(p_value #>> '{}') between 0 and 200);
  elsif p_key in ('description','spec','procRemarks') then
    return v_is_null
      or (jsonb_typeof(p_value) = 'string' and length(p_value #>> '{}') between 0 and 2000);
  elsif p_key = 'mark' then
    return v_is_null
      or (jsonb_typeof(p_value) = 'string' and (p_value #>> '{}') in ('', 'omit', 'done', 'tracking'));
  elsif p_key in ('image','sample') then
    return v_is_null
      or (
        jsonb_typeof(p_value) = 'array'
        and jsonb_array_length(p_value) <= 10
        and not exists (
          select 1
          from jsonb_array_elements(p_value) as el(e)
          where jsonb_typeof(el.e) <> 'string'
             or (el.e #>> '{}') like '%..%'
             or not (
               (el.e #>> '{}') ~ '^[a-f0-9]{1,64}\.(webp|png|jpg|jpeg)$'
               or (el.e #>> '{}') ~ '^storage:[a-zA-Z0-9._/-]{1,200}$'
             )
        )
      );
  elsif p_key = 'batches' then
    return v_is_null
      or (
        jsonb_typeof(p_value) = 'array'
        and jsonb_array_length(p_value) between 1 and 12
        and not exists (
          select 1
          from jsonb_array_elements(p_value) as el(e)
          where jsonb_typeof(el.e) <> 'object'
             or not (el.e ? 'id')
             or exists (
               select 1
               from jsonb_each(el.e) as kv(k, v)
               where kv.k not in ('id','qty','startPlan','start','madePlan','made','shipPlan','ship','arrPlan','arr')
                  or (kv.k = 'qty' and jsonb_typeof(kv.v) <> 'number')
                  or (kv.k <> 'qty' and (jsonb_typeof(kv.v) <> 'string' or length(kv.v #>> '{}') not between 1 and 40))
             )
        )
      );
  else
    return false;
  end if;
end $$;
revoke all on function kw_private.mat_valid_field(text, jsonb) from public, anon, authenticated;

-- Include `log_ids` so delta loads drop log rows deleted by revert or weekly reset.
create or replace function kw_private.mat_load(p_package text, p_items_since timestamptz, p_remarks_since timestamptz)
  returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_week date;
  v_items jsonb;
  v_remarks jsonb;
  v_log jsonb;
  v_log_ids jsonb;
  v_people jsonb;
begin
  if not public.kw_mat_access() then raise exception 'Not found' using errcode='42501'; end if;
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
      union
      select x.item_id, x.team, x.week_start, x.body, x.updated_at, x.updated_by
        from (
          select r.*, row_number() over (partition by r.item_id, r.team order by r.week_start desc) as n
            from public.kw_mat_remarks r
            join public.kw_mat_items i on i.id = r.item_id
            where i.package = p_package and not i.hidden and r.body <> ''
        ) x
        where x.n <= 3
    ) r
    where p_remarks_since is null or r.updated_at > p_remarks_since;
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
  return jsonb_build_object('week', v_week, 'now', now(), 'items', v_items, 'remarks', v_remarks, 'log', v_log, 'log_ids', v_log_ids, 'people', v_people);
end $$;

-- Revert one activity entry cleanly: restores its `before` values and removes the entry without logging a second change.
create or replace function kw_private.mat_revert_log(p_log_id bigint)
  returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_log kw_private.mat_log;
  v_week date := kw_private.mat_week();
  v_key text;
  v_val jsonb;
  v_del text[] := array[]::text[];
  v_set jsonb := '{}'::jsonb;
  v_edits jsonb;
  v_team text;
  v_rweek date;
  v_body text;
  v_at timestamptz := now();
begin
  if not public.kw_mat_access() then raise exception 'Not found' using errcode='42501'; end if;
  select * into v_log from kw_private.mat_log where id = p_log_id for update;
  if not found then raise exception 'Activity entry not found' using errcode='P0002'; end if;
  if v_log.before is null then raise exception 'This change cannot be undone' using errcode='22023'; end if;

  if v_log.kind = 'fields' then
    for v_key, v_val in select key, value from jsonb_each(v_log.before) loop
      if not kw_private.mat_valid_field(v_key, v_val) then
        raise exception 'Invalid field or value' using errcode='22023';
      end if;
      if v_val is null or jsonb_typeof(v_val) = 'null' then
        v_del := array_append(v_del, v_key);
      else
        v_set := v_set || jsonb_build_object(v_key, v_val);
      end if;
    end loop;
    update public.kw_mat_items
      set edits = (edits - v_del) || v_set,
          updated_at = now(),
          updated_by = auth.uid()
      where id = v_log.item_id and kind = 'item' and not hidden
      returning edits, updated_at into v_edits, v_at;
    if not found then raise exception 'Item not found' using errcode='P0002'; end if;
    delete from kw_private.mat_log where id = p_log_id;
    return jsonb_build_object('deleted_log_id', p_log_id, 'item_id', v_log.item_id, 'kind', 'fields', 'edits', v_edits, 'updated_at', v_at);
  elsif v_log.kind = 'remark' then
    v_team := v_log.before ->> 'team';
    v_rweek := (v_log.before ->> 'week')::date;
    v_body := coalesce(btrim(v_log.before ->> 'body'), '');
    if v_team is null or v_team not in ('pm','purchase') then raise exception 'Invalid team' using errcode='22023'; end if;
    if v_rweek is distinct from v_week then raise exception 'Only this week''s note can be undone' using errcode='22023'; end if;
    insert into public.kw_mat_remarks as r (item_id, team, week_start, body, updated_at, updated_by)
      values (v_log.item_id, v_team, v_rweek, v_body, now(), auth.uid())
      on conflict (item_id, team, week_start)
      do update set body = excluded.body, updated_at = excluded.updated_at, updated_by = excluded.updated_by
      returning r.updated_at into v_at;
    update public.kw_mat_items set updated_at = now(), updated_by = auth.uid() where id = v_log.item_id;
    delete from kw_private.mat_log where id = p_log_id;
    return jsonb_build_object('deleted_log_id', p_log_id, 'item_id', v_log.item_id, 'kind', 'remark',
      'team', v_team, 'week', v_rweek, 'body', v_body, 'updated_at', v_at);
  else
    raise exception 'Unsupported log kind' using errcode='22023';
  end if;
end $$;
revoke all on function kw_private.mat_revert_log(bigint) from public, anon;
grant execute on function kw_private.mat_revert_log(bigint) to authenticated;

create or replace function public.kw_mat_revert_log(p_log_id bigint)
  returns jsonb language sql security invoker set search_path='' as $$
  select kw_private.mat_revert_log(p_log_id)
$$;
revoke all on function public.kw_mat_revert_log(bigint) from public, anon;
grant execute on function public.kw_mat_revert_log(bigint) to authenticated;

-- Revert all edits and notes made this reporting week on one sheet back to their start-of-week values.
create or replace function kw_private.mat_reset_week(p_package text, p_sheet text)
  returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_week date := kw_private.mat_week();
  v_week_start_ts timestamptz := (v_week::timestamp at time zone 'Asia/Phnom_Penh');
  v_items_count int := 0;
  v_remarks_count int := 0;
  v_logs_count int := 0;
begin
  if not public.kw_mat_access() then raise exception 'Not found' using errcode='42501'; end if;
  if p_package is null or p_package not in ('bp03','bp04') then raise exception 'Invalid package' using errcode='22023'; end if;
  if p_sheet is null or p_sheet not in ('id','mep') then raise exception 'Invalid sheet' using errcode='22023'; end if;

  update public.kw_mat_items
    set edits = coalesce(week_edits, '{}'::jsonb),
        changed_week = null,
        week_edits = null,
        updated_at = now(),
        updated_by = auth.uid()
    where package = p_package
      and sheet = p_sheet
      and kind = 'item'
      and not hidden
      and changed_week = v_week;
  get diagnostics v_items_count = row_count;

  update public.kw_mat_remarks r
    set body = '',
        updated_at = now(),
        updated_by = auth.uid()
    from public.kw_mat_items i
    where r.item_id = i.id
      and i.package = p_package
      and i.sheet = p_sheet
      and i.kind = 'item'
      and not i.hidden
      and r.week_start = v_week
      and r.body <> '';
  get diagnostics v_remarks_count = row_count;

  delete from kw_private.mat_log l
    using public.kw_mat_items i
    where l.item_id = i.id
      and i.package = p_package
      and i.sheet = p_sheet
      and l.at >= v_week_start_ts;
  get diagnostics v_logs_count = row_count;

  return jsonb_build_object(
    'week', v_week,
    'reset_items', v_items_count,
    'reset_remarks', v_remarks_count,
    'deleted_logs', v_logs_count
  );
end $$;
revoke all on function kw_private.mat_reset_week(text, text) from public, anon;
grant execute on function kw_private.mat_reset_week(text, text) to authenticated;

create or replace function public.kw_mat_reset_week(p_package text, p_sheet text)
  returns jsonb language sql security invoker set search_path='' as $$
  select kw_private.mat_reset_week(p_package, p_sheet)
$$;
revoke all on function public.kw_mat_reset_week(text, text) from public, anon;
grant execute on function public.kw_mat_reset_week(text, text) to authenticated;

-- Add a new material item into a chosen section (or at the end of the sheet), keeping section ranges aligned.
create or replace function kw_private.mat_add_item(
  p_package text,
  p_sheet text,
  p_section_id text,
  p_cols jsonb,
  p_total jsonb default null
)
  returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_key text;
  v_val jsonb;
  v_cols jsonb := '{}'::jsonb;
  v_desc text;
  v_total jsonb;
  v_cells jsonb;
  v_sec_pos int;
  v_sec_end int;
  v_next_sec_pos int;
  v_insert_pos int;
  v_id text;
  v_row public.kw_mat_items;
  v_log jsonb;
begin
  if not public.kw_mat_access() then raise exception 'Not found' using errcode='42501'; end if;
  if p_package is null or p_package not in ('bp03','bp04') then raise exception 'Invalid package' using errcode='22023'; end if;
  if p_sheet is null or p_sheet not in ('id','mep') then raise exception 'Invalid sheet' using errcode='22023'; end if;
  if p_cols is null or jsonb_typeof(p_cols) <> 'object' then raise exception 'Invalid material details' using errcode='22023'; end if;

  for v_key, v_val in select key, value from jsonb_each(p_cols) loop
    if v_key not in ('no','code','description','pic','bp02','location','spec','brand','source','unit','msPlan','poPlan','arrPlan','msStatus') then
      raise exception 'Invalid field %', v_key using errcode='22023';
    end if;
    if p_sheet = 'mep' and v_key = 'pic' then continue; end if;
    if v_val is null or jsonb_typeof(v_val) = 'null' then continue; end if;
    if not kw_private.mat_valid_field(v_key, v_val) then
      raise exception 'Invalid value for %', v_key using errcode='22023';
    end if;
    if btrim(v_val #>> '{}') <> '' then
      v_cols := v_cols || jsonb_build_object(v_key, to_jsonb(btrim(v_val #>> '{}')));
    end if;
  end loop;

  v_desc := coalesce(v_cols ->> 'description', '');
  if length(v_desc) = 0 then raise exception 'Description is required' using errcode='22023'; end if;
  if not (v_cols ? 'msStatus') then
    v_cols := v_cols || jsonb_build_object('msStatus', 'Not Yet Submit');
  end if;

  if p_total is null or jsonb_typeof(p_total) = 'null' then
    v_total := 'null'::jsonb;
  elsif jsonb_typeof(p_total) = 'number' then
    if (p_total #>> '{}')::numeric < 0 then raise exception 'Quantity cannot be negative' using errcode='22023'; end if;
    v_total := p_total;
  elsif jsonb_typeof(p_total) = 'string' and length(btrim(p_total #>> '{}')) between 1 and 60 then
    v_total := to_jsonb(btrim(p_total #>> '{}'));
  else
    raise exception 'Invalid quantity' using errcode='22023';
  end if;

  v_cells := jsonb_build_object(
    'total', jsonb_build_object('v', v_total),
    'po', jsonb_build_object('v', 0),
    'shd', jsonb_build_object('v', 0),
    'onsite', jsonb_build_object('v', 0),
    'production', jsonb_build_object('v', 0),
    'shipping', jsonb_build_object('v', 0),
    'remaining', jsonb_build_object('f', 'totalMinusOnsite'),
    'notYetPo', jsonb_build_object('f', 'notYetPo'),
    'placed', jsonb_build_object('f', 'placedPoOverTotal'),
    'waiting', jsonb_build_object('f', 'waiting'),
    'arrived', jsonb_build_object('f', 'arrived')
  );

  -- Lock rows of this sheet while computing position and shifting section ranges.
  perform 1 from public.kw_mat_items where package = p_package and sheet = p_sheet for update;

  if p_section_id is not null and btrim(p_section_id) <> '' then
    select pos, (data ->> 'end')::int
      into v_sec_pos, v_sec_end
      from public.kw_mat_items
      where id = p_section_id and package = p_package and sheet = p_sheet and kind = 'section' and not hidden;
    if not found then raise exception 'Section not found' using errcode='P0002'; end if;

    if v_sec_end is null then
      select min(pos) into v_next_sec_pos
        from public.kw_mat_items
        where package = p_package and sheet = p_sheet and kind = 'section' and pos > v_sec_pos;
      if v_next_sec_pos is not null then
        v_sec_end := v_next_sec_pos - 1;
      else
        select coalesce(max(pos), v_sec_pos) into v_sec_end
          from public.kw_mat_items
          where package = p_package and sheet = p_sheet;
      end if;
    end if;

    v_insert_pos := v_sec_end + 1;

    update public.kw_mat_items
      set pos = pos + 1, updated_at = now()
      where package = p_package and sheet = p_sheet and pos >= v_insert_pos;

    update public.kw_mat_items
      set data = jsonb_set(data, '{end}', to_jsonb(((data ->> 'end')::int) + 1)),
          updated_at = now()
      where package = p_package
        and sheet = p_sheet
        and kind = 'section'
        and data ? 'end'
        and (data ->> 'end')::int >= v_sec_end;
  else
    select coalesce(max(pos), 0) + 1 into v_insert_pos
      from public.kw_mat_items
      where package = p_package and sheet = p_sheet;
  end if;

  v_id := p_package || '-' || p_sheet || '-app-' || replace(gen_random_uuid()::text, '-', '');
  insert into public.kw_mat_items (id, package, sheet, pos, kind, data, edits, updated_at, updated_by)
    values (
      v_id, p_package, p_sheet, v_insert_pos, 'item',
      jsonb_build_object('cols', v_cols, 'cells', v_cells),
      '{}'::jsonb, now(), auth.uid()
    )
    returning * into v_row;

  v_log := kw_private.mat_log_write(
    v_id, 'fields',
    jsonb_build_object('_created', true, 'description', v_desc, 'code', coalesce(v_cols ->> 'code', '')),
    null
  );

  return jsonb_build_object(
    'item', jsonb_build_object(
      'id', v_row.id, 'sheet', v_row.sheet, 'pos', v_row.pos, 'kind', v_row.kind,
      'data', v_row.data, 'edits', v_row.edits, 'changed_week', v_row.changed_week, 'week_edits', v_row.week_edits,
      'updated_at', v_row.updated_at, 'updated_by', v_row.updated_by
    ),
    'log', v_log
  );
end $$;
revoke all on function kw_private.mat_add_item(text, text, text, jsonb, jsonb) from public, anon;
grant execute on function kw_private.mat_add_item(text, text, text, jsonb, jsonb) to authenticated;

create or replace function public.kw_mat_add_item(
  p_package text,
  p_sheet text,
  p_section_id text,
  p_cols jsonb,
  p_total jsonb default null
)
  returns jsonb language sql security invoker set search_path='' as $$
  select kw_private.mat_add_item(p_package, p_sheet, p_section_id, p_cols, p_total)
$$;
revoke all on function public.kw_mat_add_item(text, text, text, jsonb, jsonb) from public, anon;
grant execute on function public.kw_mat_add_item(text, text, text, jsonb, jsonb) to authenticated;
