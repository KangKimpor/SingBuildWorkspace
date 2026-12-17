-- Align Chamkarmon Common Work Design Stage (rows 31-34) and Handover Stage (rows 35-39)
-- excelRow references after blank spacer rows were removed in Chamkarmon_Site Progress Tracking.xlsx.

do $$
declare
  v_structure jsonb;
  v_floors jsonb := '[]'::jsonb;
  v_floor jsonb;
  v_cats jsonb;
  v_cat jsonb;
  v_new_cats jsonb;
  v_design jsonb := $json${
    "id": "common-c4",
    "name": "Design Stage",
    "weight": 0.05,
    "excelRow": 31,
    "stage": "design",
    "subgroups": [],
    "activities": [
      {"id": "common-a22", "name": "ID Design", "excelRow": 32},
      {"id": "common-a23", "name": "MEP Design", "excelRow": 33},
      {"id": "common-a24", "name": "Material Approval", "excelRow": 34}
    ]
  }$json$::jsonb;
  v_handover jsonb := $json${
    "id": "common-c5",
    "name": "Handover Stage",
    "weight": 0.05,
    "excelRow": 35,
    "stage": "handover",
    "subgroups": [],
    "activities": [
      {"id": "common-a25", "name": "Site Final Inspection", "excelRow": 36},
      {"id": "common-a26", "name": "Site Defect Clearing", "excelRow": 37},
      {"id": "common-a27", "name": "Site Final Cleaning", "excelRow": 38},
      {"id": "common-a28", "name": "Handover Project", "excelRow": 39}
    ]
  }$json$::jsonb;
begin
  select structure into v_structure from public.kw_site_trackers where project_id = 'chamkarmon';
  if v_structure is null then return; end if;

  for v_floor in select value from jsonb_array_elements(v_structure->'floors') loop
    if v_floor->>'id' = 'common' then
      v_new_cats := '[]'::jsonb;
      for v_cat in select value from jsonb_array_elements(v_floor->'categories') loop
        if v_cat->>'id' = 'common-c4' then
          v_new_cats := v_new_cats || jsonb_build_array(v_design);
        elsif v_cat->>'id' = 'common-c5' then
          v_new_cats := v_new_cats || jsonb_build_array(v_handover);
        else
          v_new_cats := v_new_cats || jsonb_build_array(v_cat);
        end if;
      end loop;
      v_floor := jsonb_set(v_floor, '{categories}', v_new_cats, true);
    end if;
    v_floors := v_floors || jsonb_build_array(v_floor);
  end loop;

  update public.kw_site_trackers
  set structure = jsonb_set(v_structure, '{floors}', v_floors, true),
      updated_at = now()
  where project_id = 'chamkarmon';
end $$;
