-- no-transaction: fills lorry_sevas.geom_utm in batches, one transaction a
-- batch, so that no statement holds the table for long. Idempotent: every step
-- is if not exists or create or replace, and the fill writes only rows that have
-- no geom_utm yet, so a run that stopped goes on where it was.
--
-- public.lorry_sevas.geom_utm: the row's geometry in ETRS89 / UTM zone 32N
-- (EPSG:25832), kept by a trigger, for a planar distance in metres.
--
-- viafrei-api's place read of the SEVAS lorry rules measures each candidate's
-- distance to the place with ST_Distance on geography (spheroid). Production,
-- read only, 2026-12-22, Köln (111 ms in all): the geography distance adds
-- about 45 ms, a planar ST_Distance in 25832 about 3 ms. Germany lies in zones
-- 32 and 33; at the eastern border (15 E) 25832's scale error stays under
-- 0.2 %, inside a "metres away" shown rounded. The API's statement must be rewritten
-- to read it; until then nothing reads the column. The end-to-end gain is not
-- measured. The API reads the table, not the view lorry_sevas_live (readers
-- query tables): api_reader gets SELECT on the whole table.
--
-- Why a trigger and not a generated column: adding a generated stored column
-- rewrites the table and its indexes under ACCESS EXCLUSIVE. Measured on a test
-- database with production's shape (150 938 rows, 118 MB and 37 MB of indexes,
-- made-up lines of 26 points): 5.6 to 6.7 s in three runs, in which no reader
-- gets an answer, and the API gives up after 2 s. The way taken here, on the
-- same rows: the empty column 1 to 28 ms, the trigger 2 ms, the fill in batches
-- of 5 000 rows 9 to 10 s, in which readers go on. As road_events.land_code (0338).
--
-- The cost: the fill writes a new version of every row, so the table and its
-- indexes grow (measured: 315 MB and 49 MB, against 197 MB and 37 MB after a
-- rewrite; production's lines are shorter) until later loads use the room
-- again. A row written or moved pays one ST_Transform (about 6 microseconds).
--
-- Locks: ADD COLUMN takes ACCESS EXCLUSIVE and CREATE TRIGGER SHARE ROW
-- EXCLUSIVE, held together for less than 50 ms; the fill locks a batch's rows.
-- lock_timeout 5 s: a wait that long stops the file, and migrate runs it again.
--
-- NOT during the weekly load of the feed (lorry_sevas_nrw): the load closes rows
-- in no fixed order, so it and the fill can each hold a row the other waits for.
-- PostgreSQL then ends one of them (deadlock, 40P01); migrate does not retry
-- that, and the load may be the one that loses its run. The last four loads ran
-- on Mondays from 04:48 to 04:50 UTC (feed_runs, read 2026-12-22). If the fill
-- was the one ended, run migrate again: it goes on where it was.
--
-- Writers: the table's one loader is the main application's lorry route load;
-- its insert names its columns (read 2026-12-22) and needs no change. A value a
-- writer gives geom_utm is overwritten by the trigger.
--
-- rollback:
--   begin;
--   set local lock_timeout = '5s';
--   revoke select on public.lorry_sevas from api_reader;
--   drop trigger if exists lorry_sevas_geom_utm on public.lorry_sevas;
--   drop function if exists public.lorry_sevas_fill_geom_utm();
--   alter table public.lorry_sevas drop column if exists geom_utm;
--   delete from schema_migrations where version = 415;
--   commit;

begin;
set local lock_timeout = '5s';

alter table public.lorry_sevas add column if not exists geom_utm public.geometry(Geometry, 25832);

comment on column public.lorry_sevas.geom_utm is 'geom in ETRS89 / UTM zone 32N (EPSG:25832), written by the trigger lorry_sevas_geom_utm: a planar distance in metres for viafrei-api''s place read of the lorry rules (0415).';

create or replace function public.lorry_sevas_fill_geom_utm() returns trigger
 language plpgsql set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
begin
  new.geom_utm := public.st_transform(new.geom::public.geometry, 25832);
  return new;
end $$;
revoke all on function public.lorry_sevas_fill_geom_utm() from public;

create or replace trigger lorry_sevas_geom_utm before insert or update of geom, geom_utm on public.lorry_sevas
  for each row execute function public.lorry_sevas_fill_geom_utm();

grant select on public.lorry_sevas to api_reader;

commit;

-- The rows written before the trigger: every row after it has the column.
set lock_timeout = '5s';
do $$
declare
  after_id bigint := 0;
  last_id bigint;
begin
  loop
    select max(b.id) into last_id from (select s.id from public.lorry_sevas s where s.id > after_id order by s.id limit 5000) b;
    exit when last_id is null;
    update public.lorry_sevas s set geom_utm = public.st_transform(s.geom::public.geometry, 25832)
     where s.id > after_id and s.id <= last_id and s.geom_utm is null;
    commit;
    after_id := last_id;
  end loop;
end $$;

do $$
begin
  if exists (select from public.lorry_sevas where geom_utm is null) then
    raise exception '0415: public.lorry_sevas has rows without geom_utm after the fill';
  end if;
end $$;

reset lock_timeout;
