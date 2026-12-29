/**
 * 0459: the newest counts, the count profiles and the shared vehicles take rows of any feed the register
 * public.feed_catalog holds, and of no other; no check names a feed there any more.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { readFileSync } from "node:fs";
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { requireDatabase } from "./charging-status-fixture.js";
import { rerunIsNoop } from "./domain-db.js";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];
const FILE = "0459_counts_and_vehicles_of_any_registered_feed.sql";
requireDatabase(url, "0459 registered feed keys", "0459");

const KEYS = ["gbfs_vehicles_source_feed_fkey", "traffic_count_latest_source_feed_fkey", "traffic_count_profiles_source_feed_fkey"];
const POINT = "'SRID=4326;POINT(8 50)'";
/** One row of each table, of the feed $1. */
const ROWS = {
  traffic_count_latest: "insert into traffic_count_latest (site_id, measure, interval_start, interval_end, vehicles, result_time, observed_at, source_feed, source_publisher) values (1, 'vehicles', now() - interval '15 minutes', now(), 4, now(), now(), $1, 'p')",
  traffic_count_profiles: "insert into traffic_count_profiles (site_id, month, day_kind, hour, vehicles, days, source_feed, source_publisher) values (1, date '2026-11-01', 'sunday_holiday', 7, 4, 3, $1, 'p')",
  gbfs_vehicles: `insert into gbfs_vehicles (system_id, seq, geom, observed_at, source_feed, source_publisher) values ('s', 1, ${POINT}, now(), $1, 'p')`,
} as const;

const code = async (c: pg.PoolClient, sql: string, args: unknown[] = []): Promise<string> => {
  await c.query("savepoint t");
  const s = await c.query(sql, args).then(
    () => "ok",
    (e: unknown) => {
      const x = e as { code?: string; constraint?: string };
      return `${x.code ?? String(e)} ${x.constraint ?? ""}`.trim();
    },
  );
  await c.query("rollback to savepoint t");
  return s;
};
/** The register with a feed no migration has heard of, and a site to count at. */
const plant = async (c: pg.PoolClient): Promise<void> => {
  await c.query("insert into feed_catalog (feed_key, provider, display_name, licence_id) values ('zz_new_feed', 'p', 'n', 'zz_licence')");
  await c.query("alter table traffic_count_sites disable trigger user");
  await c.query(`insert into traffic_count_sites (id, source_feed, site_key, location_key, section_key, scope, name, geom, vehicles_stream, first_seen_at, last_seen_at, source_publisher) overriding system value values (1, 'zz_new_feed', 'k', 'l', 'l:1', 'both', 'Made up', ${POINT}, 's', now(), now(), 'p')`);
};

describe.skipIf(url === undefined)("0459 registered feed keys", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "feedkeys0459");

  it("each table takes a row of a feed that is registered, whatever its name, and refuses one of a feed that is not", async () => {
    await t.planted(async (c) => {
      await plant(c);
      for (const [table, sql] of Object.entries(ROWS)) {
        expect(await code(c, sql, ["zz_new_feed"]), table).toBe("ok");
        // The name the check of old let in is no better than another without its row in the register.
        for (const feed of ["zz_unknown", "hh_verkehrszaehlung", "gbfs_nextbike", ""]) expect(await code(c, sql, [feed]), `${table} ${feed}`).toBe(`23503 ${table}_source_feed_fkey`);
      }
    });
  });

  it("a feed that has rows is not deleted from the register, nor renamed there; its other columns are written as before", async () => {
    await t.planted(async (c) => {
      await plant(c);
      for (const [table, sql] of Object.entries(ROWS)) {
        await c.query("savepoint one");
        await c.query(sql, ["zz_new_feed"]);
        await c.query("update feed_catalog set enabled = true, licence_id = 'zz_other', closed_at = now() where feed_key = 'zz_new_feed'");
        expect(await code(c, "delete from feed_catalog where feed_key = 'zz_new_feed'"), table).toBe(`23503 ${table}_source_feed_fkey`);
        expect(await code(c, "update feed_catalog set feed_key = 'zz_x' where feed_key = 'zz_new_feed'"), table).toBe(`23503 ${table}_source_feed_fkey`);
        await c.query("rollback to savepoint one");
      }
    });
  });

  it("the ingestor's role writes a vehicle of a registered feed without a right on the register", async () => {
    await t.planted(async (c) => {
      await plant(c);
      await c.query("alter table gbfs_vehicles disable trigger user");
      await c.query("revoke all on feed_catalog from viafrei_ingestor");
      await c.query("set local role viafrei_ingestor");
      expect(await code(c, ROWS.gbfs_vehicles, ["zz_new_feed"])).toBe("ok");
      expect(await code(c, ROWS.gbfs_vehicles, ["zz_unknown"])).toBe("23503 gbfs_vehicles_source_feed_fkey");
    });
  });

  it("the way back in the file's head puts the three checks back; the file applied again is a no-op", async () => {
    const held = "select conname, pg_get_constraintdef(oid) as def, convalidated from pg_constraint where conrelid = any(array['traffic_count_latest', 'traffic_count_profiles', 'gbfs_vehicles']::regclass[]) and (contype = 'f' and confrelid = 'feed_catalog'::regclass or conname ~ '_(feed_registered|source_known)$') order by 1";
    const sql = readFileSync(new URL(`../db/migrations/${FILE}`, import.meta.url), "utf8");
    const back = [...sql.slice(sql.indexOf("-- rollback")).matchAll(/^-- {3}(.*)$/gmu)].map((m) => m[1] ?? "").filter((l) => !/^(?:begin;|commit;)/u.test(l));
    expect(back).toHaveLength(4);
    await t.planted(async (c) => {
      expect((await c.query<{ conname: string; convalidated: boolean }>(held)).rows.map((r) => [r.conname, r.convalidated])).toEqual(KEYS.map((k) => [k, true]));
      for (const l of back) await c.query(l);
      expect((await c.query(held)).rows).toEqual([
        { conname: "gbfs_vehicles_source_known", def: "CHECK ((source_feed = ANY (ARRAY['gbfs_nextbike'::text, 'gbfs_donkey'::text])))", convalidated: true },
        { conname: "traffic_count_latest_feed_registered", def: "CHECK ((source_feed = 'hh_verkehrszaehlung'::text))", convalidated: true },
        { conname: "traffic_count_profiles_feed_registered", def: "CHECK ((source_feed = 'berlin_verkehrsdetektion'::text))", convalidated: true },
      ]);
      expect((await c.query("select 1 from schema_migrations where version = 459")).rowCount).toBe(0);
    });
    await rerunIsNoop(t, FILE, held);
  });
});
