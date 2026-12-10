-- Slice 12.
--  * record_payment: the caller says which way the money moved ("I paid them",
--    "They paid me"); the database, which holds the true balance, decides whether
--    that is a loan, a borrowing or a repayment, and words the description to
--    match. A stale balance on the phone can no longer make a save fail.
--    record_repayment, record_lend and record_borrow keep their direction checks.
--  * record_opening_balance_for_new_person: the person and their earlier debt are
--    created in one transaction, or not at all.

create or replace function ledger_private.post(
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
  v_description text := p ->> 'description';
  v_name text;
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

    -- Which way the money moved, and nothing else. What the entry is called
    -- follows from what is owed now: the caller's figures may be out of date, and
    -- paying or being paid is never impossible. The book's lock keeps the balance
    -- still until this commits.
    when 'payment' then
      if v_direction is null or v_direction not in ('to_them', 'from_them') then
        raise exception 'direction must be ''to_them'' or ''from_them'''
          using errcode = 'invalid_parameter_value';
      end if;
      v_person := ledger_private.counterparty_account(p_book_id, v_counterparty);
      v_account := ledger_private.money_account(p_book_id, v_account);
      select coalesce(sum(x.amount_minor), 0) into v_owed
        from public.postings x
       where x.account_id = v_person and x.currency = v_currency;
      select c.name into v_name from public.counterparties c where c.id = v_counterparty;
      if v_direction = 'to_them' then
        v_debit := v_person; v_credit := v_account;
        if v_owed < 0 then
          v_kind := 'repayment_out'; v_description := format('You paid %s back', v_name);
        else
          v_kind := 'lend'; v_description := format('Lent to %s', v_name);
        end if;
      else
        v_debit := v_account; v_credit := v_person;
        if v_owed > 0 then
          v_kind := 'repayment_in'; v_description := format('%s paid you back', v_name);
        else
          v_kind := 'borrow'; v_description := format('Borrowed from %s', v_name);
        end if;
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
    (p_book_id, (p ->> 'entry_date')::date, v_description, v_kind, v_counterparty,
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

create function public.record_payment(
  p_book_id uuid, p_direction text, p_amount_minor bigint, p_currency text,
  p_entry_date date, p_counterparty_id uuid, p_account_id uuid,
  p_note text default null, p_source_doc_ref text default null,
  p_request_id uuid default null
) returns uuid
language sql security definer set search_path = '' as $$
  select ledger_private.post_once(p_book_id, jsonb_build_object(
    'type', 'payment', 'direction', p_direction, 'amount_minor', p_amount_minor,
    'currency', p_currency, 'entry_date', p_entry_date,
    'counterparty_id', p_counterparty_id, 'account_id', p_account_id,
    'note', p_note, 'source_doc_ref', p_source_doc_ref), p_request_id);
$$;

-- A person is added with the debt that was the reason for adding them. A repeat
-- of the same request returns the entry it wrote, as in every record_ function.
create function public.record_opening_balance_for_new_person(
  p_book_id uuid, p_person_id uuid, p_person_name text, p_direction text,
  p_amount_minor bigint, p_currency text, p_entry_date date, p_description text,
  p_note text default null, p_source_doc_ref text default null,
  p_request_id uuid default null
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_payload jsonb;
  v_hash text;
  v_existing uuid;
begin
  perform ledger_private.require_book(p_book_id);
  v_payload := jsonb_build_object(
    'type', 'opening_balance', 'direction', p_direction, 'amount_minor', p_amount_minor,
    'currency', p_currency, 'entry_date', p_entry_date, 'description', p_description,
    'counterparty_id', p_person_id, 'note', p_note, 'source_doc_ref', p_source_doc_ref);
  if p_request_id is not null then
    v_hash := ledger_private.fingerprint(
      v_payload || jsonb_build_object('person_name', p_person_name));
    v_existing := ledger_private.replay(p_book_id, p_request_id, v_hash);
    if v_existing is not null then
      return v_existing;
    end if;
  end if;
  if nullif(trim(p_person_name), '') is null then
    raise exception 'a person needs a name' using errcode = 'invalid_parameter_value';
  end if;
  insert into public.counterparties (id, book_id, name)
  values (p_person_id, p_book_id, trim(p_person_name))
  on conflict (id) do nothing;
  return ledger_private.post(p_book_id, v_payload, null, p_request_id, v_hash);
end;
$$;

revoke all on function
  public.record_payment(uuid, text, bigint, text, date, uuid, uuid, text, text, uuid),
  public.record_opening_balance_for_new_person(
    uuid, uuid, text, text, bigint, text, date, text, text, text, uuid)
from public, anon, service_role;
grant execute on function
  public.record_payment(uuid, text, bigint, text, date, uuid, uuid, text, text, uuid),
  public.record_opening_balance_for_new_person(
    uuid, uuid, text, text, bigint, text, date, text, text, text, uuid)
to authenticated;
