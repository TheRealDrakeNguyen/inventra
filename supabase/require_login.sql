-- Run once on the existing database to require sign-in for shared inventory.
-- Existing inventory rows are preserved. Any signed-in user can read and edit them.
begin;
alter table public.inventory enable row level security;
drop policy if exists "Public inventory access" on public.inventory;
drop policy if exists "Signed-in inventory access" on public.inventory;
revoke all on table public.inventory from anon;
revoke all on sequence public.inventory_id_seq from anon;
grant select, insert, update, delete on public.inventory to authenticated;
grant usage, select on sequence public.inventory_id_seq to authenticated;
create policy "Signed-in inventory access" on public.inventory for all to authenticated
  using (auth.uid() is not null and coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false)
  with check (auth.uid() is not null and coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false);
commit;
