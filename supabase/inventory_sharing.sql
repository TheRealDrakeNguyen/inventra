-- Run after private_inventories.sql, search.sql, and delete_account.sql.
-- Adds account-level sharing for all items owned by an account.
-- Follow this with inventory_share_permissions.sql for per-action permissions.
begin;

create table if not exists public.inventory_shares (
  owner_id uuid not null references auth.users(id) on delete cascade,
  shared_with_id uuid not null references auth.users(id) on delete cascade,
  access_level text not null check (access_level in ('viewer', 'editor')),
  created_at timestamptz not null default now(),
  primary key (owner_id, shared_with_id),
  constraint inventory_shares_no_self_share check (owner_id <> shared_with_id)
);
create index if not exists inventory_shares_member_idx
  on public.inventory_shares (shared_with_id, owner_id);

alter table public.inventory_shares enable row level security;
revoke all on table public.inventory_shares from public, anon, authenticated;
grant select on table public.inventory_shares to authenticated;

drop policy if exists "inventory_shares_read" on public.inventory_shares;
create policy "inventory_shares_read" on public.inventory_shares
  for select to authenticated
  using (
    (select public.has_inventory_session())
    and (owner_id = (select auth.uid()) or shared_with_id = (select auth.uid()))
  );

create or replace function public.share_inventory_with_email(
  p_email text,
  p_access_level text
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
begin
  if not public.has_inventory_session() then
    raise exception 'An active signed-in session is required' using errcode = '42501';
  end if;
  if p_access_level is null or p_access_level not in ('viewer', 'editor') then
    raise exception 'Choose view-only or item-management access';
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

  insert into public.inventory_shares (owner_id, shared_with_id, access_level)
  values (caller_id, recipient_id, p_access_level)
  on conflict (owner_id, shared_with_id)
  do update set access_level = excluded.access_level;
end;
$$;

create or replace function public.list_inventory_shares()
returns table (shared_with_id uuid, email text, access_level text)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.has_inventory_session() then
    raise exception 'An active signed-in session is required' using errcode = '42501';
  end if;

  return query
  select s.shared_with_id, u.email::text, s.access_level
  from public.inventory_shares s
  join auth.users u on u.id = s.shared_with_id
  where s.owner_id = auth.uid()
  order by lower(u.email);
end;
$$;

create or replace function public.remove_inventory_share(p_shared_with_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.has_inventory_session() then
    raise exception 'An active signed-in session is required' using errcode = '42501';
  end if;

  delete from public.inventory_shares
  where owner_id = auth.uid()
    and shared_with_id = p_shared_with_id;
  if not found then
    raise exception 'Inventory access was not found';
  end if;
end;
$$;

create or replace function public.list_accessible_inventories()
returns table (owner_id uuid, display_name text, access_level text)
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
  select available.owner_id, available.display_name, available.access_level
  from (
    select caller_id as owner_id, 'My inventory'::text as display_name, 'owner'::text as access_level
    union all
    select s.owner_id,
      coalesce(nullif(btrim(u.raw_user_meta_data ->> 'display_name'), ''), u.email, 'Shared inventory'),
      s.access_level
    from public.inventory_shares s
    join auth.users u on u.id = s.owner_id
    where s.shared_with_id = caller_id
  ) available
  order by (available.owner_id <> caller_id), lower(available.display_name);
end;
$$;

revoke all on function public.share_inventory_with_email(text, text) from public, anon;
revoke all on function public.list_inventory_shares() from public, anon;
revoke all on function public.remove_inventory_share(uuid) from public, anon;
revoke all on function public.list_accessible_inventories() from public, anon;
grant execute on function public.share_inventory_with_email(text, text) to authenticated;
grant execute on function public.list_inventory_shares() to authenticated;
grant execute on function public.remove_inventory_share(uuid) to authenticated;
grant execute on function public.list_accessible_inventories() to authenticated;

do $$
begin
  if exists (
    select 1
    from pg_policies
    where schemaname = 'public'
      and tablename = 'inventory'
      and policyname not in (
        'Signed-in inventory access',
        'Public inventory access',
        'inventory_select_shared',
        'inventory_insert_shared',
        'inventory_update_shared',
        'inventory_delete_shared'
      )
  ) then
    raise exception 'Unexpected inventory policy: review before enabling shared access';
  end if;
end
$$;

drop policy if exists "Signed-in inventory access" on public.inventory;
drop policy if exists "Public inventory access" on public.inventory;
drop policy if exists "inventory_select_shared" on public.inventory;
drop policy if exists "inventory_insert_shared" on public.inventory;
drop policy if exists "inventory_update_shared" on public.inventory;
drop policy if exists "inventory_delete_shared" on public.inventory;

create policy "inventory_select_shared" on public.inventory
  for select to authenticated
  using (
    (select public.has_inventory_session())
    and (
      owner_id = (select auth.uid())
      or exists (
        select 1 from public.inventory_shares s
        where s.owner_id = inventory.owner_id
          and s.shared_with_id = (select auth.uid())
      )
    )
  );

create policy "inventory_insert_shared" on public.inventory
  for insert to authenticated
  with check (
    (select public.has_inventory_session())
    and (
      owner_id = (select auth.uid())
      or exists (
        select 1 from public.inventory_shares s
        where s.owner_id = inventory.owner_id
          and s.shared_with_id = (select auth.uid())
          and s.access_level = 'editor'
      )
    )
  );

create policy "inventory_update_shared" on public.inventory
  for update to authenticated
  using (
    (select public.has_inventory_session())
    and (
      owner_id = (select auth.uid())
      or exists (
        select 1 from public.inventory_shares s
        where s.owner_id = inventory.owner_id
          and s.shared_with_id = (select auth.uid())
          and s.access_level = 'editor'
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
          and s.access_level = 'editor'
      )
    )
  );

create policy "inventory_delete_shared" on public.inventory
  for delete to authenticated
  using (
    (select public.has_inventory_session())
    and (
      owner_id = (select auth.uid())
      or exists (
        select 1 from public.inventory_shares s
        where s.owner_id = inventory.owner_id
          and s.shared_with_id = (select auth.uid())
          and s.access_level = 'editor'
      )
    )
  );

create or replace function public.prevent_inventory_owner_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.owner_id is distinct from old.owner_id then
    raise exception 'Inventory ownership cannot be changed';
  end if;
  return new;
end;
$$;

drop trigger if exists inventory_owner_immutable on public.inventory;
create trigger inventory_owner_immutable
  before update of owner_id on public.inventory
  for each row execute function public.prevent_inventory_owner_change();

create or replace function public.search_inventory_for_owner(
  p_owner_id uuid,
  search_text text,
  page_limit integer default 100,
  page_offset integer default 0
)
returns table (id bigint, owner_id uuid, name text, "group" text, current integer, goal integer, relevance double precision)
language sql
stable
security invoker
set search_path = pg_catalog, extensions, public
as $$
  with terms as (
    select distinct unaccent(token) as term
    from regexp_split_to_table(lower(left(coalesce(search_text, ''), 256)), '[^[:alnum:]]+') as t(token)
    where token <> ''
    limit 12
  )
  select i.id, i.owner_id, i.name, i."group", i.current, i.goal, coalesce(s.score, 0)::double precision
  from public.inventory i
  cross join lateral (
    select sum(greatest(
      case
        when unaccent(lower(i.name)) = term then 100
        when unaccent(lower(i.name)) like term || '%' then 80
        when strpos(unaccent(lower(i.name)), term) > 0 then 65
        when to_tsvector('english'::regconfig, i.name) @@ plainto_tsquery('english'::regconfig, term) then 75
        when length(term) >= 4 and word_similarity(term, unaccent(lower(i.name))) >= 0.45 then 35 * word_similarity(term, unaccent(lower(i.name)))
        else 0 end,
      case
        when unaccent(lower(i."group")) = term then 70
        when unaccent(lower(i."group")) like term || '%' then 56
        when strpos(unaccent(lower(i."group")), term) > 0 then 45
        when to_tsvector('english'::regconfig, i."group") @@ plainto_tsquery('english'::regconfig, term) then 52
        when length(term) >= 4 and word_similarity(term, unaccent(lower(i."group"))) >= 0.45 then 25 * word_similarity(term, unaccent(lower(i."group")))
        else 0 end
    )) as score,
    count(*) as matched_terms
    from terms
    where strpos(unaccent(lower(i.name)), term) > 0
       or strpos(unaccent(lower(i."group")), term) > 0
       or to_tsvector('english'::regconfig, i.name) @@ plainto_tsquery('english'::regconfig, term)
       or to_tsvector('english'::regconfig, i."group") @@ plainto_tsquery('english'::regconfig, term)
       or (length(term) >= 4 and (word_similarity(term, unaccent(lower(i.name))) >= 0.45
                                   or word_similarity(term, unaccent(lower(i."group"))) >= 0.45))
  ) s
  where i.owner_id = p_owner_id
    and s.matched_terms = (select count(*) from terms)
  order by s.score desc nulls last, i.id
  limit least(greatest(coalesce(page_limit, 100), 1), 500)
  offset greatest(coalesce(page_offset, 0), 0)
$$;

create or replace function public.search_inventory(
  search_text text,
  page_limit integer default 100,
  page_offset integer default 0
)
returns table (id bigint, name text, "group" text, current integer, goal integer, relevance double precision)
language sql
stable
security invoker
set search_path = pg_catalog, extensions, public
as $$
  select i.id, i.name, i."group", i.current, i.goal, i.relevance
  from public.search_inventory_for_owner(auth.uid(), search_text, page_limit, page_offset) i
$$;

revoke all on function public.search_inventory_for_owner(uuid, text, integer, integer) from public, anon;
revoke all on function public.search_inventory(text, integer, integer) from public, anon;
grant execute on function public.search_inventory_for_owner(uuid, text, integer, integer) to authenticated;
grant execute on function public.search_inventory(text, integer, integer) to authenticated;

commit;
