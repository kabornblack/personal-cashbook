-- Balances and totals are always computed from postings; nothing is stored.
-- Reversed entries are deliberately NOT filtered out: the reversal's negated
-- postings already net them to zero.
-- security_invoker makes each view obey the caller's RLS.

create view public.v_account_balances with (security_invoker = true) as
select a.book_id,
       a.id                       as account_id,
       a.name                     as account_name,
       a.kind,
       p.currency,
       sum(p.amount_minor)::bigint as balance_minor
  from public.accounts a
  join public.postings p on p.account_id = a.id and p.book_id = a.book_id
 group by a.book_id, a.id, a.name, a.kind, p.currency;

-- Positive: they owe the user. Negative: the user owes them.
create view public.v_counterparty_balances with (security_invoker = true) as
select c.book_id,
       c.id                        as counterparty_id,
       c.name,
       p.currency,
       sum(p.amount_minor)::bigint as balance_minor
  from public.counterparties c
  join public.accounts a on a.counterparty_id = c.id and a.book_id = c.book_id
  join public.postings p on p.account_id = a.id and p.book_id = a.book_id
 group by c.book_id, c.id, c.name, p.currency;

-- Cash basis, bucketed by entry_date. A fiscal year is labelled with the
-- calendar year in which it STARTS (start month 4: 2026-03-31 is in 2025).
create view public.v_cashbook_year_summary with (security_invoker = true) as
with lines as (
  select e.book_id,
         extract(year from
           e.entry_date - make_interval(months => b.fiscal_year_start_month - 1)
         )::int as fiscal_year,
         p.currency,
         a.kind,
         p.amount_minor
    from public.entries e
    join public.books b    on b.id = e.book_id
    join public.postings p on p.entry_id = e.id and p.book_id = e.book_id
    join public.accounts a on a.id = p.account_id and a.book_id = p.book_id
   where a.kind in ('income', 'expense')
)
select book_id,
       fiscal_year,
       currency,
       -- income is credited (negative), so flip its sign
       coalesce(-sum(amount_minor) filter (where kind = 'income'), 0)::bigint  as income_minor,
       coalesce(sum(amount_minor) filter (where kind = 'expense'), 0)::bigint  as expense_minor,
       (-sum(amount_minor))::bigint                                            as net_minor
  from lines
 group by book_id, fiscal_year, currency;

revoke all on public.v_account_balances,
              public.v_counterparty_balances,
              public.v_cashbook_year_summary
  from anon, authenticated;

grant select on public.v_account_balances,
                public.v_counterparty_balances,
                public.v_cashbook_year_summary
  to authenticated, service_role;
