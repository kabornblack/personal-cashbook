-- Slice 3: every entry gets a number, sequential and gapless within its book.
--
-- The counter lives on the book row. Taking the next number updates that row,
-- which stays locked until commit, so numbers are handed out one transaction at
-- a time and a rolled-back transaction gives its number back.

alter table public.books
  add column last_entry_number bigint not null default 0 check (last_entry_number >= 0);
-- The default only makes the column optional to name; the trigger below replaces
-- whatever is there.
alter table public.entries add column entry_number bigint not null default 0;

-- Number what already exists by entry_date, then the order it was recorded in.
-- The one place the append-only guard is lifted; only the new column changes.
alter table public.entries disable trigger entries_before_update;
alter table public.entries disable trigger entries_reversal_valid;
with numbered as (
  select id,
         row_number() over (partition by book_id order by entry_date, created_at, id) as n
    from public.entries
)
update public.entries e set entry_number = numbered.n
  from numbered where numbered.id = e.id;
alter table public.entries enable trigger entries_before_update;
alter table public.entries enable trigger entries_reversal_valid;

update public.books b
   set last_entry_number =
       coalesce((select max(e.entry_number) from public.entries e where e.book_id = b.id), 0);

alter table public.entries
  add constraint entries_number_positive check (entry_number > 0),
  add constraint entries_book_number_unique unique (book_id, entry_number);

-- Runs for every insert into entries, whoever issues it, so no caller can choose
-- a number. The name sorts first among the BEFORE INSERT triggers, so the book is
-- locked for update before anything else locks it more weakly.
create function public.entries_assign_number() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.books set last_entry_number = last_entry_number + 1
   where id = new.book_id
  returning last_entry_number into new.entry_number;
  return new;
end;
$$;

create trigger entries_assign_number
  before insert on public.entries
  for each row execute function public.entries_assign_number();

-- Owners may update their books, but not the counter. Deliberately not SECURITY
-- DEFINER: current_user must be whoever issued the statement.
create function public.books_guard_entry_number() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.last_entry_number := 0;
  elsif new.last_entry_number is distinct from old.last_entry_number
        and (current_user <> 'postgres'
             or new.last_entry_number <> old.last_entry_number + 1) then
    raise exception 'the entry counter cannot be set by hand'
      using errcode = 'restrict_violation';
  end if;
  return new;
end;
$$;

create trigger books_guard_entry_number
  before insert or update on public.books
  for each row execute function public.books_guard_entry_number();

revoke all on function public.entries_assign_number(), public.books_guard_entry_number()
from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Every ledger write now locks its book before anything else. Otherwise two
-- writes could each hold what the other needs (a write-off holds the person's
-- account and waits for the book, while a loan holds the book and waits for the
-- account) and one would fail with a deadlock.
-- ---------------------------------------------------------------------------
create or replace function ledger_private.require_book(p_book_id uuid) returns void
language plpgsql set search_path = '' as $$
begin
  perform 1 from public.books b
    where b.id = p_book_id and b.owner_id = auth.uid()
      for no key update;
  if not found then
    raise exception 'book % not found', p_book_id using errcode = 'no_data_found';
  end if;
end;
$$;

create or replace function ledger_private.reverse(
  p_entry_id uuid, p_entry_date date, p_description text, p_today date,
  p_source_doc_ref text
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
     source_doc_ref)
  values
    (v_original.book_id, v_date,
     coalesce(p_description, 'Reversal: ' || v_original.description),
     v_original.kind, v_original.counterparty_id, v_note, auth.uid(), v_original.id,
     coalesce(nullif(trim(p_source_doc_ref), ''), v_original.source_doc_ref))
  returning id into v_reversal_id;

  insert into public.postings (entry_id, account_id, book_id, amount_minor, currency)
  select v_reversal_id, p.account_id, p.book_id, -p.amount_minor, p.currency
    from public.postings p
   where p.entry_id = v_original.id;

  update public.entries set reversed_by = v_reversal_id where id = v_original.id;
  return v_reversal_id;
end;
$$;
