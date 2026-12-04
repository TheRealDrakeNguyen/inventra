-- Install after the inventory schema and its signed-in access policy.
-- Deleting an account also deletes its inventory via the owner_id foreign key.
begin;

-- Require a still-existing Auth session as well as a valid signed token.
-- This prevents a deleted account's unexpired access token from accessing
-- inventory after its Auth sessions have been removed.
create or replace function public.has_inventory_session()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select auth.uid() is not null
    and coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false
    and exists (
      select 1 from auth.sessions s
      where s.user_id = auth.uid()
        and s.id::text = auth.jwt() ->> 'session_id'
    );
$$;

revoke all on function public.has_inventory_session() from public, anon;
grant execute on function public.has_inventory_session() to authenticated;

drop policy if exists "Signed-in inventory access" on public.inventory;
create policy "Signed-in inventory access" on public.inventory for all to authenticated
  using (owner_id = (select auth.uid()) and (select public.has_inventory_session()))
  with check (owner_id = (select auth.uid()) and (select public.has_inventory_session()));

-- No account ID parameter: a caller can delete only their own account.
create or replace function public.delete_own_account()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  user_id uuid := auth.uid();
begin
  if not public.has_inventory_session() then
    raise exception 'An active signed-in session is required' using errcode = '42501';
  end if;

  delete from storage.objects
  where bucket_id = 'profile-avatars'
    and left(name, length(user_id::text) + 1) = user_id::text || '/';

  delete from auth.users where id = user_id;
  if not found then
    raise exception 'Account not found';
  end if;
end;
$$;

revoke all on function public.delete_own_account() from public, anon;
grant execute on function public.delete_own_account() to authenticated;
commit;
