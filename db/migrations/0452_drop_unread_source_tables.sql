-- The first old tables go (issue #269: tables by domain, not by source):
--   weather_warnings_en   the English text of the weather warnings; domains.weather_warnings_en holds it;
--   parkapi_stray_latch   the notes of a check on one source, which no program makes any more; it holds no row;
-- and what stands on the first: the views weather_warnings_area_live and weather_warnings_en_live and the function
-- weather_warning_english(bigint).
--
-- Before this file every program, view, function and foreign key was asked for them. The platform has not written either since its release
-- 2.6.107, and viafrei-api reads schema domains.
--
-- public.weather_warnings stays for now: nothing writes it, but the platform's daily clean-up still names it, in one transaction
-- with thirteen other tables, and would clean none of them without it.
--
-- NO WAY BACK FROM HERE to a platform release before 2.6.107: it writes both tables. This is why the file stands alone.
--
-- Locks: ACCESS EXCLUSIVE on relations nobody uses, until the commit. No CASCADE: a view or function made since stops the file
-- and nothing is dropped. lock_timeout ends the wait, for a running backup, after 5 s, and the migrator tries again. Applied again, the file changes
-- nothing.
--
-- rollback: create the function, tables and views again as db/baseline/0293_baseline.sql writes them, with their indexes (but
-- weather_warnings_en_live_base, gone since 0385), comments (0303) and rights (0345; viafrei_mcp as in the baseline), then
--   delete from schema_migrations where version = 452;
-- The rows of weather_warnings_en are lost; the warnings in force are in domains.weather_warnings_en.

set local lock_timeout = '5s';

drop view if exists public.weather_warnings_area_live;
drop function if exists public.weather_warning_english(bigint);
drop view if exists public.weather_warnings_en_live;
drop table if exists public.weather_warnings_en;
drop table if exists public.parkapi_stray_latch;
