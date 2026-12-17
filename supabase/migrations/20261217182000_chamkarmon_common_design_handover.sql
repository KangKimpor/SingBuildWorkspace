-- D-156: Add Design Stage and Handover Stage sections to Chamkarmon Common Work,
-- and treat unset construction/handover activity cells as 0% (matching the updated Excel workbook).

do $$
declare
  v_structure jsonb;
  v_info jsonb;
  v_floors jsonb := '[]'::jsonb;
  v_floor jsonb;
  v_cats jsonb;
  v_extra jsonb := $json$[
    {
      "id": "common-c4",
      "name": "Design Stage",
      "weight": 0.05,
      "excelRow": 32,
      "stage": "design",
      "subgroups": [],
      "activities": [
        {"id": "common-a22", "name": "ID Design", "excelRow": 33},
        {"id": "common-a23", "name": "MEP Design", "excelRow": 34},
        {"id": "common-a24", "name": "Material Approval", "excelRow": 35}
      ]
    },
    {
      "id": "common-c5",
      "name": "Handover Stage",
      "weight": 0.05,
      "excelRow": 37,
      "stage": "handover",
      "subgroups": [],
      "activities": [
        {"id": "common-a25", "name": "Site Final Inspection", "excelRow": 38},
        {"id": "common-a26", "name": "Site Defect Clearing", "excelRow": 39},
        {"id": "common-a27", "name": "Site Final Cleaning", "excelRow": 40},
        {"id": "common-a28", "name": "Handover Project", "excelRow": 41}
      ]
    }
  ]$json$::jsonb;
  v_week record;
  v_cat jsonb;
  v_sub jsonb;
  v_act jsonb;
  v_act_sum numeric;
  v_act_cnt integer;
  v_sub_sum numeric;
  v_sub_cnt integer;
  v_cat_avg numeric;
  v_floor_val numeric;
  v_const_num numeric;
  v_const_den numeric;
  v_design_sum numeric;
  v_design_cnt integer;
  v_handover_sum numeric;
  v_handover_cnt integer;
  v_overall numeric;
  v_latest numeric;
begin
  select structure, info into v_structure, v_info
  from public.kw_site_trackers
  where project_id = 'chamkarmon';

  if v_structure is null then
    return;
  end if;

  -- 1. Append Design Stage and Handover Stage categories to Common Work (idempotent)
  for v_floor in select value from jsonb_array_elements(v_structure->'floors') loop
    if v_floor->>'id' = 'common' then
      v_cats := v_floor->'categories';
      if not exists (
        select 1 from jsonb_array_elements(v_cats) c where c->>'id' = 'common-c4'
      ) then
        v_cats := v_cats || v_extra;
      end if;
      v_floor := jsonb_set(v_floor, '{categories}', v_cats, true);
    end if;
    v_floors := v_floors || jsonb_build_array(v_floor);
  end loop;

  v_structure := jsonb_set(v_structure, '{floors}', v_floors, true);

  update public.kw_site_trackers
  set structure = v_structure,
      updated_at = now()
  where project_id = 'chamkarmon';

  -- 2. Recompute actual_pct on WK-02+ weeks using the 0%-filled average rule (preserving WK-01 historical 4.80% and all user progress)
  for v_week in
    select week_start, week_no, progress
    from public.kw_site_weeks
    where project_id = 'chamkarmon' and week_no >= 2
    order by week_start asc
  loop
    v_const_num := 0;
    v_const_den := 0;
    v_design_sum := 0;
    v_design_cnt := 0;
    v_handover_sum := 0;
    v_handover_cnt := 0;

    for v_floor in select value from jsonb_array_elements(v_structure->'floors') loop
      v_floor_val := 0;
      for v_cat in select value from jsonb_array_elements(v_floor->'categories') loop
        if coalesce(v_cat->>'stage', '') = 'design' then
          for v_act in select value from jsonb_array_elements(v_cat->'activities') loop
            if v_week.progress ? (v_act->>'id') then
              v_design_sum := v_design_sum + (v_week.progress->>(v_act->>'id'))::numeric;
              v_design_cnt := v_design_cnt + 1;
            end if;
          end loop;
        elsif coalesce(v_cat->>'stage', '') = 'handover' then
          for v_act in select value from jsonb_array_elements(v_cat->'activities') loop
            v_handover_sum := v_handover_sum + coalesce((v_week.progress->>(v_act->>'id'))::numeric, 0);
            v_handover_cnt := v_handover_cnt + 1;
          end loop;
        else
          if jsonb_array_length(v_cat->'subgroups') > 0 then
            v_sub_sum := 0;
            v_sub_cnt := 0;
            for v_sub in select value from jsonb_array_elements(v_cat->'subgroups') loop
              v_act_sum := 0;
              v_act_cnt := 0;
              for v_act in select value from jsonb_array_elements(v_sub->'activities') loop
                v_act_sum := v_act_sum + coalesce((v_week.progress->>(v_act->>'id'))::numeric, 0);
                v_act_cnt := v_act_cnt + 1;
              end loop;
              if v_act_cnt > 0 then
                v_sub_sum := v_sub_sum + (v_act_sum / v_act_cnt);
              end if;
              v_sub_cnt := v_sub_cnt + 1;
            end loop;
            v_cat_avg := case when v_sub_cnt > 0 then v_sub_sum / v_sub_cnt else 0 end;
          else
            v_act_sum := 0;
            v_act_cnt := 0;
            for v_act in select value from jsonb_array_elements(v_cat->'activities') loop
              v_act_sum := v_act_sum + coalesce((v_week.progress->>(v_act->>'id'))::numeric, 0);
              v_act_cnt := v_act_cnt + 1;
            end loop;
            v_cat_avg := case when v_act_cnt > 0 then v_act_sum / v_act_cnt else 0 end;
          end if;
          v_floor_val := v_floor_val + (v_cat->>'weight')::numeric * v_cat_avg;
        end if;
      end loop;

      v_const_num := v_const_num + v_floor_val * (v_floor->>'activityWeight')::numeric;
      v_const_den := v_const_den + (v_floor->>'activityWeight')::numeric;
    end loop;

    v_overall := round(
      0.05 * (case when v_design_cnt > 0 then v_design_sum / v_design_cnt else 0 end)
      + 0.90 * (case when v_const_den > 0 then v_const_num / v_const_den else 0 end)
      + 0.05 * (case when v_handover_cnt > 0 then v_handover_sum / v_handover_cnt else 0 end),
      10
    );

    update public.kw_site_weeks
    set actual_pct = v_overall,
        updated_at = now()
    where project_id = 'chamkarmon' and week_start = v_week.week_start;
  end loop;

  -- 3. Sync kw_projects.data.progress to latest week
  select coalesce(actual_pct, 0) into v_latest
  from public.kw_site_weeks
  where project_id = 'chamkarmon'
  order by week_start desc
  limit 1;

  update public.kw_projects
  set data = jsonb_set(data, '{progress}', to_jsonb(coalesce(v_latest, 0)), true),
      updated_at = now()
  where id = 'chamkarmon';
end $$;
