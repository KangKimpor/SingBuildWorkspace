-- Move Design Stage and Handover Stage out of Common Work into two dedicated tabs/sheets
-- (Design Stage at rows 7-10, Handover Stage at rows 7-11), keeping Common Work purely for Common ID.

do $$
declare
  v_structure jsonb;
  v_floors jsonb := '[]'::jsonb;
  v_floor jsonb;
  v_cats jsonb;
  v_design_sheet jsonb := $json${
    "id": "design",
    "sheetName": "Design Stage",
    "shortLabel": "DS",
    "activityWeight": 0,
    "summaryRow": 5,
    "stage": "design",
    "categories": [
      {
        "id": "design-c1",
        "name": "Design Stage",
        "weight": 1,
        "excelRow": 7,
        "stage": "design",
        "subgroups": [],
        "activities": [
          {"id": "design-a01", "name": "ID Design", "excelRow": 8},
          {"id": "design-a02", "name": "MEP Design", "excelRow": 9},
          {"id": "design-a03", "name": "Material Approval", "excelRow": 10}
        ]
      }
    ]
  }$json$::jsonb;
  v_handover_sheet jsonb := $json${
    "id": "handover",
    "sheetName": "Handover Stage",
    "shortLabel": "HO",
    "activityWeight": 0,
    "summaryRow": 5,
    "stage": "handover",
    "categories": [
      {
        "id": "handover-c1",
        "name": "Handover Stage",
        "weight": 1,
        "excelRow": 7,
        "stage": "handover",
        "subgroups": [],
        "activities": [
          {"id": "handover-a01", "name": "Site Final Inspection", "excelRow": 8},
          {"id": "handover-a02", "name": "Site Defect Clearing", "excelRow": 9},
          {"id": "handover-a03", "name": "Site Final Cleaning", "excelRow": 10},
          {"id": "handover-a04", "name": "Handover Project", "excelRow": 11}
        ]
      }
    ]
  }$json$::jsonb;
  v_week record;
  v_prog jsonb;
begin
  select structure into v_structure from public.kw_site_trackers where project_id = 'chamkarmon';
  if v_structure is null then return; end if;

  -- Build clean floors list: Design Stage first, 9 construction floors (Common Work with 3 cats only), Handover Stage last
  v_floors := jsonb_build_array(v_design_sheet);
  for v_floor in select value from jsonb_array_elements(v_structure->'floors') loop
    if v_floor->>'id' in ('design', 'handover') then
      continue;
    end if;
    if v_floor->>'id' = 'common' then
      select coalesce(jsonb_agg(c), '[]'::jsonb) into v_cats
      from jsonb_array_elements(v_floor->'categories') c
      where c->>'id' not in ('common-c4', 'common-c5');
      v_floor := jsonb_set(v_floor, '{categories}', v_cats, true);
    end if;
    v_floors := v_floors || jsonb_build_array(v_floor);
  end loop;
  v_floors := v_floors || jsonb_build_array(v_handover_sheet);

  update public.kw_site_trackers
  set structure = jsonb_set(v_structure, '{floors}', v_floors, true),
      updated_at = now()
  where project_id = 'chamkarmon';

  -- Migrate any progress keys recorded under common-a22..a28 to design-a01..a03 / handover-a01..a04
  for v_week in select week_start, progress from public.kw_site_weeks where project_id = 'chamkarmon' loop
    v_prog := v_week.progress;
    if v_prog ? 'common-a22' then v_prog := jsonb_set(v_prog - 'common-a22', '{design-a01}', v_prog->'common-a22', true); end if;
    if v_prog ? 'common-a23' then v_prog := jsonb_set(v_prog - 'common-a23', '{design-a02}', v_prog->'common-a23', true); end if;
    if v_prog ? 'common-a24' then v_prog := jsonb_set(v_prog - 'common-a24', '{design-a03}', v_prog->'common-a24', true); end if;
    if v_prog ? 'common-a25' then v_prog := jsonb_set(v_prog - 'common-a25', '{handover-a01}', v_prog->'common-a25', true); end if;
    if v_prog ? 'common-a26' then v_prog := jsonb_set(v_prog - 'common-a26', '{handover-a02}', v_prog->'common-a26', true); end if;
    if v_prog ? 'common-a27' then v_prog := jsonb_set(v_prog - 'common-a27', '{handover-a03}', v_prog->'common-a27', true); end if;
    if v_prog ? 'common-a28' then v_prog := jsonb_set(v_prog - 'common-a28', '{handover-a04}', v_prog->'common-a28', true); end if;
    if v_prog is distinct from v_week.progress then
      update public.kw_site_weeks set progress = v_prog, updated_at = now()
      where project_id = 'chamkarmon' and week_start = v_week.week_start;
    end if;
  end loop;
end $$;
