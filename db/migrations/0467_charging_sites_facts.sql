-- The facts of a charging site in public.charging_sites, under the names 0462 gave them in osm_pois, with the same
-- meaning, as far as the lists of the operators state them: opening_hours, phone (the hotline), wheelchair, payment, facts.
-- Prices are in charging_points, the time of the statement in provider_updated_at.
--
-- Locks: ACCESS EXCLUSIVE on charging_sites alone, until the commit, for changes of the catalogue: no column
-- has a default, the check constraints are added NOT VALID (0468 validates them), no row is read or written.
-- While the file waits for the lock, every reader that comes after it waits too, so it waits 200 ms at most,
-- then fails holding nothing. The deploy and serve run it again; a run from the command line makes one attempt and
-- needs DB_MIGRATE_LOCK_ATTEMPTS=10. An autovacuum of the table gives way to it (deadlock_timeout).
-- Applied again, it changes nothing but the checks, which 0468 then has to validate anew.
--
-- rollback: 0468 first, and before it the configuration that writes these columns. The facts are lost.
--   begin; set local lock_timeout = '200ms';
--   alter table public.charging_sites drop constraint if exists charging_sites_wheelchair_known, drop constraint if exists charging_sites_facts_form, drop constraint if exists charging_sites_facts_not_blank, drop column if exists opening_hours, drop column if exists phone, drop column if exists wheelchair, drop column if exists payment, drop column if exists facts;
--   delete from schema_migrations where version = 467;
--   commit;

set local lock_timeout = '200ms';
set local deadlock_timeout = '50ms';

alter table public.charging_sites
  add column if not exists opening_hours   text,
  add column if not exists phone           text,
  add column if not exists wheelchair      text,
  add column if not exists payment         jsonb,
  add column if not exists facts           jsonb,
  drop constraint if exists charging_sites_wheelchair_known,
  drop constraint if exists charging_sites_facts_form,
  drop constraint if exists charging_sites_facts_not_blank,
  add constraint charging_sites_wheelchair_known check (wheelchair in ('yes', 'limited', 'no', 'designated')) not valid,
  add constraint charging_sites_facts_form check (
          jsonb_typeof(payment) = 'object' and octet_length(payment::text) <= 4096
      and jsonb_typeof(facts) = 'object' and octet_length(facts::text) <= 16384) not valid,
  add constraint charging_sites_facts_not_blank check (
      btrim(opening_hours) <> '' and btrim(phone) <> '') not valid;

-- One text a column, whatever the table: the comments of 0462, word for word, and after them what is this table's own.
do $$
declare
  c record;
begin
  for c in
    select a.attname as col, col_description(o.attrelid, o.attnum) || case a.attname
             when 'phone' then ' Here the hotline of the operator.'
             when 'payment' then ' Here of the site as a whole; what the register says of one point is in charging_points.extras.'
             when 'facts' then ' What charging_points says of a point (plugs, power, prices) is not repeated here.'
             else '' end as says
      from pg_catalog.pg_attribute a
      join pg_catalog.pg_attribute o on o.attrelid = 'public.osm_pois'::regclass and o.attname = a.attname and not o.attisdropped
     where a.attrelid = 'public.charging_sites'::regclass and not a.attisdropped
       and a.attname in ('opening_hours', 'phone', 'wheelchair', 'payment', 'facts')
  loop
    execute format('comment on column public.charging_sites.%I is %L', c.col, c.says);
  end loop;
end $$;
