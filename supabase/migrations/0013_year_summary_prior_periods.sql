-- Slice 2: show how much of a year's figures are corrections to earlier years.
--
-- income_minor / expense_minor / net_minor are still the year's totals. The new
-- prior_period_* columns are the part of those totals that corrects a
-- transaction belonging to an earlier fiscal year. Locking rules are unchanged.
--
-- Each entry has an "origin year", the year the underlying transaction belongs
-- to, followed along the reverses / replaces chain:
--   * an ordinary entry:  its own fiscal year
--   * a reversal:         the origin of what it cancels
--   * a replacement:      its own year if the entry it replaces was cancelled
--                         within its own year (an ordinary correction, including
--                         moving a wrongly dated entry); otherwise that entry's
--                         origin, because the old figure is still booked there
-- A line is a prior-period correction when its origin year is before its year.

create or replace view public.v_cashbook_year_summary with (security_invoker = true) as
with recursive dated as (
  select e.id,
         e.book_id,
         e.reverses,
         e.replaces,
         extract(year from
           e.entry_date - make_interval(months => b.fiscal_year_start_month - 1)
         )::int as fiscal_year,
         extract(year from
           r.entry_date - make_interval(months => b.fiscal_year_start_month - 1)
         )::int as reversal_year
    from public.entries e
    join public.books b on b.id = e.book_id
    left join public.entries r on r.id = e.reversed_by
),
chain as (
  select d.id, d.book_id, d.fiscal_year, d.reversal_year, d.fiscal_year as origin_year
    from dated d
   where d.reverses is null and d.replaces is null
  union all
  select c.id, c.book_id, c.fiscal_year, c.reversal_year,
         case
           when c.reverses is not null then p.origin_year
           when p.reversal_year = p.fiscal_year and p.origin_year = p.fiscal_year
             then c.fiscal_year
           else p.origin_year
         end
    from chain p
    join dated c on c.reverses = p.id or c.replaces = p.id
),
lines as (
  select c.book_id,
         c.fiscal_year,
         c.origin_year < c.fiscal_year as prior_period,
         p.currency,
         a.kind,
         p.amount_minor
    from chain c
    join public.postings p on p.entry_id = c.id and p.book_id = c.book_id
    join public.accounts a on a.id = p.account_id and a.book_id = p.book_id
   where a.kind in ('income', 'expense')
)
select book_id,
       fiscal_year,
       currency,
       coalesce(-sum(amount_minor) filter (where kind = 'income'), 0)::bigint as income_minor,
       coalesce(sum(amount_minor) filter (where kind = 'expense'), 0)::bigint as expense_minor,
       (-sum(amount_minor))::bigint                                           as net_minor,
       coalesce(-sum(amount_minor)
         filter (where prior_period and kind = 'income'), 0)::bigint  as prior_period_income_minor,
       coalesce(sum(amount_minor)
         filter (where prior_period and kind = 'expense'), 0)::bigint as prior_period_expense_minor,
       coalesce(-sum(amount_minor) filter (where prior_period), 0)::bigint
                                                                      as prior_period_net_minor
  from lines
 group by book_id, fiscal_year, currency;
