-- D-89: production and delivery batches. A material can be made and delivered in parts; each batch has a quantity and four
-- steps (production started, production finished, shipped, on site) with a plan date and the date it happened. They live in
-- kw_mat_items.edits under 'batches' (app-only, not in the workbook). 'startPlan' is the production start plan of a material
-- delivered as one batch.
create or replace function kw_private.mat_valid_field(p_key text, p_value jsonb) returns boolean
  language plpgsql immutable set search_path='' as $$
declare
  v_is_null boolean := p_value is null or jsonb_typeof(p_value) = 'null';
begin
  if p_key is null then return false; end if;
  if p_key in ('total','po','shd','onsite','remaining','notYetPo','placed','production','waiting','shipping','arrived') then
    return v_is_null
      or jsonb_typeof(p_value) = 'number'
      or (jsonb_typeof(p_value) = 'string' and length(p_value #>> '{}') between 1 and 60);
  elsif p_key in ('no','code','pic','bp02','location','brand','source','msPlan','msActual','msApproved','msStatus','ssPlan','ssActual','ssApproved','poPlan','poActual','startPlan','prodPlan','shipPlan','arrPlan','arrActual','unit') then
    return v_is_null
      or (jsonb_typeof(p_value) = 'string' and length(p_value #>> '{}') between 0 and 200);
  elsif p_key in ('description','spec','procRemarks') then
    return v_is_null
      or (jsonb_typeof(p_value) = 'string' and length(p_value #>> '{}') between 0 and 2000);
  elsif p_key in ('image','sample') then
    return v_is_null
      or (
        jsonb_typeof(p_value) = 'array'
        and jsonb_array_length(p_value) <= 10
        and not exists (
          select 1
          from jsonb_array_elements(p_value) as el(e)
          where jsonb_typeof(el.e) <> 'string'
             or (el.e #>> '{}') like '%..%'
             or not (
               (el.e #>> '{}') ~ '^[a-f0-9]{1,64}\.(webp|png|jpg|jpeg)$'
               or (el.e #>> '{}') ~ '^storage:[a-zA-Z0-9._/-]{1,200}$'
             )
        )
      );
  elsif p_key = 'batches' then
    -- D-89: a material's production and delivery batches, at most 12, each an object of known keys: the quantity a number,
    -- every other field (the id, plan dates and the dates the steps happened) a short string.
    return v_is_null
      or (
        jsonb_typeof(p_value) = 'array'
        and jsonb_array_length(p_value) between 1 and 12
        and not exists (
          select 1
          from jsonb_array_elements(p_value) as el(e)
          where jsonb_typeof(el.e) <> 'object'
             or not (el.e ? 'id')
             or exists (
               select 1
               from jsonb_each(el.e) as kv(k, v)
               where kv.k not in ('id','qty','startPlan','start','madePlan','made','shipPlan','ship','arrPlan','arr')
                  or (kv.k = 'qty' and jsonb_typeof(kv.v) <> 'number')
                  or (kv.k <> 'qty' and (jsonb_typeof(kv.v) <> 'string' or length(kv.v #>> '{}') not between 1 and 40))
             )
        )
      );
  else
    return false;
  end if;
end $$;
revoke all on function kw_private.mat_valid_field(text, jsonb) from public, anon, authenticated;
