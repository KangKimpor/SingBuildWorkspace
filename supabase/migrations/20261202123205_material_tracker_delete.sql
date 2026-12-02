-- D-113: delete a material. Only items: sections, locations and material categories cannot be deleted.
-- Deleting hides the row (`hidden`, as D-60 did for COMMONLY MATERIALS USES), so nothing is destroyed and it can be
-- brought back in the database. Every read and write already skips hidden rows.

create or replace function kw_private.mat_delete_item(p_id text)
  returns void language plpgsql security definer set search_path='' as $$
begin
  if not public.kw_mat_access() then raise exception 'Not found' using errcode='42501'; end if;
  update public.kw_mat_items
    set hidden = true, updated_at = now(), updated_by = auth.uid()
    where id = p_id and kind = 'item' and sheet in ('id', 'mep') and not hidden;
  if not found then raise exception 'This material no longer exists' using errcode='P0002'; end if;
end $$;
revoke all on function kw_private.mat_delete_item(text) from public, anon;
grant execute on function kw_private.mat_delete_item(text) to authenticated;

create or replace function public.kw_mat_delete_item(p_id text)
  returns void language sql security invoker set search_path='' as $$
  select kw_private.mat_delete_item(p_id)
$$;
revoke all on function public.kw_mat_delete_item(text) from public, anon;
grant execute on function public.kw_mat_delete_item(text) to authenticated;

-- Rows hidden since the client's last load, so an open or cached list drops them too. A first load sends nothing: it never
-- receives hidden rows in the first place. Ids only.
create or replace function kw_private.mat_removed(p_package text, p_since timestamptz)
  returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if not public.kw_mat_access() then raise exception 'Not found' using errcode='42501'; end if;
  if p_since is null then return '[]'::jsonb; end if;
  return (select coalesce(jsonb_agg(i.id), '[]'::jsonb) from public.kw_mat_items i
    where i.package = p_package and i.hidden and i.updated_at > p_since);
end $$;
revoke all on function kw_private.mat_removed(text, timestamptz) from public, anon;
grant execute on function kw_private.mat_removed(text, timestamptz) to authenticated;

create or replace function public.kw_mat_load(p_package text, p_items_since timestamptz default null, p_remarks_since timestamptz default null)
  returns jsonb language sql security invoker set search_path='' as $$
  select kw_private.mat_load(p_package, p_items_since, p_remarks_since)
    || jsonb_build_object('removed', kw_private.mat_removed(p_package, p_items_since))
$$;
