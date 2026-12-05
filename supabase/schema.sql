-- Each signed-in user has a separate inventory.
create table public.inventory (
  id bigint generated always as identity primary key,
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 100),
  "group" text not null default '' check (length(trim("group")) <= 60),
  unit text not null default '',
  constraint inventory_unit_length check (length(trim(unit)) <= 20),
  order_unit text not null default '',
  constraint inventory_order_unit_length check (length(trim(order_unit)) <= 20),
  conversion_factor numeric not null default 1,
  constraint inventory_conversion_factor_range check (
    conversion_factor >= 0.000001
    and conversion_factor <= 2147483647
    and conversion_factor <> 'NaN'::numeric
  ),
  -- NULL means quantity tracking is disabled; zero is a tracked quantity.
  current integer check (current >= 0),
  -- A target is optional, but requires quantity tracking.
  goal integer check (goal >= 0),
  constraint inventory_goal_requires_current check (goal is null or current is not null)
);
create unique index inventory_owner_name_unique on public.inventory (owner_id, lower(trim(name)));
alter table public.inventory enable row level security;
grant select, insert, update, delete on public.inventory to authenticated;
grant usage, select on sequence public.inventory_id_seq to authenticated;
create policy "Signed-in inventory access" on public.inventory for all to authenticated
  using (owner_id = auth.uid() and coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false)
  with check (owner_id = auth.uid() and coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false);
