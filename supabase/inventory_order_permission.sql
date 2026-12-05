-- Run after inventory_share_permissions.sql, purchase_orders.sql and purchase_order_dates.sql.
begin;
alter table public.inventory_shares add column if not exists can_order boolean not null default false;

create or replace function public.share_inventory_with_email(p_email text, p_can_add boolean, p_can_edit boolean, p_can_delete boolean, p_can_order boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_can_order is null then raise exception 'Choose an explicit order permission'; end if;
  perform public.share_inventory_with_email(p_email, p_can_add, p_can_edit, p_can_delete);
  update public.inventory_shares s set can_order = p_can_order
  from auth.users u where s.owner_id = auth.uid() and s.shared_with_id = u.id and lower(u.email) = lower(btrim(p_email));
end $$;

create or replace function public.update_inventory_share_permissions(p_shared_with_id uuid, p_can_add boolean, p_can_edit boolean, p_can_delete boolean, p_can_order boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_can_order is null then raise exception 'Choose an explicit order permission'; end if;
  perform public.update_inventory_share_permissions(p_shared_with_id, p_can_add, p_can_edit, p_can_delete);
  update public.inventory_shares set can_order = p_can_order where owner_id = auth.uid() and shared_with_id = p_shared_with_id;
end $$;

drop function public.list_inventory_shares();
create function public.list_inventory_shares()
returns table (shared_with_id uuid, email text, access_level text, can_add boolean, can_edit boolean, can_delete boolean, can_order boolean)
language plpgsql security definer set search_path = '' as $$
begin
  if not public.has_inventory_session() then raise exception 'An active signed-in session is required' using errcode = '42501'; end if;
  return query select s.shared_with_id, u.email::text, s.access_level, s.can_add, s.can_edit, s.can_delete, s.can_order
  from public.inventory_shares s join auth.users u on u.id = s.shared_with_id
  where s.owner_id = auth.uid() order by lower(u.email);
end $$;

drop function public.list_accessible_inventories();
create function public.list_accessible_inventories()
returns table (owner_id uuid, display_name text, owner_email text, access_level text, can_add boolean, can_edit boolean, can_delete boolean, can_order boolean)
language plpgsql security definer set search_path = '' as $$
declare caller_id uuid := auth.uid();
begin
  if not public.has_inventory_session() then raise exception 'An active signed-in session is required' using errcode = '42501'; end if;
  return query select available.* from (
    select caller_id as owner_id, 'My inventory'::text as display_name, (select u.email::text from auth.users u where u.id = caller_id) as owner_email,
      'owner'::text as access_level, true as can_add, true as can_edit, true as can_delete, true as can_order
    union all
    select s.owner_id, coalesce(nullif(btrim(u.raw_user_meta_data ->> 'display_name'), ''), u.email, 'Shared inventory'),
      u.email::text, s.access_level, s.can_add, s.can_edit, s.can_delete, s.can_order
    from public.inventory_shares s join auth.users u on u.id = s.owner_id where s.shared_with_id = caller_id
  ) available order by (available.owner_id <> caller_id), lower(available.display_name);
end $$;

create or replace function public.schedule_purchase_order(p_item_id bigint, p_quantity integer, p_expected_date date)
returns void language plpgsql security definer set search_path = '' as $$
declare item public.inventory%rowtype; converted numeric;
begin
  if not public.has_inventory_session() then raise exception 'An active session is required'; end if;
  if p_expected_date is null then raise exception 'Choose an expected date'; end if;
  select * into item from public.inventory where id = p_item_id for update;
  if not found then raise exception 'Item not found'; end if;
  if item.owner_id <> auth.uid() and not exists (select 1 from public.inventory_shares s where s.owner_id = item.owner_id and s.shared_with_id = auth.uid() and s.can_order) then
    raise exception 'You do not have permission to manage orders for this inventory' using errcode = '42501';
  end if;
  if item.current is null then raise exception 'Enable quantity tracking before ordering this item'; end if;
  if p_quantity is null or p_quantity <= 0 then raise exception 'Enter a positive whole quantity'; end if;
  converted := p_quantity::numeric * item.conversion_factor;
  if converted <> trunc(converted) or converted > 2147483647 or converted < 1 then raise exception 'The quantity must convert to a whole number of on-hand units'; end if;
  insert into public.purchase_orders (owner_id, item_id, item_name, quantity, order_unit, on_hand_quantity, expected_date)
  values (item.owner_id, item.id, item.name, p_quantity, coalesce(nullif(item.order_unit, ''), item.unit), converted::integer, p_expected_date);
end $$;

create or replace function public.close_purchase_order(p_order_id bigint, p_action text)
returns void language plpgsql security definer set search_path = '' as $$
declare po public.purchase_orders%rowtype; item public.inventory%rowtype;
begin
  if not public.has_inventory_session() then raise exception 'An active session is required'; end if;
  if p_action is null or p_action not in ('received', 'cancelled') then raise exception 'Invalid action'; end if;
  select * into po from public.purchase_orders where id = p_order_id for update;
  if not found then raise exception 'Order not found'; end if;
  if po.owner_id <> auth.uid() and not exists (select 1 from public.inventory_shares s where s.owner_id = po.owner_id and s.shared_with_id = auth.uid() and s.can_order) then
    raise exception 'You do not have permission to manage orders for this inventory' using errcode = '42501';
  end if;
  if po.status <> 'open' then raise exception 'This order is no longer open'; end if;
  if p_action = 'received' then
    select * into item from public.inventory where id = po.item_id and owner_id = po.owner_id for update;
    if not found or item.current is null then raise exception 'The item is unavailable or quantity tracking is disabled'; end if;
    if item.current::bigint + po.on_hand_quantity > 2147483647 then raise exception 'The resulting on-hand quantity is too large'; end if;
    update public.inventory set current = current + po.on_hand_quantity where id = item.id;
  end if;
  update public.purchase_orders set status = p_action where id = po.id;
end $$;
revoke all on function public.share_inventory_with_email(text, boolean, boolean, boolean, boolean) from public, anon;
revoke all on function public.update_inventory_share_permissions(uuid, boolean, boolean, boolean, boolean) from public, anon;
revoke all on function public.list_inventory_shares() from public, anon;
revoke all on function public.list_accessible_inventories() from public, anon;
revoke all on function public.schedule_purchase_order(bigint, integer, date) from public, anon;
revoke all on function public.close_purchase_order(bigint, text) from public, anon;
grant execute on function public.share_inventory_with_email(text, boolean, boolean, boolean, boolean), public.update_inventory_share_permissions(uuid, boolean, boolean, boolean, boolean), public.list_inventory_shares(), public.list_accessible_inventories(), public.schedule_purchase_order(bigint, integer, date), public.close_purchase_order(bigint, text) to authenticated;
commit;
