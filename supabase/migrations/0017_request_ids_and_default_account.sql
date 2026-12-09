-- Slice 8.
--  * Request ids: a save that is sent again, because its answer never arrived,
--    returns what it already wrote instead of writing it twice.
--  * The built-in account called "cash" is now the "default account".
--  * A repayment must go the way the debt does.

-- ---------------------------------------------------------------------------
-- The default account. Only its label changes; no posting is touched.
-- ---------------------------------------------------------------------------
alter table public.accounts disable trigger accounts_before_update;
update public.accounts
   set system_key = 'default', name = 'Default account'
 where system_key = 'cash';
alter table public.accounts enable trigger accounts_before_update;

create or replace function ledger_private.add_system_accounts(p_book uuid) returns void
language sql set search_path = '' as $$
  insert into public.accounts (book_id, kind, name, system_key)
  select p_book, v.kind::public.account_kind, v.name, v.system_key
    from (values
      ('asset',  'Default account', 'default'),
      ('asset',  'Bank',            'bank'),
      ('equity', 'Opening balance', 'opening_balance'),
      ('equity', 'Owner equity',    'owner_equity'),
      ('equity', 'Written off',     'write_off')
    ) as v (kind, name, system_key)
   where not exists (
     select 1 from public.accounts a
      where a.book_id = p_book and a.system_key = v.system_key
   );
$$;

create or replace function ledger_private.money_account(p_book_id uuid, p_account_id uuid)
returns uuid
language plpgsql set search_path = '' as $$
begin
  if not exists (
    select 1 from public.accounts a
     where a.id = p_account_id and a.book_id = p_book_id
       and a.kind = 'asset' and a.counterparty_id is null
  ) then
    raise exception 'account % is not a money account of this book', p_account_id
      using errcode = 'invalid_parameter_value';
  end if;
  return p_account_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Request ids. UNIQUE PER BOOK, so one owner's ids can never collide with, or
-- reveal anything about, another's. The constraint is what guarantees it; the
-- functions below only turn the second attempt into an answer. Both columns are
-- covered by the append-only guard, which rejects any change but reversed_by.
--
-- request_hash is what was asked for, so that an id reused for something else is
-- refused rather than answered with the wrong entry.
-- ---------------------------------------------------------------------------
alter table public.entries
  add column request_id uuid,
  add column request_hash text,
  add constraint entries_book_request_unique unique (book_id, request_id),
  add constraint entries_request_hashed
    check ((request_id is null) = (request_hash is null));

-- jsonb prints its keys in a fixed order. Nulls are dropped, so a field added
-- later with a null default does not change what an old request hashes to.
create function ledger_private.fingerprint(p jsonb) returns text
language sql immutable set search_path = '' as $$
  select encode(sha256(convert_to(jsonb_strip_nulls(p)::text, 'UTF8')), 'hex');
$$;

-- The entry this request already wrote, or null. The caller must hold the book's
-- lock, so that two attempts arriving together are taken one after the other.
-- SQLSTATE CB001 is ours: the client never sends such a request again.
create function ledger_private.replay(p_book_id uuid, p_request_id uuid, p_hash text)
returns uuid
language plpgsql set search_path = '' as $$
declare
  v_id uuid;
  v_hash text;
begin
  select e.id, e.request_hash into v_id, v_hash
    from public.entries e
   where e.book_id = p_book_id and e.request_id = p_request_id;
  if v_id is not null and v_hash is distinct from p_hash then
    raise exception 'this request id has already recorded something else'
      using errcode = 'CB001';
  end if;
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- As in 0011, now taking the request and the default account's new name.
-- ---------------------------------------------------------------------------
drop function ledger_private.post(uuid, jsonb, uuid);

create function ledger_private.post(
  p_book_id uuid, p jsonb, p_replaces uuid, p_request_id uuid, p_request_hash text
) returns uuid
language plpgsql set search_path = '' as $$
declare
  v_type text := p ->> 'type';
  v_amount bigint := (p ->> 'amount_minor')::bigint;
  v_currency text := p ->> 'currency';
  v_direction text := p ->> 'direction';
  v_counterparty uuid := (p ->> 'counterparty_id')::uuid;
  v_account uuid := (p ->> 'account_id')::uuid;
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
      v_debit := ledger_private.money_account(p_book_id, v_account);
      v_credit := ledger_private.category_account(p_book_id, v_category, 'income');

    when 'money_out' then
      v_kind := 'money_out';
      v_debit := ledger_private.category_account(p_book_id, v_category, 'expense');
      v_credit := ledger_private.money_account(p_book_id, v_account);

    when 'lend' then
      v_kind := 'lend';
      v_debit := ledger_private.counterparty_account(p_book_id, v_counterparty);
      v_credit := ledger_private.money_account(p_book_id, v_account);

    when 'borrow' then
      v_kind := 'borrow';
      v_debit := ledger_private.money_account(p_book_id, v_account);
      v_credit := ledger_private.counterparty_account(p_book_id, v_counterparty);

    when 'repayment' then
      if v_direction is null or v_direction not in ('in', 'out') then
        raise exception 'repayment direction must be ''in'' or ''out'''
          using errcode = 'invalid_parameter_value';
      end if;
      v_person := ledger_private.counterparty_account(p_book_id, v_counterparty);
      v_account := ledger_private.money_account(p_book_id, v_account);
      -- The caller says which way, from figures that may be out of date; what is
      -- owed now decides. The book's lock keeps it still until this commits.
      -- Paying more than is owed is allowed and turns the debt round.
      select coalesce(sum(x.amount_minor), 0) into v_owed
        from public.postings x
        join public.accounts a on a.id = x.account_id
       where a.id = v_person and x.currency = v_currency;
      if v_direction = 'in' and v_owed <= 0 then
        raise exception 'They owe you nothing in %, so this cannot be their repayment. Record the loan first, or use Earlier debts if the debt is from before this app.',
          v_currency using errcode = 'check_violation';
      end if;
      if v_direction = 'out' and v_owed >= 0 then
        raise exception 'You owe them nothing in %, so this cannot be your repayment. Record the borrowing first, or use Earlier debts if the debt is from before this app.',
          v_currency using errcode = 'check_violation';
      end if;
      if v_direction = 'in' then
        v_kind := 'repayment_in';  v_debit := v_account; v_credit := v_person;
      else
        v_kind := 'repayment_out'; v_debit := v_person;  v_credit := v_account;
      end if;

    -- An existing debt: no money moves.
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
      v_debit := ledger_private.system_account(p_book_id, 'write_off');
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
    (book_id, entry_date, description, kind, counterparty_id, note, created_by, replaces,
     source_doc_ref, request_id, request_hash)
  values
    (p_book_id, (p ->> 'entry_date')::date, p ->> 'description', v_kind, v_counterparty,
     p ->> 'note', auth.uid(), p_replaces,
     nullif(trim(p ->> 'source_doc_ref'), ''), p_request_id, p_request_hash)
  returning id into v_entry_id;

  insert into public.postings (entry_id, account_id, book_id, amount_minor, currency)
  values
    (v_entry_id, v_debit,  p_book_id,  v_amount, v_currency),
    (v_entry_id, v_credit, p_book_id, -v_amount, v_currency);

  perform ledger_private.assert_shape(v_entry_id);
  return v_entry_id;
end;
$$;

-- What every record_ function does: answer a repeat, otherwise write. The repeat
-- is answered before anything is checked, because the world may have moved on: a
-- write-off sent twice would now exceed what is owed.
create function ledger_private.post_once(p_book_id uuid, p jsonb, p_request_id uuid)
returns uuid
language plpgsql set search_path = '' as $$
declare
  v_hash text;
  v_existing uuid;
begin
  if p_request_id is not null then
    perform ledger_private.require_book(p_book_id);
    v_hash := ledger_private.fingerprint(p);
    v_existing := ledger_private.replay(p_book_id, p_request_id, v_hash);
    if v_existing is not null then
      return v_existing;
    end if;
  end if;
  return ledger_private.post(p_book_id, p, null, p_request_id, v_hash);
end;
$$;

-- As in 0014, now able to carry a request.
drop function ledger_private.reverse(uuid, date, text, date, text);

create function ledger_private.reverse(
  p_entry_id uuid, p_entry_date date, p_description text, p_today date,
  p_source_doc_ref text, p_request_id uuid, p_request_hash text
) returns uuid
language plpgsql set search_path = '' as $$
declare
  v_original public.entries;
  v_locked date;
  v_date date;
  v_note text;
  v_reversal_id uuid;
begin
  -- The book first, then the entry: the same order as every other ledger write.
  perform 1 from public.books b
    where b.owner_id = auth.uid()
      and b.id = (select e.book_id from public.entries e where e.id = p_entry_id)
      for no key update;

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
    (book_id, entry_date, description, kind, counterparty_id, note, created_by, reverses,
     source_doc_ref, request_id, request_hash)
  values
    (v_original.book_id, v_date,
     coalesce(p_description, 'Reversal: ' || v_original.description),
     v_original.kind, v_original.counterparty_id, v_note, auth.uid(), v_original.id,
     coalesce(nullif(trim(p_source_doc_ref), ''), v_original.source_doc_ref),
     p_request_id, p_request_hash)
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
-- The public functions. Each gains p_request_id; it is optional, and without it
-- a call behaves as before.
-- ---------------------------------------------------------------------------
drop function public.record_money_in(uuid, bigint, text, date, text, uuid, uuid, uuid, text, text);
drop function public.record_money_out(uuid, bigint, text, date, text, uuid, uuid, uuid, text, text);
drop function public.record_lend(uuid, bigint, text, date, text, uuid, uuid, text, text);
drop function public.record_borrow(uuid, bigint, text, date, text, uuid, uuid, text, text);
drop function public.record_repayment(uuid, text, bigint, text, date, text, uuid, uuid, text, text);
drop function public.record_opening_balance(uuid, text, bigint, text, date, text, uuid, text, text);
drop function public.record_write_off(uuid, bigint, text, date, text, uuid, text, text);
drop function public.reverse_entry(uuid, date, text, date, text);
drop function public.edit_entry(uuid, jsonb, date);

create function public.record_money_in(
  p_book_id uuid, p_amount_minor bigint, p_currency text, p_entry_date date,
  p_description text, p_category_id uuid, p_account_id uuid,
  p_counterparty_id uuid default null, p_note text default null,
  p_source_doc_ref text default null, p_request_id uuid default null
) returns uuid
language sql security definer set search_path = '' as $$
  select ledger_private.post_once(p_book_id, jsonb_build_object(
    'type', 'money_in', 'amount_minor', p_amount_minor, 'currency', p_currency,
    'entry_date', p_entry_date, 'description', p_description, 'category_id', p_category_id,
    'account_id', p_account_id, 'counterparty_id', p_counterparty_id,
    'note', p_note, 'source_doc_ref', p_source_doc_ref), p_request_id);
$$;

create function public.record_money_out(
  p_book_id uuid, p_amount_minor bigint, p_currency text, p_entry_date date,
  p_description text, p_category_id uuid, p_account_id uuid,
  p_counterparty_id uuid default null, p_note text default null,
  p_source_doc_ref text default null, p_request_id uuid default null
) returns uuid
language sql security definer set search_path = '' as $$
  select ledger_private.post_once(p_book_id, jsonb_build_object(
    'type', 'money_out', 'amount_minor', p_amount_minor, 'currency', p_currency,
    'entry_date', p_entry_date, 'description', p_description, 'category_id', p_category_id,
    'account_id', p_account_id, 'counterparty_id', p_counterparty_id,
    'note', p_note, 'source_doc_ref', p_source_doc_ref), p_request_id);
$$;

create function public.record_lend(
  p_book_id uuid, p_amount_minor bigint, p_currency text, p_entry_date date,
  p_description text, p_counterparty_id uuid, p_account_id uuid,
  p_note text default null, p_source_doc_ref text default null,
  p_request_id uuid default null
) returns uuid
language sql security definer set search_path = '' as $$
  select ledger_private.post_once(p_book_id, jsonb_build_object(
    'type', 'lend', 'amount_minor', p_amount_minor, 'currency', p_currency,
    'entry_date', p_entry_date, 'description', p_description,
    'counterparty_id', p_counterparty_id, 'account_id', p_account_id,
    'note', p_note, 'source_doc_ref', p_source_doc_ref), p_request_id);
$$;

create function public.record_borrow(
  p_book_id uuid, p_amount_minor bigint, p_currency text, p_entry_date date,
  p_description text, p_counterparty_id uuid, p_account_id uuid,
  p_note text default null, p_source_doc_ref text default null,
  p_request_id uuid default null
) returns uuid
language sql security definer set search_path = '' as $$
  select ledger_private.post_once(p_book_id, jsonb_build_object(
    'type', 'borrow', 'amount_minor', p_amount_minor, 'currency', p_currency,
    'entry_date', p_entry_date, 'description', p_description,
    'counterparty_id', p_counterparty_id, 'account_id', p_account_id,
    'note', p_note, 'source_doc_ref', p_source_doc_ref), p_request_id);
$$;

create function public.record_repayment(
  p_book_id uuid, p_direction text, p_amount_minor bigint, p_currency text,
  p_entry_date date, p_description text, p_counterparty_id uuid,
  p_account_id uuid, p_note text default null, p_source_doc_ref text default null,
  p_request_id uuid default null
) returns uuid
language sql security definer set search_path = '' as $$
  select ledger_private.post_once(p_book_id, jsonb_build_object(
    'type', 'repayment', 'direction', p_direction, 'amount_minor', p_amount_minor,
    'currency', p_currency, 'entry_date', p_entry_date, 'description', p_description,
    'counterparty_id', p_counterparty_id, 'account_id', p_account_id,
    'note', p_note, 'source_doc_ref', p_source_doc_ref), p_request_id);
$$;

create function public.record_opening_balance(
  p_book_id uuid, p_direction text, p_amount_minor bigint, p_currency text,
  p_entry_date date, p_description text, p_counterparty_id uuid,
  p_note text default null, p_source_doc_ref text default null,
  p_request_id uuid default null
) returns uuid
language sql security definer set search_path = '' as $$
  select ledger_private.post_once(p_book_id, jsonb_build_object(
    'type', 'opening_balance', 'direction', p_direction, 'amount_minor', p_amount_minor,
    'currency', p_currency, 'entry_date', p_entry_date, 'description', p_description,
    'counterparty_id', p_counterparty_id, 'note', p_note,
    'source_doc_ref', p_source_doc_ref), p_request_id);
$$;

create function public.record_write_off(
  p_book_id uuid, p_amount_minor bigint, p_currency text, p_entry_date date,
  p_description text, p_counterparty_id uuid, p_note text default null,
  p_source_doc_ref text default null, p_request_id uuid default null
) returns uuid
language sql security definer set search_path = '' as $$
  select ledger_private.post_once(p_book_id, jsonb_build_object(
    'type', 'write_off', 'amount_minor', p_amount_minor, 'currency', p_currency,
    'entry_date', p_entry_date, 'description', p_description,
    'counterparty_id', p_counterparty_id, 'note', p_note,
    'source_doc_ref', p_source_doc_ref), p_request_id);
$$;

-- A repeated reversal returns the reversal already written, instead of failing
-- with "already reversed". p_today is left out of the fingerprint: it can differ
-- between two attempts either side of midnight.
create function public.reverse_entry(
  p_entry_id uuid, p_entry_date date default null, p_description text default null,
  p_today date default null, p_source_doc_ref text default null,
  p_request_id uuid default null
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_book_id uuid;
  v_hash text;
  v_existing uuid;
begin
  if p_request_id is not null then
    select e.book_id into v_book_id
      from public.entries e join public.books b on b.id = e.book_id
     where e.id = p_entry_id and b.owner_id = auth.uid();
    -- Not found: reverse() below says so.
    if v_book_id is not null then
      perform ledger_private.require_book(v_book_id);
      v_hash := ledger_private.fingerprint(jsonb_build_object(
        'type', 'reverse', 'entry_id', p_entry_id, 'entry_date', p_entry_date,
        'description', p_description, 'source_doc_ref', p_source_doc_ref));
      v_existing := ledger_private.replay(v_book_id, p_request_id, v_hash);
      if v_existing is not null then
        return v_existing;
      end if;
    end if;
  end if;
  return ledger_private.reverse(
    p_entry_id, p_entry_date, p_description, p_today, p_source_doc_ref,
    p_request_id, v_hash);
end;
$$;

-- An edit writes two entries. The replacement carries the request; the reversal
-- it also finds through the original's reversed_by.
create function public.edit_entry(
  p_entry_id uuid, p_replacement jsonb, p_today date default null,
  p_request_id uuid default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_reversal_id uuid;
  v_replacement_id uuid;
  v_book_id uuid;
  v_hash text;
begin
  if p_request_id is not null then
    select e.book_id into v_book_id
      from public.entries e join public.books b on b.id = e.book_id
     where e.id = p_entry_id and b.owner_id = auth.uid();
    if v_book_id is not null then
      perform ledger_private.require_book(v_book_id);
      v_hash := ledger_private.fingerprint(jsonb_build_object(
        'type', 'edit', 'entry_id', p_entry_id, 'replacement', p_replacement));
      v_replacement_id := ledger_private.replay(v_book_id, p_request_id, v_hash);
      if v_replacement_id is not null then
        select e.reversed_by into v_reversal_id
          from public.entries e where e.id = p_entry_id;
        return jsonb_build_object(
          'reversal_id', v_reversal_id, 'replacement_id', v_replacement_id);
      end if;
    end if;
  end if;

  -- Establishes ownership, so it must come first.
  v_reversal_id := ledger_private.reverse(p_entry_id, null, null, p_today, null, null, null);
  select e.book_id into v_book_id from public.entries e where e.id = p_entry_id;
  v_replacement_id := ledger_private.post(
    v_book_id, p_replacement, p_entry_id, p_request_id, v_hash);
  return jsonb_build_object('reversal_id', v_reversal_id, 'replacement_id', v_replacement_id);
end;
$$;

-- Stated, not assumed: hosted projects start with broader defaults (see 0016).
revoke all on function
  public.record_money_in(uuid, bigint, text, date, text, uuid, uuid, uuid, text, text, uuid),
  public.record_money_out(uuid, bigint, text, date, text, uuid, uuid, uuid, text, text, uuid),
  public.record_lend(uuid, bigint, text, date, text, uuid, uuid, text, text, uuid),
  public.record_borrow(uuid, bigint, text, date, text, uuid, uuid, text, text, uuid),
  public.record_repayment(uuid, text, bigint, text, date, text, uuid, uuid, text, text, uuid),
  public.record_opening_balance(uuid, text, bigint, text, date, text, uuid, text, text, uuid),
  public.record_write_off(uuid, bigint, text, date, text, uuid, text, text, uuid),
  public.reverse_entry(uuid, date, text, date, text, uuid),
  public.edit_entry(uuid, jsonb, date, uuid)
from public, anon, service_role;
revoke all on all functions in schema ledger_private from public, anon, authenticated;

grant execute on function
  public.record_money_in(uuid, bigint, text, date, text, uuid, uuid, uuid, text, text, uuid),
  public.record_money_out(uuid, bigint, text, date, text, uuid, uuid, uuid, text, text, uuid),
  public.record_lend(uuid, bigint, text, date, text, uuid, uuid, text, text, uuid),
  public.record_borrow(uuid, bigint, text, date, text, uuid, uuid, text, text, uuid),
  public.record_repayment(uuid, text, bigint, text, date, text, uuid, uuid, text, text, uuid),
  public.record_opening_balance(uuid, text, bigint, text, date, text, uuid, text, text, uuid),
  public.record_write_off(uuid, bigint, text, date, text, uuid, text, text, uuid),
  public.reverse_entry(uuid, date, text, date, text, uuid),
  public.edit_entry(uuid, jsonb, date, uuid)
to authenticated;
