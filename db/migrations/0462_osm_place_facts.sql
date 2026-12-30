-- All facts of a place from OpenStreetMap: public.osm_pois gets nine columns for what a place says of
-- itself, and a car park may have no name. Until now the table held the name, the brand, the operator and
-- the address, and everything else a mapper had written was dropped.
--
--   opening_hours, phone, website, wheelchair, fee, price_text, payment, facts_stated_on   what all kinds share
--   facts                                                                                  what one kind has of its own
--
-- The same names mean the same in the tables of 0463 to 0467. An empty column says "not stated" and never "no".
--
-- The checks ask for the form alone: the four words OpenStreetMap has for wheelchair, an object of a
-- bounded size in the two jsonb columns, null and not a blank for "not stated". What a fee, a price or an
-- opening hour may say is for the program that writes it, and units are made one by its configuration.
--
-- A car park without a name is a place people can use, so name and name_norm lose NOT NULL and one check,
-- osm_pois_name_unless_car_park, keeps it for every other kind. Both are empty, or neither. A reader that
-- takes a name for granted has to change before the first such row is written; this file writes none.
--
-- ODbL: the facts stay in this table, beside the rows they belong to; no column of another table is
-- filled from them.
--
-- No index: which questions will be asked of the facts is not decided. The rights are the table's, so whoever
-- reads or writes it reads or writes the new columns.
--
-- Locks: ACCESS EXCLUSIVE on osm_pois alone, until the commit, for changes of the catalogue: no column
-- has a default, the check constraints are added NOT VALID (0468 validates them), no row is read or written.
-- While the file waits for the lock, every reader that comes after it waits too, so it waits 200 ms at most,
-- then fails holding nothing. The deploy and serve run it again; a run from the command line makes one attempt and
-- needs DB_MIGRATE_LOCK_ATTEMPTS=10. An autovacuum of the table gives way to it (deadlock_timeout).
-- Applied again, it changes nothing but the checks, which 0468 then has to validate anew.
--
-- What must not run beside 0462 to 0468: an import of OpenStreetMap (one long transaction a Land), a backup
-- (its dump holds a lock on every table to its end), a reindex. Each of them keeps the lock from these files
-- however often they try, and every try makes readers wait for as long as lock_timeout says.
--
-- rollback: 0468 to 0463 first. In this order, or a Land is lost:
-- 1. The configuration goes back to places with a name only, and is in use. A program that still writes a car park
-- without a name is refused, and with that row the whole Land it is writing.
-- 2. The car parks without a name are deleted, in a transaction of their own.
-- 3. A check proves that no name is empty; with it SET NOT NULL reads no row under its lock.
-- 4. The columns and the checks go. The facts are lost.
-- After a second try with 0462 the deleted car parks and the facts come back with the next FULL read of each Land
-- alone, which can be 30 days away: a change file holds what changed and does not bring them back.
--   begin;
--   delete from public.osm_pois where name is null or name_norm is null;
--   commit;
--   begin; set local lock_timeout = '200ms';
--   alter table public.osm_pois drop constraint if exists osm_pois_named, add constraint osm_pois_named check (name is not null and name_norm is not null) not valid;
--   commit;
--   alter table public.osm_pois validate constraint osm_pois_named;
--   begin; set local lock_timeout = '200ms';
--   alter table public.osm_pois alter column name set not null, alter column name_norm set not null;
--   alter table public.osm_pois drop constraint osm_pois_named, drop constraint if exists osm_pois_name_unless_car_park, drop constraint if exists osm_pois_wheelchair_known, drop constraint if exists osm_pois_facts_form, drop constraint if exists osm_pois_facts_not_blank;
--   alter table public.osm_pois drop column if exists opening_hours, drop column if exists phone, drop column if exists website, drop column if exists wheelchair, drop column if exists fee, drop column if exists price_text, drop column if exists payment, drop column if exists facts_stated_on, drop column if exists facts;
--   comment on column public.osm_pois.name is null;
--   comment on column public.osm_pois.name_norm is null;
--   comment on column contract.poi.name is null;
--   comment on column contract.poi.name_fold is null;
--   comment on table public.osm_pois is 'Named points of interest from OpenStreetMap — offices, shops, amenities, clinics, hotels, leisure and industrial sites. ODbL 1.0, share-alike: this table and osm_addresses are the ODbL side of the boundary and nothing joins either to a table carrying another licence. A lexical check over the workers'' statements enforces it.';
--   delete from schema_migrations where version = 462;
--   commit;

set local lock_timeout = '200ms';
set local deadlock_timeout = '50ms';

alter table public.osm_pois
  add column if not exists opening_hours   text,
  add column if not exists phone           text,
  add column if not exists website         text,
  add column if not exists wheelchair      text,
  add column if not exists fee             text,
  add column if not exists price_text      text,
  add column if not exists payment         jsonb,
  add column if not exists facts_stated_on date,
  add column if not exists facts           jsonb,
  alter column name drop not null,
  alter column name_norm drop not null,
  drop constraint if exists osm_pois_name_unless_car_park,
  drop constraint if exists osm_pois_wheelchair_known,
  drop constraint if exists osm_pois_facts_form,
  drop constraint if exists osm_pois_facts_not_blank,
  add constraint osm_pois_name_unless_car_park check (
         (name is not null and name_norm is not null)
      or (name is null and name_norm is null and category = 'amenity' and category_value = 'parking')) not valid,
  add constraint osm_pois_wheelchair_known check (wheelchair in ('yes', 'limited', 'no', 'designated')) not valid,
  add constraint osm_pois_facts_form check (
          jsonb_typeof(payment) = 'object' and octet_length(payment::text) <= 4096
      and jsonb_typeof(facts) = 'object' and octet_length(facts::text) <= 16384) not valid,
  add constraint osm_pois_facts_not_blank check (
      btrim(opening_hours) <> '' and btrim(phone) <> '' and btrim(website) <> '' and btrim(fee) <> '' and btrim(price_text) <> '') not valid;

comment on column public.osm_pois.name is 'The name as mapped. Empty for a car park without a name and for nothing else; what such a place is called is for the reader to say.';
comment on column public.osm_pois.name_norm is 'The name in its search form. Empty exactly where name is.';
comment on column contract.poi.name is 'The name as mapped. Can be empty from 0462 on, for a car park (amenity, parking) alone: a reader has to expect it.';
comment on column contract.poi.name_fold is 'The name in its search form. Empty exactly where name is.';
comment on column public.osm_pois.opening_hours is 'When the place is open, as stated, in the notation of OpenStreetMap''s opening_hours ("Mo-Fr 08:00-18:00; PH off"), local time. Whether it is open now is worked out by the reader and never stored. Empty = not stated, never "closed".';
comment on column public.osm_pois.phone is 'The telephone number for the public, as stated. The contact rule decides before the write which numbers are kept: no mobile number, none of a small practice or a one-person firm; such a number is not stored at all, here or in facts, and neither is an e-mail address. Empty = not stated or not kept, never "no telephone".';
comment on column public.osm_pois.website is 'The address of the place''s own web page, as stated. The contact rule holds for it as for phone. Empty = not stated or not kept, never "no website".';
comment on column public.osm_pois.wheelchair is 'Whether a wheelchair user can use the place, one of four words: yes, limited (in part, or with help), no, designated (made for wheelchair users). Empty = not stated, never "no".';
comment on column public.osm_pois.fee is 'Whether using the place costs money: yes, no, or the condition as stated ("yes @ (Mo-Fr 08:00-18:00)"). Empty = not stated, never "no fee".';
comment on column public.osm_pois.price_text is 'What it costs, in the words of the source, with its currency and unit ("1.50 EUR/hour"); no number to calculate with. Empty = not stated, never "free of charge".';
comment on column public.osm_pois.payment is 'The means of payment, an object of means and answer: {"cash": "yes", "credit_cards": "no"}. A means that is missing is not stated, never "no". Empty = none stated. At most 4096 bytes as text.';
comment on column public.osm_pois.facts_stated_on is 'The day the facts were last confirmed, where the source gives one; a date, no time. Not the day we read them. Empty = not stated.';
comment on column public.osm_pois.facts is 'What a place of this kind says of itself and no column holds, an object with one key a fact. The unit is in the key: max_stay_min (minutes), max_height_cm (centimetres); a number without one is a count (capacity). Other values are the source''s word: {"cuisine": "pizza", "outdoor_seating": "yes"}. A key that is missing is not stated, never "no". No contact data. Empty = none stated. At most 16384 bytes as text.';
comment on table public.osm_pois is 'Points of interest from OpenStreetMap: offices, shops, amenities, clinics, hotels, leisure and industrial sites, each with a name but for car parks, which may have none (0462). ODbL 1.0, share-alike: this table and osm_addresses are the ODbL side of the boundary and nothing joins either to a table carrying another licence. A lexical check over the workers'' statements enforces it.';
