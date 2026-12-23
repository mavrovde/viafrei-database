-- Eight tables of schema domains go. Each was made for a source of the ingestor, holds no
-- row and never held one: these sources were given the older table in schema public, which
-- the ingestor writes since 0416 to 0430. On 2026-12-23 no view, function or foreign key named one
-- of them, no program did, and the statements production had seen since November were the
-- backup's and counts by hand.
--
-- Kept, though empty: hydrogen_stations, road_context_features and
-- road_context_feature_versions, which configs of the ingestor still name.
--
-- A table that holds a row stops the file, and nothing is dropped. Run again, the file
-- changes nothing.
--
-- Locks: ACCESS EXCLUSIVE on tables nobody uses, until the commit. lock_timeout ends the wait, for
-- a running backup, after 5 s, and the migrator tries again.
--
-- rollback: create each table, its indexes, checks, policies, triggers and rights again as
-- the file that made it writes them (0299 street_bays; 0300 road_weather_stations; 0301 webcams; 0406 station_equipment, stop_accessibility; 0407
-- lorry_restrictions, lorry_restrictions_odbl; 0408 traffic_sites), then
--   delete from schema_migrations where version = 434;
-- No row is lost.

set local lock_timeout = '5s';

do $$
declare v_table text; v_rows boolean;
begin
  foreach v_table in array array['lorry_restrictions', 'lorry_restrictions_odbl', 'road_weather_stations', 'station_equipment', 'stop_accessibility', 'street_bays', 'traffic_sites', 'webcams'] loop
    continue when to_regclass(format('domains.%I', v_table)) is null;
    execute format('lock table domains.%I in access exclusive mode', v_table);
    execute format('select exists (select 1 from domains.%I)', v_table) into v_rows;
    if v_rows then raise exception '0434: domains.% holds rows; nothing is dropped', v_table; end if;
    execute format('drop table domains.%I', v_table);
  end loop;
end $$;
