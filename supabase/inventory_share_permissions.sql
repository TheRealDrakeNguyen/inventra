-- Run after inventory_sharing.sql. Existing viewers and editors keep their access.
begin;

alter table public.inventory_shares
  add column if not exists can_add boolean,
  add column if not exists can_edit boolean,
  add column if not exists can_delete boolean;

update public.inventory_shares
set can_add = coalesce(can_add, access_level = 'editor'),
    can_edit = coalesce(can_edit, access_level = 'editor'),
    can_delete = coalesce(can_delete, access_level = 'editor')
where can_add is null or can_edit is null or can_delete is null;

alter table public.inventory_shares
  alter column can_add set default false,
  alter column can_add set not null,
  alter column can_edit set default false,
  alter column can_edit set not null,
  alter column can_delete set default false,
  alter column can_delete set not null;

create or replace function public.share_inventory_with_email(
  p_email text,
  p_can_add boolean,
  p_can_edit boolean,
  p_can_delete boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller_id uuid := auth.uid();
  recipient_id uuid;
  recipient_email text := lower(btrim(p_email));
  legacy_access_level text;
begin
  if not public.has_inventory_session() then
    raise exception 'An active signed-in session is required' using errcode = '42501';
  end if;
  if p_can_add is null or p_can_edit is null or p_can_delete is null then
    raise exception 'Choose an explicit setting for each permission';
  end if;
  if recipient_email is null or recipient_email = '' then
    raise exception 'Enter the email address of an existing Inventra account';
  end if;

  select u.id into recipient_id
  from auth.users u
  where lower(u.email) = recipient_email;

  if recipient_id is null or recipient_id = caller_id then
    raise exception 'Could not share with that account. Check the email and try again';
  end if;

  -- Old clients only offer all three actions or none.
  legacy_access_level := case when p_can_add and p_can_edit and p_can_delete then 'editor' else 'viewer' end;
  insert into public.inventory_shares (owner_id, shared_with_id, access_level, can_add, can_edit, can_delete)
  values (caller_id, recipient_id, legacy_access_level, p_can_add, p_can_edit, p_can_delete)
  on conflict (owner_id, shared_with_id)
  do update set access_level = excluded.access_level,
                can_add = excluded.can_add,
                can_edit = excluded.can_edit,
                can_delete = excluded.can_delete;
end;
$$;

-- Keep the original RPC usable while deployed clients move to the new form.
create or replace function public.share_inventory_with_email(p_email text, p_access_level text)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  allow_writes boolean := p_access_level = 'editor';
begin
  if p_access_level is null or p_access_level not in ('viewer', 'editor') then
    raise exception 'Choose view-only or item-management access';
  end if;
  perform public.share_inventory_with_email(p_email, allow_writes, allow_writes, allow_writes);
end;
$$;

create or replace function public.update_inventory_share_permissions(
  p_shared_with_id uuid,
  p_can_add boolean,
  p_can_edit boolean,
  p_can_delete boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.has_inventory_session() then
    raise exception 'An active signed-in session is required' using errcode = '42501';
  end if;
  if p_can_add is null or p_can_edit is null or p_can_delete is null then
    raise exception 'Choose an explicit setting for each permission';
  end if;

  update public.inventory_shares
  set can_add = p_can_add,
      can_edit = p_can_edit,
      can_delete = p_can_delete,
      access_level = case when p_can_add and p_can_edit and p_can_delete then 'editor' else 'viewer' end
  where owner_id = auth.uid() and shared_with_id = p_shared_with_id;

  if not found then
    raise exception 'Inventory access was not found';
  end if;
end;
$$;

drop function public.list_inventory_shares();
create function public.list_inventory_shares()
returns table (
  shared_with_id uuid, email text, access_level text,
  can_add boolean, can_edit boolean, can_delete boolean
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.has_inventory_session() then
    raise exception 'An active signed-in session is required' using errcode = '42501';
  end if;

  return query
  select s.shared_with_id, u.email::text, s.access_level, s.can_add, s.can_edit, s.can_delete
  from public.inventory_shares s
  join auth.users u on u.id = s.shared_with_id
  where s.owner_id = auth.uid()
  order by lower(u.email);
end;
$$;

drop function public.list_accessible_inventories();
create function public.list_accessible_inventories()
returns table (
  owner_id uuid, display_name text, owner_email text, access_level text,
  can_add boolean, can_edit boolean, can_delete boolean
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller_id uuid := auth.uid();
begin
  if not public.has_inventory_session() then
    raise exception 'An active signed-in session is required' using errcode = '42501';
  end if;

  return query
  select available.*
  from (
    select caller_id as owner_id, 'My inventory'::text as display_name,
           (select u.email::text from auth.users u where u.id = caller_id) as owner_email,
           'owner'::text as access_level,
           true as can_add, true as can_edit, true as can_delete
    union all
    select s.owner_id,
           coalesce(nullif(btrim(u.raw_user_meta_data ->> 'display_name'), ''), u.email, 'Shared inventory'),
           u.email::text, s.access_level, s.can_add, s.can_edit, s.can_delete
    from public.inventory_shares s
    join auth.users u on u.id = s.owner_id
    where s.shared_with_id = caller_id
  ) available
  order by (available.owner_id <> caller_id), lower(available.display_name);
end;
$$;

revoke all on function public.share_inventory_with_email(text, boolean, boolean, boolean) from public, anon;
revoke all on function public.share_inventory_with_email(text, text) from public, anon;
revoke all on function public.update_inventory_share_permissions(uuid, boolean, boolean, boolean) from public, anon;
revoke all on function public.list_inventory_shares() from public, anon;
revoke all on function public.list_accessible_inventories() from public, anon;
grant execute on function public.share_inventory_with_email(text, boolean, boolean, boolean) to authenticated;
grant execute on function public.share_inventory_with_email(text, text) to authenticated;
grant execute on function public.update_inventory_share_permissions(uuid, boolean, boolean, boolean) to authenticated;
grant execute on function public.list_inventory_shares() to authenticated;
grant execute on function public.list_accessible_inventories() to authenticated;

-- A separate permissive policy could bypass the per-action checks below.
do $$
begin
  if exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'inventory'
      and policyname not in (
        'inventory_select_shared', 'inventory_insert_shared',
        'inventory_update_shared', 'inventory_delete_shared'
      )
  ) then
    raise exception 'Unexpected inventory policy: review before enabling per-action permissions';
  end if;
end;
$$;

alter policy "inventory_insert_shared" on public.inventory to authenticated
  with check (
    (select public.has_inventory_session())
    and (
      owner_id = (select auth.uid())
      or exists (
        select 1 from public.inventory_shares s
        where s.owner_id = inventory.owner_id
          and s.shared_with_id = (select auth.uid())
          and s.can_add
      )
    )
  );

alter policy "inventory_update_shared" on public.inventory to authenticated
  using (
    (select public.has_inventory_session())
    and (
      owner_id = (select auth.uid())
      or exists (
        select 1 from public.inventory_shares s
        where s.owner_id = inventory.owner_id
          and s.shared_with_id = (select auth.uid())
          and s.can_edit
      )
    )
  )
  with check (
    (select public.has_inventory_session())
    and (
      owner_id = (select auth.uid())
      or exists (
        select 1 from public.inventory_shares s
        where s.owner_id = inventory.owner_id
          and s.shared_with_id = (select auth.uid())
          and s.can_edit
      )
    )
  );

alter policy "inventory_delete_shared" on public.inventory to authenticated
  using (
    (select public.has_inventory_session())
    and (
      owner_id = (select auth.uid())
      or exists (
        select 1 from public.inventory_shares s
        where s.owner_id = inventory.owner_id
          and s.shared_with_id = (select auth.uid())
          and s.can_delete
      )
    )
  );

notify pgrst, 'reload schema';
commit;
