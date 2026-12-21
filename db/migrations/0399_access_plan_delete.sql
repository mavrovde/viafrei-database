-- The API's key tool may remove a probe whole (viafrei-api #111 A3: a probe
-- key and its plan are removed once the probe is done, instead of staying
-- behind as inert rows).
--
-- 1. api_access may delete from access.plan. The key's foreign key
--    (access.api_key.plan_name references access.plan, no action) still
--    refuses to delete a plan any key names, revoked keys included, so a
--    plan leaves only once no key row points at it; nothing cascades.
-- 2. access.key_origins records the plan each key was issued on, written
--    by a trigger at the key's insert from the inserted row itself. Only
--    the owner writes it: api_access holds no privilege on it, so the
--    record cannot be changed by the role that changes keys. Every key the
--    store holds today is recorded with its current plan.
-- 3. A change of a key's plan writes its own 'key_plan_changed' audit
--    record from a security definer trigger, whoever makes it and whether
--    or not the key tool writes its 'plan_move' record.
-- 4. access.delete_probe_key(key_id) deletes one key with every row that
--    references it (access.usage, access.terms_acceptance,
--    live.refresh_askers; key_origins by its cascade) and returns the rows
--    removed, the key included; an unknown key is 0. The key tool writes the
--    'key_delete' audit record in the same transaction, as for its other
--    actions. It raises (P0001) for a key unless BOTH the plan it was issued
--    on (key_origins) and its current plan are named probe-...: a customer,
--    site or MCP key moved onto a probe plan, with or without an audit record
--    of the move, is refused, so no other key or terms record can be removed
--    this way. It reads no audit record (those age out through prune_audit).
--    It raises (P0001) for a key that is not revoked (revoked_at, the column
--    the API's key store reads), as the key tool also refuses one.
--    It also raises, before deleting anything, when any other foreign key
--    references access.api_key, so a reference added later is never left
--    to block or dangle unseen. Security definer with a pinned search_path,
--    as prune_audit and prune_usage; api_access may run it and holds no
--    delete on api_key, usage, terms_acceptance or refresh_askers.
-- 5. access.audit's action check gains 'plan_delete', 'key_delete' and
--    'key_plan_changed'. The audit stays append-only for api_access.
--
-- access.api_key's columns are unchanged; access.schema_version is not
-- raised (viafrei-api's db/access DDL takes the table, the triggers and the
-- function with the same release).
--
-- rollback:
--   begin;
--   set local lock_timeout = '5s';
--   drop function access.delete_probe_key(text);
--   drop trigger api_key_plan_changed on access.api_key;
--   drop trigger api_key_origin on access.api_key;
--   drop function access.api_key_plan_changed();
--   drop function access.api_key_origin();
--   drop table access.key_origins;
--   revoke delete on access.plan from api_access;
--   alter table access.audit drop constraint audit_action_check, add constraint audit_action_check
--     check (action in ('plan_put', 'plan_move', 'issue', 'rotate', 'revoke', 'accept_terms', 'audit_pruned', 'usage_pruned',
--                       'console_enrolment', 'console_passkey_added', 'console_passkey_removed', 'console_sign_in'));
--     (refused while a 'plan_delete', 'key_delete' or 'key_plan_changed' record exists: such a record is history and is
--     kept; the rollback then stops here)
--   delete from schema_migrations where version = 399;
--   commit;

set local lock_timeout = '5s';

alter table access.audit drop constraint audit_action_check, add constraint audit_action_check
  check (action in ('plan_put', 'plan_move', 'plan_delete', 'issue', 'rotate', 'revoke', 'key_delete', 'key_plan_changed', 'accept_terms',
                    'audit_pruned', 'usage_pruned', 'console_enrolment', 'console_passkey_added', 'console_passkey_removed', 'console_sign_in'));

grant delete on access.plan to api_access;

create table access.key_origins (
    key_id           text primary key references access.api_key on delete cascade,
    issued_plan_name text not null
);
comment on table access.key_origins is 'The plan each key was issued on (0399), written only by the trigger api_key_origin at the key''s insert; no service role may change it.';

insert into access.key_origins (key_id, issued_plan_name) select k.key_id, k.plan_name from access.api_key k;

create function access.api_key_origin() returns trigger
    language plpgsql security definer set search_path = pg_catalog, access, pg_temp as $$
begin
    insert into access.key_origins (key_id, issued_plan_name) values (new.key_id, new.plan_name);
    return null;
end;
$$;

create trigger api_key_origin after insert on access.api_key
    for each row execute function access.api_key_origin();

create function access.api_key_plan_changed() returns trigger
    language plpgsql security definer set search_path = pg_catalog, access, pg_temp as $$
begin
    insert into access.audit (at, action, key_id, plan_before, plan_after, actor)
    values (now(), 'key_plan_changed', new.key_id, old.plan_name, new.plan_name, 'db:' || session_user);
    return null;
end;
$$;

create trigger api_key_plan_changed after update of plan_name on access.api_key
    for each row when (old.plan_name is distinct from new.plan_name) execute function access.api_key_plan_changed();

create function access.delete_probe_key(probe_key text) returns bigint
    language plpgsql security definer set search_path = pg_catalog, access, pg_temp as $$
declare
    on_plan text;
    issued_on text;
    revoked timestamptz;
    other text;
    removed bigint := 0;
    n bigint;
begin
    select string_agg(c.conrelid::regclass::text, ', ') into other
      from pg_catalog.pg_constraint c
     where c.contype = 'f' and c.confrelid = 'access.api_key'::regclass
       and c.conrelid not in ('access.usage'::regclass, 'access.terms_acceptance'::regclass, 'live.refresh_askers'::regclass,
                              'access.key_origins'::regclass);
    if other is not null then
        raise exception 'access.api_key is referenced by % as well, which delete_probe_key does not clear: refused', other;
    end if;
    select k.plan_name, o.issued_plan_name, k.revoked_at into on_plan, issued_on, revoked
      from access.api_key k left join access.key_origins o on o.key_id = k.key_id
     where k.key_id = probe_key for update of k;
    if not found then
        return 0;
    end if;
    if issued_on is null or issued_on not like 'probe-%' or on_plan not like 'probe-%' then
        raise exception 'key % (issued on %, now on %) is not a probe key: refused', probe_key, issued_on, on_plan;
    end if;
    if revoked is null then
        raise exception 'key % is not revoked: revoke it first; refused', probe_key;
    end if;
    delete from access.usage u where u.key_id = probe_key;
    get diagnostics n = row_count;
    removed := removed + n;
    delete from access.terms_acceptance t where t.key_id = probe_key;
    get diagnostics n = row_count;
    removed := removed + n;
    delete from live.refresh_askers a where a.key_id = probe_key;
    get diagnostics n = row_count;
    removed := removed + n;
    delete from access.api_key k where k.key_id = probe_key;
    return removed + 1;
end;
$$;

revoke all on function access.api_key_origin() from public;
revoke all on function access.api_key_plan_changed() from public;
revoke all on function access.delete_probe_key(text) from public;
grant execute on function access.delete_probe_key(text) to api_access;
