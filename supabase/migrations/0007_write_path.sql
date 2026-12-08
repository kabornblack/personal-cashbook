-- Amendments A (lockdown), C (opening balances), D (write-off), E (edit) and the
-- reversal half of G.
--
-- `authenticated` can no longer write entries or postings. The functions below
-- are SECURITY DEFINER, so RLS does NOT apply inside them: every one of them
-- must establish ownership itself, which ledger_private.require_book and
-- ledger_private.reverse do.

revoke insert, update, delete on public.entries  from authenticated;
revoke insert, update, delete on public.postings from authenticated;

drop policy entries_insert_own  on public.entries;
drop policy entries_update_own  on public.entries;
drop policy postings_insert_own on public.postings;

drop function public.record_money_in(uuid, bigint, text, date, text, uuid, uuid, uuid, text);
drop function public.record_money_out(uuid, bigint, text, date, text, uuid, uuid, uuid, text);
drop function public.record_lend(uuid, bigint, text, date, text, uuid, uuid, text);
drop function public.record_borrow(uuid, bigint, text, date, text, uuid, uuid, text);
drop function public.record_repayment(uuid, text, bigint, text, date, text, uuid, uuid, text);
drop function public.reverse_entry(uuid, date, text);
drop function ledger_private.post_pair(
  uuid, public.entry_kind, date, text, uuid, text, uuid, uuid, bigint, text);
drop function ledger_private.check_cash_account(uuid, uuid);
drop function ledger_private.category_account(uuid, uuid, public.category_direction);
drop function ledger_private.counterparty_account(uuid, uuid);

revoke usage on schema ledger_private from authenticated;

-- ---------------------------------------------------------------------------
-- Private helpers (callable only from the definer functions)
-- ---------------------------------------------------------------------------
create function ledger_private.require_book(p_book_id uuid) returns void
language plpgsql set search_path = '' as $$
begin
  if not exists (
    select 1 from public.books b where b.id = p_book_id and b.owner_id = auth.uid()
  ) then
    raise exception 'book % not found', p_book_id using errcode = 'no_data_found';
  end if;
end;
$$;

create function ledger_private.money_account(p_book_id uuid, p_account_id uuid) returns uuid
language plpgsql set search_path = '' as $$
begin
  if not exists (
    select 1 from public.accounts a
     where a.id = p_account_id and a.book_id = p_book_id
       and a.kind = 'asset' and a.counterparty_id is null
  ) then
    raise exception 'cash account % is not a money account of this book', p_account_id
      using errcode = 'invalid_parameter_value';
  end if;
  return p_account_id;
end;
$$;

create function ledger_private.category_account(
  p_book_id uuid, p_category_id uuid, p_direction public.category_direction
) returns uuid
language plpgsql set search_path = '' as $$
declare
  v_account_id uuid;
begin
  select c.account_id into v_account_id
    from public.categories c
   where c.id = p_category_id and c.book_id = p_book_id and c.direction = p_direction;
  if not found then
    raise exception 'category % is not an % category of this book', p_category_id, p_direction
      using errcode = 'invalid_parameter_value';
  end if;
  return v_account_id;
end;
$$;

create function ledger_private.counterparty_account(p_book_id uuid, p_counterparty_id uuid)
returns uuid
language plpgsql set search_path = '' as $$
declare
  v_account_id uuid;
begin
  select a.id into v_account_id
    from public.accounts a
   where a.book_id = p_book_id and a.counterparty_id = p_counterparty_id;
  if not found then
    raise exception 'counterparty % has no account in this book', p_counterparty_id
      using errcode = 'invalid_parameter_value';
  end if;
  return v_account_id;
end;
$$;

create function ledger_private.system_account(p_book_id uuid, p_system_key text) returns uuid
language plpgsql set search_path = '' as $$
declare
  v_account_id uuid;
begin
  select a.id into v_account_id
    from public.accounts a
   where a.book_id = p_book_id and a.system_key = p_system_key;
  if not found then
    raise exception 'this book has no % account', p_system_key
      using errcode = 'invalid_parameter_value';
  end if;
  return v_account_id;
end;
$$;

-- The postings of an entry must be what its entry_kind says happened. Checked
-- against the rows actually written, after writing them.
create function ledger_private.assert_shape(p_entry_id uuid) returns void
language plpgsql set search_path = '' as $$
declare
  e public.entries;
  d public.accounts;  -- debited (+)
  c public.accounts;  -- credited (-)
  d_money boolean;
  c_money boolean;
  d_person boolean;
  c_person boolean;
  v_ok boolean;
begin
  select * into e from public.entries x where x.id = p_entry_id;

  if (select count(*) <> 2 or count(distinct p.currency) <> 1
             or count(*) filter (where p.amount_minor > 0) <> 1
        from public.postings p where p.entry_id = p_entry_id) then
    raise exception 'a % entry needs one debit and one credit in one currency', e.kind
      using errcode = 'check_violation';
  end if;

  select a.* into d from public.postings p join public.accounts a on a.id = p.account_id
   where p.entry_id = p_entry_id and p.amount_minor > 0;
  select a.* into c from public.postings p join public.accounts a on a.id = p.account_id
   where p.entry_id = p_entry_id and p.amount_minor < 0;

  d_money  := d.kind = 'asset' and d.counterparty_id is null;
  c_money  := c.kind = 'asset' and c.counterparty_id is null;
  d_person := coalesce(d.counterparty_id = e.counterparty_id, false);
  c_person := coalesce(c.counterparty_id = e.counterparty_id, false);

  v_ok := case e.kind
    when 'money_in'      then d_money and c.kind = 'income'
    when 'money_out'     then d.kind = 'expense' and d.system_key is distinct from 'bad_debt'
                              and c_money
    when 'lend'          then d_person and c_money
    when 'repayment_out' then d_person and c_money
    when 'borrow'        then d_money and c_person
    when 'repayment_in'  then d_money and c_person
    when 'transfer'      then d_money and c_money and d.id <> c.id
    when 'adjustment'    then
         -- opening balance: a person or money account against equity
         ((d_person or d_money)
            and coalesce(c.system_key in ('opening_balance', 'owner_equity'), false))
      or ((c_person or c_money)
            and coalesce(d.system_key in ('opening_balance', 'owner_equity'), false))
         -- write-off of what a person owes
      or (coalesce(d.system_key = 'bad_debt', false) and c_person)
  end;

  if v_ok is not true then
    raise exception 'postings do not match a % entry', e.kind using errcode = 'check_violation';
  end if;
end;
$$;

-- The single place that turns a request into an entry with postings.
create function ledger_private.post(p_book_id uuid, p jsonb, p_replaces uuid) returns uuid
language plpgsql set search_path = '' as $$
declare
  v_type text := p ->> 'type';
  v_amount bigint := (p ->> 'amount_minor')::bigint;
  v_currency text := p ->> 'currency';
  v_direction text := p ->> 'direction';
  v_counterparty uuid := (p ->> 'counterparty_id')::uuid;
  v_cash uuid := (p ->> 'cash_account_id')::uuid;
  v_category uuid := (p ->> 'category_id')::uuid;
  v_kind public.entry_kind;
  v_debit uuid;
  v_credit uuid;
  v_person uuid;
  v_owed numeric;
  v_entry_id uuid;
begin
  perform ledger_private.require_book(p_book_id);

  if v_amount is null or v_amount <= 0 then
    raise exception 'amount must be a positive number of minor units'
      using errcode = 'invalid_parameter_value';
  end if;
  if v_currency is null or v_currency !~ '^[A-Z]{3}$' then
    raise exception 'currency must be a three-letter upper-case ISO code'
      using errcode = 'invalid_parameter_value';
  end if;

  case v_type
    when 'money_in' then
      v_kind := 'money_in';
      v_debit := ledger_private.money_account(p_book_id, v_cash);
      v_credit := ledger_private.category_account(p_book_id, v_category, 'income');

    when 'money_out' then
      v_kind := 'money_out';
      v_debit := ledger_private.category_account(p_book_id, v_category, 'expense');
      v_credit := ledger_private.money_account(p_book_id, v_cash);

    when 'lend' then
      v_kind := 'lend';
      v_debit := ledger_private.counterparty_account(p_book_id, v_counterparty);
      v_credit := ledger_private.money_account(p_book_id, v_cash);

    when 'borrow' then
      v_kind := 'borrow';
      v_debit := ledger_private.money_account(p_book_id, v_cash);
      v_credit := ledger_private.counterparty_account(p_book_id, v_counterparty);

    when 'repayment' then
      if v_direction is null or v_direction not in ('in', 'out') then
        raise exception 'repayment direction must be ''in'' or ''out'''
          using errcode = 'invalid_parameter_value';
      end if;
      v_person := ledger_private.counterparty_account(p_book_id, v_counterparty);
      v_cash := ledger_private.money_account(p_book_id, v_cash);
      if v_direction = 'in' then
        v_kind := 'repayment_in';  v_debit := v_cash;   v_credit := v_person;
      else
        v_kind := 'repayment_out'; v_debit := v_person; v_credit := v_cash;
      end if;

    -- An existing debt: never touches cash.
    when 'opening_balance' then
      if v_direction is null or v_direction not in ('owed_to_you', 'owed_by_you') then
        raise exception 'direction must be ''owed_to_you'' or ''owed_by_you'''
          using errcode = 'invalid_parameter_value';
      end if;
      v_kind := 'adjustment';
      v_person := ledger_private.counterparty_account(p_book_id, v_counterparty);
      v_debit := ledger_private.system_account(p_book_id, 'opening_balance');
      if v_direction = 'owed_to_you' then
        v_credit := v_debit; v_debit := v_person;
      else
        v_credit := v_person;
      end if;

    -- Forgiving a loan: only up to what the person currently owes.
    when 'write_off' then
      v_kind := 'adjustment';
      v_credit := ledger_private.counterparty_account(p_book_id, v_counterparty);
      v_debit := ledger_private.system_account(p_book_id, 'bad_debt');
      -- Serialises two write-offs of the same person.
      perform 1 from public.accounts a where a.id = v_credit for update;
      select coalesce(sum(x.amount_minor), 0) into v_owed
        from public.postings x
       where x.account_id = v_credit and x.currency = v_currency;
      if v_amount > v_owed then
        raise exception 'cannot write off more than is owed (% % minor units)',
          greatest(v_owed, 0), v_currency using errcode = 'invalid_parameter_value';
      end if;

    else
      raise exception 'unknown entry type %', coalesce(v_type, '(none)')
        using errcode = 'invalid_parameter_value';
  end case;

  insert into public.entries
    (book_id, entry_date, description, kind, counterparty_id, note, created_by, replaces)
  values
    (p_book_id, (p ->> 'entry_date')::date, p ->> 'description', v_kind, v_counterparty,
     p ->> 'note', auth.uid(), p_replaces)
  returning id into v_entry_id;

  insert into public.postings (entry_id, account_id, book_id, amount_minor, currency)
  values
    (v_entry_id, v_debit,  p_book_id,  v_amount, v_currency),
    (v_entry_id, v_credit, p_book_id, -v_amount, v_currency);

  perform ledger_private.assert_shape(v_entry_id);
  return v_entry_id;
end;
$$;

-- The exact negation of an entry. Dated like the original, unless that date is
-- locked: then dated today, with the original date kept in the note.
-- p_today is the user's local date, accepted only within a day of the server's.
create function ledger_private.reverse(
  p_entry_id uuid, p_entry_date date, p_description text, p_today date
) returns uuid
language plpgsql set search_path = '' as $$
declare
  v_original public.entries;
  v_locked date;
  v_date date;
  v_note text;
  v_reversal_id uuid;
begin
  -- FOR UPDATE serialises two concurrent reversals of the same entry.
  select e.* into v_original
    from public.entries e
    join public.books b on b.id = e.book_id
   where e.id = p_entry_id and b.owner_id = auth.uid()
     for update of e;
  if not found then
    raise exception 'entry % not found', p_entry_id using errcode = 'no_data_found';
  end if;
  if v_original.reversed_by is not null then
    raise exception 'entry % is already reversed', p_entry_id
      using errcode = 'restrict_violation';
  end if;
  if v_original.reverses is not null then
    raise exception 'a reversing entry cannot itself be reversed'
      using errcode = 'restrict_violation';
  end if;
  if p_today is not null and abs(p_today - current_date) > 1 then
    raise exception 'today''s date % does not match the server''s', p_today
      using errcode = 'invalid_parameter_value';
  end if;

  select b.locked_through_date into v_locked
    from public.books b where b.id = v_original.book_id for share;

  if v_original.entry_date <= v_locked then
    v_date := coalesce(p_entry_date, greatest(coalesce(p_today, current_date), v_locked + 1));
    v_note := format('Original entry dated %s, in a locked period.', v_original.entry_date);
  else
    v_date := coalesce(p_entry_date, v_original.entry_date);
  end if;

  insert into public.entries
    (book_id, entry_date, description, kind, counterparty_id, note, created_by, reverses)
  values
    (v_original.book_id, v_date,
     coalesce(p_description, 'Reversal: ' || v_original.description),
     v_original.kind, v_original.counterparty_id, v_note, auth.uid(), v_original.id)
  returning id into v_reversal_id;

  insert into public.postings (entry_id, account_id, book_id, amount_minor, currency)
  select v_reversal_id, p.account_id, p.book_id, -p.amount_minor, p.currency
    from public.postings p
   where p.entry_id = v_original.id;

  update public.entries set reversed_by = v_reversal_id where id = v_original.id;
  return v_reversal_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- The only write path
-- ---------------------------------------------------------------------------
create function public.record_money_in(
  p_book_id uuid, p_amount_minor bigint, p_currency text, p_entry_date date,
  p_description text, p_category_id uuid, p_cash_account_id uuid,
  p_counterparty_id uuid default null, p_note text default null
) returns uuid
language sql security definer set search_path = '' as $$
  select ledger_private.post(p_book_id, jsonb_build_object(
    'type', 'money_in', 'amount_minor', p_amount_minor, 'currency', p_currency,
    'entry_date', p_entry_date, 'description', p_description, 'category_id', p_category_id,
    'cash_account_id', p_cash_account_id, 'counterparty_id', p_counterparty_id,
    'note', p_note), null);
$$;

create function public.record_money_out(
  p_book_id uuid, p_amount_minor bigint, p_currency text, p_entry_date date,
  p_description text, p_category_id uuid, p_cash_account_id uuid,
  p_counterparty_id uuid default null, p_note text default null
) returns uuid
language sql security definer set search_path = '' as $$
  select ledger_private.post(p_book_id, jsonb_build_object(
    'type', 'money_out', 'amount_minor', p_amount_minor, 'currency', p_currency,
    'entry_date', p_entry_date, 'description', p_description, 'category_id', p_category_id,
    'cash_account_id', p_cash_account_id, 'counterparty_id', p_counterparty_id,
    'note', p_note), null);
$$;

create function public.record_lend(
  p_book_id uuid, p_amount_minor bigint, p_currency text, p_entry_date date,
  p_description text, p_counterparty_id uuid, p_cash_account_id uuid,
  p_note text default null
) returns uuid
language sql security definer set search_path = '' as $$
  select ledger_private.post(p_book_id, jsonb_build_object(
    'type', 'lend', 'amount_minor', p_amount_minor, 'currency', p_currency,
    'entry_date', p_entry_date, 'description', p_description,
    'counterparty_id', p_counterparty_id, 'cash_account_id', p_cash_account_id,
    'note', p_note), null);
$$;

create function public.record_borrow(
  p_book_id uuid, p_amount_minor bigint, p_currency text, p_entry_date date,
  p_description text, p_counterparty_id uuid, p_cash_account_id uuid,
  p_note text default null
) returns uuid
language sql security definer set search_path = '' as $$
  select ledger_private.post(p_book_id, jsonb_build_object(
    'type', 'borrow', 'amount_minor', p_amount_minor, 'currency', p_currency,
    'entry_date', p_entry_date, 'description', p_description,
    'counterparty_id', p_counterparty_id, 'cash_account_id', p_cash_account_id,
    'note', p_note), null);
$$;

create function public.record_repayment(
  p_book_id uuid, p_direction text, p_amount_minor bigint, p_currency text,
  p_entry_date date, p_description text, p_counterparty_id uuid,
  p_cash_account_id uuid, p_note text default null
) returns uuid
language sql security definer set search_path = '' as $$
  select ledger_private.post(p_book_id, jsonb_build_object(
    'type', 'repayment', 'direction', p_direction, 'amount_minor', p_amount_minor,
    'currency', p_currency, 'entry_date', p_entry_date, 'description', p_description,
    'counterparty_id', p_counterparty_id, 'cash_account_id', p_cash_account_id,
    'note', p_note), null);
$$;

create function public.record_opening_balance(
  p_book_id uuid, p_direction text, p_amount_minor bigint, p_currency text,
  p_entry_date date, p_description text, p_counterparty_id uuid,
  p_note text default null
) returns uuid
language sql security definer set search_path = '' as $$
  select ledger_private.post(p_book_id, jsonb_build_object(
    'type', 'opening_balance', 'direction', p_direction, 'amount_minor', p_amount_minor,
    'currency', p_currency, 'entry_date', p_entry_date, 'description', p_description,
    'counterparty_id', p_counterparty_id, 'note', p_note), null);
$$;

create function public.record_write_off(
  p_book_id uuid, p_amount_minor bigint, p_currency text, p_entry_date date,
  p_description text, p_counterparty_id uuid, p_note text default null
) returns uuid
language sql security definer set search_path = '' as $$
  select ledger_private.post(p_book_id, jsonb_build_object(
    'type', 'write_off', 'amount_minor', p_amount_minor, 'currency', p_currency,
    'entry_date', p_entry_date, 'description', p_description,
    'counterparty_id', p_counterparty_id, 'note', p_note), null);
$$;

create function public.reverse_entry(
  p_entry_id uuid, p_entry_date date default null, p_description text default null,
  p_today date default null
) returns uuid
language sql security definer set search_path = '' as $$
  select ledger_private.reverse(p_entry_id, p_entry_date, p_description, p_today);
$$;

-- Reverse and repost in one transaction. The replacement stays in the book of
-- the original and points back to it through `replaces`.
create function public.edit_entry(
  p_entry_id uuid, p_replacement jsonb, p_today date default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_reversal_id uuid;
  v_replacement_id uuid;
  v_book_id uuid;
begin
  -- Establishes ownership, so it must come first.
  v_reversal_id := ledger_private.reverse(p_entry_id, null, null, p_today);
  select e.book_id into v_book_id from public.entries e where e.id = p_entry_id;
  v_replacement_id := ledger_private.post(v_book_id, p_replacement, p_entry_id);
  return jsonb_build_object('reversal_id', v_reversal_id, 'replacement_id', v_replacement_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- A write-off is not cash: keep it out of the cash-basis figures. It remains
-- visible in v_account_balances under the bad_debt account.
-- ---------------------------------------------------------------------------
create or replace view public.v_cashbook_year_summary with (security_invoker = true) as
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
     and a.system_key is distinct from 'bad_debt'
)
select book_id,
       fiscal_year,
       currency,
       coalesce(-sum(amount_minor) filter (where kind = 'income'), 0)::bigint as income_minor,
       coalesce(sum(amount_minor) filter (where kind = 'expense'), 0)::bigint as expense_minor,
       (-sum(amount_minor))::bigint                                           as net_minor
  from lines
 group by book_id, fiscal_year, currency;

revoke all on all functions in schema public from public, anon, authenticated;
revoke all on all functions in schema ledger_private from public, anon, authenticated;

grant execute on function
  public.record_money_in(uuid, bigint, text, date, text, uuid, uuid, uuid, text),
  public.record_money_out(uuid, bigint, text, date, text, uuid, uuid, uuid, text),
  public.record_lend(uuid, bigint, text, date, text, uuid, uuid, text),
  public.record_borrow(uuid, bigint, text, date, text, uuid, uuid, text),
  public.record_repayment(uuid, text, bigint, text, date, text, uuid, uuid, text),
  public.record_opening_balance(uuid, text, bigint, text, date, text, uuid, text),
  public.record_write_off(uuid, bigint, text, date, text, uuid, text),
  public.reverse_entry(uuid, date, text, date),
  public.edit_entry(uuid, jsonb, date)
to authenticated;
