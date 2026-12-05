-- Run on existing Supabase projects to add per-item unit conversion settings; safe to rerun.
begin;

alter table public.inventory
  add column if not exists unit text not null default '';

alter table public.inventory
  drop constraint if exists inventory_unit_length;
alter table public.inventory
  add constraint inventory_unit_length check (length(trim(unit)) <= 20);

alter table public.inventory
  add column if not exists order_unit text not null default '';
alter table public.inventory
  add column if not exists conversion_factor numeric not null default 1;

alter table public.inventory
  drop constraint if exists inventory_order_unit_length;
alter table public.inventory
  add constraint inventory_order_unit_length check (length(trim(order_unit)) <= 20);

alter table public.inventory
  drop constraint if exists inventory_conversion_factor_range;
alter table public.inventory
  add constraint inventory_conversion_factor_range check (
    conversion_factor >= 0.000001
    and conversion_factor <= 2147483647
    and conversion_factor <> 'NaN'::numeric
  );

commit;
