-- Make tracking and targets optional without changing existing inventory values.
-- NULL current disables quantity tracking; NULL goal means no target.
begin;
alter table public.inventory
  alter column current drop not null,
  alter column current drop default,
  alter column goal drop not null,
  alter column goal drop default;

alter table public.inventory drop constraint if exists inventory_goal_requires_current;
alter table public.inventory add constraint inventory_goal_requires_current
  check (goal is null or current is not null);
commit;
