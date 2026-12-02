-- D-103: a change that puts a value back to what it was before nets out of the activity log instead of adding a row.
-- Omit then Restore, a status moved and moved back, a note written and cleared: the earlier entries for that value are
-- trimmed (or deleted when nothing is left in them) and the new one is not written. Activity only lists changes that can
-- still be undone.
create or replace function kw_private.mat_log_write(p_id text, p_kind text, p_detail jsonb, p_before jsonb)
  returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_row kw_private.mat_log;
  v_detail jsonb := coalesce(p_detail, '{}'::jsonb);
  v_before jsonb := p_before;
  v_since timestamptz := now() - interval '14 days';
  v_key text;
  v_new jsonb;
  v_hit bigint;
  v_body text;
  v_touched bigint[] := array[]::bigint[];
  v_deleted jsonb := '[]'::jsonb;
  v_updated jsonb := '[]'::jsonb;
  v_net jsonb;
begin
  if p_kind = 'fields' and v_before is not null and not (v_detail ? '_created') then
    for v_key in select jsonb_object_keys(coalesce(p_detail, '{}'::jsonb)) loop
      v_new := coalesce(v_detail -> v_key, 'null'::jsonb);
      if coalesce(v_before -> v_key, 'null'::jsonb) = v_new then
        -- Set to the value it already had: nothing to log for this key.
        v_detail := v_detail - v_key; v_before := v_before - v_key;
        continue;
      end if;
      -- The newest earlier change to this key that started from the value set now: from it on, every change to the key nets out.
      select l.id into v_hit from kw_private.mat_log l
        where l.item_id = p_id and l.kind = 'fields' and l.at > v_since
          and l.before ? v_key and not (l.detail ? '_created')
          and coalesce(l.before -> v_key, 'null'::jsonb) = v_new
        order by l.id desc limit 1;
      if v_hit is not null then
        with t as (
          update kw_private.mat_log l set detail = l.detail - v_key, before = l.before - v_key
            where l.item_id = p_id and l.kind = 'fields' and l.id >= v_hit
              and l.before ? v_key and not (l.detail ? '_created')
            returning l.id
        )
        select v_touched || coalesce(array_agg(t.id), array[]::bigint[]) into v_touched from t;
        v_detail := v_detail - v_key; v_before := v_before - v_key;
      end if;
    end loop;
    -- Entries with nothing left in them go; the rest are returned trimmed so the client can update its copy.
    with d as (
      delete from kw_private.mat_log l where l.id = any(v_touched) and l.detail = '{}'::jsonb returning l.id
    )
    select coalesce(jsonb_agg(d.id), '[]'::jsonb) into v_deleted from d;
    select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'detail', l.detail, 'before', l.before)), '[]'::jsonb)
      into v_updated from kw_private.mat_log l where l.id = any(v_touched);
    if v_detail = '{}'::jsonb then
      return jsonb_build_object('skipped', true, 'net', jsonb_build_object('deleted', v_deleted, 'updated', v_updated));
    end if;
  elsif p_kind = 'remark' and v_before is not null then
    -- The note as saved (the log keeps only its first 160 characters).
    select r.body into v_body from public.kw_mat_remarks r
      where r.item_id = p_id and r.team = v_before ->> 'team' and r.week_start = (v_before ->> 'week')::date;
    v_body := coalesce(v_body, '');
    if coalesce(v_before ->> 'body', '') = v_body then
      return jsonb_build_object('skipped', true, 'net', jsonb_build_object('deleted', '[]'::jsonb, 'updated', '[]'::jsonb));
    end if;
    select l.id into v_hit from kw_private.mat_log l
      where l.item_id = p_id and l.kind = 'remark' and l.at > v_since
        and l.before ->> 'team' = v_before ->> 'team' and l.before ->> 'week' = v_before ->> 'week'
        and coalesce(l.before ->> 'body', '') = v_body
      order by l.id desc limit 1;
    if v_hit is not null then
      with d as (
        delete from kw_private.mat_log l
          where l.item_id = p_id and l.kind = 'remark' and l.id >= v_hit
            and l.before ->> 'team' = v_before ->> 'team' and l.before ->> 'week' = v_before ->> 'week'
          returning l.id
      )
      select coalesce(jsonb_agg(d.id), '[]'::jsonb) into v_deleted from d;
      return jsonb_build_object('skipped', true, 'net', jsonb_build_object('deleted', v_deleted, 'updated', '[]'::jsonb));
    end if;
  end if;

  insert into kw_private.mat_log (item_id, package, actor, kind, detail, before)
    select p_id, i.package, auth.uid(), p_kind, v_detail, v_before
    from public.kw_mat_items i where i.id = p_id
    returning * into v_row;
  -- Two-week retention (D-80).
  delete from kw_private.mat_log where package = v_row.package and at < now() - interval '14 days';
  v_net := jsonb_build_object(
    'id', v_row.id, 'item_id', v_row.item_id, 'at', v_row.at, 'by', v_row.actor,
    'by_name', kw_private.mat_person_name(v_row.actor), 'kind', v_row.kind, 'detail', v_row.detail, 'before', v_row.before
  );
  if jsonb_array_length(v_deleted) + jsonb_array_length(v_updated) > 0 then
    v_net := v_net || jsonb_build_object('net', jsonb_build_object('deleted', v_deleted, 'updated', v_updated));
  end if;
  return v_net;
end $$;
revoke all on function kw_private.mat_log_write(text, text, jsonb, jsonb) from public, anon, authenticated;
