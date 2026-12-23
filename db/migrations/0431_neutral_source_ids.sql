-- The id of a source is public: it is in links and in answers. So the source of a private
-- person has a neutral one: a word for what the offer is for and a number. This file gives
-- such ids to the sources that have none yet, in every table that holds a source id.
--
-- 1. The file names no id it replaces. It takes the sources whose publisher (ingestor.sources) or credit
--    (public.source_register) is "Privatperson" and whose id is not neutral yet. An offer is
--    an id without its _stat or _dyn. The offers are numbered: first the one that has a
--    status feed, then the others, each group in the byte order of the old id.
--    Four are expected: one offer with places and status, two with places alone. Where
--    there is none the file changes no row, so it may run again. Any other set stops it,
--    and so does a number that is taken.
--    A new database holds the neutral ids from the start. It differs in one thing from one
--    renamed here:
--    0395 ranks the charging feeds by the order of their ids, so there the four, and by one
--    or two places the feeds between, have another site_rank. The other feeds keep their
--    order among each other.
-- 2. Which tables hold them is read from the catalogue: all tables outside PostgreSQL's
--    and the extensions' own, a partitioned one through its parent.
--      up to 32 MB    a row is found by the id anywhere in its text, text[] and json columns
--      larger         a row is found by the columns that name its source (v_named below)
--    The size counts the table's TOAST, which a read of its json columns unpacks.
--    In a row that is found the id is replaced in all of these columns, so a path or a
--    note that repeats it changes too. A rule of public.source_rules that lists ids
--    lists the new one afterwards.
--    The rows are renamed and nothing else: no trigger runs, not even one that is enabled
--    ALWAYS (it is off for the update of its table and on again after it), so no load is noted, no derived
--    row is worked out again and no history row is written. The derived and the history
--    tables are tables like the others here. Each table's count is a NOTICE: the rows
--    changed, and those that still hold an old id, which must be 0 or the file stops.
-- 3. ingestor.sources takes a source whose publisher is a private person ("Privatperson")
--    only under a neutral id: privat_, one of the listed words, a number of two digits,
--    and nothing else but afir_ before it and _stat or _dyn after it. An ingestor that
--    still has an old id in its config is refused there, for that source alone, and writes
--    no second copy of its rows.
--
-- If a table holds the same row under the old and the new id, the file stops on the
-- table's own key (23505), and nothing is changed: run it before an ingestor with the new
-- ids registers them.
--
-- Locks: ACCESS SHARE while the tables are read. No reader or writer waits for it, but a
-- DROP or DETACH of a partition does, and whoever comes after that one: do not run the file
-- while the partitions are cleaned up. Then SHARE ROW EXCLUSIVE on the tables that hold such
-- rows, until the commit: their writers wait, no reader does. In that time each of these
-- tables is read once more, by the update.
--
-- Measured on the production database of 23 December 2026, read-only, with made-up ids:
--   the search before the lock   about 5 minutes, estimated: 43 GB are read whole, since no
--                                index holds the column (delfi_siri_et_calls 21 GB,
--                                osm_addresses 5.5, charging_point_status 5.3), and the
--                                partitions that were timed came at 110 to 190 MB/s. The 215
--                                tables up to 32 MB took 12 s together.
--   the tables that are locked   26 held such a row, 1 to 4 each, by columns or anywhere. The
--                                update has to look through each once: energy_page_slugs 0.5 s,
--                                ops_rollup_feed 0.5 (3.4 when not in memory),
--                                charging_site_twin_pairs 0.3, charging_site_twin_claims 0.2,
--                                energy_page_keys 0.1; charging_points, charging_sites and
--                                feed_runs under 1 ms, by index; the others 0.2 together. Their
--                                writers wait about 2 s, and up to 5 when nothing is in memory.
--   charging_point_status        held none. If a row comes before the run, this table is
--                                locked too, and all the writers wait about 30 s more.
-- Of the tables from 32 to 256 MB none held such an id outside the named columns.
-- A writer of an old id that waited finds its register row renamed and is
-- refused. At the end ACCESS EXCLUSIVE on ingestor.sources for the check. The role that runs
-- the file must be a superuser, as for the extensions of the baseline
-- (session_replication_role).
--
-- rollback: the rename is irreversible: the replaced ids are kept nowhere. The check alone goes with:
--   alter table ingestor.sources drop constraint sources_private_person_id;
--   delete from schema_migrations where version = 431;

set local lock_timeout = '5s';
set local session_replication_role = replica;

create temp table vf0431_ids on commit drop as
with private as (
  select id from ingestor.sources where publisher ~* '\mprivatperson\M'
  union
  select source_id from public.source_register where attribution_text ~* '\mprivatperson\M'
), offers as (
  select id, regexp_replace(id, '_(stat|dyn)$', '') as offer, substring(id from '_(stat|dyn)$') as kind
    from private
   where id !~ '^(afir_)?privat_(laden|parken|tanken|wasserstoff|verleih|verkehr|baustellen|sonstiges)_[0-9]{2}(_(stat|dyn))?$'
), grouped as (
  select id, offer, kind, bool_or(kind = 'dyn') over (partition by offer) as has_status from offers
)
select id as old, offer, kind,
       'afir_privat_laden_' || lpad((dense_rank() over (order by has_status desc, offer collate "C"))::text, 2, '0') || '_' || kind as new
  from grouped;

do $$
declare
  v_n int;
  v_kinds text;
begin
  select count(*), string_agg(o.kinds, ' ' order by o.kinds) into v_n, v_kinds
    from (select coalesce(string_agg(kind, '+' order by kind), '?') as kinds from pg_temp.vf0431_ids group by offer) o;
  if v_n > 0 and v_kinds is distinct from 'dyn+stat stat stat' then
    raise exception '0431: % offers of private persons found (%), expected dyn+stat stat stat; nothing is renamed', v_n, v_kinds;
  end if;
  if exists (select 1 from pg_temp.vf0431_ids i where i.new in (select id from ingestor.sources union select source_id from public.source_register)) then
    raise exception '0431: a neutral id is taken while a source still has its old one; nothing is renamed';
  end if;
end $$;

create function pg_temp.vf0431_new(p text) returns text language plpgsql stable as $$
declare
  i record;
begin
  for i in select old, new from pg_temp.vf0431_ids loop
    p := replace(p, i.old, i.new);
  end loop;
  return p;
end $$;

do $$
declare
  -- the columns that hold a source id or a feed key as their whole value
  v_named constant text := '^(id|key|feed|source|provider|family|subject_key|points_from|sources|members|(source|feed)_(id|ids|key|feed|family)|(register|twin|other)_feed)$';
  v_old constant text[] := array(select old from pg_temp.vf0431_ids);
  v_like constant text[] := array(select '%' || replace(old, '_', '\_') || '%' from pg_temp.vf0431_ids);
  t record;
  v_tables text[] := '{}';
  v_where text[] := '{}';
  v_holds text[] := '{}';
  v_set text[] := '{}';
  v_any boolean;
  v_always text[];
  v_trigger text;
  v_n bigint;
  v_left bigint;
begin
  if v_old = '{}' then
    raise notice '0431: no source to rename';
    return;
  end if;

  for t in
    select c.oid::regclass::text as rel, s.bytes > 32 * 1024 * 1024 as large,
           string_agg(format(case when y.typname in ('text', 'varchar') then '%1$I = pg_temp.vf0431_new(%1$I)'
                                  else '%1$I = pg_temp.vf0431_new(%1$I::text)::%2$s' end, a.attname, format_type(a.atttypid, a.atttypmod)), ', ' order by a.attnum) as assign,
           format($f$concat_ws(' ', %s) like any ($2)$f$, string_agg(format('%I::text', a.attname), ', ' order by a.attnum)) as anywhere,
           string_agg(format(case when y.typname = '_text' then '%I && $1' else '%I = any ($1)' end, a.attname), ' or ' order by a.attnum)
             filter (where a.attname ~ v_named and y.typname in ('text', 'varchar', '_text')) as named
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped and a.attgenerated = ''
      join pg_type y on y.oid = a.atttypid and y.typname in ('text', 'varchar', '_text', 'json', 'jsonb')
      -- the partition tree of a table without partitions is empty
      cross join lateral (select coalesce(sum(pg_table_size(p.relid)), pg_table_size(c.oid)) as bytes from pg_partition_tree(c.oid) p) s
     where c.relkind in ('r', 'p') and not c.relispartition
       and n.nspname not in ('pg_catalog', 'information_schema') and n.nspname !~ '^pg_(toast|temp)'
       and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')
     group by c.oid, s.bytes
     order by 1
  loop
    continue when t.large and t.named is null;
    execute format('select exists (select 1 from %s where %s)', t.rel, case when t.large then t.named else t.anywhere end) into strict v_any using v_old, v_like;
    continue when not v_any;
    v_tables := v_tables || t.rel;
    v_where := v_where || case when t.large then t.named else t.anywhere end;
    v_holds := v_holds || t.anywhere;
    v_set := v_set || t.assign;
  end loop;

  execute format('lock table %s in share row exclusive mode', array_to_string(v_tables, ', '));
  for i in 1 .. cardinality(v_tables) loop
    v_always := array(select g.tgname from pg_trigger g where g.tgrelid = v_tables[i]::regclass and g.tgenabled = 'A' and not g.tgisinternal);
    foreach v_trigger in array v_always loop execute format('alter table %s disable trigger %I', v_tables[i], v_trigger); end loop;
    execute format('with u as (update %s set %s where %s returning %s as holds) select count(*), count(*) filter (where holds) from u', v_tables[i], v_set[i], v_where[i], v_holds[i])
      into strict v_n, v_left using v_old, v_like;
    foreach v_trigger in array v_always loop execute format('alter table %s enable always trigger %I', v_tables[i], v_trigger); end loop;
    raise notice '0431: %: % rows renamed, % left', v_tables[i], v_n, v_left;
    if v_left > 0 then raise exception '0431: % still holds % rows of an old id', v_tables[i], v_left; end if;
  end loop;
end $$;

drop function pg_temp.vf0431_new(text);
drop table pg_temp.vf0431_ids;
set local session_replication_role = origin;

alter table ingestor.sources drop constraint if exists sources_private_person_id;
alter table ingestor.sources add constraint sources_private_person_id
  check (publisher !~* '\mprivatperson\M' or id ~ '^(afir_)?privat_(laden|parken|tanken|wasserstoff|verleih|verkehr|baustellen|sonstiges)_[0-9]{2}(_(stat|dyn))?$');
comment on constraint sources_private_person_id on ingestor.sources is 'The id of a private person''s source is public and so names nobody: a word for the offer and a number (0431).';
