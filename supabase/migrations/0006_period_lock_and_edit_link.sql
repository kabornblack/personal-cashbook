-- Amendment G (period locking) and the column amendment E needs.

alter table public.books add column locked_through_date date;

-- The third link of an edit: replacement.replaces -> original. `reverses` and
-- `reversed_by` only join the original to its reversal.
alter table public.entries
  add column replaces uuid,
  add constraint entries_replaces_key unique (replaces),
  add constraint entries_replaces_fkey
    foreign key (replaces, book_id) references public.entries (id, book_id),
  add constraint entries_replaces_other check (replaces <> id);

-- No entry may be dated on or before the lock, whoever writes it.
-- FOR SHARE makes a concurrent change of the lock wait for this transaction.
create function public.entries_period_lock() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_locked date;
begin
  select b.locked_through_date into v_locked
    from public.books b where b.id = new.book_id for share;
  if new.entry_date <= v_locked then
    raise exception 'the book is locked through %; an entry cannot be dated %',
      v_locked, new.entry_date using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger entries_period_lock
  before insert on public.entries
  for each row execute function public.entries_period_lock();

-- Only past dates can be locked, so "today" is always open for a reversal.
create function public.books_check_lock() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.locked_through_date >= current_date then
    raise exception 'only dates before today can be locked'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger books_check_lock
  before insert or update of locked_through_date on public.books
  for each row execute function public.books_check_lock();

create function public.assert_replacement_valid() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (
    select 1 from public.entries o
     where o.id = new.replaces and o.reversed_by is not null
  ) then
    raise exception 'entry % replaces an entry that has not been reversed', new.id
      using errcode = 'check_violation';
  end if;
  return null;
end;
$$;

create constraint trigger entries_replacement_valid
  after insert on public.entries
  deferrable initially deferred
  for each row when (new.replaces is not null)
  execute function public.assert_replacement_valid();

revoke all on function
  public.entries_period_lock(), public.books_check_lock(), public.assert_replacement_valid()
from public, anon, authenticated;
