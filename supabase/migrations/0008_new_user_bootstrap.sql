-- Amendment B: a new sign-up gets a profile, a personal and an FIE book, the
-- system accounts (including bad_debt for amendment D) and starter categories.

create function ledger_private.create_starter_book(
  p_owner uuid, p_kind public.book_kind, p_name text, p_income text[], p_expense text[]
) returns void
language plpgsql set search_path = '' as $$
declare
  v_book uuid;
  v_account uuid;
  v_name text;
  v_direction public.category_direction;
begin
  insert into public.books (owner_id, kind, name, base_currency)
  values (p_owner, p_kind, p_name, 'EUR')
  returning id into v_book;

  insert into public.accounts (book_id, kind, name, system_key)
  values
    (v_book, 'asset',   'Cash',            'cash'),
    (v_book, 'asset',   'Bank',            'bank'),
    (v_book, 'equity',  'Opening balance', 'opening_balance'),
    (v_book, 'equity',  'Owner equity',    'owner_equity'),
    (v_book, 'expense', 'Written off',     'bad_debt');

  foreach v_direction in array array['income', 'expense']::public.category_direction[] loop
    foreach v_name in array (case v_direction when 'income' then p_income else p_expense end) loop
      insert into public.accounts (book_id, kind, name)
      values (v_book, v_direction::text::public.account_kind, v_name)
      returning id into v_account;

      insert into public.categories (book_id, name, direction, account_id, account_kind)
      values (v_book, v_name, v_direction, v_account, v_direction::text::public.account_kind);
    end loop;
  end loop;
end;
$$;

create function ledger_private.bootstrap_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, coalesce(
    nullif(trim(new.raw_user_meta_data ->> 'display_name'), ''),
    nullif(split_part(new.email, '@', 1), ''),
    'Me'));

  perform ledger_private.create_starter_book(
    new.id, 'personal', 'Personal',
    array['Salary', 'Other income'],
    array['Food', 'Transport', 'Home', 'Other']);
  perform ledger_private.create_starter_book(
    new.id, 'fie', 'FIE',
    array['Sales', 'Services', 'Other income'],
    array['Fuel', 'Materials', 'Phone and internet', 'Other']);
  return null;
end;
$$;

create trigger cashbook_bootstrap_new_user
  after insert on auth.users
  for each row execute function ledger_private.bootstrap_new_user();

-- The ledger functions look system accounts up by key, so a client must not be
-- able to remove one. (Replaces the version in 0002.)
create or replace function public.accounts_before_delete() returns trigger
language plpgsql set search_path = '' as $$
begin
  if pg_trigger_depth() = 1 then
    if old.counterparty_id is not null then
      raise exception 'a counterparty''s account is removed only together with the counterparty'
        using errcode = 'restrict_violation';
    end if;
    if old.system_key is not null then
      raise exception 'a built-in account cannot be deleted'
        using errcode = 'restrict_violation';
    end if;
  end if;
  return old;
end;
$$;

revoke all on all functions in schema ledger_private from public, anon, authenticated;
