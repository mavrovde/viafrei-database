-- The ingestor appends to the platform's four history tables, for the feeds
-- handed to it (0416 has the design, the guard and the handover), so the history
-- goes on when a feed changes hands: one row for every distinct content of a
-- roadwork, a road-context feature or a low-emission zone, never changed:
--   opendata_roadwork_versions, hh_roadwork_versions,
--   road_context_feature_versions, lez_zone_versions.
--
-- SELECT and INSERT alone: no UPDATE, no DELETE. SELECT is what the append's
-- ON CONFLICT needs and what tells a content held already from a new one. No
-- sequence: the keys are natural ones. lez_zones itself is not granted: no
-- source of the ingestor writes it yet.
--
-- The trigger <table>_ingestor_owner judges every row, on all four:
--   * three have an owner column (source_feed) and take 0416's
--     ingestor.guard_owner as it is;
--   * hh_roadwork_versions has none, but its site_id is the key of hh_roadworks,
--     whose row names the owner. ingestor.guard_version_owner reads it there and
--     refuses (42501) a version of a site that is not held, that another feed
--     holds, or whose feed is not the ingestor's. Not 0420's guard per statement:
--     that one asks only whether the source is a feed of the ingestor, and any of
--     its feeds could then append to this one's history. So the site is written
--     first and its version after it, in one transaction, as the platform does.
-- Both return at their first line for every role but viafrei_ingestor.
--
-- Locks: SHARE ROW EXCLUSIVE on the four tables until the commit; no reader
-- waits, and no row is read or rewritten. lock_timeout ends the wait behind an
-- open write after 5 s, and the migrator tries the file again.
--
-- rollback:
--   begin;
--   set local lock_timeout = '5s';
--   drop trigger if exists opendata_roadwork_versions_ingestor_owner on public.opendata_roadwork_versions;
--   drop trigger if exists road_context_feature_versions_ingestor_owner on public.road_context_feature_versions;
--   drop trigger if exists lez_zone_versions_ingestor_owner on public.lez_zone_versions;
--   drop trigger if exists hh_roadwork_versions_ingestor_owner on public.hh_roadwork_versions;
--   drop function if exists ingestor.guard_version_owner();
--   revoke select, insert on public.opendata_roadwork_versions, public.hh_roadwork_versions, public.road_context_feature_versions, public.lez_zone_versions from viafrei_ingestor;
--   delete from schema_migrations where version = 421;
--   commit;
-- A key handed over must be given back first (ingestor.give_feed).

set local lock_timeout = '5s';

grant select, insert on public.opendata_roadwork_versions, public.hh_roadwork_versions, public.road_context_feature_versions, public.lez_zone_versions to viafrei_ingestor;

create or replace trigger opendata_roadwork_versions_ingestor_owner before insert or update on public.opendata_roadwork_versions
  for each row execute function ingestor.guard_owner();
create or replace trigger road_context_feature_versions_ingestor_owner before insert or update on public.road_context_feature_versions
  for each row execute function ingestor.guard_owner();
create or replace trigger lez_zone_versions_ingestor_owner before insert or update on public.lez_zone_versions
  for each row execute function ingestor.guard_owner();

-- BEFORE INSERT, FOR EACH ROW, on the history without an owner column. SECURITY INVOKER: current_user is the writer,
-- and the ingestor reads hh_roadworks (0416).
create or replace function ingestor.guard_version_owner() returns trigger
 language plpgsql set search_path to 'pg_catalog', 'pg_temp'
as $$
declare
  v_source text := current_setting('viafrei.source_id', true);
  v_owner text;
begin
  if current_user <> 'viafrei_ingestor' then return new; end if;
  select w.source_feed into v_owner from public.hh_roadworks w where w.site_id = new.site_id;
  if v_owner is null or v_owner is distinct from v_source then
    raise exception 'ingestor.guard_version_owner: a version for %.% is of site %, held by %, not by this transaction''s source', tg_table_schema, tg_table_name, new.site_id, coalesce(v_owner, 'nobody')
      using errcode = '42501';
  end if;
  if not ingestor.owns_feed(v_owner) then
    raise exception 'ingestor.guard_version_owner: feed_key % is not the ingestor''s', v_owner using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function ingestor.guard_version_owner() from public;

create or replace trigger hh_roadwork_versions_ingestor_owner before insert on public.hh_roadwork_versions
  for each row execute function ingestor.guard_version_owner();
