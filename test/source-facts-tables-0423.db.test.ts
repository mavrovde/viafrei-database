/**
 * 0423: sixteen more tables take a source no migration names (#240).
 *
 *  - the check of the feeds' names is gone from each, and <table>_shown stands in its place with the names the check had;
 *  - the ingestor may select, insert and update, never delete, and writes its own transaction's source alone, once the feed is its own;
 *  - a feed the check did not name needs facts that let everybody see and use it; the named ones pass until their facts hold them back;
 *  - a source held back has its open rows closed where the table has a closed_at; the two city traffic tables have none, and keep theirs, which the age of the last pull hides;
 *  - lorry_ivm keeps its two layers, for any feed; a run of the file again changes nothing.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { requireDatabase } from "./charging-status-fixture.js";
import { migratedSuite, reapply } from "./no-transaction-index.js";
import { changed, factsOf, HELD, registeredSource, type Facts, type Json } from "./source-facts-fixture.js";

const url = process.env["TEST_DATABASE_URL"];
requireDatabase(url, "0423 source facts tables", "0423");

const ID = "vf0423_mine";
const OTHER = "vf0423_other";
const FACTS = factsOf(ID);
const but = (changes: Readonly<Record<string, Json | undefined>>): Facts => changed(FACTS, changes);

const POINT = "ST_SetSRID(ST_MakePoint(9.17, 47.66), 4326)::geography";
const LORRY = ["feature_key, layer, geom, first_seen_at", `'k1', 'restriction', ${POINT}, now()`] as const;

type Table = { readonly name: string; readonly columns: string; readonly values: string; readonly feeds: readonly string[]; readonly key?: string; readonly kept?: true };

/** Each table: the columns of one row but its feed, their values, and the feeds the check named. */
const TABLES: readonly Table[] = [
  { name: "bfrk_stops", columns: "dhid, name, first_seen_at, last_seen_at", values: "'de:1:1', 'Halt', now(), now()", feeds: ["bfrk_oepnv", "bfrk_spnv", "dresden_bf_haltestellen", "muenster_bf_haltestellen", "vbb_haltestellenzugaenge"] },
  { name: "bw_detours", columns: "version_date, source_url, sheet_row, autobahn, autobahn_raw, u_number, first_seen_at, last_seen_at", values: "'2026-01-01', 'https://example.org', 2, 'A8', 'A 8', 'U1', now(), now()", feeds: ["bw_bedarfsumleitungen"] },
  { name: "city_traffic_pulls", columns: "observed_at, segments, listing", values: "now(), 1, 'all'", feeds: ["bonn_verkehrslage", "hh_verkehrslage"], key: "feed_key", kept: true },
  { name: "city_traffic_segments", columns: "segment_key, geom, first_seen_at, last_seen_at", values: "'s1', 'SRID=4326;LINESTRING(9 50, 9 51)'::geography, now(), now()", feeds: ["bonn_verkehrslage", "hh_verkehrslage"], kept: true },
  { name: "gbfs_stations", columns: "system_id, station_id, geom, first_seen_at, last_seen_at", values: `'vf', 's1', ${POINT}, now(), now()`, feeds: ["gbfs_donkey", "gbfs_nextbike"] },
  { name: "lorry_city", columns: `${LORRY[0]}, kind`, values: `${LORRY[1]}, 'weight'`, feeds: ["lorry_dresden_verbotszonen", "lorry_dresden_vorrangrouten", "lorry_hh_gst_netz", "lorry_koeln_beschraenkungen", "lorry_koeln_verbindungen"] },
  { name: "lorry_hb", columns: `${LORRY[0]}, published_text, publisher_id`, values: `${LORRY[1]}, '4,0 m', 'p1'`, feeds: ["lorry_hb_durchfahrtshoehen", "lorry_hb_fuehrungshoehen"] },
  { name: "lorry_ivm", columns: LORRY[0], values: LORRY[1], feeds: ["lorry_ivm_beschilderung", "lorry_ivm_vorrangnetz"] },
  { name: "lorry_long_network", columns: LORRY[0], values: LORRY[1].replace("restriction", "long_lorry"), feeds: ["lorry_bast_langlkw", "lorry_hh_langlkw"] },
  { name: "lorry_sevas", columns: LORRY[0], values: LORRY[1], feeds: ["lorry_sevas_nrw"] },
  { name: "los_lane_sites", columns: "lane_id, site_id, lane, first_seen_at, last_seen_at", values: "'vf.1', 'mq.vf', 1, now(), now()", feeds: ["los_nrw_lane_sites"] },
  { name: "los_sites", columns: "site_id, carriageway, first_seen_at, last_seen_at", values: "'mq.vf', 'hfb', now(), now()", feeds: ["los_nrw_sites"] },
  { name: "mvv_bus_load", columns: "day_type, dhid, line, direction, dep_time, load_class, file_rows, first_seen_at, last_seen_at", values: "'MFS', 'de:1:1', '1', 1, '08:00', 1, 1, now(), now()", feeds: ["mvv_bus_load"] },
  { name: "station_accessibility", columns: "element_id, element_kind, stop_place_id, has_assessment, first_seen_at, last_seen_at", values: "'vf-e1', 'stop_place', 'vf-s1', true, now(), now()", feeds: ["openstation_netex"] },
  // no stop place: the check that asked for one named the two feeds free of it, and is gone
  { name: "station_equipment", columns: "equipment_id, kind, first_seen_at, last_seen_at", values: "'vf-q1', 'elevator', now(), now()", feeds: ["kvb_aufzuege", "kvb_fahrtreppen", "openstation_netex"] },
  { name: "traffic_count_sites", columns: "site_key, location_key, section_key, scope, name, geom, vehicles_stream, first_seen_at, last_seen_at", values: `'k1', 'l1', 'x1', 'both', 'Zählstelle', ${POINT}, 'v1', now(), now()`, feeds: ["berlin_verkehrsdetektion", "hh_verkehrszaehlstellen"] },
];

const keyOf = (x: Table): string => x.key ?? "source_feed";
const insert = (x: Table, feed: string): string =>
  x.key === undefined
    ? `insert into public.${x.name} (source_feed, source_publisher, ${x.columns}) values ('${feed}', 'test', ${x.values})`
    : `insert into public.${x.name} (${x.key}, ${x.columns}) values ('${feed}', ${x.values})`;
const touch = (x: Table, feed: string): string => `update public.${x.name} set ${x.kept === true ? "" : "closed_at = null, "}updated_at = now() where ${keyOf(x)} = '${feed}'`;

describe.skipIf(url === undefined)("0423 source facts tables", () => {
  const { t, service } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "facts0423");
  const q = async <T>(c: pg.PoolClient, sql: string, p: unknown[] = []): Promise<T[]> => (await c.query(sql, p)).rows as T[];

  /** Runs one statement as `role` under `source`, inside a savepoint kept only when it succeeds. */
  const as = async (c: pg.PoolClient, role: string, source: string, sql: string, p: unknown[] = []): Promise<void> => {
    await c.query("savepoint s");
    try {
      await c.query("select set_config('viafrei.source_id', $1, true)", [source]);
      await c.query(`set local role ${role}`);
      await c.query(sql, p);
      await c.query("reset role");
    } catch (e) {
      await c.query("rollback to savepoint s");
      throw e;
    }
  };
  const register = (c: pg.PoolClient, facts: Facts): Promise<void> => as(c, "viafrei_ingestor", facts["id"] as string, "select ingestor.register_source($1::jsonb)", [JSON.stringify(facts)]);
  const refusedBy = (guard: string): object => ({ code: "42501", message: expect.stringContaining(`ingestor.${guard}`) as string });

  it("grants the ingestor SELECT, INSERT and UPDATE on each table and no DELETE, and USAGE on the two id sequences", async () => {
    const r = await t.pool.query(
      `select x n, (select string_agg(p, ' ' order by p) from unnest(array['delete', 'insert', 'select', 'truncate', 'update']) p where has_table_privilege('viafrei_ingestor', 'public.' || x, p)) p
         from unnest($1::text[]) x order by 1`,
      [TABLES.map((x) => x.name)],
    );
    expect(r.rows).toEqual(TABLES.map((x) => ({ n: x.name, p: "insert select update" })));
    const s = await t.pool.query("select has_sequence_privilege('viafrei_ingestor', x, 'usage') ok from unnest(array['public.city_traffic_segments_id_seq', 'public.traffic_count_sites_id_seq']) x");
    expect(s.rows).toEqual([{ ok: true }, { ok: true }]);
  });

  it("no check of the sixteen names a feed any more, and each trigger holds the names its check had", async () => {
    const names = TABLES.map((x) => x.name);
    const checks = await t.pool.query(
      `select conname from pg_constraint where contype = 'c' and conrelid = any (select ('public.' || x)::regclass from unnest($1::text[]) x) and pg_get_constraintdef(oid) ~ '(source_feed|feed_key) = '`,
      [names],
    );
    expect(checks.rows).toEqual([]);
    const triggers = await t.pool.query<{ n: string; d: string }>(
      "select c.relname n, pg_get_triggerdef(g.oid) d from pg_trigger g join pg_class c on c.oid = g.tgrelid where c.relname = any($1) and g.tgname = c.relname || '_shown' order by 1",
      [names],
    );
    expect(triggers.rows.map((x) => ({ n: x.n, feeds: [...x.d.matchAll(/'([^']+)'/g)].map((m) => m[1]).sort() }))).toEqual(TABLES.map((x) => ({ n: x.name, feeds: [...x.feeds].sort() })));
    expect((await t.pool.query("select convalidated v from pg_constraint where conname = 'lorry_ivm_layer'")).rows).toEqual([{ v: true }]);
  });

  it("the ingestor writes a feed whose facts are open under its own source alone, and no feed of the platform", async () => {
    await t.planted(async (c) => {
      for (const id of [ID, OTHER]) await registeredSource(c, id);
      for (const x of TABLES) {
        const shown = refusedBy(x.kept === true ? "guard_shown_kept" : "guard_shown");
        const owner = refusedBy(x.key === undefined ? "guard_owner" : "guard_owner_key");
        // a feed with no facts, from the platform's writer too
        await c.query("delete from public.source_facts where source_id = $1", [ID]);
        await expect(as(c, "none", ID, insert(x, ID)), x.name).rejects.toMatchObject(shown);
        await register(c, but({ "licence.use_classes": [] }));
        await expect(as(c, "viafrei_ingestor", ID, insert(x, ID)), x.name).rejects.toMatchObject(shown);
        await register(c, FACTS);
        await expect(as(c, "viafrei_ingestor", OTHER, insert(x, ID)), x.name).rejects.toMatchObject(owner);
        await as(c, "viafrei_ingestor", ID, insert(x, ID));
        await as(c, "viafrei_ingestor", ID, touch(x, ID));
        await expect(as(c, "viafrei_ingestor", OTHER, `update public.${x.name} set ${keyOf(x)} = '${OTHER}' where ${keyOf(x)} = '${ID}'`), x.name).rejects.toMatchObject(owner);
        // the platform's feed, as long as nobody handed it over
        const feed = x.feeds[0] ?? "";
        await c.query("delete from public.feed_catalog where feed_key = $1", [feed]);
        await expect(as(c, "viafrei_ingestor", feed, insert(x, feed)), x.name).rejects.toMatchObject(owner);
      }
    });
  });

  it("the feeds the checks named are written as before, without facts and with narrow ones, until their facts hold them back", async () => {
    await t.planted(async (c) => {
      for (const x of TABLES) {
        for (const feed of x.feeds) {
          await c.query("savepoint feed");
          await registeredSource(c, feed);
          await c.query("delete from public.feed_catalog where feed_key = $1", [feed]);
          await c.query(insert(x, feed));
          const open = (): Promise<unknown[]> => q(c, `select 1 from public.${x.name} where ${keyOf(x)} = $1 ${x.kept === true ? "" : "and closed_at is null"}`, [feed]);
          await register(c, but({ id: feed, "licence.use_classes": [], "display.class": "consumer_only" }));
          expect(await open(), `${x.name}, ${feed}`).toHaveLength(1);
          await as(c, "viafrei_ingestor", feed, touch(x, feed));
          for (const [what, changes] of HELD) {
            await register(c, but({ ...changes, id: feed }));
            expect(await open(), `${x.name}, ${feed}, ${what}`).toHaveLength(x.kept === true ? 1 : 0);
            await expect(as(c, "viafrei_ingestor", feed, touch(x, feed)), `${x.name}, ${feed}, ${what}`).rejects.toMatchObject(refusedBy(x.kept === true ? "guard_shown_kept" : "guard_shown"));
          }
          await c.query("rollback to savepoint feed");
        }
      }
    });
  });

  it("lorry_ivm takes either layer from any feed, and no third", async () => {
    await t.planted(async (c) => {
      const ivm = TABLES.find((x) => x.name === "lorry_ivm");
      if (ivm === undefined) throw new Error("no lorry_ivm");
      const layer = (l: string, k: string): string => insert({ ...ivm, values: ivm.values.replace("restriction", l).replace("k1", k) }, "lorry_ivm_vorrangnetz");
      await c.query(layer("restriction", "k1"));
      await c.query(layer("priority_route", "k2"));
      await expect(c.query(layer("zone", "k3"))).rejects.toMatchObject({ code: "23514", constraint: "lorry_ivm_layer" });
    });
  });

  it("run again, the file changes nothing", async () => {
    const state = async (): Promise<unknown[]> =>
      (
        await t.pool.query<Record<string, unknown>>(
          `select c.relname n, (select array_agg(g.oid order by g.oid) from pg_trigger g where g.tgrelid = c.oid) g, (select array_agg(k.oid order by k.oid) from pg_constraint k where k.conrelid = c.oid) k, c.relacl::text a
             from pg_class c where c.oid = any (select ('public.' || x)::regclass from unnest($1::text[]) x) order by 1`,
          [TABLES.map((x) => x.name)],
        )
      ).rows;
    const before = await state();
    await reapply(t, service(), "0423_source_facts_tables.sql");
    expect(await state()).toEqual(before);
  });
});
