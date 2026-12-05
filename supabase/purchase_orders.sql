-- Run after inventory_units.sql and inventory_share_permissions.sql.
begin;
create table if not exists public.purchase_orders (
  id bigint generated always as identity primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  item_id bigint references public.inventory(id) on delete set null,
  item_name text not null,
  quantity integer not null check (quantity > 0),
  order_unit text not null default '',
  on_hand_quantity integer not null check (on_hand_quantity > 0),
  status text not null default 'open' check (status in ('open', 'received', 'cancelled')),
  created_at timestamptz not null default now()
);
alter table public.purchase_orders enable row level security;
revoke all on public.purchase_orders from public, anon, authenticated;
grant select on public.purchase_orders to authenticated;
drop policy if exists purchase_orders_read on public.purchase_orders;
create policy purchase_orders_read on public.purchase_orders for select to authenticated using (
  public.has_inventory_session() and (owner_id = auth.uid() or exists (
    select 1 from public.inventory_shares s where s.owner_id = purchase_orders.owner_id and s.shared_with_id = auth.uid()
  ))
);

create or replace function public.create_purchase_order(p_item_id bigint, p_quantity integer)
returns void language plpgsql security definer set search_path = '' as $$
declare item public.inventory%rowtype; converted numeric;
begin
  if not public.has_inventory_session() then raise exception 'An active session is required'; end if;
  select * into item from public.inventory where id = p_item_id and owner_id = auth.uid() for update;
  if not found then raise exception 'Item not found in your inventory'; end if;
  if item.current is null then raise exception 'Enable quantity tracking before ordering this item'; end if;
  if p_quantity is null or p_quantity <= 0 then raise exception 'Enter a positive whole quantity'; end if;
  converted := p_quantity::numeric * item.conversion_factor;
  if converted <> trunc(converted) or converted > 2147483647 or converted < 1 then
    raise exception 'The quantity must convert to a whole number of on-hand units';
  end if;
  insert into public.purchase_orders (owner_id, item_id, item_name, quantity, order_unit, on_hand_quantity)
  values (auth.uid(), item.id, item.name, p_quantity, coalesce(nullif(item.order_unit, ''), item.unit), converted::integer);
end $$;

create or replace function public.close_purchase_order(p_order_id bigint, p_action text)
returns void language plpgsql security definer set search_path = '' as $$
declare po public.purchase_orders%rowtype; item public.inventory%rowtype;
begin
  if not public.has_inventory_session() then raise exception 'An active session is required'; end if;
  if p_action is null or p_action not in ('received', 'cancelled') then raise exception 'Invalid action'; end if;
  select * into po from public.purchase_orders where id = p_order_id and owner_id = auth.uid() for update;
  if not found or po.status <> 'open' then raise exception 'This order is no longer open'; end if;
  if p_action = 'received' then
    select * into item from public.inventory where id = po.item_id and owner_id = auth.uid() for update;
    if not found or item.current is null then raise exception 'The item is unavailable or quantity tracking is disabled'; end if;
    if item.current::bigint + po.on_hand_quantity > 2147483647 then raise exception 'The resulting on-hand quantity is too large'; end if;
    update public.inventory set current = current + po.on_hand_quantity where id = item.id;
  end if;
  update public.purchase_orders set status = p_action where id = po.id;
end $$;
revoke all on function public.create_purchase_order(bigint, integer) from public, anon;
revoke all on function public.close_purchase_order(bigint, text) from public, anon;
grant execute on function public.create_purchase_order(bigint, integer) to authenticated;
grant execute on function public.close_purchase_order(bigint, text) to authenticated;
commit;
