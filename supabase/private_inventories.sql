-- Back up the database before applying. Replace the placeholder below with the
-- verified email that should receive all existing shared inventory items.
-- Run the entire script as a single transaction in the Supabase SQL Editor.
begin;

alter table public.inventory add column if not exists owner_id uuid;

do $$
declare
  legacy_owner_email text := '__OWNER_EMAIL__';
  legacy_owner_id uuid;
  matching_users integer;
begin
  if exists (select 1 from public.inventory where owner_id is null) then
    if legacy_owner_email = '__OWNER_EMAIL__' or legacy_owner_email = '' then
      raise exception 'Choose the owner for existing inventory before running this migration';
    end if;
    select count(*), min(id::text)::uuid into matching_users, legacy_owner_id
      from auth.users where lower(email) = lower(legacy_owner_email);
    if matching_users <> 1 then
      raise exception 'Expected exactly one account matching the selected email';
    end if;
    update public.inventory set owner_id = legacy_owner_id where owner_id is null;
  end if;
end $$;

alter table public.inventory alter column owner_id set default auth.uid();
alter table public.inventory alter column owner_id set not null;
alter table public.inventory add constraint inventory_owner_id_fkey
  foreign key (owner_id) references auth.users(id) on delete cascade;

drop index if exists public.inventory_name_unique;
create unique index if not exists inventory_owner_name_unique
  on public.inventory (owner_id, lower(trim(name)));

alter table public.inventory enable row level security;
-- PostgreSQL combines permissive policies with OR; abort rather than leave an
-- unexpected pre-existing policy that could expose other users' rows.
do $$ begin
  if exists (select 1 from pg_policies where schemaname = 'public'
             and tablename = 'inventory' and policyname not in
             ('Signed-in inventory access', 'Public inventory access')) then
    raise exception 'Unexpected inventory policy: review before migrating';
  end if;
end $$;
drop policy if exists "Signed-in inventory access" on public.inventory;
drop policy if exists "Public inventory access" on public.inventory;
create policy "Signed-in inventory access" on public.inventory for all to authenticated
  using (owner_id = (select auth.uid()) and (select public.has_inventory_session()))
  with check (owner_id = (select auth.uid()) and (select public.has_inventory_session()));

-- Supabase Postgres Changes DELETE events do not enforce per-row RLS, so the
-- inventory must not be published to an unrestricted realtime channel.
do $$ begin
  if exists (select 1 from pg_publication_tables
             where pubname = 'supabase_realtime' and schemaname = 'public'
               and tablename = 'inventory') then
    alter publication supabase_realtime drop table public.inventory;
  end if;
end $$;
commit;
