-- Material tracker: add locations and material categories separately, and fix nested section range shifting (D-110).

-- 1. Fix `kw_private.mat_add_item` so inserting into a parent section does not widen its last child section's `end`.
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
  v_sec_level int;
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
    select pos, (data ->> 'end')::int, coalesce((data ->> 'level')::int, 0)
      into v_sec_pos, v_sec_end, v_sec_level
      from public.kw_mat_items
      where id = p_section_id and package = p_package and sheet = p_sheet and kind = 'section' and not hidden;
    if not found then raise exception 'Section not found' using errcode='P0002'; end if;

    if v_sec_end is null then
      select min(pos) into v_next_sec_pos
        from public.kw_mat_items
        where package = p_package
          and sheet = p_sheet
          and kind = 'section'
          and pos > v_sec_pos
          and coalesce((data ->> 'level')::int, 0) <= v_sec_level;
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
        and (
          (pos <= v_sec_pos and (data ->> 'end')::int >= v_sec_end)
          or (pos > v_insert_pos and (data ->> 'end')::int >= v_insert_pos)
        );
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

-- 2. Add a new section, location, or material category inside a chosen parent section (or at the end of the sheet).
create or replace function kw_private.mat_add_section(
  p_package text,
  p_sheet text,
  p_parent_id text,
  p_name text,
  p_no text default null
)
  returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_name text;
  v_no text;
  v_cols jsonb;
  v_parent_pos int;
  v_parent_end int;
  v_parent_level int;
  v_next_sec_pos int;
  v_insert_pos int;
  v_level int;
  v_id text;
  v_row public.kw_mat_items;
begin
  if not public.kw_mat_access() then raise exception 'Not found' using errcode='42501'; end if;
  if p_package is null or p_package not in ('bp03','bp04') then raise exception 'Invalid package' using errcode='22023'; end if;
  if p_sheet is null or p_sheet not in ('id','mep') then raise exception 'Invalid sheet' using errcode='22023'; end if;

  v_name := btrim(coalesce(p_name, ''));
  if length(v_name) = 0 or length(v_name) > 200 then
    raise exception 'Section name is required (max 200 characters)' using errcode='22023';
  end if;
  v_no := btrim(coalesce(p_no, ''));
  if length(v_no) > 60 then
    raise exception 'Section number is too long (max 60 characters)' using errcode='22023';
  end if;

  v_cols := jsonb_build_object('description', v_name);
  if length(v_no) > 0 then
    v_cols := v_cols || jsonb_build_object('no', v_no);
  end if;

  -- Lock rows of this sheet while computing position and shifting section ranges.
  perform 1 from public.kw_mat_items where package = p_package and sheet = p_sheet for update;

  if p_parent_id is not null and btrim(p_parent_id) <> '' then
    select pos, (data ->> 'end')::int, coalesce((data ->> 'level')::int, 0)
      into v_parent_pos, v_parent_end, v_parent_level
      from public.kw_mat_items
      where id = p_parent_id and package = p_package and sheet = p_sheet and kind = 'section' and not hidden;
    if not found then raise exception 'Parent section not found' using errcode='P0002'; end if;
    if v_parent_level >= 3 then
      raise exception 'Maximum section nesting depth reached' using errcode='22023';
    end if;

    if v_parent_end is null then
      select min(pos) into v_next_sec_pos
        from public.kw_mat_items
        where package = p_package
          and sheet = p_sheet
          and kind = 'section'
          and pos > v_parent_pos
          and coalesce((data ->> 'level')::int, 0) <= v_parent_level;
      if v_next_sec_pos is not null then
        v_parent_end := v_next_sec_pos - 1;
      else
        select coalesce(max(pos), v_parent_pos) into v_parent_end
          from public.kw_mat_items
          where package = p_package and sheet = p_sheet;
      end if;
    end if;

    v_insert_pos := v_parent_end + 1;
    v_level := v_parent_level + 1;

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
        and (
          (pos <= v_parent_pos and (data ->> 'end')::int >= v_parent_end)
          or (pos > v_insert_pos and (data ->> 'end')::int >= v_insert_pos)
        );
  else
    select coalesce(max(pos), 0) + 1 into v_insert_pos
      from public.kw_mat_items
      where package = p_package and sheet = p_sheet;
    v_level := 0;
  end if;

  v_id := p_package || '-' || p_sheet || '-sec-' || replace(gen_random_uuid()::text, '-', '');
  insert into public.kw_mat_items (id, package, sheet, pos, kind, data, edits, updated_at, updated_by)
    values (
      v_id, p_package, p_sheet, v_insert_pos, 'section',
      jsonb_build_object('cols', v_cols, 'cells', '{}'::jsonb, 'level', v_level, 'end', v_insert_pos),
      '{}'::jsonb, now(), auth.uid()
    )
    returning * into v_row;

  return jsonb_build_object(
    'section', jsonb_build_object(
      'id', v_row.id, 'sheet', v_row.sheet, 'pos', v_row.pos, 'kind', v_row.kind,
      'data', v_row.data, 'edits', v_row.edits, 'changed_week', v_row.changed_week, 'week_edits', v_row.week_edits,
      'updated_at', v_row.updated_at, 'updated_by', v_row.updated_by
    )
  );
end $$;
revoke all on function kw_private.mat_add_section(text, text, text, text, text) from public, anon;
grant execute on function kw_private.mat_add_section(text, text, text, text, text) to authenticated;

create or replace function public.kw_mat_add_section(
  p_package text,
  p_sheet text,
  p_parent_id text,
  p_name text,
  p_no text default null
)
  returns jsonb language sql security invoker set search_path='' as $$
  select kw_private.mat_add_section(p_package, p_sheet, p_parent_id, p_name, p_no)
$$;
revoke all on function public.kw_mat_add_section(text, text, text, text, text) from public, anon;
grant execute on function public.kw_mat_add_section(text, text, text, text, text) to authenticated;
