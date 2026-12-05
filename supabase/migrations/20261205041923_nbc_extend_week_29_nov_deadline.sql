-- One-off extension: the week of 29 November is due Sunday 6 December 11:59 PM in Phnom Penh.
-- Every other week stays due Friday 11:59 PM. Mirrors EXTENDED_DEADLINES in src/nbc/submissions.ts.
create or replace function kw_private.nbc_deadline(week date) returns timestamptz language sql immutable set search_path='' as $$
  select (case when week = date '2026-11-29' then date '2026-12-07' else week + 6 end)::timestamp at time zone 'Asia/Phnom_Penh'
$$;

-- The material list files notes and changes under mat_week(). An extended week stays that week until its
-- deadline passes, so Sunday's entries belong to the week of 29 November. Mirrors openWeek() in the client.
create or replace function kw_private.mat_week() returns date
  language sql set search_path='' as $$
  select case when clock_timestamp() < kw_private.nbc_deadline(w - 7) then w - 7 else w end
  from (select (date_trunc('week',(clock_timestamp() at time zone 'Asia/Phnom_Penh')+interval '1 day')::date-1) as w) calendar
$$;
