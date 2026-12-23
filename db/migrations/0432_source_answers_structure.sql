-- How the rows of a source are answered, for a source that registers no "answers" among
-- its own facts: two columns of its register row. The columns only: no row is written and
-- no source is named. The values are configuration and come after this file.
--
-- answers        an object, or null: not stated. The answers a source registers with its
--                facts stand before it. A reader that needs them says at its start when no
--                source states any.
-- may_translate  false until it is stated: a text is not translated before somebody says
--                that its licence permits it.
--
-- Neither column is read by the rule of who may see a source: nothing here opens one, and
-- nothing a reader sees today changes. The rights of public.source_register cover the two.
--
-- Locks: ACCESS EXCLUSIVE on public.source_register until the commit, no row read or
-- rewritten; lock_timeout ends the wait after 5 s and the migrator tries again.
-- Run again, the file changes nothing.
--
-- rollback: first an API release that does not read the columns, then in one transaction:
--   set local lock_timeout = '5s';
--   alter table public.source_register drop column answers, drop column may_translate;
--   delete from schema_migrations where version = 432;
-- The values are lost with them; their source is the configuration.

set local lock_timeout = '5s';

alter table public.source_register
  add column if not exists answers jsonb constraint source_register_answers_object check (jsonb_typeof(answers) = 'object'),
  add column if not exists may_translate boolean not null default false;

comment on column public.source_register.answers is 'How rows of the source are answered (rank, scope, reads and others), written from configuration; null: not stated. The answers among the facts of the source stand before it (0432).';
comment on column public.source_register.may_translate is 'Whether the licence permits a translation of the source''s text, written from configuration; false until stated (0432).';
