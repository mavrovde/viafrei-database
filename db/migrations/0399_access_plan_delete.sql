-- The API's key tool may delete a plan (viafrei-api #111 A3: a probe key's
-- plan is removed with the key once the probe is done, instead of staying
-- behind as an inert row).
--
-- 1. api_access may delete from access.plan. The key's foreign key
--    (access.api_key.plan_name references access.plan, no action) still
--    refuses to delete a plan any key names, revoked keys included, so a
--    plan leaves only once no key row points at it; nothing cascades.
-- 2. access.audit's action check gains 'plan_delete', the record the key
--    tool writes in the same transaction as the delete. The audit stays
--    append-only for api_access (select, insert).
--
-- rollback:
--   begin;
--   set local lock_timeout = '5s';
--   revoke delete on access.plan from api_access;
--   alter table access.audit drop constraint audit_action_check, add constraint audit_action_check
--     check (action in ('plan_put', 'plan_move', 'issue', 'rotate', 'revoke', 'accept_terms', 'audit_pruned', 'usage_pruned',
--                       'console_enrolment', 'console_passkey_added', 'console_passkey_removed', 'console_sign_in'));
--     (refused while a 'plan_delete' record exists: such a record is history and is kept; the rollback then stops here)
--   delete from schema_migrations where version = 399;
--   commit;

set local lock_timeout = '5s';

alter table access.audit drop constraint audit_action_check, add constraint audit_action_check
  check (action in ('plan_put', 'plan_move', 'plan_delete', 'issue', 'rotate', 'revoke', 'accept_terms', 'audit_pruned', 'usage_pruned',
                    'console_enrolment', 'console_passkey_added', 'console_passkey_removed', 'console_sign_in'));

grant delete on access.plan to api_access;
