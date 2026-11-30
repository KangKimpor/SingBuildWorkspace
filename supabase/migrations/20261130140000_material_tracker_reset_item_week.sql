-- Material tracker (D-101): per-item weekly reset RPC.
-- Reverts one material's edits and notes from the current reporting week back to its start-of-week values
-- and clears that item's activity rows from this week without logging a new change.

create or replace function kw_private.mat_reset_item_week(p_id text)
  returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_week date := kw_private.mat_week();
  v_week_start_ts timestamptz := (v_week::timestamp at time zone 'Asia/Phnom_Penh');
  v_edits jsonb;
  v_at timestamptz := now();
  v_remarks_count int := 0;
  v_logs_count int := 0;
begin
  if not public.kw_mat_access() then raise exception 'Not found' using errcode='42501'; end if;

  update public.kw_mat_items
    set edits = case when changed_week = v_week then coalesce(week_edits, '{}'::jsonb) else edits end,
        changed_week = case when changed_week = v_week then null else changed_week end,
        week_edits = case when changed_week = v_week then null else week_edits end,
        updated_at = now(),
        updated_by = auth.uid()
    where id = p_id and kind = 'item' and not hidden
    returning edits, updated_at into v_edits, v_at;
  if not found then raise exception 'Item not found' using errcode='P0002'; end if;

  update public.kw_mat_remarks
    set body = '',
        updated_at = now(),
        updated_by = auth.uid()
    where item_id = p_id
      and week_start = v_week
      and body <> '';
  get diagnostics v_remarks_count = row_count;

  delete from kw_private.mat_log
    where item_id = p_id
      and at >= v_week_start_ts;
  get diagnostics v_logs_count = row_count;

  return jsonb_build_object(
    'item_id', p_id,
    'week', v_week,
    'edits', v_edits,
    'updated_at', v_at,
    'reset_remarks', v_remarks_count,
    'deleted_logs', v_logs_count
  );
end $$;
revoke all on function kw_private.mat_reset_item_week(text) from public, anon;
grant execute on function kw_private.mat_reset_item_week(text) to authenticated;

create or replace function public.kw_mat_reset_item_week(p_id text)
  returns jsonb language sql security invoker set search_path='' as $$
  select kw_private.mat_reset_item_week(p_id)
$$;
revoke all on function public.kw_mat_reset_item_week(text) from public, anon;
grant execute on function public.kw_mat_reset_item_week(text) to authenticated;
