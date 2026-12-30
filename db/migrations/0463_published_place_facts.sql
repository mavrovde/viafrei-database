-- The facts of a place, as 0462 gave them to the places of OpenStreetMap, in the tables of published
-- sources that have a source for them: the four tables of car parks and the charging sites. The same name means
-- the same everywhere; a column a table has already is used and not made a second time:
--
--   parking_facilities, _bysa, _odbl   phone, website, wheelchair, fee, price_text, payment, facts_stated_on,
--                                      facts. The hours are in opening, the address in address, the spaces in
--                                      capacity_*, the equipment in facilities where the table has it.
--   parking_facilities_sid             the same and opening_hours: it has no column opening.
--   charging_sites                     opening_hours, phone (the hotline), wheelchair, payment, facts. Prices
--                                      are in charging_points, the time of the statement in provider_updated_at.
--
-- Not here, for no source of theirs states more than the table holds: fuel_stations (opening_times,
-- overrides), hydrogen_stations (opening, address), db_stations (service_phone, stepless_access). A
-- fact OpenStreetMap states of such a place stays in osm_pois, under its own licence.
--
-- The checks ask for the form alone, as those of 0462. The rights are the tables', so whoever reads or writes
-- them reads or writes the new columns. No index.
--
-- Locks: ACCESS EXCLUSIVE on the five tables, one after the other, until the commit, for changes of the
-- catalogue alone: no column has a default, the checks are added NOT VALID (0464 validates them), no row is
-- read or written. Past lock_timeout the file fails holding nothing and is run again. Applied again, it
-- changes nothing but the checks, which 0464 then has to validate anew.
--
-- rollback: 0464 first. The facts are lost; the hours in opening stay.
--   begin; set local lock_timeout = '1500ms';
--   alter table public.parking_facilities drop constraint if exists parking_facilities_wheelchair_known, drop constraint if exists parking_facilities_facts_form, drop constraint if exists parking_facilities_facts_not_blank, drop column if exists phone, drop column if exists website, drop column if exists wheelchair, drop column if exists fee, drop column if exists price_text, drop column if exists payment, drop column if exists facts_stated_on, drop column if exists facts;
--   alter table public.parking_facilities_bysa drop constraint if exists parking_facilities_bysa_wheelchair_known, drop constraint if exists parking_facilities_bysa_facts_form, drop constraint if exists parking_facilities_bysa_facts_not_blank, drop column if exists phone, drop column if exists website, drop column if exists wheelchair, drop column if exists fee, drop column if exists price_text, drop column if exists payment, drop column if exists facts_stated_on, drop column if exists facts;
--   alter table public.parking_facilities_odbl drop constraint if exists parking_facilities_odbl_wheelchair_known, drop constraint if exists parking_facilities_odbl_facts_form, drop constraint if exists parking_facilities_odbl_facts_not_blank, drop column if exists phone, drop column if exists website, drop column if exists wheelchair, drop column if exists fee, drop column if exists price_text, drop column if exists payment, drop column if exists facts_stated_on, drop column if exists facts;
--   alter table public.parking_facilities_sid drop constraint if exists parking_facilities_sid_wheelchair_known, drop constraint if exists parking_facilities_sid_facts_form, drop constraint if exists parking_facilities_sid_facts_not_blank, drop column if exists opening_hours, drop column if exists phone, drop column if exists website, drop column if exists wheelchair, drop column if exists fee, drop column if exists price_text, drop column if exists payment, drop column if exists facts_stated_on, drop column if exists facts;
--   alter table public.charging_sites drop constraint if exists charging_sites_wheelchair_known, drop constraint if exists charging_sites_facts_form, drop constraint if exists charging_sites_facts_not_blank, drop column if exists opening_hours, drop column if exists phone, drop column if exists wheelchair, drop column if exists payment, drop column if exists facts;
--   comment on column public.parking_facilities.opening is 'Opening hours exactly as the source sends them. No schema is imposed yet on purpose: five sources spell them five ways, and a normalisation written before the second source has been read is a normalisation that loses the third.';
--   comment on column public.parking_facilities_bysa.opening is null;
--   comment on column public.parking_facilities_odbl.opening is null;
--   delete from schema_migrations where version = 463;
--   commit;

set local lock_timeout = '1500ms';

alter table public.parking_facilities
  add column if not exists phone           text,
  add column if not exists website         text,
  add column if not exists wheelchair      text,
  add column if not exists fee             text,
  add column if not exists price_text      text,
  add column if not exists payment         jsonb,
  add column if not exists facts_stated_on date,
  add column if not exists facts           jsonb,
  drop constraint if exists parking_facilities_wheelchair_known,
  drop constraint if exists parking_facilities_facts_form,
  drop constraint if exists parking_facilities_facts_not_blank,
  add constraint parking_facilities_wheelchair_known check (wheelchair in ('yes', 'limited', 'no', 'designated')) not valid,
  add constraint parking_facilities_facts_form check (
          jsonb_typeof(payment) = 'object' and octet_length(payment::text) <= 4096
      and jsonb_typeof(facts) = 'object' and octet_length(facts::text) <= 16384) not valid,
  add constraint parking_facilities_facts_not_blank check (phone <> '' and website <> '' and fee <> '' and price_text <> '') not valid;

alter table public.parking_facilities_bysa
  add column if not exists phone           text,
  add column if not exists website         text,
  add column if not exists wheelchair      text,
  add column if not exists fee             text,
  add column if not exists price_text      text,
  add column if not exists payment         jsonb,
  add column if not exists facts_stated_on date,
  add column if not exists facts           jsonb,
  drop constraint if exists parking_facilities_bysa_wheelchair_known,
  drop constraint if exists parking_facilities_bysa_facts_form,
  drop constraint if exists parking_facilities_bysa_facts_not_blank,
  add constraint parking_facilities_bysa_wheelchair_known check (wheelchair in ('yes', 'limited', 'no', 'designated')) not valid,
  add constraint parking_facilities_bysa_facts_form check (
          jsonb_typeof(payment) = 'object' and octet_length(payment::text) <= 4096
      and jsonb_typeof(facts) = 'object' and octet_length(facts::text) <= 16384) not valid,
  add constraint parking_facilities_bysa_facts_not_blank check (phone <> '' and website <> '' and fee <> '' and price_text <> '') not valid;

alter table public.parking_facilities_odbl
  add column if not exists phone           text,
  add column if not exists website         text,
  add column if not exists wheelchair      text,
  add column if not exists fee             text,
  add column if not exists price_text      text,
  add column if not exists payment         jsonb,
  add column if not exists facts_stated_on date,
  add column if not exists facts           jsonb,
  drop constraint if exists parking_facilities_odbl_wheelchair_known,
  drop constraint if exists parking_facilities_odbl_facts_form,
  drop constraint if exists parking_facilities_odbl_facts_not_blank,
  add constraint parking_facilities_odbl_wheelchair_known check (wheelchair in ('yes', 'limited', 'no', 'designated')) not valid,
  add constraint parking_facilities_odbl_facts_form check (
          jsonb_typeof(payment) = 'object' and octet_length(payment::text) <= 4096
      and jsonb_typeof(facts) = 'object' and octet_length(facts::text) <= 16384) not valid,
  add constraint parking_facilities_odbl_facts_not_blank check (phone <> '' and website <> '' and fee <> '' and price_text <> '') not valid;

alter table public.parking_facilities_sid
  add column if not exists opening_hours   text,
  add column if not exists phone           text,
  add column if not exists website         text,
  add column if not exists wheelchair      text,
  add column if not exists fee             text,
  add column if not exists price_text      text,
  add column if not exists payment         jsonb,
  add column if not exists facts_stated_on date,
  add column if not exists facts           jsonb,
  drop constraint if exists parking_facilities_sid_wheelchair_known,
  drop constraint if exists parking_facilities_sid_facts_form,
  drop constraint if exists parking_facilities_sid_facts_not_blank,
  add constraint parking_facilities_sid_wheelchair_known check (wheelchair in ('yes', 'limited', 'no', 'designated')) not valid,
  add constraint parking_facilities_sid_facts_form check (
          jsonb_typeof(payment) = 'object' and octet_length(payment::text) <= 4096
      and jsonb_typeof(facts) = 'object' and octet_length(facts::text) <= 16384) not valid,
  add constraint parking_facilities_sid_facts_not_blank check (
      opening_hours <> '' and phone <> '' and website <> '' and fee <> '' and price_text <> '') not valid;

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
  add constraint charging_sites_facts_not_blank check (opening_hours <> '' and phone <> '') not valid;

-- One text a column, whatever the table: the comments of 0462, word for word, and after them what is the table's own.
do $$
declare
  c record;
begin
  for c in
    select t.relname as tab, a.attname as col, col_description('public.osm_pois'::regclass, o.attnum) as says,
           case
             when a.attname = 'facts' and t.relname = 'charging_sites' then ' What charging_points says of a point (plugs, power, prices) is not repeated here.'
             when a.attname = 'facts' then ' What the columns capacity_total, capacity_truck, capacity_disabled and facilities say, where the table has them, is not repeated here.'
             when a.attname = 'phone' and t.relname = 'charging_sites' then ' Here the hotline of the operator.'
             when a.attname = 'payment' and t.relname = 'charging_sites' then ' Here of the site as a whole; what the register says of one point is in charging_points.extras.'
             else ''
           end as own
      from pg_catalog.pg_class t
      join pg_catalog.pg_attribute a on a.attrelid = t.oid and a.attnum > 0 and not a.attisdropped
      join pg_catalog.pg_attribute o on o.attrelid = 'public.osm_pois'::regclass and o.attname = a.attname and not o.attisdropped
     where t.relnamespace = 'public'::regnamespace
       and t.relname in ('parking_facilities', 'parking_facilities_bysa', 'parking_facilities_odbl', 'parking_facilities_sid', 'charging_sites')
       and a.attname in ('opening_hours', 'phone', 'website', 'wheelchair', 'fee', 'price_text', 'payment', 'facts_stated_on', 'facts')
  loop
    execute format('comment on column public.%I.%I is %L', c.tab, c.col, c.says || c.own);
  end loop;
end $$;

comment on column public.parking_facilities.opening is 'The opening hours as the source sends them, an object: opening_hours in the notation of OpenStreetMap''s opening_hours, or text in words. This is the column of the hours; there is no opening_hours beside it. Some sources also state fees and max_stay in here: a price stands here or in price_text, a longest stay here or in facts, never in both. Empty = not stated, never "closed".';
comment on column public.parking_facilities_bysa.opening is 'The opening hours as the source sends them, an object, with the same keys and the same rule as parking_facilities.opening. Empty = not stated, never "closed".';
comment on column public.parking_facilities_odbl.opening is 'The opening hours as the source sends them, an object, with the same keys and the same rule as parking_facilities.opening. Empty = not stated, never "closed".';
