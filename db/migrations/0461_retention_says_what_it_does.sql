-- public.partition_retention says what `partitions retain` does with its rows. No day of ticks is
-- archived any more: past its window a day is dropped with its rows, of every table that has a row
-- here, whatever its archive flag says.
--
-- The comments of 0296 promised a dump checked before the drop, and that no job reads the table
-- yet; the reasons that 0299, 0305 and 0408 wrote for the tables with archive = true ended in the
-- cold store. The comment of 0303 on partition_archives, the ledger of those dumps, told the dump
-- before the drop as a running process. Texts alone change here: no window, no flag, no partition.
--
-- Locks: SHARE UPDATE EXCLUSIVE on both tables, which no reader or writer waits for, and the
-- rows of its archive = true tables, until the commit. Applied again, it changes nothing.
--
-- rollback:
--   begin; set local lock_timeout = '1500ms';
--   update public.partition_retention set reason = replace(replace(reason, ' days, because ', ' days, then the cold store, because '), ', then dropped', ', then the cold store') where archive;
--   comment on table public.partition_retention is 'How long the day partitions of a tick table are kept, and whether each is archived to the cold store before it is dropped. A tick table of schema domains must have its row (ensure_daily_partitions refuses one without). Not read by a retention job yet: until one reads it, a domains day partition is kept.';
--   comment on column public.partition_retention.keep_days is 'Day partitions older than this many days are retired.';
--   comment on column public.partition_retention.archive is 'True: dumped to the cold store and verified before the drop. False: dropped without a dump.';
--   comment on table public.partition_archives is 'The cold store''s ledger: one row per daily tick partition that has been dumped to the raw volume, and the only record of what that file is. Written BEFORE the partition is detached and dropped, with the row count read from the LIVE partition and the sha256 of the bytes actually written, because a .dump file is not evidence of itself. `dropped_at` is set in the same transaction as the DROP, so a row with a dump and no drop is a verified file whose partition is still queryable — the dry run''s world, and the state a crash between the two steps leaves for the next pass to finish. Nothing here deletes a file: the raw-archive pass acts on `<root>/<provider>/<YYYY-MM-DD>` day directories and `pg` is not a provider, so the two passes share a volume and nothing else.';
--   delete from schema_migrations where version = 461;
--   commit;

set local lock_timeout = '1500ms';

update public.partition_retention
   set reason = replace(replace(reason, ', then the cold store, because ', ', because '), ', then the cold store', ', then dropped')
 where archive and reason like '%, then the cold store%';

comment on table public.partition_retention is 'How long the day partitions of a tick table are kept. `partitions retain` drops a day past its window with its rows, and no copy of it is made; a table without a row here is never touched by it. A tick table of schema domains must have its row (ensure_daily_partitions refuses one without).';
comment on column public.partition_retention.keep_days is 'How many days are kept, at least; archive says on which calendar they are counted. The days of road_event_ticks are kept longer where the facts of an enabled source ask for it (changes.keep_h).';
comment on column public.partition_retention.archive is 'Protects nothing: a day is dropped without a dump either way. True: the window counts UTC days, and the day is detached and dropped in one transaction. False: it counts whole days before today in Berlin, and the day is detached while readers and writers go on, then dropped. The name is from the time when true meant a dump before the drop.';
comment on table public.partition_archives is 'The ledger of the dumps of day partitions taken until the archive ended: one row per dumped day, with the file''s path, size, row count and sha256. `partitions retain` does not ask it: a day past its window is dropped whether or not it has a row here, and a row the day has gets its dropped_at in the transaction of the drop. dropped_at null does not prove that the partition is still there: a dump may have been recorded after the drop.';
