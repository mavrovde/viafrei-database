/**
 * 0363: control.family_holdings, the source families holding rows of each answer dataset, recounted by
 * control.family_holdings_refresh after a loader wrote (viafrei-api #169).
 *
 *  - every dataset of the API's api_feeding read (2026-11-29) has its row, its base tables and its query;
 *  - a refresh naming a table recounts only the datasets reading it: a family whose rows are gone loses its row,
 *    a new family gains one, a family of another dataset keeps its row and its checked_at;
 *  - a deleted row holds nothing; a NULL or blank family is no family; `ruled` is the text the API
 *    matches its source rules with (NULL where the dataset applies none);
 *  - a name that is no schema-qualified relation is refused by name; NULL recounts every dataset;
 *  - each dataset's reads are exactly the base tables its query reads (views expanded, from the catalogue);
 *  - the skip-scan forms (lorry, road_events) count each open family once; each dataset keeps its own checked_at;
 *  - an empty table list is refused, not read as "nothing" or "everything";
 *  - the loaders execute it and read nothing else through it; api_reader reads the table; PUBLIC neither;
 *  - run again over its own result, the file is a no-op.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { loadConfig } from "../src/config.js";
import { DatabaseService } from "../src/service.js";
import { DomainDb, endPool } from "./domain-db.js";
import { one, refused, requireDb, rows, url } from "./schema-db.js";

requireDb("0363 family holdings");

const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };

const held = (c: pg.ClientBase, dataset: string): Promise<Record<string, unknown>[]> =>
  rows(c, "select source_ref, ruled from control.family_holdings where dataset = $1 order by source_ref", [dataset]);
const refresh = async (c: pg.ClientBase, tables: string[] | null): Promise<number> =>
  (await one<{ n: number }>(c, "select control.family_holdings_refresh($1::text[]) n", [tables])).n;

const station = (c: pg.ClientBase, id: string, feed: string | null, opts: { deleted?: boolean } = {}): Promise<unknown> =>
  c.query(
    `insert into fuel_stations (id, geom, source_feed, deleted_at)
     values ($1, st_setsrid(st_makepoint(9, 50), 4326)::geography, $2, case when $3 then now() end)`,
    [id, feed, opts.deleted === true],
  );
const event = (c: pg.ClientBase, id: string, feed: string, deleted = false): Promise<unknown> =>
  c.query(
    `insert into road_events (feed_key, source_id, publication_id, version, payload, source_feed, deleted_at)
     values ($2, $2, $1, 1, '{}'::jsonb, $2, case when $3 then now() end)`,
    [id, feed, deleted],
  );

describe.skipIf(url === undefined)("0363 family holdings", () => {
  const t = new DomainDb(url ?? "postgresql://x@127.0.0.1/x", "holdings0363");

  beforeAll(async () => {
    await t.make([]);
  }, 900_000);

  afterAll(async () => {
    await t.drop();
  });

  it("names every dataset of the API's feeding read, with its base tables", async () => {
    expect(await rows(t.pool, "select dataset, reads::text[] reads from control.family_holdings_datasets order by dataset")).toEqual([
      { dataset: "alerts", reads: ["delfi_service_alerts"] },
      { dataset: "events", reads: ["autobahn_events", "autobahn_sweeps", "road_events"] },
      { dataset: "fuel", reads: ["fuel_stations"] },
      { dataset: "lorry", reads: ["lorry_long_network", "lorry_sevas", "lorry_ivm", "lorry_hb", "lorry_city"] },
      { dataset: "sharing", reads: ["gbfs_stations", "gbfs_vehicles", "gbfs_systems"] },
      { dataset: "speed_cameras", reads: ["speed_enforcement", "osm_speed_cameras"] },
      { dataset: "warnings", reads: ["weather_warnings"] },
      { dataset: "zones", reads: ["lez_zones"] },
    ]);
  });

  it("a refresh naming a table recounts only the datasets reading it; gone families leave, new ones come", async () => {
    await t.planted(async (c) => {
      await c.query("delete from fuel_stations");
      await c.query("delete from road_events");
      await station(c, "s1", "tankerkoenig");
      await station(c, "s2", null); // source 'tankerkoenig' by default: one family
      await station(c, "s3", "mtsk_other");
      await station(c, "s4", "gone_deleted", { deleted: true });
      await event(c, "e1", "nms_events");
      expect(await refresh(c, null)).toBe(8);
      expect(await held(c, "fuel")).toEqual([
        { source_ref: "mtsk_other", ruled: "mtsk_other" },
        { source_ref: "tankerkoenig", ruled: "tankerkoenig" },
      ]);
      expect(await held(c, "events")).toEqual([{ source_ref: "nms_events", ruled: "nms_events" }]);
      const eventsAt = await one<{ at: string }>(c, "select checked_at::text at from control.family_holdings where dataset = 'events'");

      await c.query("delete from fuel_stations where id = 's3'");
      await station(c, "s6", "fresh_feed");
      await event(c, "e2", "later_events");
      expect(await refresh(c, ["public.fuel_stations"])).toBe(1);
      expect(await held(c, "fuel")).toEqual([
        { source_ref: "fresh_feed", ruled: "fresh_feed" },
        { source_ref: "tankerkoenig", ruled: "tankerkoenig" },
      ]);
      // events reads no fuel table: untouched, its new family not yet counted, its clock kept.
      expect(await held(c, "events")).toEqual([{ source_ref: "nms_events", ruled: "nms_events" }]);
      expect(await one(c, "select checked_at::text at from control.family_holdings where dataset = 'events'")).toEqual(eventsAt);

      await c.query("update road_events set deleted_at = now() where publication_id = 'e1'");
      expect(await refresh(c, ["public.road_events", "domains.road_works"])).toBe(1);
      expect(await held(c, "events")).toEqual([{ source_ref: "later_events", ruled: "later_events" }]);
    });
  });

  it("each dataset's reads are exactly the base tables its families query reads, views expanded", async () => {
    await t.planted(async (c) => {
      const sets = await rows<{ dataset: string; families: string; reads: string[] }>(
        c, "select dataset, families, reads::text[] reads from control.family_holdings_datasets order by dataset");
      for (const d of sets) {
        await c.query(`create temp view fam_${d.dataset} as select r.family, r.ruled from (${d.families}) r(family, ruled)`);
        const base = await rows<{ rel: string }>(
          c,
          `with recursive dep(oid) as (
             select d.refobjid from pg_depend d join pg_rewrite r on r.oid = d.objid
              where d.classid = 'pg_rewrite'::regclass and r.ev_class = $1::regclass and d.refobjid <> $1::regclass
                and d.refclassid = 'pg_class'::regclass
             union
             select d.refobjid from dep join pg_class v on v.oid = dep.oid and v.relkind = 'v'
               join pg_rewrite r on r.ev_class = v.oid join pg_depend d on d.objid = r.oid and d.classid = 'pg_rewrite'::regclass
              where d.refobjid <> v.oid and d.refclassid = 'pg_class'::regclass)
           select distinct c.oid::regclass::text rel from dep join pg_class c on c.oid = dep.oid
            where c.relkind in ('r', 'p') order by 1`,
          [`pg_temp.fam_${d.dataset}`],
        );
        expect(base.map((b) => b.rel), d.dataset).toEqual([...d.reads].sort());
      }
    });
  });

  it("the skip-scan forms count every open family once and no closed one (lorry_city)", async () => {
    await t.planted(async (c) => {
      for (const [feed, key, closed] of [
        ["lorry_koeln_verbindungen", "k1", false], ["lorry_dresden_verbotszonen", "d1", false],
        ["lorry_dresden_verbotszonen", "d2", false], ["lorry_hh_gst_netz", "h1", true],
      ] as const) {
        await c.query(
          `insert into lorry_city (source_feed, feature_key, layer, kind, version_date, geom, first_seen_at, source_publisher, closed_at)
           values ($1, $2, 'zone', 'x', current_date, st_setsrid(st_makepoint(7, 51), 4326)::geography, now(), 'p', case when $3 then now() end)`,
          [feed, key, closed],
        );
      }
      expect(await refresh(c, ["public.lorry_city"])).toBe(1);
      expect(await held(c, "lorry")).toEqual([
        { source_ref: "lorry_dresden_verbotszonen", ruled: "lorry_dresden_verbotszonen" },
        { source_ref: "lorry_koeln_verbindungen", ruled: "lorry_koeln_verbindungen" },
      ]);
    });
  });

  it("each dataset keeps its own checked_at, set by its recount even when it holds no family", async () => {
    await t.planted(async (c) => {
      await c.query("delete from delfi_service_alerts");
      await refresh(c, null);
      const at = (d: string) => one<{ at: string | null }>(c, "select checked_at::text at from control.family_holdings_datasets where dataset = $1", [d]);
      const fuel = await at("fuel");
      expect((await at("alerts")).at).not.toBeNull();
      expect(await held(c, "alerts")).toEqual([]);
      await c.query("select pg_sleep(0.01)");
      expect(await refresh(c, ["public.delfi_service_alerts"])).toBe(1);
      expect(await at("fuel")).toEqual(fuel);
      expect((await at("alerts")).at! > fuel.at!).toBe(true);
    });
  });

  it("refuses an empty table list loudly and changes nothing", async () => {
    await t.planted(async (c) => {
      await refresh(c, null);
      const before = await rows(c, "select dataset, checked_at from control.family_holdings_datasets order by 1");
      const r = await refused(c, "select control.family_holdings_refresh($1::text[])", [[]]);
      expect(r?.code).toBe("22023");
      expect(r?.message).toMatch(/an empty table list names no written relation/);
      expect(await rows(c, "select dataset, checked_at from control.family_holdings_datasets order by 1")).toEqual(before);
    });
  });

  it("a dataset without a rule holds families with ruled NULL; a blank family is no family", async () => {
    await t.planted(async (c) => {
      await c.query("delete from weather_warnings");
      const sha = "a".repeat(64);
      for (const [feed, id] of [["dwd_cap", "w1"], ["dwd_cap", "w2"], [" ", "w3"]] as const) {
        await c.query(
          `insert into weather_warnings (source_feed, source_id, identifier, warncell_id, version, level, official_sha256, valid_from, area_sha256, raw)
           values ($1, 'dwd', $2, '1', 1, 2, $3, now(), $3, '{}'::jsonb)`,
          [feed, id, sha],
        );
      }
      expect(await refresh(c, ["public.weather_warnings"])).toBe(1);
      expect(await held(c, "warnings")).toEqual([{ source_ref: "dwd_cap", ruled: null }]);
    });
  });

  it("refuses a name that is no schema-qualified relation, by name, and changes nothing", async () => {
    await t.planted(async (c) => {
      await refresh(c, null);
      const before = await rows(c, "select dataset, source_ref, checked_at from control.family_holdings order by 1, 2");
      for (const bad of [["fuel_stations"], ["public.fuel_stations", "public.no_such_table"]]) {
        const r = await refused(c, "select control.family_holdings_refresh($1::text[])", [bad]);
        expect(r?.code, bad.join(",")).toBe("42P01");
        expect(r?.message).toMatch(/not a schema-qualified relation among/);
      }
      expect(await rows(c, "select dataset, source_ref, checked_at from control.family_holdings order by 1, 2")).toEqual(before);
    });
  });

  it("the tables refuse a blank family, an unknown dataset, a bad dataset name, a blank query, an empty or NULL read", async () => {
    await t.planted(async (c) => {
      const ins = (d: string, s: string) => refused(c, "insert into control.family_holdings (dataset, source_ref, checked_at) values ($1, $2, now())", [d, s]);
      const blank = await ins("fuel", " ");
      expect(blank?.code).toBe("23514");
      expect(blank?.message).toMatch(/family_holdings_source_ref_check/);
      expect((await ins("no_dataset", "x"))?.code).toBe("23503");
      const set = (d: string, reads: string, q: string) =>
        refused(c, "insert into control.family_holdings_datasets (dataset, reads, families) values ($1, $2::regclass[], $3)", [d, reads, q]);
      expect((await set("Zz", "{public.fuel_stations}", "select 1, 1"))?.message).toMatch(/family_holdings_datasets_dataset_check/);
      expect((await set("x", "{public.fuel_stations}", " "))?.message).toMatch(/family_holdings_datasets_families_check/);
      expect((await set("x", "{}", "select 1, 1"))?.message).toMatch(/family_holdings_datasets_reads_check/);
      expect((await set("x", "{public.fuel_stations,NULL}", "select 1, 1"))?.message).toMatch(/family_holdings_datasets_reads_check/);
    });
  });

  it("the loaders execute the refresh and read no dataset table through it; api_reader reads the rows; PUBLIC nothing", async () => {
    await t.planted(async (c) => {
      for (const role of ["viafrei_ingestor", "viafrei_live_ingestor"]) {
        await c.query("savepoint r");
        await c.query(`set local role ${role}`);
        expect(await refresh(c, ["public.fuel_stations"])).toBe(1);
        expect((await refused(c, "select 1 from control.family_holdings limit 1"))?.code, role).toBe("42501");
        await c.query("rollback to savepoint r");
      }
      await c.query("savepoint r");
      await c.query("set local role api_reader");
      expect((await c.query("select dataset, source_ref, ruled, checked_at from control.family_holdings")).rowCount).toBeGreaterThanOrEqual(0);
      expect((await refused(c, "select control.family_holdings_refresh(null)"))?.code).toBe("42501");
      expect((await c.query("select dataset, checked_at from control.family_holdings_datasets")).rowCount).toBe(8);
      expect((await refused(c, "select families from control.family_holdings_datasets limit 1"))?.code).toBe("42501");
      expect((await refused(c, "select reads from control.family_holdings_datasets limit 1"))?.code).toBe("42501");
      await c.query("rollback to savepoint r");
      expect(
        await rows(
          c,
          `select has_function_privilege('public', 'control.family_holdings_refresh(text[])', 'execute') f,
                  has_table_privilege('public', 'control.family_holdings', 'select') t,
                  has_table_privilege('public', 'control.family_holdings_datasets', 'select') d`,
        ),
      ).toEqual([{ f: false, t: false, d: false }]);
    });
  });

  it("run again over its own result, the file is a no-op", async () => {
    const q = `select (select array_agg(row(d.dataset, d.reads, d.families)::text order by d.dataset) from control.family_holdings_datasets d) ds,
                      (select array_agg(h.dataset || '/' || h.source_ref order by 1) from control.family_holdings h) hs`;
    const before = await one(t.pool, q);
    await t.pool.query("delete from schema_migrations where version = 363");
    const svc = new DatabaseService({ config: loadConfig({ DATABASE_URL: t.url, DB_MIGRATE_LOCK_PAUSE_S: "1" }, "serve"), log: quiet });
    try {
      const run = await svc.migrate("cli");
      expect(run.ok, run.lines.join("\n")).toBe(true);
      expect(run.lines.filter((l) => l.startsWith("applying")).map((l) => l.split(" ")[1])).toEqual(["0363_family_holdings.sql"]);
    } finally {
      await endPool(svc.pool, () => svc.close());
    }
    expect(await one(t.pool, q)).toEqual(before);
  });
});
