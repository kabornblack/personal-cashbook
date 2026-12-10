-- A new person's phone number travels with the person and their earlier debt, in
-- the same transaction: either all of it is recorded or none of it is.
-- The number is optional and, when given, must be +, then 7 to 15 digits.

drop function public.record_opening_balance_for_new_person(
  uuid, uuid, text, text, bigint, text, date, text, text, text, uuid);

create function public.record_opening_balance_for_new_person(
  p_book_id uuid, p_person_id uuid, p_person_name text, p_direction text,
  p_amount_minor bigint, p_currency text, p_entry_date date, p_description text,
  p_note text default null, p_source_doc_ref text default null,
  p_request_id uuid default null, p_person_phone text default null
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_payload jsonb;
  v_hash text;
  v_existing uuid;
  v_phone text := nullif(trim(p_person_phone), '');
begin
  perform ledger_private.require_book(p_book_id);
  v_payload := jsonb_build_object(
    'type', 'opening_balance', 'direction', p_direction, 'amount_minor', p_amount_minor,
    'currency', p_currency, 'entry_date', p_entry_date, 'description', p_description,
    'counterparty_id', p_person_id, 'note', p_note, 'source_doc_ref', p_source_doc_ref);
  if p_request_id is not null then
    v_hash := ledger_private.fingerprint(
      v_payload || jsonb_build_object('person_name', p_person_name, 'person_phone', v_phone));
    v_existing := ledger_private.replay(p_book_id, p_request_id, v_hash);
    if v_existing is not null then
      return v_existing;
    end if;
  end if;
  if nullif(trim(p_person_name), '') is null then
    raise exception 'a person needs a name' using errcode = 'invalid_parameter_value';
  end if;
  if v_phone is not null and v_phone !~ '^\+[0-9]{7,15}$' then
    raise exception 'a phone number is + and the country code, then 7 to 15 digits in all'
      using errcode = 'invalid_parameter_value';
  end if;
  insert into public.counterparties (id, book_id, name, phone)
  values (p_person_id, p_book_id, trim(p_person_name), v_phone)
  on conflict (id) do nothing;
  return ledger_private.post(p_book_id, v_payload, null, p_request_id, v_hash);
end;
$$;

revoke all on function public.record_opening_balance_for_new_person(
  uuid, uuid, text, text, bigint, text, date, text, text, text, uuid, text)
from public, anon, service_role;
grant execute on function public.record_opening_balance_for_new_person(
  uuid, uuid, text, text, bigint, text, date, text, text, text, uuid, text)
to authenticated;
