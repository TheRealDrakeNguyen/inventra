-- Run after purchase_orders.sql. Existing orders retain an unspecified expected date.
begin;
alter table public.purchase_orders add column if not exists expected_date date;
create or replace function public.schedule_purchase_order(p_item_id bigint, p_quantity integer, p_expected_date date)
returns void language plpgsql security definer set search_path = '' as $$
declare item public.inventory%rowtype; converted numeric;
begin
  if not public.has_inventory_session() then raise exception 'An active session is required'; end if;
  if p_expected_date is null then raise exception 'Choose an expected date'; end if;
  select * into item from public.inventory where id = p_item_id and owner_id = auth.uid() for update;
  if not found then raise exception 'Item not found in your inventory'; end if;
  if item.current is null then raise exception 'Enable quantity tracking before ordering this item'; end if;
  if p_quantity is null or p_quantity <= 0 then raise exception 'Enter a positive whole quantity'; end if;
  converted := p_quantity::numeric * item.conversion_factor;
  if converted <> trunc(converted) or converted > 2147483647 or converted < 1 then
    raise exception 'The quantity must convert to a whole number of on-hand units';
  end if;
  insert into public.purchase_orders (owner_id, item_id, item_name, quantity, order_unit, on_hand_quantity, expected_date)
  values (auth.uid(), item.id, item.name, p_quantity, coalesce(nullif(item.order_unit, ''), item.unit), converted::integer, p_expected_date);
end $$;
revoke all on function public.schedule_purchase_order(bigint, integer, date) from public, anon;
grant execute on function public.schedule_purchase_order(bigint, integer, date) to authenticated;
commit;
