-- Slice 2: every book gets its built-in accounts and starter categories when it
-- is created, not only the two books made at sign-up.

create function ledger_private.add_system_accounts(p_book uuid) returns void
language sql set search_path = '' as $$
  insert into public.accounts (book_id, kind, name, system_key)
  select p_book, v.kind::public.account_kind, v.name, v.system_key
    from (values
      ('asset',  'Cash',            'cash'),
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

-- 'company' books have no UI in v1, so they get no categories.
create function ledger_private.add_starter_categories(p_book uuid, p_kind public.book_kind)
returns void
language plpgsql set search_path = '' as $$
declare
  v record;
  v_account uuid;
begin
  for v in
    select * from (values
      ('personal', 'income',  'Salary'),
      ('personal', 'income',  'Other income'),
      ('personal', 'expense', 'Food'),
      ('personal', 'expense', 'Transport'),
      ('personal', 'expense', 'Home'),
      ('personal', 'expense', 'Other'),
      ('fie',      'income',  'Sales'),
      ('fie',      'income',  'Services'),
      ('fie',      'income',  'Other income'),
      ('fie',      'expense', 'Fuel'),
      ('fie',      'expense', 'Materials'),
      ('fie',      'expense', 'Phone and internet'),
      ('fie',      'expense', 'Other')
    ) as s (book_kind, direction, name)
    where s.book_kind = p_kind::text
  loop
    insert into public.accounts (book_id, kind, name)
    values (p_book, v.direction::public.account_kind, v.name)
    returning id into v_account;

    insert into public.categories (book_id, name, direction, account_id, account_kind)
    values (p_book, v.name, v.direction::public.category_direction, v_account,
            v.direction::public.account_kind);
  end loop;
end;
$$;

-- SECURITY DEFINER to reach ledger_private. It only ever touches NEW.id, a row
-- that has already passed the books RLS check.
create function public.books_add_defaults() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform ledger_private.add_system_accounts(new.id);
  perform ledger_private.add_starter_categories(new.id, new.kind);
  return null;
end;
$$;

create trigger books_add_defaults
  after insert on public.books
  for each row execute function public.books_add_defaults();

-- Sign-up now only creates the profile and the two books.
create or replace function ledger_private.bootstrap_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, coalesce(
    nullif(trim(new.raw_user_meta_data ->> 'display_name'), ''),
    nullif(split_part(new.email, '@', 1), ''),
    'Me'));

  insert into public.books (owner_id, kind, name, base_currency)
  values (new.id, 'personal', 'Personal', 'EUR'),
         (new.id, 'fie', 'FIE', 'EUR');
  return null;
end;
$$;

drop function ledger_private.create_starter_book(
  uuid, public.book_kind, text, text[], text[]);

-- Books that already exist get any built-in account they are missing.
select ledger_private.add_system_accounts(id) from public.books;

revoke all on function public.books_add_defaults() from public, anon, authenticated;
revoke all on all functions in schema ledger_private from public, anon, authenticated;
