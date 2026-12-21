-- The API's key tool may remove a probe whole (viafrei-api #111 A3: a probe
-- key and its plan are removed once the probe is done, instead of staying
-- behind as inert rows).
--
-- 1. api_access may delete from access.plan. The key's foreign key
--    (access.api_key.plan_name references access.plan, no action) still
--    refuses to delete a plan any key names, revoked keys included, so a
--    plan leaves only once no key row points at it; nothing cascades.
-- 2. access.audit's action check gains 'plan_delete', the record the key
--    tool writes in the same transaction as the delete. The audit stays
--    append-only for api_access (select, insert).
-- 3. access.delete_probe_key(key_id, actor) deletes one key with its usage
--    and terms_acceptance rows and writes its 'key_delete' audit record, in
--    one call. It refuses (insufficient_privilege) a key whose plan is not
--    named probe-..., and a key any audit record shows moved between plans
--    (a customer, site or MCP key moved onto a probe plan stays), so no other
--    key or terms record can be removed this way. A key a live refresh asker
--    row names is refused by that foreign key. Security definer with a
--    pinned search_path, as prune_audit and prune_usage; api_access may run
--    it and gets no delete on api_key, usage or terms_acceptance.
--    access.schema_version is not raised: the store's tables are unchanged.
--
-- rollback:
--   begin;
--   set local lock_timeout = '5s';
--   drop function access.delete_probe_key(text, text);
--   revoke delete on access.plan from api_access;
--   alter table access.audit drop constraint audit_action_check, add constraint audit_action_check
--     check (action in ('plan_put', 'plan_move', 'issue', 'rotate', 'revoke', 'accept_terms', 'audit_pruned', 'usage_pruned',
--                       'console_enrolment', 'console_passkey_added', 'console_passkey_removed', 'console_sign_in'));
--     (refused while a 'plan_delete' or 'key_delete' record exists: such a record is history and is kept; the rollback then stops here)
--   delete from schema_migrations where version = 399;
--   commit;

set local lock_timeout = '5s';

alter table access.audit drop constraint audit_action_check, add constraint audit_action_check
  check (action in ('plan_put', 'plan_move', 'plan_delete', 'issue', 'rotate', 'revoke', 'key_delete', 'accept_terms', 'audit_pruned', 'usage_pruned',
                    'console_enrolment', 'console_passkey_added', 'console_passkey_removed', 'console_sign_in'));

grant delete on access.plan to api_access;

create function access.delete_probe_key(probe_key text, actor text) returns bigint
    language plpgsql security definer set search_path = pg_catalog, access, pg_temp as $$
declare
    on_plan text;
    removed bigint := 0;
    n bigint;
begin
    select k.plan_name into on_plan from access.api_key k where k.key_id = probe_key for update;
    if not found then
        raise exception 'no key %', probe_key using errcode = 'no_data_found';
    end if;
    if on_plan not like 'probe-%' then
        raise exception 'key % is on plan %, not a probe plan: refused', probe_key, on_plan using errcode = 'insufficient_privilege';
    end if;
    if exists (select from access.audit a where a.key_id = probe_key and a.action = 'plan_move') then
        raise exception 'key % was moved between plans: refused', probe_key using errcode = 'insufficient_privilege';
    end if;
    delete from access.usage u where u.key_id = probe_key;
    get diagnostics n = row_count;
    removed := removed + n;
    delete from access.terms_acceptance t where t.key_id = probe_key;
    get diagnostics n = row_count;
    removed := removed + n;
    delete from access.api_key k where k.key_id = probe_key;
    insert into access.audit (at, action, key_id, plan_before, actor) values (now(), 'key_delete', probe_key, on_plan, actor);
    return removed + 1;
end;
$$;

revoke all on function access.delete_probe_key(text, text) from public;
grant execute on function access.delete_probe_key(text, text) to api_access;
