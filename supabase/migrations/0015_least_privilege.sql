-- Slice 6: least privilege. Everything is revoked and then granted back by name.
-- RLS still decides WHICH rows; these grants decide what may be attempted at all.

revoke all on all tables    in schema public from public, anon, authenticated;
revoke all on all sequences in schema public from public, anon, authenticated;
revoke all on all functions in schema public from public, anon, authenticated;
revoke all on all functions in schema ledger_private from public, anon, authenticated;

-- Sign-in is served by the Auth service and needs nothing here from anon.
revoke all on schema public         from public, anon;
revoke all on schema ledger_private from public, anon, authenticated;
grant usage on schema public to authenticated, service_role;

-- Reads: everything the app shows or exports.
grant select on
  public.profiles, public.books, public.counterparties, public.accounts,
  public.categories, public.entries, public.postings, public.attachments,
  public.lent_items, public.v_account_balances, public.v_counterparty_balances,
  public.v_cashbook_year_summary
to authenticated;

-- Direct writes, only where a v1 screen or account deletion needs one.
-- Nothing on entries, postings or accounts.
grant update (display_name, base_currency)        on public.profiles to authenticated;
grant update (base_currency, locked_through_date) on public.books    to authenticated;

grant insert                                   on public.counterparties to authenticated;
grant update (name, phone, note, archived_at)  on public.counterparties to authenticated;

grant insert                       on public.categories to authenticated;
grant update (name, archived_at)   on public.categories to authenticated;

grant insert, delete on public.attachments to authenticated;

-- DELETE: an item entered by mistake has no other way out.
grant insert, delete on public.lent_items to authenticated;
grant update (counterparty_id, name, description, lent_on, due_on, returned_on, status, note)
  on public.lent_items to authenticated;

grant execute on function
  public.record_money_in(uuid, bigint, text, date, text, uuid, uuid, uuid, text, text),
  public.record_money_out(uuid, bigint, text, date, text, uuid, uuid, uuid, text, text),
  public.record_lend(uuid, bigint, text, date, text, uuid, uuid, text, text),
  public.record_borrow(uuid, bigint, text, date, text, uuid, uuid, text, text),
  public.record_repayment(uuid, text, bigint, text, date, text, uuid, uuid, text, text),
  public.record_opening_balance(uuid, text, bigint, text, date, text, uuid, text, text),
  public.record_write_off(uuid, bigint, text, date, text, uuid, text, text),
  public.reverse_entry(uuid, date, text, date, text),
  public.edit_entry(uuid, jsonb, date),
  public.purge_my_account()
to authenticated;

-- ---------------------------------------------------------------------------
-- Users can no longer write accounts, so the triggers that keep an account in
-- step with its person or category run with the owner's rights. They act only on
-- the row the user was already allowed to write (RLS and the grants above).
-- ---------------------------------------------------------------------------
alter function public.sync_counterparty_account() security definer;

-- A new category gets its own account unless it names an existing one. If RLS
-- then refuses the category, the account is rolled back with it.
create function public.categories_sync_account() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if new.account_id is null then
      new.account_kind := new.direction::text::public.account_kind;
      insert into public.accounts (book_id, kind, name)
      values (new.book_id, new.account_kind, new.name)
      returning id into new.account_id;
    end if;
  else
    update public.accounts a set name = new.name
     where a.id = new.account_id and a.book_id = new.book_id and a.system_key is null;
  end if;
  return new;
end;
$$;

create trigger categories_create_account
  before insert on public.categories
  for each row execute function public.categories_sync_account();

create trigger categories_rename_account
  before update of name on public.categories
  for each row execute function public.categories_sync_account();

revoke all on function public.categories_sync_account() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Future objects start with nothing for anon, authenticated and PUBLIC, so a new
-- table or function must be granted deliberately.
-- ---------------------------------------------------------------------------
alter default privileges for role postgres in schema public
  revoke all on tables from public, anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on sequences from public, anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on functions from public, anon, authenticated;
-- EXECUTE for PUBLIC is built in, and only a global (not per-schema) rule removes it.
alter default privileges for role postgres
  revoke execute on functions from public;
