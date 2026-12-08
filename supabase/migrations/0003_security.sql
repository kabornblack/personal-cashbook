-- Privileges and Row Level Security. Deny by default: nothing is granted or
-- visible unless a line below says so.

revoke all on all tables in schema public from anon, authenticated;
revoke all on all functions in schema public from public, anon, authenticated;

grant usage on schema public to anon, authenticated, service_role;
grant all on all tables in schema public to service_role;

-- anon gets nothing. authenticated gets only the verbs the app needs.
grant select, insert, update         on public.profiles       to authenticated;
grant select, insert, update         on public.books          to authenticated;
grant select, insert, update, delete on public.counterparties to authenticated;
grant select, insert, update, delete on public.accounts       to authenticated;
grant select, insert, update, delete on public.categories     to authenticated;
grant select, insert                 on public.entries        to authenticated;
grant update (reversed_by)           on public.entries        to authenticated;
grant select, insert                 on public.postings       to authenticated;
grant select, insert, delete         on public.attachments    to authenticated;
grant select, insert, update, delete on public.lent_items     to authenticated;

alter table public.profiles       enable row level security;
alter table public.books          enable row level security;
alter table public.counterparties enable row level security;
alter table public.accounts       enable row level security;
alter table public.categories     enable row level security;
alter table public.entries        enable row level security;
alter table public.postings       enable row level security;
alter table public.attachments    enable row level security;
alter table public.lent_items     enable row level security;

create policy profiles_own on public.profiles
  for all to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

create policy books_own on public.books
  for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

create policy counterparties_own on public.counterparties
  for all to authenticated
  using (exists (select 1 from public.books b
                  where b.id = book_id and b.owner_id = (select auth.uid())))
  with check (exists (select 1 from public.books b
                       where b.id = book_id and b.owner_id = (select auth.uid())));

create policy accounts_own on public.accounts
  for all to authenticated
  using (exists (select 1 from public.books b
                  where b.id = book_id and b.owner_id = (select auth.uid())))
  with check (exists (select 1 from public.books b
                       where b.id = book_id and b.owner_id = (select auth.uid())));

create policy categories_own on public.categories
  for all to authenticated
  using (exists (select 1 from public.books b
                  where b.id = book_id and b.owner_id = (select auth.uid())))
  with check (exists (select 1 from public.books b
                       where b.id = book_id and b.owner_id = (select auth.uid())));

create policy entries_select_own on public.entries
  for select to authenticated
  using (exists (select 1 from public.books b
                  where b.id = book_id and b.owner_id = (select auth.uid())));

create policy entries_insert_own on public.entries
  for insert to authenticated
  with check (
    created_by = (select auth.uid())
    and exists (select 1 from public.books b
                 where b.id = book_id and b.owner_id = (select auth.uid()))
  );

create policy entries_update_own on public.entries
  for update to authenticated
  using (exists (select 1 from public.books b
                  where b.id = book_id and b.owner_id = (select auth.uid())))
  with check (exists (select 1 from public.books b
                       where b.id = book_id and b.owner_id = (select auth.uid())));

create policy postings_select_own on public.postings
  for select to authenticated
  using (exists (select 1 from public.books b
                  where b.id = book_id and b.owner_id = (select auth.uid())));

create policy postings_insert_own on public.postings
  for insert to authenticated
  with check (exists (select 1 from public.books b
                       where b.id = book_id and b.owner_id = (select auth.uid())));

create policy attachments_own on public.attachments
  for all to authenticated
  using (exists (select 1 from public.entries e
                   join public.books b on b.id = e.book_id
                  where e.id = entry_id and b.owner_id = (select auth.uid())))
  with check (exists (select 1 from public.entries e
                        join public.books b on b.id = e.book_id
                       where e.id = entry_id and b.owner_id = (select auth.uid())));

create policy lent_items_own on public.lent_items
  for all to authenticated
  using (exists (select 1 from public.books b
                  where b.id = book_id and b.owner_id = (select auth.uid())))
  with check (exists (select 1 from public.books b
                       where b.id = book_id and b.owner_id = (select auth.uid())));
