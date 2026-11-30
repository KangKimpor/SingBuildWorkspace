-- D-99: the workbooks' Procurement Remarks (28 November 2026, imported as cols.procRemarks in D-97) become the Purchase
-- notes of the week they were written in, the reporting week starting Sunday 22 November 2026. A note already written in
-- the app for that material and week is kept.
insert into public.kw_mat_remarks (item_id, team, week_start, body)
select id, 'purchase', date '2026-11-22', left(regexp_replace(data->'cols'->>'procRemarks', '^\s+|\s+$', '', 'g'), 2000)
from public.kw_mat_items
where not hidden and kind = 'item' and package in ('bp03', 'bp04')
  and regexp_replace(coalesce(data->'cols'->>'procRemarks', ''), '^\s+|\s+$', '', 'g') <> ''
on conflict (item_id, team, week_start) do nothing;
