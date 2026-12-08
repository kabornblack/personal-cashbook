-- Amendment H: deliberate, irreversible deletion of the caller's own account.
--
-- purge_my_account() sets a transaction-local flag naming the owner being
-- purged. The delete guards honour it only for that owner's rows and only while
-- running as the database owner (that is, inside the definer function).
-- UPDATE and TRUNCATE are never allowed.

create function ledger_private.is_purging(p_book_id uuid) returns boolean
language sql stable set search_path = '' as $$
  select current_user = 'postgres'
     and exists (
       select 1 from public.books b
        where b.id = p_book_id
          and b.owner_id = nullif(current_setting('cashbook.purge_owner', true), '')::uuid
     );
$$;

-- The guards run as whoever issues the statement, so they may only reach into
-- ledger_private when that is the database owner.
create or replace function public.reject_ledger_mutation() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' and current_user = 'postgres' then
    if ledger_private.is_purging(old.book_id) then
      return old;
    end if;
  end if;
  raise exception '% on % is not allowed: the ledger is append-only', tg_op, tg_table_name
    using errcode = 'restrict_violation';
end;
$$;

create or replace function public.accounts_before_delete() returns trigger
language plpgsql set search_path = '' as $$
begin
  if current_user = 'postgres' then
    if ledger_private.is_purging(old.book_id) then
      return old;
    end if;
  end if;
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

-- Takes no argument: it can only ever delete the caller.
-- Receipt files must already be gone. Deleting rows in storage.objects with SQL
-- would leave the files themselves behind, so the client removes them through
-- the Storage API first (see src/lib/account.ts).
create function public.purge_my_account() returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  v_books uuid[];
begin
  if v_owner is null then
    raise exception 'not signed in' using errcode = 'insufficient_privilege';
  end if;
  if exists (
    select 1 from storage.objects o
     where o.bucket_id = 'receipts' and split_part(o.name, '/', 1) = v_owner::text
  ) then
    raise exception 'remove the receipt files before deleting the account'
      using errcode = 'object_in_use';
  end if;

  -- Lock the books so nothing is recorded while they are being removed.
  select coalesce(array_agg(locked.id), '{}') into v_books
    from (select b.id from public.books b where b.owner_id = v_owner for update) locked;

  perform set_config('cashbook.purge_owner', v_owner::text, true);

  delete from public.attachments a using public.entries e
   where a.entry_id = e.id and e.book_id = any (v_books);
  delete from public.postings       where book_id = any (v_books);
  delete from public.entries        where book_id = any (v_books);
  delete from public.lent_items     where book_id = any (v_books);
  delete from public.categories     where book_id = any (v_books);
  delete from public.accounts       where book_id = any (v_books);
  delete from public.counterparties where book_id = any (v_books);
  delete from public.books          where id = any (v_books);
  delete from public.profiles       where id = v_owner;
  -- Also the sign-in itself: the email address is personal data too, and an
  -- auth user without a profile would land on a broken, empty app.
  delete from auth.users            where id = v_owner;

  perform set_config('cashbook.purge_owner', '', true);
end;
$$;

revoke all on function public.purge_my_account() from public, anon;
revoke all on function ledger_private.is_purging(uuid) from public, anon, authenticated;
grant execute on function public.purge_my_account() to authenticated;
