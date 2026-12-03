-- D-124: BP02 joins the material list, and the list opens to every signed-in @singbuild.com account, the same people who
-- use Update Progress. It was limited to the two accounts in kw_private.mat_admins (D-38); that table is left in place,
-- unused, so going back is one function.

alter table public.kw_mat_items drop constraint kw_mat_items_package_check;
alter table public.kw_mat_items add constraint kw_mat_items_package_check check (package in ('bp02', 'bp03', 'bp04'));

-- Every material list policy, storage policy and RPC asks this one function (through public.kw_mat_access).
create or replace function kw_private.mat_access() returns boolean
  language sql stable security definer set search_path='' as $$
  select auth.uid() is not null and kw_private.kw_staff()
$$;

-- Three setters list the packages they accept. Their bodies are long and otherwise unchanged, so the list is rewritten in
-- place; the migration stops if one of them no longer reads as expected.
do $$
declare
  v_fn regprocedure;
  v_def text;
begin
  foreach v_fn in array array[
    'kw_private.mat_add_item(text,text,text,jsonb,jsonb)'::regprocedure,
    'kw_private.mat_add_section(text,text,text,text,text)'::regprocedure,
    'kw_private.mat_reset_week(text,text)'::regprocedure
  ] loop
    v_def := pg_get_functiondef(v_fn);
    if position('(''bp03'',''bp04'')' in v_def) = 0 then
      raise exception '% does not list the packages as expected', v_fn;
    end if;
    execute replace(v_def, '(''bp03'',''bp04'')', '(''bp02'',''bp03'',''bp04'')');
  end loop;
end $$;
