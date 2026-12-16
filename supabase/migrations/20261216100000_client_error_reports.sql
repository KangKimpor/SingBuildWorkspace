-- D-146: Client crash/error observability for signed-in staff (Supabase Free Plan friendly).
-- Stores sanitized client error reports in kw_private.client_errors (not exposed via public REST)
-- and accepts writes through a rate-friendly, length-capped RPC with automatic 30-day retention pruning.

create table if not exists kw_private.client_errors (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  user_id uuid not null,
  user_email text,
  kind text not null check (kind in ('react', 'error', 'unhandledrejection')),
  message text not null,
  stack text,
  route text not null,
  release text not null,
  context jsonb not null default '{}'::jsonb
);

create index if not exists client_errors_created_at_idx on kw_private.client_errors (created_at desc);

revoke all on table kw_private.client_errors from public, anon, authenticated;

create or replace function kw_private.report_client_error(
  p_kind text,
  p_message text,
  p_stack text default null,
  p_route text default '/',
  p_release text default '',
  p_context jsonb default '{}'::jsonb
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_kind text := lower(btrim(coalesce(p_kind, 'error')));
  v_message text := left(btrim(coalesce(p_message, '')), 500);
  v_stack text := nullif(left(coalesce(p_stack, ''), 2500), '');
  v_route text := left(btrim(coalesce(p_route, '/')), 300);
  v_release text := left(btrim(coalesce(p_release, '')), 80);
  v_context jsonb := case
    when p_context is not null and jsonb_typeof(p_context) = 'object' and length(p_context::text) <= 2000
      then p_context
    else '{}'::jsonb
  end;
begin
  if auth.uid() is null or not kw_private.kw_staff() then
    raise exception 'Not found' using errcode = '42501';
  end if;
  if v_kind not in ('react', 'error', 'unhandledrejection') then
    v_kind := 'error';
  end if;
  if v_message = '' then
    return;
  end if;

  insert into kw_private.client_errors (user_id, user_email, kind, message, stack, route, release, context)
  values (
    auth.uid(),
    lower(coalesce(auth.jwt()->>'email', '')),
    v_kind,
    v_message,
    v_stack,
    v_route,
    v_release,
    v_context
  );

  -- Keep table small on the Supabase Free Plan by pruning reports older than 30 days.
  delete from kw_private.client_errors
  where created_at < now() - interval '30 days';
end $$;

revoke all on function kw_private.report_client_error(text, text, text, text, text, jsonb) from public, anon;
grant execute on function kw_private.report_client_error(text, text, text, text, text, jsonb) to authenticated;

create or replace function public.kw_report_client_error(
  p_kind text,
  p_message text,
  p_stack text default null,
  p_route text default '/',
  p_release text default '',
  p_context jsonb default '{}'::jsonb
) returns void
language sql security invoker set search_path = '' as $$
  select kw_private.report_client_error(p_kind, p_message, p_stack, p_route, p_release, p_context)
$$;

revoke all on function public.kw_report_client_error(text, text, text, text, text, jsonb) from public, anon;
grant execute on function public.kw_report_client_error(text, text, text, text, text, jsonb) to authenticated;
