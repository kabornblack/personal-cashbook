-- The write path used by src/lib/ledger. Each function is one transaction.
-- All are SECURITY INVOKER, so RLS applies to everything they read and write.
--
-- Sign convention: positive = debit, negative = credit.

-- Helpers live in a schema the Data API does not expose.
create schema ledger_private;
grant usage on schema ledger_private to authenticated;

-- Internal: one entry with two postings (+amount to debit, -amount to credit).
create function ledger_private.post_pair(
  p_book_id         uuid,
  p_kind            public.entry_kind,
  p_entry_date      date,
  p_description     text,
  p_counterparty_id uuid,
  p_note            text,
  p_debit_account   uuid,
  p_credit_account  uuid,
  p_amount_minor    bigint,
  p_currency        text
) returns uuid
language plpgsql set search_path = '' as $$
declare
  v_entry_id uuid;
begin
  if p_amount_minor is null or p_amount_minor <= 0 then
    raise exception 'amount must be a positive number of minor units'
      using errcode = 'invalid_parameter_value';
  end if;
  if p_currency is null or p_currency !~ '^[A-Z]{3}$' then
    raise exception 'currency must be a three-letter upper-case ISO code'
      using errcode = 'invalid_parameter_value';
  end if;

  insert into public.entries
    (book_id, entry_date, description, kind, counterparty_id, note, created_by)
  values
    (p_book_id, p_entry_date, p_description, p_kind, p_counterparty_id, p_note, auth.uid())
  returning id into v_entry_id;

  insert into public.postings (entry_id, account_id, book_id, amount_minor, currency)
  values
    (v_entry_id, p_debit_account,  p_book_id,  p_amount_minor, p_currency),
    (v_entry_id, p_credit_account, p_book_id, -p_amount_minor, p_currency);

  return v_entry_id;
end;
$$;

-- Internal: the money account the user picked must be a real asset account of
-- this book, not a person's account.
create function ledger_private.check_cash_account(p_book_id uuid, p_account_id uuid) returns void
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

-- money_in: cash +X, income account -X
create function public.record_money_in(
  p_book_id uuid, p_amount_minor bigint, p_currency text, p_entry_date date,
  p_description text, p_category_id uuid, p_cash_account_id uuid,
  p_counterparty_id uuid default null, p_note text default null
) returns uuid
language plpgsql set search_path = '' as $$
begin
  perform ledger_private.check_cash_account(p_book_id, p_cash_account_id);
  return ledger_private.post_pair(
    p_book_id, 'money_in', p_entry_date, p_description, p_counterparty_id, p_note,
    p_cash_account_id,
    ledger_private.category_account(p_book_id, p_category_id, 'income'),
    p_amount_minor, p_currency);
end;
$$;

-- money_out: expense account +X, cash -X
create function public.record_money_out(
  p_book_id uuid, p_amount_minor bigint, p_currency text, p_entry_date date,
  p_description text, p_category_id uuid, p_cash_account_id uuid,
  p_counterparty_id uuid default null, p_note text default null
) returns uuid
language plpgsql set search_path = '' as $$
begin
  perform ledger_private.check_cash_account(p_book_id, p_cash_account_id);
  return ledger_private.post_pair(
    p_book_id, 'money_out', p_entry_date, p_description, p_counterparty_id, p_note,
    ledger_private.category_account(p_book_id, p_category_id, 'expense'),
    p_cash_account_id,
    p_amount_minor, p_currency);
end;
$$;

-- lend: counterparty +X, cash -X
create function public.record_lend(
  p_book_id uuid, p_amount_minor bigint, p_currency text, p_entry_date date,
  p_description text, p_counterparty_id uuid, p_cash_account_id uuid,
  p_note text default null
) returns uuid
language plpgsql set search_path = '' as $$
begin
  perform ledger_private.check_cash_account(p_book_id, p_cash_account_id);
  return ledger_private.post_pair(
    p_book_id, 'lend', p_entry_date, p_description, p_counterparty_id, p_note,
    ledger_private.counterparty_account(p_book_id, p_counterparty_id),
    p_cash_account_id,
    p_amount_minor, p_currency);
end;
$$;

-- borrow: cash +X, counterparty -X
create function public.record_borrow(
  p_book_id uuid, p_amount_minor bigint, p_currency text, p_entry_date date,
  p_description text, p_counterparty_id uuid, p_cash_account_id uuid,
  p_note text default null
) returns uuid
language plpgsql set search_path = '' as $$
begin
  perform ledger_private.check_cash_account(p_book_id, p_cash_account_id);
  return ledger_private.post_pair(
    p_book_id, 'borrow', p_entry_date, p_description, p_counterparty_id, p_note,
    p_cash_account_id,
    ledger_private.counterparty_account(p_book_id, p_counterparty_id),
    p_amount_minor, p_currency);
end;
$$;

-- repayment_in (they repay you):  cash +X, counterparty -X
-- repayment_out (you repay them): counterparty +X, cash -X
create function public.record_repayment(
  p_book_id uuid, p_direction text, p_amount_minor bigint, p_currency text,
  p_entry_date date, p_description text, p_counterparty_id uuid,
  p_cash_account_id uuid, p_note text default null
) returns uuid
language plpgsql set search_path = '' as $$
declare
  v_cp_account uuid;
begin
  if p_direction is null or p_direction not in ('in', 'out') then
    raise exception 'repayment direction must be ''in'' or ''out'''
      using errcode = 'invalid_parameter_value';
  end if;
  perform ledger_private.check_cash_account(p_book_id, p_cash_account_id);
  v_cp_account := ledger_private.counterparty_account(p_book_id, p_counterparty_id);

  return ledger_private.post_pair(
    p_book_id,
    case p_direction when 'in' then 'repayment_in' else 'repayment_out' end::public.entry_kind,
    p_entry_date, p_description, p_counterparty_id, p_note,
    case p_direction when 'in' then p_cash_account_id else v_cp_account end,
    case p_direction when 'in' then v_cp_account else p_cash_account_id end,
    p_amount_minor, p_currency);
end;
$$;

-- Writes the exact negation of an entry and links the two. The reversal keeps
-- the original's date unless told otherwise, so a corrected mistake also
-- disappears from the year it was recorded in.
create function public.reverse_entry(
  p_entry_id uuid, p_entry_date date default null, p_description text default null
) returns uuid
language plpgsql set search_path = '' as $$
declare
  v_original public.entries;
  v_reversal_id uuid;
begin
  -- FOR UPDATE serialises two concurrent reversals of the same entry.
  select * into v_original from public.entries e where e.id = p_entry_id for update;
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

  insert into public.entries
    (book_id, entry_date, description, kind, counterparty_id, created_by, reverses)
  values
    (v_original.book_id,
     coalesce(p_entry_date, v_original.entry_date),
     coalesce(p_description, 'Reversal: ' || v_original.description),
     v_original.kind, v_original.counterparty_id, auth.uid(), v_original.id)
  returning id into v_reversal_id;

  insert into public.postings (entry_id, account_id, book_id, amount_minor, currency)
  select v_reversal_id, p.account_id, p.book_id, -p.amount_minor, p.currency
    from public.postings p
   where p.entry_id = v_original.id;

  update public.entries set reversed_by = v_reversal_id where id = v_original.id;

  return v_reversal_id;
end;
$$;

revoke all on all functions in schema public from public, anon, authenticated;
revoke all on all functions in schema ledger_private from public, anon, authenticated;

grant execute on function
  ledger_private.post_pair(uuid, public.entry_kind, date, text, uuid, text, uuid, uuid, bigint, text),
  ledger_private.check_cash_account(uuid, uuid),
  ledger_private.category_account(uuid, uuid, public.category_direction),
  ledger_private.counterparty_account(uuid, uuid),
  public.record_money_in(uuid, bigint, text, date, text, uuid, uuid, uuid, text),
  public.record_money_out(uuid, bigint, text, date, text, uuid, uuid, uuid, text),
  public.record_lend(uuid, bigint, text, date, text, uuid, uuid, text),
  public.record_borrow(uuid, bigint, text, date, text, uuid, uuid, text),
  public.record_repayment(uuid, text, bigint, text, date, text, uuid, uuid, text),
  public.reverse_entry(uuid, date, text)
to authenticated;
