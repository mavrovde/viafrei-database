-- public.source_family_rules: each known source family with its resolved
-- source rule, the first of public.source_rules by priority whose pattern the
-- family's name matches (0398's rule), so a reader joins a family's rule by
-- name instead of matching every pattern (viafrei-api #63, owner 2026-12-21,
-- choice B').
--
-- Why: rules 1 to 4 list AFIR families as anchored alternations of 15 to 55
-- names, and each match of a name against such a pattern costs about 13 us in
-- PostgreSQL's regex engine. A reader that rules the 120 energy families of a
-- request matched 1 320 patterns a call: production 2026-12-21, read only,
-- api_charging_in_radius 12 ms with the 120 families against 1.0 ms with the
-- 7 of the day before, api_provenance_fresh 20 ms against 2.0 ms.
--
-- The known families are every id of the three registers a family is named
-- in: public.feed_catalog.feed_key, ingestor.sources.id and
-- public.source_register.source_id (a superset of contract_sources'
-- source_ref). A known family no rule matches has a row with a null priority
-- and null rule columns. A name that is no known family has no row: its rule
-- is read from the patterns, as before, and is the same.
--
-- Kept in step in the writing transaction, by statement-level triggers:
--   - a write of public.source_rules re-resolves every family;
--   - an insert, a delete, a truncate or an update of the id of a register
--     adds the new names (each resolved once) and drops the names no
--     register holds any more.
-- source_family_rules_sync takes public.source_rules in share mode, so a
-- rule change and a new family serialise: whichever commits second sees the
-- other's rows. public.source_rules is written by migrations only, so the
-- lock waits only behind a migration. The one ordering that can deadlock: a
-- transaction that writes the rules and then a register row, against a
-- register writer (an ingestor pod's start) that has locked that row and
-- waits for the share lock; write a register before the rules in one
-- transaction, or the two in separate ones.
--
-- Cost (production's catalogue, 550 names, read only and rolled back,
-- 2026-12-21): a register write's resolve filters the names that already
-- have a row before any pattern is matched (the lateral match never runs),
-- 1.8 to 2.4 ms for the insert's select and 1.2 ms for the delete's
-- anti-joins, so about 3.5 ms per register-writing statement; a rule
-- write's full resolve matches every name, 35 ms.
--
-- rollback:
--   begin;
--   drop trigger source_family_rules_sync on public.source_rules;
--   drop trigger source_family_rules_sync on public.feed_catalog;
--   drop trigger source_family_rules_sync on public.source_register;
--   drop trigger source_family_rules_sync on ingestor.sources;
--   drop function public.source_family_rules_sync(), public.source_family_rules_resolve(boolean);
--   drop table public.source_family_rules;
--   delete from schema_migrations where version = 402;
--   commit;

set local lock_timeout = '5s';

create table public.source_family_rules (
  family text primary key,
  priority integer,
  excluded boolean,
  audience text,
  display_class text,
  terms_gate text,
  hold_reason text,
  origin_restriction text
);
comment on table public.source_family_rules is 'Each known source family (feed_catalog, ingestor.sources, source_register) with its first source_rules rule by priority whose pattern its name matches (0402); null rule columns when none matches. A name with no row is no known family: its rule is read from source_rules'' patterns.';

-- source_family_rules_resolve brings the table in step with the registers and
-- the rules: every family again when everything is true, else only the
-- names no row holds yet; names no register holds any more are dropped.
-- It runs as its caller: the trigger function below, which runs as the
-- table's owner, so a register's writer (the ingestor) needs no right on it.
create function public.source_family_rules_resolve(everything boolean) returns void
    language plpgsql set search_path = pg_catalog, public, pg_temp
    as $$
begin
    lock table public.source_rules in share mode;
    delete from public.source_family_rules r
     where not exists (select from public.feed_catalog c where c.feed_key = r.family)
       and not exists (select from ingestor.sources s where s.id = r.family)
       and not exists (select from public.source_register g where g.source_id = r.family);
    insert into public.source_family_rules (family, priority, excluded, audience, display_class, terms_gate, hold_reason, origin_restriction)
    select n.family, k.priority, k.excluded, k.audience, k.display_class, k.terms_gate, k.hold_reason, k.origin_restriction
      from (select c.feed_key family from public.feed_catalog c
            union select s.id from ingestor.sources s
            union select g.source_id from public.source_register g) n
      left join lateral (select t.priority, t.excluded, t.audience, t.display_class, t.terms_gate, t.hold_reason, t.origin_restriction
                           from public.source_rules t where n.family ~ t.pattern order by t.priority limit 1) k on true
     where everything or not exists (select from public.source_family_rules r where r.family = n.family)
    on conflict (family) do update set
        priority = excluded.priority, excluded = excluded.excluded, audience = excluded.audience, display_class = excluded.display_class,
        terms_gate = excluded.terms_gate, hold_reason = excluded.hold_reason, origin_restriction = excluded.origin_restriction
     where (source_family_rules.priority, source_family_rules.excluded, source_family_rules.audience, source_family_rules.display_class,
            source_family_rules.terms_gate, source_family_rules.hold_reason, source_family_rules.origin_restriction)
           is distinct from (excluded.priority, excluded.excluded, excluded.audience, excluded.display_class,
            excluded.terms_gate, excluded.hold_reason, excluded.origin_restriction);
end $$;
revoke all on function public.source_family_rules_resolve(boolean) from public;

create function public.source_family_rules_sync() returns trigger
    language plpgsql security definer set search_path = pg_catalog, public, pg_temp
    as $$
begin
    perform public.source_family_rules_resolve(tg_table_name = 'source_rules');
    return null;
end $$;
revoke all on function public.source_family_rules_sync() from public;

create trigger source_family_rules_sync after insert or update or delete or truncate on public.source_rules
    for each statement execute function public.source_family_rules_sync();
create trigger source_family_rules_sync after insert or delete or truncate or update of feed_key on public.feed_catalog
    for each statement execute function public.source_family_rules_sync();
create trigger source_family_rules_sync after insert or delete or truncate or update of source_id on public.source_register
    for each statement execute function public.source_family_rules_sync();
create trigger source_family_rules_sync after insert or delete or truncate or update of id on ingestor.sources
    for each statement execute function public.source_family_rules_sync();

select public.source_family_rules_resolve(true);

grant select on public.source_family_rules to api_reader;
