-- The addresses of motorway exits and stops may be kept beside those of charging sites and
-- fuel stations: public.energy_page_slugs (the current ones) and
-- public.energy_page_slug_history (the earlier ones) take the kinds exit and stop, and
-- viafrei-api's role api_reader may select the earlier addresses of both, and those of the
-- fuel stations.
--
-- What a row of the new kinds holds:
--   exit   slug = the road and the page's part under it ('a7/exit-138-nesselwang'): the part
--          alone is not unique. item_id = the junction, source_feed = the list it is from.
--   stop   slug = the stop's key in its page's address ('de-05315-11212'), which carries the
--          five digits of a municipality; so the rule against such a run holds for the two
--          old kinds only. item_id = the stop place, source_feed = the timetable's source.
-- The rows of the old kinds, and the rule for their addresses, stay as they are.
--
-- Nothing is needed for a closed object. Its address moves into the history with the day it
-- ended (retired_at), and stays there after the object's own row is gone. Which row moves
-- when is the writer's rule, not the database's.
--
-- The earlier addresses of fuel stations were left out by 0456 until a data-steward ruling. It
-- was made on 2026-12-28: the API may look up ONE former fuel address, named in full, and
-- answer with the station's present address alone. A policy cannot say "one row", so a test of
-- viafrei-api holds that exactly one of its statements reads these rows, by the primary key.
-- energy_page_keys and energy_page_key_heads stay as they are, their charging rows alone. The
-- policy keeps its name, by which 0456 would make it again; it names the kinds it lets
-- through, so that a kind added later stays closed until it is named here.
--
-- energy_page_slug_history_item: the earlier addresses of one object, the newest first. The
-- API asks for the last address of a closed charging site, and for the day a site whose row is
-- gone lost its last one; the table's key (kind, slug) serves neither, so each read took the
-- whole table, some 31 000 rows. A row here is written once and moves only with its address.
--
-- Locks: ACCESS EXCLUSIVE on both tables while the checks are read over their rows and the
-- index is built, about a second; past lock_timeout the file fails holding nothing and is run again. Applied again,
-- it ends in the same state.
--
-- The old checks refuse to come back while a row of a new kind is there.
--
-- rollback:
--   begin; set local lock_timeout = '1500ms';
--   drop index if exists public.energy_page_slug_history_item;
--   alter policy energy_page_slug_history_api_charging_only on public.energy_page_slug_history using (kind = 'charging');
--   alter table public.energy_page_slug_history drop constraint energy_page_slug_history_kind_check,
--     add constraint energy_page_slug_history_kind_check check (kind = any (array['fuel', 'charging']));
--   alter table public.energy_page_slugs drop constraint energy_page_slugs_kind_check, drop constraint energy_page_slugs_slug_check,
--     add constraint energy_page_slugs_kind_check check (kind = any (array['fuel', 'charging'])),
--     add constraint energy_page_slugs_slug_check check (length(slug) >= 1 and length(slug) <= 80 and slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and slug !~ '[0-9]{5}');
--   delete from schema_migrations where version = 457;
--   commit;

set local lock_timeout = '1500ms';

alter table public.energy_page_slug_history
  drop constraint if exists energy_page_slug_history_kind_check,
  add constraint energy_page_slug_history_kind_check check (kind in ('fuel', 'charging', 'exit', 'stop'));

create index if not exists energy_page_slug_history_item on public.energy_page_slug_history (kind, source_feed, item_id, retired_at desc);

alter table public.energy_page_slugs
  drop constraint if exists energy_page_slugs_kind_check,
  drop constraint if exists energy_page_slugs_slug_check,
  add constraint energy_page_slugs_kind_check check (kind in ('fuel', 'charging', 'exit', 'stop')),
  add constraint energy_page_slugs_slug_check check (
         (kind in ('fuel', 'charging') and length(slug) <= 80 and slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and slug !~ '[0-9]{5}')
      or (kind = 'exit' and length(slug) <= 90 and slug ~ '^a[0-9]{1,3}/exit(-[a-z0-9]+)+$')
      or (kind = 'stop' and slug ~ '^[a-z]{2}-[0-9]{5}-[A-Za-z0-9_.-]{1,60}$'));

alter policy energy_page_slug_history_api_charging_only on public.energy_page_slug_history using (kind in ('charging', 'fuel', 'exit', 'stop'));

comment on table public.energy_page_slugs is 'The current address of every fuel station, charging site, motorway exit and stop page, by kind: for the first two the description alone, or with the shortest distinguishing key where descriptions collide; for an exit the road and the page''s part under it; for a stop its key. One address of a kind has one owner.';

comment on table public.energy_page_slug_history is 'An address a fuel station, charging site, motorway exit or stop page carried before, with the row it belonged to and the day it ended, so that a former address is told from one nobody ever had. A closed object''s last address belongs here too.';
