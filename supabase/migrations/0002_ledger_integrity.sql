-- Ledger rules enforced by Postgres: balance, append-only, no late postings,
-- well-formed reversals, one account per counterparty.

-- ---------------------------------------------------------------------------
-- created_at / created_xid are server-assigned
-- ---------------------------------------------------------------------------
create function public.entries_before_insert() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.created_at := transaction_timestamp();
  new.created_xid := pg_current_xact_id();
  if new.reversed_by is not null then
    raise exception 'a new entry cannot already be reversed'
      using errcode = 'restrict_violation';
  end if;
  return new;
end;
$$;

create trigger entries_before_insert
  before insert on public.entries
  for each row execute function public.entries_before_insert();

-- ---------------------------------------------------------------------------
-- 1. BALANCE: checked at COMMIT, from both entries and postings
-- ---------------------------------------------------------------------------
-- SECURITY DEFINER so the check always sees every posting, whatever RLS would
-- show to the role that happens to be current at commit time.
create function public.assert_entry_balanced() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_entry_id uuid;
  v_count bigint;
  v_currency text;
  v_sum numeric;
begin
  if tg_table_name = 'entries' then
    v_entry_id := new.id;
  else
    v_entry_id := new.entry_id;
  end if;

  select count(*) into v_count from public.postings p where p.entry_id = v_entry_id;
  if v_count < 2 then
    raise exception 'entry % must have at least two postings (has %)', v_entry_id, v_count
      using errcode = 'check_violation';
  end if;

  select p.currency, sum(p.amount_minor) into v_currency, v_sum
    from public.postings p
   where p.entry_id = v_entry_id
   group by p.currency
  having sum(p.amount_minor) <> 0
   limit 1;
  if found then
    raise exception 'entry % is unbalanced: % postings sum to %', v_entry_id, v_currency, v_sum
      using errcode = 'check_violation';
  end if;

  return null;
end;
$$;

create constraint trigger entries_balanced
  after insert on public.entries
  deferrable initially deferred
  for each row execute function public.assert_entry_balanced();

create constraint trigger postings_balanced
  after insert on public.postings
  deferrable initially deferred
  for each row execute function public.assert_entry_balanced();

-- ---------------------------------------------------------------------------
-- 2. APPEND-ONLY
-- ---------------------------------------------------------------------------
-- These apply to every role, including service_role and the table owner.
-- Note: they also block the ON DELETE CASCADE paths from books and auth.users.
-- Account deletion needs a deliberate, separate design (see README).
create function public.reject_ledger_mutation() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception '% on % is not allowed: the ledger is append-only', tg_op, tg_table_name
    using errcode = 'restrict_violation';
end;
$$;

create trigger postings_no_update_or_delete
  before update or delete on public.postings
  for each row execute function public.reject_ledger_mutation();

create trigger postings_no_truncate
  before truncate on public.postings
  for each statement execute function public.reject_ledger_mutation();

create trigger entries_no_delete
  before delete on public.entries
  for each row execute function public.reject_ledger_mutation();

create trigger entries_no_truncate
  before truncate on public.entries
  for each statement execute function public.reject_ledger_mutation();

-- The only permitted update: reversed_by, from NULL to a value, once.
create function public.entries_before_update() returns trigger
language plpgsql set search_path = '' as $$
begin
  if (to_jsonb(new) - 'reversed_by') is distinct from (to_jsonb(old) - 'reversed_by')
     or old.reversed_by is not null
     or new.reversed_by is null then
    raise exception 'the only permitted change to an entry is setting reversed_by once'
      using errcode = 'restrict_violation';
  end if;
  return new;
end;
$$;

create trigger entries_before_update
  before update on public.entries
  for each row execute function public.entries_before_update();

-- ---------------------------------------------------------------------------
-- 3. NO LATE POSTINGS
-- ---------------------------------------------------------------------------
-- created_xid is the rule. created_at is a second lock: transaction ids restart
-- after a logical dump and restore, timestamps do not.
create function public.postings_before_insert() returns trigger
language plpgsql set search_path = '' as $$
begin
  if not exists (
    select 1 from public.entries e
     where e.id = new.entry_id
       and e.created_xid = pg_current_xact_id()
       and e.created_at = transaction_timestamp()
  ) then
    raise exception 'postings can only be added in the transaction that created their entry'
      using errcode = 'restrict_violation';
  end if;
  return new;
end;
$$;

create trigger postings_before_insert
  before insert on public.postings
  for each row execute function public.postings_before_insert();

-- ---------------------------------------------------------------------------
-- 4. CORRECTIONS: a reversal is linked both ways and exactly negates
-- ---------------------------------------------------------------------------
create function public.assert_reversal_valid() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_entry public.entries;
  v_original public.entries;
begin
  -- Re-read: at COMMIT the row may differ from the one that queued this check.
  select * into v_entry from public.entries e where e.id = new.id;

  if v_entry.reversed_by is not null and not exists (
    select 1 from public.entries r
     where r.id = v_entry.reversed_by and r.reverses = v_entry.id
  ) then
    raise exception 'entry % is marked reversed by an entry that does not reverse it', v_entry.id
      using errcode = 'check_violation';
  end if;

  if v_entry.reverses is null then
    return null;
  end if;

  select * into v_original from public.entries e where e.id = v_entry.reverses;

  if v_original.reversed_by is distinct from v_entry.id then
    raise exception 'entry % reverses %, which does not have reversed_by set to it',
      v_entry.id, v_original.id using errcode = 'check_violation';
  end if;

  if v_original.reverses is not null then
    raise exception 'a reversing entry cannot itself be reversed'
      using errcode = 'check_violation';
  end if;

  if exists (
    (select account_id, currency, amount_minor, count(*)
       from public.postings where entry_id = v_entry.id
      group by 1, 2, 3
     except
     select account_id, currency, -amount_minor, count(*)
       from public.postings where entry_id = v_original.id
      group by account_id, currency, amount_minor)
    union all
    (select account_id, currency, -amount_minor, count(*)
       from public.postings where entry_id = v_original.id
      group by account_id, currency, amount_minor
     except
     select account_id, currency, amount_minor, count(*)
       from public.postings where entry_id = v_entry.id
      group by 1, 2, 3)
  ) then
    raise exception 'entry % does not exactly negate the postings of %', v_entry.id, v_original.id
      using errcode = 'check_violation';
  end if;

  return null;
end;
$$;

create constraint trigger entries_reversal_valid
  after insert or update on public.entries
  deferrable initially deferred
  for each row execute function public.assert_reversal_valid();

-- ---------------------------------------------------------------------------
-- Accounts: the fields that give postings their meaning cannot change
-- ---------------------------------------------------------------------------
-- Without this, changing an account's kind or counterparty would rewrite past
-- balances and year figures without touching a single posting.
create function public.accounts_before_update() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.id <> old.id
     or new.book_id <> old.book_id
     or new.kind <> old.kind
     or new.system_key is distinct from old.system_key
     or new.counterparty_id is distinct from old.counterparty_id then
    raise exception 'an account''s book, kind, system_key and counterparty cannot be changed'
      using errcode = 'restrict_violation';
  end if;
  return new;
end;
$$;

create trigger accounts_before_update
  before update on public.accounts
  for each row execute function public.accounts_before_update();

-- ---------------------------------------------------------------------------
-- One asset account per counterparty, created with the counterparty
-- ---------------------------------------------------------------------------
create function public.sync_counterparty_account() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    insert into public.accounts (book_id, kind, name, counterparty_id)
    values (new.book_id, 'asset', new.name, new.id);
  else
    update public.accounts a set name = new.name where a.counterparty_id = new.id;
  end if;
  return null;
end;
$$;

create trigger counterparties_create_account
  after insert on public.counterparties
  for each row execute function public.sync_counterparty_account();

create trigger counterparties_rename_account
  after update of name on public.counterparties
  for each row execute function public.sync_counterparty_account();

-- Deleting a counterparty removes its account with it. If the account has
-- postings, the postings FK refuses and the counterparty stays.
create function public.delete_counterparty_account() returns trigger
language plpgsql set search_path = '' as $$
begin
  delete from public.accounts a where a.counterparty_id = old.id;
  return old;
end;
$$;

create trigger counterparties_delete_account
  before delete on public.counterparties
  for each row execute function public.delete_counterparty_account();

-- The account cannot be removed on its own (trigger depth 1 = a direct DELETE).
create function public.accounts_before_delete() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.counterparty_id is not null and pg_trigger_depth() = 1 then
    raise exception 'a counterparty''s account is removed only together with the counterparty'
      using errcode = 'restrict_violation';
  end if;
  return old;
end;
$$;

create trigger accounts_before_delete
  before delete on public.accounts
  for each row execute function public.accounts_before_delete();
