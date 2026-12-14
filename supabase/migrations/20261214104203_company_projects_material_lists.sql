-- D-141: company projects can be added from the app, starting with a Material List and no Project Progress, and the first one,
-- Chamkarmon Mixed Use Building, is added with its tender-drawing material list (sheets ML01 and ML02, 14 Nov 2026).
--
-- A company project is still a kw_projects row of the company storage owner with data.nbcBp03 = true, so the staff read policy,
-- the Realtime topic and the sidebar treat it like BP02 to BP04. Two new data keys describe it:
--   progressTracking: false  the project has no BOQ yet, so the app shows only its Material List
--   materials: '<package>'   the kw_mat_items package of its material list (BP02 to BP04 keep theirs from the id, nbc-bp0N)

-- 1. Material list packages: BP02 to BP04, or the package a company project names.
create or replace function kw_private.mat_package_ok(p_package text) returns boolean
  language sql stable security definer set search_path='' as $$
  select p_package in ('bp02','bp03','bp04') or exists (
    select 1 from public.kw_projects where data->>'nbcBp03' = 'true' and data->>'materials' = p_package)
$$;
revoke all on function kw_private.mat_package_ok(text) from public, anon, authenticated;

alter table public.kw_mat_items drop constraint kw_mat_items_package_check;
alter table public.kw_mat_items add constraint kw_mat_items_package_check
  check (length(package) <= 40 and package ~ '^[a-z0-9]+(-[a-z0-9]+)*$');

-- The three setters that list the packages ask mat_package_ok instead. Their bodies are long and otherwise unchanged, so the
-- check is rewritten in place; the migration stops if one of them no longer reads as expected.
do $$
declare
  v_fn regprocedure;
  v_def text;
  v_old text := 'p_package not in (''bp02'',''bp03'',''bp04'')';
begin
  foreach v_fn in array array[
    'kw_private.mat_add_item(text,text,text,jsonb,jsonb)'::regprocedure,
    'kw_private.mat_add_section(text,text,text,text,text)'::regprocedure,
    'kw_private.mat_reset_week(text,text)'::regprocedure
  ] loop
    v_def := pg_get_functiondef(v_fn);
    if position(v_old in v_def) = 0 then
      raise exception '% does not list the packages as expected', v_fn;
    end if;
    execute replace(v_def, v_old, 'not kw_private.mat_package_ok(p_package)');
  end loop;
end $$;

-- 2. Add a company project (any signed-in staff account). Its id, which is also its material list package, comes from the
-- name: lower case letters and digits joined by hyphens, with -2, -3 … when taken.
create or replace function kw_private.nbc_add_project(p_name text, p_description text)
  returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_owner uuid;
  v_name text := btrim(coalesce(p_name, ''));
  v_description text := btrim(coalesce(p_description, ''));
  v_base text;
  v_id text;
  v_n int := 1;
  v_row public.kw_projects;
begin
  if auth.uid() is null or not kw_private.kw_staff() then raise exception 'Not found' using errcode='42501'; end if;
  if length(v_name) not between 1 and 120 then raise exception 'Project name is required (at most 120 characters)' using errcode='22023'; end if;
  if length(v_description) > 200 then raise exception 'Description is too long' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('nbc-initialization', 0));
  select distinct user_id into v_owner from public.kw_projects where data->>'nbcBp03' = 'true';
  if v_owner is null then raise exception 'Company projects are not set up' using errcode='P0002'; end if;

  v_base := left(btrim(regexp_replace(lower(v_name), '[^a-z0-9]+', '-', 'g'), '-'), 32);
  v_base := btrim(v_base, '-');
  if v_base = '' or v_base ~ '^(nbc-)?bp0[0-9]$' then v_base := 'project'; end if;
  v_id := v_base;
  while exists (select 1 from public.kw_projects where id = v_id)
     or exists (select 1 from public.kw_mat_items where package = v_id) loop
    v_n := v_n + 1;
    v_id := v_base || '-' || v_n;
  end loop;

  insert into public.kw_projects (id, user_id, data)
    values (v_id, v_owner, jsonb_build_object(
      'id', v_id, 'name', v_name, 'description', v_description, 'color', 'blue', 'status', 'Active', 'target', '',
      'nbcBp03', true, 'workspace', 'team', 'progress', 0, 'progressTracking', false, 'materials', v_id))
    returning * into v_row;
  return jsonb_build_object('id', v_row.id, 'updated_at', v_row.updated_at);
end $$;
revoke all on function kw_private.nbc_add_project(text, text) from public, anon;
grant execute on function kw_private.nbc_add_project(text, text) to authenticated;

create or replace function public.kw_nbc_add_project(p_name text, p_description text default '')
  returns jsonb language sql security invoker set search_path='' as $$
  select kw_private.nbc_add_project(p_name, p_description)
$$;
revoke all on function public.kw_nbc_add_project(text, text) from public, anon;
grant execute on function public.kw_nbc_add_project(text, text) to authenticated;

-- 3. Chamkarmon Mixed Use Building and its material list (scripts/chamkarmon-materials.py writes the item rows).
insert into public.kw_projects (id, user_id, data)
select 'chamkarmon', o.user_id, jsonb_build_object(
    'id', 'chamkarmon', 'name', 'Chamkarmon – Mixed Use Building', 'description', 'Tender drawings, 14 Nov 2026',
    'color', 'blue', 'status', 'Active', 'target', '', 'nbcBp03', true, 'workspace', 'team', 'progress', 0,
    'progressTracking', false, 'materials', 'chamkarmon')
  from (select distinct user_id from public.kw_projects where data->>'nbcBp03' = 'true') o
on conflict do nothing;

insert into public.kw_mat_items (id, package, sheet, pos, kind, data) values
('chamkarmon-id-0001', 'chamkarmon', 'id', 1, 'section', $mat${"cols": {"no": "1", "code": "Tile"}, "cells": {}, "level": 0, "end": 6}$mat$::jsonb),
('chamkarmon-id-0002', 'chamkarmon', 'id', 2, 'item', $mat${"cols": {"no": "1.1", "code": "TL-01", "description": "Floor Tile Light Gray (Matte)", "spec": "600MM x 600MM", "location": "Parking area, Balcony area, Terrace area", "msStatus": "Not Yet Submit"}, "cells": {"total": {"v": null}, "po": {"v": 0}, "shd": {"v": 0}, "onsite": {"v": 0}, "production": {"v": 0}, "shipping": {"v": 0}, "remaining": {"f": "totalMinusOnsite"}, "notYetPo": {"f": "notYetPo"}, "placed": {"f": "placedPoOverTotal"}, "waiting": {"f": "waiting"}, "arrived": {"f": "arrived"}}, "images": {"image": ["a756bf20d39ef8a4.webp"]}}$mat$::jsonb),
('chamkarmon-id-0003', 'chamkarmon', 'id', 3, 'item', $mat${"cols": {"no": "1.2", "code": "TL-02", "description": "Floor Tile Off-White color (Semi-Glossy)", "spec": "750MM x 1500MM", "location": "GF, 1F, 2F, 3F, 4F", "msStatus": "Not Yet Submit"}, "cells": {"total": {"v": null}, "po": {"v": 0}, "shd": {"v": 0}, "onsite": {"v": 0}, "production": {"v": 0}, "shipping": {"v": 0}, "remaining": {"f": "totalMinusOnsite"}, "notYetPo": {"f": "notYetPo"}, "placed": {"f": "placedPoOverTotal"}, "waiting": {"f": "waiting"}, "arrived": {"f": "arrived"}}, "images": {"image": ["c55600052fe8b1f8.webp"]}}$mat$::jsonb),
('chamkarmon-id-0004', 'chamkarmon', 'id', 4, 'item', $mat${"cols": {"no": "1.3", "code": "TL-03", "description": "Floor Tile Dark Gray Color (Semi-Glossy)", "spec": "750x1500mm", "location": "5F and 6F", "msStatus": "Not Yet Submit"}, "cells": {"total": {"v": null}, "po": {"v": 0}, "shd": {"v": 0}, "onsite": {"v": 0}, "production": {"v": 0}, "shipping": {"v": 0}, "remaining": {"f": "totalMinusOnsite"}, "notYetPo": {"f": "notYetPo"}, "placed": {"f": "placedPoOverTotal"}, "waiting": {"f": "waiting"}, "arrived": {"f": "arrived"}}, "images": {"image": ["55ca7d8980f2bdc8.webp"]}}$mat$::jsonb),
('chamkarmon-id-0005', 'chamkarmon', 'id', 5, 'item', $mat${"cols": {"no": "1.4", "code": "TL-04", "description": "Floor Tile Light Gray (Matte)", "spec": "600 x 1200MM", "location": "Bathroom area and 4F Bathroom", "msStatus": "Not Yet Submit"}, "cells": {"total": {"v": null}, "po": {"v": 0}, "shd": {"v": 0}, "onsite": {"v": 0}, "production": {"v": 0}, "shipping": {"v": 0}, "remaining": {"f": "totalMinusOnsite"}, "notYetPo": {"f": "notYetPo"}, "placed": {"f": "placedPoOverTotal"}, "waiting": {"f": "waiting"}, "arrived": {"f": "arrived"}}, "images": {"image": ["cd02bc747ce0ac40.webp"]}}$mat$::jsonb),
('chamkarmon-id-0006', 'chamkarmon', 'id', 6, 'item', $mat${"cols": {"no": "1.5", "code": "TL-05", "description": "Floor Tile Black Terrazzo (Matte)", "spec": "600 x 1200MM", "location": "Powder room area", "msStatus": "Not Yet Submit"}, "cells": {"total": {"v": null}, "po": {"v": 0}, "shd": {"v": 0}, "onsite": {"v": 0}, "production": {"v": 0}, "shipping": {"v": 0}, "remaining": {"f": "totalMinusOnsite"}, "notYetPo": {"f": "notYetPo"}, "placed": {"f": "placedPoOverTotal"}, "waiting": {"f": "waiting"}, "arrived": {"f": "arrived"}}, "images": {"image": ["0d7fd104d061044d.webp"]}}$mat$::jsonb),
('chamkarmon-id-0007', 'chamkarmon', 'id', 7, 'section', $mat${"cols": {"no": "2", "code": "Vinyl Flooring"}, "cells": {}, "level": 0, "end": 8}$mat$::jsonb),
('chamkarmon-id-0008', 'chamkarmon', 'id', 8, 'item', $mat${"cols": {"no": "2.1", "code": "FL-01", "description": "Vinyl Flooring", "spec": "1288x192x8mm", "location": "Bedroom area", "msStatus": "Not Yet Submit"}, "cells": {"total": {"v": null}, "po": {"v": 0}, "shd": {"v": 0}, "onsite": {"v": 0}, "production": {"v": 0}, "shipping": {"v": 0}, "remaining": {"f": "totalMinusOnsite"}, "notYetPo": {"f": "notYetPo"}, "placed": {"f": "placedPoOverTotal"}, "waiting": {"f": "waiting"}, "arrived": {"f": "arrived"}}, "images": {"image": ["04e1fd8e41021b01.webp"]}}$mat$::jsonb),
('chamkarmon-id-0009', 'chamkarmon', 'id', 9, 'section', $mat${"cols": {"no": "3", "code": "Paint"}, "cells": {}, "level": 0, "end": 12}$mat$::jsonb),
('chamkarmon-id-0010', 'chamkarmon', 'id', 10, 'item', $mat${"cols": {"no": "3.1", "code": "PA-01", "description": "Pearly White Color (Paint)", "location": "Exterior wall", "msStatus": "Not Yet Submit"}, "cells": {"total": {"v": null}, "po": {"v": 0}, "shd": {"v": 0}, "onsite": {"v": 0}, "production": {"v": 0}, "shipping": {"v": 0}, "remaining": {"f": "totalMinusOnsite"}, "notYetPo": {"f": "notYetPo"}, "placed": {"f": "placedPoOverTotal"}, "waiting": {"f": "waiting"}, "arrived": {"f": "arrived"}}, "images": {"image": ["b8fd4e9b6de774f1.webp"]}}$mat$::jsonb),
('chamkarmon-id-0011', 'chamkarmon', 'id', 11, 'item', $mat${"cols": {"no": "3.2", "code": "PA-02", "description": "Dark Gray Color (Paint)", "location": "Exterior wall", "msStatus": "Not Yet Submit"}, "cells": {"total": {"v": null}, "po": {"v": 0}, "shd": {"v": 0}, "onsite": {"v": 0}, "production": {"v": 0}, "shipping": {"v": 0}, "remaining": {"f": "totalMinusOnsite"}, "notYetPo": {"f": "notYetPo"}, "placed": {"f": "placedPoOverTotal"}, "waiting": {"f": "waiting"}, "arrived": {"f": "arrived"}}, "images": {"image": ["c8448f47b93e2539.webp"]}}$mat$::jsonb),
('chamkarmon-id-0012', 'chamkarmon', 'id', 12, 'item', $mat${"cols": {"no": "3.3", "code": "PA-03", "description": "White Color (Paint)", "location": "Interior wall", "msStatus": "Not Yet Submit"}, "cells": {"total": {"v": null}, "po": {"v": 0}, "shd": {"v": 0}, "onsite": {"v": 0}, "production": {"v": 0}, "shipping": {"v": 0}, "remaining": {"f": "totalMinusOnsite"}, "notYetPo": {"f": "notYetPo"}, "placed": {"f": "placedPoOverTotal"}, "waiting": {"f": "waiting"}, "arrived": {"f": "arrived"}}, "images": {"image": ["d6ba68d255990cf4.webp"]}}$mat$::jsonb),
('chamkarmon-id-0013', 'chamkarmon', 'id', 13, 'section', $mat${"cols": {"no": "4", "code": "Marble"}, "cells": {}, "level": 0, "end": 16}$mat$::jsonb),
('chamkarmon-id-0014', 'chamkarmon', 'id', 14, 'item', $mat${"cols": {"no": "4.1", "code": "MB-01", "description": "Marble", "spec": "Cut to size", "location": "Main entrance stair", "msStatus": "Not Yet Submit"}, "cells": {"total": {"v": null}, "po": {"v": 0}, "shd": {"v": 0}, "onsite": {"v": 0}, "production": {"v": 0}, "shipping": {"v": 0}, "remaining": {"f": "totalMinusOnsite"}, "notYetPo": {"f": "notYetPo"}, "placed": {"f": "placedPoOverTotal"}, "waiting": {"f": "waiting"}, "arrived": {"f": "arrived"}}, "images": {"image": ["45ab63689057eb4a.webp"]}}$mat$::jsonb),
('chamkarmon-id-0015', 'chamkarmon', 'id', 15, 'item', $mat${"cols": {"no": "4.2", "code": "MB-02", "description": "Marble", "spec": "Cut to size", "location": "Altar area", "msStatus": "Not Yet Submit"}, "cells": {"total": {"v": null}, "po": {"v": 0}, "shd": {"v": 0}, "onsite": {"v": 0}, "production": {"v": 0}, "shipping": {"v": 0}, "remaining": {"f": "totalMinusOnsite"}, "notYetPo": {"f": "notYetPo"}, "placed": {"f": "placedPoOverTotal"}, "waiting": {"f": "waiting"}, "arrived": {"f": "arrived"}}, "images": {"image": ["58357e9c242e0656.webp"]}}$mat$::jsonb),
('chamkarmon-id-0016', 'chamkarmon', 'id', 16, 'item', $mat${"cols": {"no": "4.3", "code": "MB-03", "description": "Marble", "spec": "Cut to size", "location": "4F Kitchen cabinet", "msStatus": "Not Yet Submit"}, "cells": {"total": {"v": null}, "po": {"v": 0}, "shd": {"v": 0}, "onsite": {"v": 0}, "production": {"v": 0}, "shipping": {"v": 0}, "remaining": {"f": "totalMinusOnsite"}, "notYetPo": {"f": "notYetPo"}, "placed": {"f": "placedPoOverTotal"}, "waiting": {"f": "waiting"}, "arrived": {"f": "arrived"}}, "images": {"image": ["d8d11a458bf97f12.webp"]}}$mat$::jsonb),
('chamkarmon-id-0017', 'chamkarmon', 'id', 17, 'section', $mat${"cols": {"no": "5", "code": "Sintered Stone"}, "cells": {}, "level": 0, "end": 18}$mat$::jsonb),
('chamkarmon-id-0018', 'chamkarmon', 'id', 18, 'item', $mat${"cols": {"no": "5.1", "code": "SS-01", "description": "Sintered Stone", "spec": "Cut to size", "brand": "China", "location": "TV wall", "msStatus": "Not Yet Submit"}, "cells": {"total": {"v": null}, "po": {"v": 0}, "shd": {"v": 0}, "onsite": {"v": 0}, "production": {"v": 0}, "shipping": {"v": 0}, "remaining": {"f": "totalMinusOnsite"}, "notYetPo": {"f": "notYetPo"}, "placed": {"f": "placedPoOverTotal"}, "waiting": {"f": "waiting"}, "arrived": {"f": "arrived"}}, "images": {"image": ["7fec1d41df919aff.webp"]}}$mat$::jsonb),
('chamkarmon-id-0019', 'chamkarmon', 'id', 19, 'section', $mat${"cols": {"no": "6", "code": "Laminate"}, "cells": {}, "level": 0, "end": 23}$mat$::jsonb),
('chamkarmon-id-0020', 'chamkarmon', 'id', 20, 'item', $mat${"cols": {"no": "6.1", "code": "LM-01", "description": "Laminate", "location": "Cabinet", "msStatus": "Not Yet Submit"}, "cells": {"total": {"v": null}, "po": {"v": 0}, "shd": {"v": 0}, "onsite": {"v": 0}, "production": {"v": 0}, "shipping": {"v": 0}, "remaining": {"f": "totalMinusOnsite"}, "notYetPo": {"f": "notYetPo"}, "placed": {"f": "placedPoOverTotal"}, "waiting": {"f": "waiting"}, "arrived": {"f": "arrived"}}, "images": {"image": ["8bd06016f95b7745.webp"]}}$mat$::jsonb),
('chamkarmon-id-0021', 'chamkarmon', 'id', 21, 'item', $mat${"cols": {"no": "6.2", "code": "LM-02", "description": "Laminate", "location": "Cabinet", "msStatus": "Not Yet Submit"}, "cells": {"total": {"v": null}, "po": {"v": 0}, "shd": {"v": 0}, "onsite": {"v": 0}, "production": {"v": 0}, "shipping": {"v": 0}, "remaining": {"f": "totalMinusOnsite"}, "notYetPo": {"f": "notYetPo"}, "placed": {"f": "placedPoOverTotal"}, "waiting": {"f": "waiting"}, "arrived": {"f": "arrived"}}, "images": {"image": ["ef399815dd976214.webp"]}}$mat$::jsonb),
('chamkarmon-id-0022', 'chamkarmon', 'id', 22, 'item', $mat${"cols": {"no": "6.3", "code": "LM-03", "description": "Laminate (To be confirmed from client)", "location": "Cabinet", "msStatus": "Not Yet Submit"}, "cells": {"total": {"v": null}, "po": {"v": 0}, "shd": {"v": 0}, "onsite": {"v": 0}, "production": {"v": 0}, "shipping": {"v": 0}, "remaining": {"f": "totalMinusOnsite"}, "notYetPo": {"f": "notYetPo"}, "placed": {"f": "placedPoOverTotal"}, "waiting": {"f": "waiting"}, "arrived": {"f": "arrived"}}, "images": {"image": ["8ca5324e6e2902ca.webp"]}}$mat$::jsonb),
('chamkarmon-id-0023', 'chamkarmon', 'id', 23, 'item', $mat${"cols": {"no": "6.4", "code": "LM-04", "description": "Laminate (To be confirmed from client)", "location": "Cabinet", "msStatus": "Not Yet Submit"}, "cells": {"total": {"v": null}, "po": {"v": 0}, "shd": {"v": 0}, "onsite": {"v": 0}, "production": {"v": 0}, "shipping": {"v": 0}, "remaining": {"f": "totalMinusOnsite"}, "notYetPo": {"f": "notYetPo"}, "placed": {"f": "placedPoOverTotal"}, "waiting": {"f": "waiting"}, "arrived": {"f": "arrived"}}, "images": {"image": ["6e6165ac1b24fb42.webp"]}}$mat$::jsonb),
('chamkarmon-id-0024', 'chamkarmon', 'id', 24, 'section', $mat${"cols": {"no": "7", "code": "Wall Panel"}, "cells": {}, "level": 0, "end": 27}$mat$::jsonb),
('chamkarmon-id-0025', 'chamkarmon', 'id', 25, 'item', $mat${"cols": {"no": "7.1", "code": "WP-01", "description": "Wall Panel", "location": "Parent bedroom wall, 4F wall", "msStatus": "Not Yet Submit"}, "cells": {"total": {"v": null}, "po": {"v": 0}, "shd": {"v": 0}, "onsite": {"v": 0}, "production": {"v": 0}, "shipping": {"v": 0}, "remaining": {"f": "totalMinusOnsite"}, "notYetPo": {"f": "notYetPo"}, "placed": {"f": "placedPoOverTotal"}, "waiting": {"f": "waiting"}, "arrived": {"f": "arrived"}}, "images": {"image": ["d1a63deb3069fcc3.webp"]}}$mat$::jsonb),
('chamkarmon-id-0026', 'chamkarmon', 'id', 26, 'item', $mat${"cols": {"no": "7.2", "code": "WP-02", "description": "Wall Panel", "location": "4F and 5F wall", "msStatus": "Not Yet Submit"}, "cells": {"total": {"v": null}, "po": {"v": 0}, "shd": {"v": 0}, "onsite": {"v": 0}, "production": {"v": 0}, "shipping": {"v": 0}, "remaining": {"f": "totalMinusOnsite"}, "notYetPo": {"f": "notYetPo"}, "placed": {"f": "placedPoOverTotal"}, "waiting": {"f": "waiting"}, "arrived": {"f": "arrived"}}, "images": {"image": ["a171e77c5a3cafff.webp"]}}$mat$::jsonb),
('chamkarmon-id-0027', 'chamkarmon', 'id', 27, 'item', $mat${"cols": {"no": "7.3", "code": "WP-03", "description": "Wall Panel", "location": "6F bedroom", "msStatus": "Not Yet Submit"}, "cells": {"total": {"v": null}, "po": {"v": 0}, "shd": {"v": 0}, "onsite": {"v": 0}, "production": {"v": 0}, "shipping": {"v": 0}, "remaining": {"f": "totalMinusOnsite"}, "notYetPo": {"f": "notYetPo"}, "placed": {"f": "placedPoOverTotal"}, "waiting": {"f": "waiting"}, "arrived": {"f": "arrived"}}, "images": {"image": ["ed52d0219a3651f7.webp"]}}$mat$::jsonb),
('chamkarmon-id-0028', 'chamkarmon', 'id', 28, 'section', $mat${"cols": {"no": "8", "code": "Glass"}, "cells": {}, "level": 0, "end": 30}$mat$::jsonb),
('chamkarmon-id-0029', 'chamkarmon', 'id', 29, 'item', $mat${"cols": {"no": "8.1", "code": "GL-01", "description": "Clear Tempered Glass", "spec": "10mm", "location": "Altar Cabinet Area", "msStatus": "Not Yet Submit"}, "cells": {"total": {"v": null}, "po": {"v": 0}, "shd": {"v": 0}, "onsite": {"v": 0}, "production": {"v": 0}, "shipping": {"v": 0}, "remaining": {"f": "totalMinusOnsite"}, "notYetPo": {"f": "notYetPo"}, "placed": {"f": "placedPoOverTotal"}, "waiting": {"f": "waiting"}, "arrived": {"f": "arrived"}}, "images": {"image": ["7e92bf6bbf027ef9.webp"]}}$mat$::jsonb),
('chamkarmon-id-0030', 'chamkarmon', 'id', 30, 'item', $mat${"cols": {"no": "8.2", "code": "GL-02", "description": "Clear Tempered Glass", "spec": "8mm", "location": "Cabinet Door", "msStatus": "Not Yet Submit"}, "cells": {"total": {"v": null}, "po": {"v": 0}, "shd": {"v": 0}, "onsite": {"v": 0}, "production": {"v": 0}, "shipping": {"v": 0}, "remaining": {"f": "totalMinusOnsite"}, "notYetPo": {"f": "notYetPo"}, "placed": {"f": "placedPoOverTotal"}, "waiting": {"f": "waiting"}, "arrived": {"f": "arrived"}}, "images": {"image": ["0eb68f9ac0f21179.webp"]}}$mat$::jsonb),
('chamkarmon-id-0031', 'chamkarmon', 'id', 31, 'section', $mat${"cols": {"no": "9", "code": "Mirror"}, "cells": {}, "level": 0, "end": 32}$mat$::jsonb),
('chamkarmon-id-0032', 'chamkarmon', 'id', 32, 'item', $mat${"cols": {"no": "9.1", "code": "M-01", "description": "Mirror", "msStatus": "Not Yet Submit"}, "cells": {"total": {"v": null}, "po": {"v": 0}, "shd": {"v": 0}, "onsite": {"v": 0}, "production": {"v": 0}, "shipping": {"v": 0}, "remaining": {"f": "totalMinusOnsite"}, "notYetPo": {"f": "notYetPo"}, "placed": {"f": "placedPoOverTotal"}, "waiting": {"f": "waiting"}, "arrived": {"f": "arrived"}}, "images": {"image": ["f785ecd5b47a6879.webp"]}}$mat$::jsonb),
('chamkarmon-id-0033', 'chamkarmon', 'id', 33, 'section', $mat${"cols": {"no": "10", "code": "Skirting"}, "cells": {}, "level": 0, "end": 35}$mat$::jsonb),
('chamkarmon-id-0034', 'chamkarmon', 'id', 34, 'item', $mat${"cols": {"no": "10.1", "code": "SK-01", "description": "Wall Skirting Stainless Steel", "spec": "H100mm", "msStatus": "Not Yet Submit"}, "cells": {"total": {"v": null}, "po": {"v": 0}, "shd": {"v": 0}, "onsite": {"v": 0}, "production": {"v": 0}, "shipping": {"v": 0}, "remaining": {"f": "totalMinusOnsite"}, "notYetPo": {"f": "notYetPo"}, "placed": {"f": "placedPoOverTotal"}, "waiting": {"f": "waiting"}, "arrived": {"f": "arrived"}}, "images": {"image": ["555dc599154ebbee.webp"]}}$mat$::jsonb),
('chamkarmon-id-0035', 'chamkarmon', 'id', 35, 'item', $mat${"cols": {"no": "10.2", "code": "SK-02", "description": "Wall Skirting Tile", "msStatus": "Not Yet Submit"}, "cells": {"total": {"v": null}, "po": {"v": 0}, "shd": {"v": 0}, "onsite": {"v": 0}, "production": {"v": 0}, "shipping": {"v": 0}, "remaining": {"f": "totalMinusOnsite"}, "notYetPo": {"f": "notYetPo"}, "placed": {"f": "placedPoOverTotal"}, "waiting": {"f": "waiting"}, "arrived": {"f": "arrived"}}, "images": {"image": ["f3d7dc7ecdf6bc39.webp"]}}$mat$::jsonb)
on conflict (id) do update set package = excluded.package, sheet = excluded.sheet, pos = excluded.pos, kind = excluded.kind, data = excluded.data, hidden = false, updated_at = now()
where (kw_mat_items.package, kw_mat_items.sheet, kw_mat_items.pos, kw_mat_items.kind, kw_mat_items.data)
  is distinct from (excluded.package, excluded.sheet, excluded.pos, excluded.kind, excluded.data);
