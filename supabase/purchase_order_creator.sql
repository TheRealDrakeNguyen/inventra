-- Run after purchase_orders.sql and inventory_order_permission.sql.
-- Existing orders keep unknown creators; no historical attribution is inferred.
begin;
alter table public.purchase_orders
  add column if not exists created_by uuid references auth.users(id) on delete set null,
  add column if not exists created_by_name text;

create or replace function public.capture_purchase_order_creator()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  new.created_by := auth.uid();
  select left(coalesce(nullif(btrim(u.raw_user_meta_data ->> 'display_name'), ''), nullif(split_part(u.email, '@', 1), ''), 'Account'), 100)
    into new.created_by_name from auth.users u where u.id = new.created_by;
  if new.created_by is null or new.created_by_name is null then
    raise exception 'An active signed-in account is required' using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function public.capture_purchase_order_creator() from public, anon, authenticated;
drop trigger if exists purchase_order_creator on public.purchase_orders;
create trigger purchase_order_creator before insert on public.purchase_orders
  for each row execute function public.capture_purchase_order_creator();
commit;
