-- The four checks of 0425 are validated: the rows from before it are read once against
-- them. Apart from 0425, so that nobody waits for that read.
--
-- Locks: SHARE UPDATE EXCLUSIVE on both tables; no reader or writer waits.
--
-- rollback: nothing to take back; a validated check does what one that is not does.
--   delete from schema_migrations where version = 426;

set local lock_timeout = '5s';

alter table public.road_context_features validate constraint road_context_kind_known, validate constraint road_context_variant_known;
alter table domains.road_context_features validate constraint road_context_features_kind, validate constraint road_context_features_variant;
