-- The facts of a car park in public.parking_facilities, under the names 0462 gave them in osm_pois, with the same
-- meaning. A column the table has already is used and not made a second time: the address is in address, the spaces
-- are in the capacity columns, the equipment in facilities.
--
-- opening is the home of the hours, so there is no opening_hours. Its other keys, fees and max_stay, are old and get no
-- new writer: a price goes to price_text, whether there is a fee to fee, a longest stay to max_stay_min in facts. A
-- source moves its old key in the same change of its configuration that fills the new column; until then a reader
-- takes the new column first, then the old key. No value is moved here.
--
-- One table a file (0463 to 0467), so that no table stays closed while another is waited for. Not among them, for no
-- source of theirs states more than the table holds: fuel_stations (opening_times, overrides), hydrogen_stations
-- (opening, address), db_stations (service_phone, stepless_access). A fact OpenStreetMap states of such a place stays
-- in osm_pois, under its own licence.
--
-- Locks: ACCESS EXCLUSIVE on parking_facilities alone, until the commit, for changes of the catalogue: no column
-- has a default, the check constraints are added NOT VALID (0468 validates them), no row is read or written.
-- While the file waits for the lock, every reader that comes after it waits too, so it waits 200 ms at most,
-- then fails holding nothing. The deploy and serve run it again; a run from the command line makes one attempt and
-- needs DB_MIGRATE_LOCK_ATTEMPTS=10. An autovacuum of the table gives way to it (deadlock_timeout).
-- Applied again, it changes nothing but the checks, which 0468 then has to validate anew.
--
-- rollback: 0468 first, and before it the configuration that writes these columns. The facts are lost.
--   begin; set local lock_timeout = '200ms';
--   alter table public.parking_facilities drop constraint if exists parking_facilities_wheelchair_known, drop constraint if exists parking_facilities_facts_form, drop constraint if exists parking_facilities_facts_not_blank, drop column if exists phone, drop column if exists website, drop column if exists wheelchair, drop column if exists fee, drop column if exists price_text, drop column if exists payment, drop column if exists facts_stated_on, drop column if exists facts;
--   comment on column public.parking_facilities.opening is 'Opening hours exactly as the source sends them. No schema is imposed yet on purpose: five sources spell them five ways, and a normalisation written before the second source has been read is a normalisation that loses the third.';
--   delete from schema_migrations where version = 463;
--   commit;

set local lock_timeout = '200ms';
set local deadlock_timeout = '50ms';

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
  add constraint parking_facilities_facts_not_blank check (
      btrim(phone) <> '' and btrim(website) <> '' and btrim(fee) <> '' and btrim(price_text) <> '') not valid;

-- One text a column, whatever the table: the comments of 0462, word for word, and after them what is this table's own.
do $$
declare
  c record;
begin
  for c in
    select a.attname as col, col_description(o.attrelid, o.attnum) || case a.attname
             when 'fee' then ' Until its source has moved, an old statement stands in opening.fees: the reader takes this column first.'
             when 'price_text' then ' Until its source has moved, an old price stands in opening.fees: the reader takes this column first.'
             when 'facts' then ' What the columns capacity_total, capacity_truck, capacity_disabled and facilities say is not repeated here. Until its source has moved, an old longest stay stands in opening.max_stay: the reader takes max_stay_min first.'
             else '' end as says
      from pg_catalog.pg_attribute a
      join pg_catalog.pg_attribute o on o.attrelid = 'public.osm_pois'::regclass and o.attname = a.attname and not o.attisdropped
     where a.attrelid = 'public.parking_facilities'::regclass and not a.attisdropped
       and a.attname in ('phone', 'website', 'wheelchair', 'fee', 'price_text', 'payment', 'facts_stated_on', 'facts')
  loop
    execute format('comment on column public.parking_facilities.%I is %L', c.col, c.says);
  end loop;
end $$;

comment on column public.parking_facilities.opening is 'The opening hours as the source sends them, an object: opening_hours in the notation of OpenStreetMap''s opening_hours, or text in words. It holds the hours alone; there is no column opening_hours beside it. Its other keys (fees, max_stay) are old and get no new writer: a price goes to price_text, whether there is a fee to fee, a longest stay to max_stay_min in facts. A source moves its old key in the same change of its configuration that fills the new column; until then a reader takes the new column first, then the old key. Empty = not stated, never "closed".';
