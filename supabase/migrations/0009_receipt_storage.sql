-- Amendment I: a private bucket for receipts. Object names are
-- "<owner id>/<anything>"; attachments.storage_path is that object name.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'receipts', 'receipts', false, 10485760,
  array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf']
);

create policy receipts_select_own on storage.objects
  for select to authenticated
  using (bucket_id = 'receipts' and (storage.foldername(name))[1] = (select auth.uid())::text);

create policy receipts_insert_own on storage.objects
  for insert to authenticated
  with check (bucket_id = 'receipts' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- An object that an attachment row points at cannot be removed from under it.
create policy receipts_delete_own on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'receipts'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and not exists (select 1 from public.attachments a where a.storage_path = objects.name)
  );

-- No UPDATE policy: a stored receipt cannot be overwritten, renamed or moved.

-- An attachment row may only point at an existing object in its owner's folder.
create function public.attachments_check_object() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid;
begin
  select b.owner_id into v_owner
    from public.entries e join public.books b on b.id = e.book_id
   where e.id = new.entry_id;

  -- Someone else's entry: say nothing about their files and let RLS refuse.
  if auth.uid() is not null and v_owner is distinct from auth.uid() then
    return new;
  end if;

  if split_part(new.storage_path, '/', 1) is distinct from v_owner::text
     or not exists (
       select 1 from storage.objects o
        where o.bucket_id = 'receipts' and o.name = new.storage_path
     ) then
    raise exception 'an attachment must point at an uploaded file in the owner''s folder'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger attachments_check_object
  before insert or update on public.attachments
  for each row execute function public.attachments_check_object();

revoke all on function public.attachments_check_object() from public, anon, authenticated;
