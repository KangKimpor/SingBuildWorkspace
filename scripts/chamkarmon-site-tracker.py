#!/usr/bin/env python3
"""
Extracts Chamkarmon_Site Progress Tracking.xlsx (all 12 yellow-highlighted sheets +
OVERALL SITE PROGRESS weights) into:
  1. supabase/migrations/20261217120000_chamkarmon_site_tracker.sql
  2. src/site/chamkarmonSeed.ts

Usage:
  python scripts/chamkarmon-site-tracker.py <path-to-xlsx>
"""
from __future__ import annotations

import json
import math
import re
import sys
from datetime import datetime, date
from pathlib import Path
import openpyxl

ROOT = Path(__file__).resolve().parent.parent
MIGRATION_OUT = ROOT / "supabase" / "migrations" / "20261217120000_chamkarmon_site_tracker.sql"
SEED_TS_OUT = ROOT / "src" / "site" / "chamkarmonSeed.ts"

FLOOR_SHEETS = [
    ("ground", "Ground Floor", "GF", 14),
    ("f1", "1st Floor", "1F", 18),
    ("f2", "2nd Floor", "2F", 18),
    ("f3", "3rd Floor", "3F", 31),
    ("f4", "4th Floor", "4F", 27),
    ("f5", "5th Floor", "5F", 28),
    ("f6", "6th Floor", "6F", 24),
    ("roof", "Roof Floor", "RF", 6),
    ("common", "Common Work", "CW", 3),
]


def iso_date(val) -> str:
    if isinstance(val, datetime):
        return val.strftime("%Y-%m-%d")
    if isinstance(val, date):
        return val.strftime("%Y-%m-%d")
    if isinstance(val, str):
        s = val.strip()
        if re.match(r"^\d{4}-\d{2}-\d{2}$", s):
            return s
    return ""


def slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:32] or "item"


def excel_avg(vals: list[float | None]) -> float:
    nums = [v for v in vals if v is not None]
    return sum(nums) / len(nums) if nums else 0.0


def extract(xlsx_path: Path):
    wb_v = openpyxl.load_workbook(xlsx_path, data_only=True)
    wb_f = openpyxl.load_workbook(xlsx_path, data_only=False)

    # Verify yellow sheets match our 12 sheets
    yellow = [
        name for name in wb_f.sheetnames
        if wb_f[name].sheet_properties.tabColor is not None
        and wb_f[name].sheet_properties.tabColor.rgb == "FFFFFF00"
    ]
    expected_yellow = [
        "EXECUTIVE SUMMARY",
        "Ground Floor", "1st Floor", "2nd Floor", "3rd Floor",
        "4th Floor", "5th Floor", "6th Floor", "Roof Floor", "Common Work",
        "MANPOWER", "S-CURVE",
    ]
    assert yellow == expected_yellow, f"Yellow sheets mismatch: {yellow} != {expected_yellow}"

    # 1. EXECUTIVE SUMMARY
    es = wb_v["EXECUTIVE SUMMARY"]
    info = {
        "projectTitle": str(es["D7"].value or "").strip(),
        "location": str(es["D8"].value or "").strip(),
        "architect": str(es["D9"].value or "").strip(),
        "contractor": str(es["D10"].value or "").strip(),
        "scope": str(es["D11"].value or "").strip(),
        "workAreas": str(es["D12"].value or "").strip(),
        "commenceDate": iso_date(es["B16"].value),
        "completionDate": iso_date(es["D16"].value),  # '' when TBC
        "preparedBy": str(es["F24"].value or "").strip(),
        "checkedBy": str(es["G24"].value or "").strip(),
        "approvedBy": str(es["H24"].value or "").strip(),
        "stageWeights": {
            "design": 0.05,
            "construction": 0.90,
            "handover": 0.05,
        },
    }
    report_no = str(es["B24"].value or "WK-02").strip()
    week_start = iso_date(es["D24"].value)
    assert week_start == "2026-12-06", f"Unexpected week start: {week_start}"

    key_works = [str(es.cell(r, 2).value).strip() for r in range(29, 35) if es.cell(r, 2).value]
    next_week_plan = [str(es.cell(r, 5).value).strip() for r in range(29, 35) if es.cell(r, 5).value]

    # 2. Floor & Common Work sheets
    floors = []
    wk1_progress: dict[str, float] = {}
    wk2_progress: dict[str, float] = {}

    for floor_id, sheet_name, short_label, act_weight in FLOOR_SHEETS:
        ws_v = wb_v[sheet_name]
        categories = []
        current_cat = None
        current_sub = None
        leaf_seq = 0
        cat_seq = 0

        for r in range(7, ws_v.max_row + 1):
            b = ws_v.cell(r, 2).value
            c = ws_v.cell(r, 3).value
            d = ws_v.cell(r, 4).value
            f = ws_v.cell(r, 6).value
            g = ws_v.cell(r, 7).value

            if b is not None and str(b).strip():
                b_str = str(b).strip()
                if g is not None and isinstance(g, (int, float)):
                    cat_seq += 1
                    current_cat = {
                        "id": f"{floor_id}-c{cat_seq}",
                        "name": b_str,
                        "weight": round(float(g), 10),
                        "excelRow": r,
                        "subgroups": [],
                        "activities": [],
                    }
                    categories.append(current_cat)
                    current_sub = None
                else:
                    assert current_cat is not None, f"Subgroup {b_str} before category on {sheet_name} R{r}"
                    sub_idx = len(current_cat["subgroups"]) + 1
                    current_sub = {
                        "id": f"{current_cat['id']}-s{sub_idx}",
                        "name": b_str,
                        "excelRow": r,
                        "activities": [],
                    }
                    current_cat["subgroups"].append(current_sub)
            elif c is not None and str(c).strip():
                assert current_cat is not None, f"Activity {c} before category on {sheet_name} R{r}"
                leaf_seq += 1
                act_id = f"{floor_id}-a{leaf_seq:02d}"
                act = {
                    "id": act_id,
                    "name": str(c).strip(),
                    "excelRow": r,
                }
                if current_sub is not None:
                    current_sub["activities"].append(act)
                else:
                    current_cat["activities"].append(act)
                if isinstance(d, (int, float)):
                    wk1_progress[act_id] = round(float(d), 6)
                if isinstance(f, (int, float)):
                    wk2_progress[act_id] = round(float(f), 6)

        # Verify floor rollup matches Excel D5
        calc_floor = 0.0
        for cat in categories:
            if cat["subgroups"]:
                sub_avgs = [
                    excel_avg([wk2_progress.get(a["id"]) for a in sub["activities"]])
                    for sub in cat["subgroups"]
                ]
                cat_avg = excel_avg(sub_avgs)
            else:
                cat_avg = excel_avg([wk2_progress.get(a["id"]) for a in cat["activities"]])
            calc_floor += cat["weight"] * cat_avg

        excel_d5 = float(ws_v["D5"].value or 0)
        assert math.isclose(calc_floor, excel_d5, abs_tol=1e-9), (
            f"{sheet_name}: calc={calc_floor} != excel={excel_d5}"
        )

        floors.append({
            "id": floor_id,
            "sheetName": sheet_name,
            "shortLabel": short_label,
            "activityWeight": act_weight,
            "summaryRow": 5,
            "categories": categories,
        })

    # Verify OVERALL SITE PROGRESS
    osp = wb_v["OVERALL SITE PROGRESS"]
    total_w = sum(fl["activityWeight"] for fl in floors)
    assert total_w == 169
    construction = 0.0
    for fl in floors:
        fl_val = 0.0
        for cat in fl["categories"]:
            if cat["subgroups"]:
                cat_avg = excel_avg([
                    excel_avg([wk2_progress.get(a["id"]) for a in sub["activities"]])
                    for sub in cat["subgroups"]
                ])
            else:
                cat_avg = excel_avg([wk2_progress.get(a["id"]) for a in cat["activities"]])
            fl_val += cat["weight"] * cat_avg
        construction += fl_val * fl["activityWeight"]
    construction /= total_w
    overall = 0.90 * construction
    excel_overall = float(osp["D5"].value)
    assert math.isclose(overall, excel_overall, abs_tol=1e-9), f"overall={overall} != excel={excel_overall}"

    # 3. MANPOWER
    mp = wb_v["MANPOWER"]
    manpower_rows = []
    for idx, r in enumerate(range(7, 18), start=1):
        trade = str(mp.cell(r, 2).value or "").strip()
        mtype = str(mp.cell(r, 3).value or "").strip()
        days = [int(mp.cell(r, c).value or 0) for c in range(4, 11)]
        remark = str(mp.cell(r, 12).value or "").strip()
        manpower_rows.append({
            "id": f"mp-{idx:02d}",
            "trade": trade,
            "type": mtype,
            "days": days,
            "remark": remark,
            "excelRow": r,
        })
    mp_total = sum(sum(row["days"]) for row in manpower_rows)
    assert mp_total == int(mp["K18"].value), f"manpower total {mp_total} != {mp['K18'].value}"

    # 4. S-CURVE
    sc = wb_v["S-CURVE"]
    wk1_actual = float(sc["D26"].value)
    wk2_actual = float(sc["D27"].value)
    assert math.isclose(wk1_actual, 0.048, abs_tol=1e-9)
    assert math.isclose(wk2_actual, overall, abs_tol=1e-9)

    wk1 = {
        "weekStart": "2026-11-29",
        "weekNo": 1,
        "reportNo": "WK-01",
        "progress": wk1_progress,
        "manpower": [
            {**row, "days": [0, 0, 0, 0, 0, 0, 0], "remark": ""}
            for row in manpower_rows
        ],
        "keyWorks": [],
        "nextWeekPlan": [],
        "plannedPct": None,
        "actualPct": wk1_actual,
        "designPct": None,
        "handoverPct": 0,
    }
    wk2 = {
        "weekStart": week_start,
        "weekNo": 2,
        "reportNo": report_no,
        "progress": wk2_progress,
        "manpower": manpower_rows,
        "keyWorks": key_works,
        "nextWeekPlan": next_week_plan,
        "plannedPct": None,
        "actualPct": round(overall, 10),
        "designPct": None,
        "handoverPct": 0,
    }

    structure = {"floors": floors}
    print(f"Verified! Floors={len(floors)}, overall={overall:.6%}, manpower={mp_total}, wk1={wk1_actual:.4%}")
    return info, structure, [wk1, wk2]


def write_outputs(info: dict, structure: dict, weeks: list[dict]):
    info_json = json.dumps(info, ensure_ascii=False)
    struct_json = json.dumps(structure, ensure_ascii=False)

    # 1. Write TypeScript seed fixture
    ts = f"""// Generated by scripts/chamkarmon-site-tracker.py from Chamkarmon_Site Progress Tracking.xlsx (WK-02).
import type {{ SiteTracker, SiteWeek }} from './types'

export const CHAMKARMON_SEED_TRACKER: SiteTracker = {{
  projectId: 'chamkarmon',
  info: {json.dumps(info, ensure_ascii=False, indent=2)},
  structure: {json.dumps(structure, ensure_ascii=False, indent=2)},
  updatedAt: '2026-12-12T10:00:00.000Z',
  updatedBy: null,
}}

export const CHAMKARMON_SEED_WEEKS: SiteWeek[] = {json.dumps(
        [{**w, "projectId": "chamkarmon", "updatedAt": "2026-12-12T10:00:00.000Z", "updatedBy": None} for w in weeks],
        ensure_ascii=False,
        indent=2,
    )}
"""
    SEED_TS_OUT.parent.mkdir(parents=True, exist_ok=True)
    SEED_TS_OUT.write_text(ts, encoding="utf-8")

    # 2. Write Supabase migration SQL
    week_inserts = []
    for w in weeks:
        planned_sql = "null::numeric" if w["plannedPct"] is None else f"{w['plannedPct']}::numeric"
        actual_sql = "null::numeric" if w["actualPct"] is None else f"{w['actualPct']}::numeric"
        design_sql = "null::numeric" if w["designPct"] is None else f"{w['designPct']}::numeric"
        handover_sql = "null::numeric" if w["handoverPct"] is None else f"{w['handoverPct']}::numeric"
        week_inserts.append(
            f"  ('chamkarmon', '{w['weekStart']}'::date, {w['weekNo']}, '{w['reportNo']}', "
            f"$site${json.dumps(w['progress'], ensure_ascii=False)}$site$::jsonb, "
            f"$site${json.dumps(w['manpower'], ensure_ascii=False)}$site$::jsonb, "
            f"$site${json.dumps(w['keyWorks'], ensure_ascii=False)}$site$::jsonb, "
            f"$site${json.dumps(w['nextWeekPlan'], ensure_ascii=False)}$site$::jsonb, "
            f"{planned_sql}, {actual_sql}, {design_sql}, {handover_sql})"
        )

    sql = f"""-- Chamkarmon Site Progress Tracker (all 12 yellow sheets from Chamkarmon_Site Progress Tracking.xlsx).
-- Staff-only access (kw_private.kw_staff(), D-37), direct editing through checked RPCs, Realtime broadcasts
-- on the existing private kw-nbc:<project_id> channel, and WK-01 / WK-02 seed data.

-- 1. Tables
create table if not exists public.kw_site_trackers (
  project_id text primary key check (length(project_id) between 1 and 60),
  info jsonb not null default '{{}}'::jsonb,
  structure jsonb not null default '{{"floors":[]}}'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by uuid
);

create table if not exists public.kw_site_weeks (
  project_id text not null references public.kw_site_trackers(project_id) on delete cascade,
  week_start date not null,
  week_no integer not null check (week_no >= 1 and week_no <= 500),
  report_no text not null default '' check (length(report_no) <= 40),
  progress jsonb not null default '{{}}'::jsonb,
  manpower jsonb not null default '[]'::jsonb,
  key_works jsonb not null default '[]'::jsonb,
  next_week_plan jsonb not null default '[]'::jsonb,
  planned_pct numeric check (planned_pct is null or (planned_pct >= 0 and planned_pct <= 1)),
  actual_pct numeric check (actual_pct is null or (actual_pct >= 0 and actual_pct <= 1)),
  design_pct numeric check (design_pct is null or (design_pct >= 0 and design_pct <= 1)),
  handover_pct numeric check (handover_pct is null or (handover_pct >= 0 and handover_pct <= 1)),
  updated_at timestamptz not null default now(),
  updated_by uuid,
  primary key (project_id, week_start)
);

create index if not exists kw_site_weeks_project_updated_idx
  on public.kw_site_weeks (project_id, updated_at desc);

alter table public.kw_site_trackers enable row level security;
alter table public.kw_site_weeks enable row level security;

drop policy if exists site_trackers_read on public.kw_site_trackers;
create policy site_trackers_read on public.kw_site_trackers
  for select to authenticated using ((select kw_private.kw_staff()));

drop policy if exists site_weeks_read on public.kw_site_weeks;
create policy site_weeks_read on public.kw_site_weeks
  for select to authenticated using ((select kw_private.kw_staff()));

revoke all on table public.kw_site_trackers, public.kw_site_weeks from public, anon, authenticated;
grant select on table public.kw_site_trackers, public.kw_site_weeks to authenticated;

-- 2. Realtime broadcast trigger on existing private kw-nbc:<project_id> topic
create or replace function kw_private.broadcast_site_changes() returns trigger
  language plpgsql security definer set search_path='' as $$
declare
  collection text := substr(tg_table_name, 4);
  event text := case when tg_op = 'DELETE' then 'DELETE' else 'UPSERT' end;
  r record;
begin
  for r in
    select distinct c.project_id
    from changed c
    where c.project_id is not null
  loop
    perform realtime.send(
      jsonb_build_object('collection', collection, 'refresh', true),
      event,
      'kw-nbc:' || r.project_id,
      true
    );
  end loop;
  return null;
end $$;
revoke all on function kw_private.broadcast_site_changes() from public, anon, authenticated;

do $$ declare t text; op text; begin
  foreach t in array array['kw_site_trackers','kw_site_weeks'] loop
    foreach op in array array['insert','update','delete'] loop
      execute format('drop trigger if exists kw_broadcast_%s on public.%I', op, t);
      execute format(
        'create trigger kw_broadcast_%s after %s on public.%I referencing %s table as changed for each statement execute function kw_private.broadcast_site_changes()',
        op, op, t, case when op = 'delete' then 'old' else 'new' end);
    end loop;
  end loop;
end $$;

-- 3. Validated staff-only RPCs
create or replace function kw_private.site_load(p_project_id text)
  returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_tracker jsonb;
  v_weeks jsonb;
  v_people jsonb;
begin
  if auth.uid() is null or not kw_private.kw_staff() then
    raise exception 'Not found' using errcode='42501';
  end if;

  select jsonb_build_object(
    'projectId', t.project_id,
    'info', t.info,
    'structure', t.structure,
    'updatedAt', t.updated_at,
    'updatedBy', t.updated_by
  ) into v_tracker
  from public.kw_site_trackers t
  where t.project_id = p_project_id;

  if v_tracker is null then
    raise exception 'Site tracker not found' using errcode='P0002';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'projectId', w.project_id,
    'weekStart', w.week_start::text,
    'weekNo', w.week_no,
    'reportNo', w.report_no,
    'progress', w.progress,
    'manpower', w.manpower,
    'keyWorks', w.key_works,
    'nextWeekPlan', w.next_week_plan,
    'plannedPct', w.planned_pct,
    'actualPct', w.actual_pct,
    'designPct', w.design_pct,
    'handoverPct', w.handover_pct,
    'updatedAt', w.updated_at,
    'updatedBy', w.updated_by
  ) order by w.week_start asc), '[]'::jsonb)
  into v_weeks
  from public.kw_site_weeks w
  where w.project_id = p_project_id;

  select coalesce(jsonb_object_agg(u.id::text, coalesce(
    nullif(btrim(u.raw_user_meta_data->>'full_name'), ''),
    nullif(btrim(u.raw_user_meta_data->>'name'), ''),
    split_part(coalesce(u.email, ''), '@', 1)
  )), '{{}}'::jsonb)
  into v_people
  from auth.users u
  where u.id in (
    select updated_by from public.kw_site_trackers where project_id = p_project_id and updated_by is not null
    union
    select updated_by from public.kw_site_weeks where project_id = p_project_id and updated_by is not null
  );

  return jsonb_build_object(
    'tracker', v_tracker,
    'weeks', v_weeks,
    'people', v_people,
    'now', clock_timestamp()
  );
end $$;
revoke all on function kw_private.site_load(text) from public, anon;
grant execute on function kw_private.site_load(text) to authenticated;

create or replace function public.kw_site_load(p_project_id text)
  returns jsonb language sql security invoker set search_path='' as $$
  select kw_private.site_load(p_project_id)
$$;
revoke all on function public.kw_site_load(text) from public, anon;
grant execute on function public.kw_site_load(text) to authenticated;

create or replace function kw_private.site_update_info(p_project_id text, p_info jsonb)
  returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_actor uuid := auth.uid();
  v_stamp timestamptz := clock_timestamp();
  v_row public.kw_site_trackers;
begin
  if v_actor is null or not kw_private.kw_staff() then
    raise exception 'Not found' using errcode='42501';
  end if;
  if jsonb_typeof(p_info) is distinct from 'object' or length(p_info::text) > 16000 then
    raise exception 'Invalid project information' using errcode='22023';
  end if;

  update public.kw_site_trackers
  set info = info || p_info,
      updated_at = v_stamp,
      updated_by = v_actor
  where project_id = p_project_id
  returning * into v_row;

  if v_row.project_id is null then
    raise exception 'Site tracker not found' using errcode='P0002';
  end if;

  return jsonb_build_object(
    'projectId', v_row.project_id,
    'info', v_row.info,
    'updatedAt', v_row.updated_at,
    'updatedBy', v_row.updated_by
  );
end $$;
revoke all on function kw_private.site_update_info(text, jsonb) from public, anon;
grant execute on function kw_private.site_update_info(text, jsonb) to authenticated;

create or replace function public.kw_site_update_info(p_project_id text, p_info jsonb)
  returns jsonb language sql security invoker set search_path='' as $$
  select kw_private.site_update_info(p_project_id, p_info)
$$;
revoke all on function public.kw_site_update_info(text, jsonb) from public, anon;
grant execute on function public.kw_site_update_info(text, jsonb) to authenticated;

create or replace function kw_private.site_save_week(p_project_id text, p_week_start date, p_patch jsonb)
  returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_actor uuid := auth.uid();
  v_stamp timestamptz := clock_timestamp();
  v_existing public.kw_site_weeks;
  v_row public.kw_site_weeks;
  v_progress jsonb;
  v_manpower jsonb;
  v_key_works jsonb;
  v_next_plan jsonb;
  v_week_no integer;
  v_report_no text;
  v_planned numeric;
  v_actual numeric;
  v_design numeric;
  v_handover numeric;
  v_latest_actual numeric;
  v_kv record;
begin
  if v_actor is null or not kw_private.kw_staff() then
    raise exception 'Not found' using errcode='42501';
  end if;
  if p_week_start is null or extract(dow from p_week_start) <> 0 then
    raise exception 'Reporting week must start on Sunday' using errcode='22023';
  end if;
  if jsonb_typeof(p_patch) is distinct from 'object' or length(p_patch::text) > 64000 then
    raise exception 'Invalid week payload' using errcode='22023';
  end if;
  if not exists (select 1 from public.kw_site_trackers where project_id = p_project_id) then
    raise exception 'Site tracker not found' using errcode='P0002';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('site-tracker:' || p_project_id, 0));

  select * into v_existing
  from public.kw_site_weeks
  where project_id = p_project_id and week_start = p_week_start
  for update;

  -- Merge progress map (supports full replacement via `progress` or incremental key merge via `progressPatch`, where JSON null clears a key)
  if p_patch ? 'progress' then
    if jsonb_typeof(p_patch->'progress') is distinct from 'object' then
      raise exception 'Invalid progress map' using errcode='22023';
    end if;
    v_progress := p_patch->'progress';
  else
    v_progress := coalesce(v_existing.progress, '{{}}'::jsonb);
  end if;

  if p_patch ? 'progressPatch' then
    if jsonb_typeof(p_patch->'progressPatch') is distinct from 'object' then
      raise exception 'Invalid progress patch' using errcode='22023';
    end if;
    for v_kv in select key, value from jsonb_each(p_patch->'progressPatch') loop
      if jsonb_typeof(v_kv.value) = 'null' then
        v_progress := v_progress - v_kv.key;
      elsif jsonb_typeof(v_kv.value) = 'number' and (v_kv.value::text)::numeric between 0 and 1 then
        v_progress := jsonb_set(v_progress, array[v_kv.key], v_kv.value, true);
      else
        raise exception 'Progress must be between 0 and 1' using errcode='22023';
      end if;
    end loop;
  end if;

  -- Validate all values in v_progress
  if exists (
    select 1 from jsonb_each(v_progress) kv
    where jsonb_typeof(kv.value) is distinct from 'number'
       or (kv.value::text)::numeric < 0
       or (kv.value::text)::numeric > 1
  ) then
    raise exception 'Progress values must be between 0 and 1' using errcode='22023';
  end if;

  if p_patch ? 'manpower' then
    if jsonb_typeof(p_patch->'manpower') is distinct from 'array' or jsonb_array_length(p_patch->'manpower') > 50 then
      raise exception 'Invalid manpower rows' using errcode='22023';
    end if;
    v_manpower := p_patch->'manpower';
  else
    v_manpower := coalesce(v_existing.manpower, '[]'::jsonb);
  end if;

  if p_patch ? 'keyWorks' then
    if jsonb_typeof(p_patch->'keyWorks') is distinct from 'array' or jsonb_array_length(p_patch->'keyWorks') > 12 then
      raise exception 'Invalid key works list' using errcode='22023';
    end if;
    v_key_works := p_patch->'keyWorks';
  else
    v_key_works := coalesce(v_existing.key_works, '[]'::jsonb);
  end if;

  if p_patch ? 'nextWeekPlan' then
    if jsonb_typeof(p_patch->'nextWeekPlan') is distinct from 'array' or jsonb_array_length(p_patch->'nextWeekPlan') > 12 then
      raise exception 'Invalid next week plan list' using errcode='22023';
    end if;
    v_next_plan := p_patch->'nextWeekPlan';
  else
    v_next_plan := coalesce(v_existing.next_week_plan, '[]'::jsonb);
  end if;

  v_week_no := coalesce(
    case when p_patch ? 'weekNo' then (p_patch->>'weekNo')::integer end,
    v_existing.week_no,
    coalesce((select max(week_no) + 1 from public.kw_site_weeks where project_id = p_project_id), 1)
  );
  v_report_no := coalesce(
    case when p_patch ? 'reportNo' then btrim(p_patch->>'reportNo') end,
    v_existing.report_no,
    'WK-' || lpad(v_week_no::text, 2, '0')
  );
  v_planned := case
    when p_patch ? 'plannedPct' then
      case when jsonb_typeof(p_patch->'plannedPct') = 'null' then null else (p_patch->>'plannedPct')::numeric end
    else v_existing.planned_pct
  end;
  v_actual := case
    when p_patch ? 'actualPct' then
      case when jsonb_typeof(p_patch->'actualPct') = 'null' then null else (p_patch->>'actualPct')::numeric end
    else v_existing.actual_pct
  end;
  v_design := case
    when p_patch ? 'designPct' then
      case when jsonb_typeof(p_patch->'designPct') = 'null' then null else (p_patch->>'designPct')::numeric end
    else v_existing.design_pct
  end;
  v_handover := case
    when p_patch ? 'handoverPct' then
      case when jsonb_typeof(p_patch->'handoverPct') = 'null' then null else (p_patch->>'handoverPct')::numeric end
    else v_existing.handover_pct
  end;

  insert into public.kw_site_weeks (
    project_id, week_start, week_no, report_no, progress, manpower, key_works, next_week_plan,
    planned_pct, actual_pct, design_pct, handover_pct, updated_at, updated_by
  ) values (
    p_project_id, p_week_start, v_week_no, v_report_no, v_progress, v_manpower, v_key_works, v_next_plan,
    v_planned, v_actual, v_design, v_handover, v_stamp, v_actor
  )
  on conflict (project_id, week_start) do update set
    week_no = excluded.week_no,
    report_no = excluded.report_no,
    progress = excluded.progress,
    manpower = excluded.manpower,
    key_works = excluded.key_works,
    next_week_plan = excluded.next_week_plan,
    planned_pct = excluded.planned_pct,
    actual_pct = excluded.actual_pct,
    design_pct = excluded.design_pct,
    handover_pct = excluded.handover_pct,
    updated_at = excluded.updated_at,
    updated_by = excluded.updated_by
  returning * into v_row;

  -- Keep kw_projects.data.progress aligned with the latest week's actual_pct for sidebar & phone cards
  select coalesce(w.actual_pct, 0) into v_latest_actual
  from public.kw_site_weeks w
  where w.project_id = p_project_id
  order by w.week_start desc
  limit 1;

  update public.kw_projects
  set data = jsonb_set(data, '{{progress}}', to_jsonb(coalesce(v_latest_actual, 0)), true),
      updated_at = v_stamp
  where id = p_project_id
    and coalesce((data->>'progress')::numeric, -1) is distinct from coalesce(v_latest_actual, 0);

  return jsonb_build_object(
    'projectId', v_row.project_id,
    'weekStart', v_row.week_start::text,
    'weekNo', v_row.week_no,
    'reportNo', v_row.report_no,
    'progress', v_row.progress,
    'manpower', v_row.manpower,
    'keyWorks', v_row.key_works,
    'nextWeekPlan', v_row.next_week_plan,
    'plannedPct', v_row.planned_pct,
    'actualPct', v_row.actual_pct,
    'designPct', v_row.design_pct,
    'handoverPct', v_row.handover_pct,
    'updatedAt', v_row.updated_at,
    'updatedBy', v_row.updated_by
  );
end $$;
revoke all on function kw_private.site_save_week(text, date, jsonb) from public, anon;
grant execute on function kw_private.site_save_week(text, date, jsonb) to authenticated;

create or replace function public.kw_site_save_week(p_project_id text, p_week_start date, p_patch jsonb)
  returns jsonb language sql security invoker set search_path='' as $$
  select kw_private.site_save_week(p_project_id, p_week_start, p_patch)
$$;
revoke all on function public.kw_site_save_week(text, date, jsonb) from public, anon;
grant execute on function public.kw_site_save_week(text, date, jsonb) to authenticated;

create or replace function kw_private.site_delete_week(p_project_id text, p_week_start date)
  returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_actor uuid := auth.uid();
  v_stamp timestamptz := clock_timestamp();
  v_count integer;
  v_latest_actual numeric;
begin
  if v_actor is null or not kw_private.kw_staff() then
    raise exception 'Not found' using errcode='42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('site-tracker:' || p_project_id, 0));

  select count(*) into v_count from public.kw_site_weeks where project_id = p_project_id;
  if v_count <= 1 then
    raise exception 'Cannot delete the only reporting week' using errcode='22023';
  end if;

  delete from public.kw_site_weeks
  where project_id = p_project_id and week_start = p_week_start;

  select coalesce(w.actual_pct, 0) into v_latest_actual
  from public.kw_site_weeks w
  where w.project_id = p_project_id
  order by w.week_start desc
  limit 1;

  update public.kw_projects
  set data = jsonb_set(data, '{{progress}}', to_jsonb(coalesce(v_latest_actual, 0)), true),
      updated_at = v_stamp
  where id = p_project_id;

  return jsonb_build_object('deleted', p_week_start::text, 'latestActual', coalesce(v_latest_actual, 0));
end $$;
revoke all on function kw_private.site_delete_week(text, date) from public, anon;
grant execute on function kw_private.site_delete_week(text, date) to authenticated;

create or replace function public.kw_site_delete_week(p_project_id text, p_week_start date)
  returns jsonb language sql security invoker set search_path='' as $$
  select kw_private.site_delete_week(p_project_id, p_week_start)
$$;
revoke all on function public.kw_site_delete_week(text, date) from public, anon;
grant execute on function public.kw_site_delete_week(text, date) to authenticated;

-- 4. Enable siteTracker on Chamkarmon and seed WK-01 & WK-02 from Chamkarmon_Site Progress Tracking.xlsx
update public.kw_projects
set data = data || jsonb_build_object(
      'progressTracking', true,
      'siteTracker', true,
      'progress', {weeks[-1]['actualPct']},
      'description', 'ID & MEP fit-out · Chamkarmon, Phnom Penh'
    ),
    updated_at = now()
where id = 'chamkarmon';

insert into public.kw_site_trackers (project_id, info, structure)
select 'chamkarmon',
       $site${info_json}$site$::jsonb,
       $site${struct_json}$site$::jsonb
where exists (select 1 from public.kw_projects where id = 'chamkarmon')
on conflict (project_id) do update set
  info = excluded.info,
  structure = excluded.structure,
  updated_at = now();

insert into public.kw_site_weeks (
  project_id, week_start, week_no, report_no, progress, manpower, key_works, next_week_plan,
  planned_pct, actual_pct, design_pct, handover_pct
)
select v.* from (values
{",\n".join(week_inserts)}
) as v(project_id, week_start, week_no, report_no, progress, manpower, key_works, next_week_plan, planned_pct, actual_pct, design_pct, handover_pct)
where exists (select 1 from public.kw_site_trackers where project_id = 'chamkarmon')
on conflict (project_id, week_start) do nothing;
"""
    MIGRATION_OUT.write_text(sql, encoding="utf-8")
    print(f"Wrote {MIGRATION_OUT} ({len(sql)} bytes)")
    print(f"Wrote {SEED_TS_OUT} ({len(ts)} bytes)")


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("Usage: python scripts/chamkarmon-site-tracker.py <xlsx-path>", file=sys.stderr)
        sys.exit(1)
    info, structure, weeks = extract(Path(sys.argv[1]))
    write_outputs(info, structure, weeks)
