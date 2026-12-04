-- Server-side search for each user's inventory. Existing rows are preserved.
-- Execute as the database owner in Supabase's SQL editor.
begin;

create schema if not exists extensions;
create extension if not exists pg_trgm with schema extensions;
create extension if not exists unaccent with schema extensions;
set local search_path = pg_catalog, extensions, public;

create index if not exists inventory_name_fts_idx
  on public.inventory using gin (to_tsvector('english'::regconfig, name));
create index if not exists inventory_group_fts_idx
  on public.inventory using gin (to_tsvector('english'::regconfig, "group"));
create index if not exists inventory_name_trgm_idx
  on public.inventory using gin (lower(name) gin_trgm_ops);
create index if not exists inventory_group_trgm_idx
  on public.inventory using gin (lower("group") gin_trgm_ops);

-- Invoker permissions and the existing inventory RLS policy apply to every row.
-- Every token must match either name or group; name matches carry more weight.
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
  with terms as (
    select distinct unaccent(token) as term
    from regexp_split_to_table(lower(left(coalesce(search_text, ''), 256)), '[^[:alnum:]]+') as t(token)
    where token <> ''
    limit 12
  )
  select i.id, i.name, i."group", i.current, i.goal, coalesce(s.score, 0)::double precision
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
  where s.matched_terms = (select count(*) from terms)
  order by s.score desc nulls last, i.id
  limit least(greatest(coalesce(page_limit, 100), 1), 500)
  offset greatest(coalesce(page_offset, 0), 0)
$$;

revoke all on function public.search_inventory(text, integer, integer) from public, anon;
grant execute on function public.search_inventory(text, integer, integer) to authenticated;
commit;
