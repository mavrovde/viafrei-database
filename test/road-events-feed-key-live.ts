/**
 * What the DB tests of road_events_feed_key_live share (0375, 0376): its two definitions, the BEMaS held publication
 * time it serves, the reading of its definition and validity, the heap-only sighting, and the INVALID index of its
 * name a concurrent build that failed part-way leaves behind.
 */
import type pg from "pg";
import { expect } from "vitest";
import type { DomainDb } from "./domain-db.js";

/** 0375's definition: the live rows of one feed, open or closed. */
export const FEED_KEY_LIVE_DEF_0375 = "CREATE INDEX road_events_feed_key_live ON public.road_events USING btree (feed_key) WHERE (deleted_at IS NULL)";
/** 0376's definition, the head's: closed_at the second key column. */
export const FEED_KEY_LIVE_DEF_0376 = "CREATE INDEX road_events_feed_key_live ON public.road_events USING btree (feed_key, closed_at) WHERE (deleted_at IS NULL)";

/** The main app's held publication time, as it is sent. */
export const HELD = "select max(feed_ts) as t from road_events_live where feed_key = $1::text";

/** The index's definition and validity, one row while it exists. */
export async function feedKeyLiveRow(pool: pg.Pool): Promise<{ def: string; valid: boolean }[]> {
  return (
    await pool.query<{ def: string; valid: boolean }>(
      "select pg_get_indexdef(indexrelid) def, indisvalid valid from pg_index where indexrelid = 'public.road_events_feed_key_live'::regclass",
    )
  ).rows;
}

/**
 * A sighting of 50 rows of `feed` (feed_ts and last_seen_at rewritten, nothing else) is a heap-only update: with room
 * on every page for the new versions, only an index on a rewritten column can make it non-HOT.
 */
export async function expectSightingHeapOnly(t: DomainDb, feed: string): Promise<void> {
  await t.planted(async (c) => {
    await c.query("alter table public.road_events set (fillfactor = 50)");
    await c.query(
      `insert into public.road_events (feed_key, source_id, publication_id, version, payload, feed_ts)
       select $1, 'S', 'h' || g, 1, '{}', timestamptz '2026-12-13 00:00Z' from generate_series(1, 50) g`,
      [feed],
    );
    const n = (await c.query("update public.road_events set feed_ts = feed_ts + interval '5 minutes', last_seen_at = now() where feed_key = $1", [feed])).rowCount;
    const counted = (
      await c.query<{ upd: string; hot: string }>(
        "select pg_stat_get_xact_tuples_updated(c.oid)::text as upd, pg_stat_get_xact_tuples_hot_updated(c.oid)::text as hot from pg_class c where c.oid = 'public.road_events'::regclass",
      )
    ).rows[0];
    expect(n).toBe(50);
    expect(counted).toEqual({ upd: "50", hot: "50" });
  });
}

/**
 * The INVALID index of the name for `reapplyKeepsAndRebuildsInvalid`: a concurrent build whose expression divides by
 * zero on the one row planted for it.
 */
export const FEED_KEY_LIVE_INVALID = {
  index: "road_events_feed_key_live",
  table: "road_events",
  plant: "insert into public.road_events (feed_key, source_id, publication_id, version, payload) values ('boom', 'S', 'boom', 1, '{}')",
  failsOn: "feed_key = 'boom'",
  unplant: "delete from public.road_events where feed_key = 'boom'",
} as const;
