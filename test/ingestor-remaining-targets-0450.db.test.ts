/**
 * 0450: the tables of the feeds the platform still reads, opened to viafrei-ingestor.
 *
 *  - rights: what the platform's writer does with each table and no more; none on a partition itself;
 *  - each table is written by the feed it names once that is handed over, and by no other; a delete asks for a feed of the ingestor;
 *  - the guard of the owner stands on every partition, a later one too; the platform's own writes pass as before;
 *  - what stood wrong in the description is put right, a system may be closed, a forecast needs no run number;
 *  - the file run again changes nothing. (The rows of ingestor.target_tables are held against the catalogue by the test of 0427.)
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { requireDatabase } from "./charging-status-fixture.js";
import { REPO } from "./helpers.js";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];
requireDatabase(url, "0450 the ingestor's remaining targets", "0450");

const FILE = readFileSync(join(REPO, "db", "migrations", "0450_ingestor_remaining_targets.sql"), "utf8");
const OWNER = "guard_owner";
const FEED_GUARD = "guard_feed";

type Case = { rights: string; feed: string; insert: string; guard: string };
const CALL = "now(), current_date, 'j1', 'de:08111:6115', 1";
const SITE = "(select id from public.traffic_count_sites where site_key = 'vf0450')";
/** Each table: its rights, a feed that writes it, a row of that feed, and the guard that refuses another. */
const TABLES: Readonly<Record<string, Case>> = {
  delfi_siri_et_calls: {
    rights: "SELECT,INSERT",
    feed: "delfi_siri_et_bw",
    insert: `insert into public.delfi_siri_et_calls (observed_at, service_day, journey_ref, stop_ref, visit, source_feed) values (${CALL}, 'delfi_siri_et_bw')`,
    guard: OWNER,
  },
  vbn_siri_et_calls: {
    rights: "SELECT,INSERT",
    feed: "vbn_siri_et",
    insert: `insert into public.vbn_siri_et_calls (observed_at, service_day, journey_ref, stop_ref, visit) values (${CALL})`,
    guard: OWNER,
  },
  delfi_siri_et_calls_latest: {
    rights: "SELECT,INSERT,UPDATE,DELETE",
    feed: "delfi_siri_et_bw",
    insert: `insert into public.delfi_siri_et_calls_latest as l (observed_at, service_day, journey_ref, stop_ref, visit, source_feed, aimed_dep, recorded, cancelled, journey_cancelled)
      values (${CALL}, 'delfi_siri_et_bw', now(), false, false, false) on conflict (stop_ref, service_day, journey_ref, visit, source_feed) do update set observed_at = excluded.observed_at`,
    guard: OWNER,
  },
  traffic_count_ticks: {
    rights: "SELECT,INSERT",
    feed: "hh_verkehrszaehlung",
    insert: `insert into public.traffic_count_ticks (observed_at, site_id, measure, interval_start, interval_end, vehicles, result_time, source_feed)
      values (now(), ${SITE}, 'vehicles', now() - interval '15 minutes', now(), 7, now(), 'hh_verkehrszaehlung')`,
    guard: OWNER,
  },
  traffic_count_latest: {
    rights: "SELECT,INSERT,UPDATE",
    feed: "hh_verkehrszaehlung",
    insert: `insert into public.traffic_count_latest (observed_at, site_id, measure, interval_start, interval_end, vehicles, result_time, source_feed, source_publisher)
      values (now(), ${SITE}, 'vehicles', now() - interval '15 minutes', now(), 7, now(), 'hh_verkehrszaehlung', 'test') on conflict (site_id, measure) do update set vehicles = excluded.vehicles`,
    guard: OWNER,
  },
  traffic_count_profiles: {
    rights: "SELECT,INSERT,UPDATE,DELETE",
    feed: "berlin_verkehrsdetektion",
    insert: `insert into public.traffic_count_profiles (site_id, month, day_kind, hour, vehicles, days, source_feed, source_publisher)
      values (${SITE}, '2026-11-01', 'workday', 8, 700, 20, 'berlin_verkehrsdetektion', 'test') on conflict (site_id, month, day_kind, hour) do update set vehicles = excluded.vehicles`,
    guard: OWNER,
  },
  gbfs_vehicles: {
    rights: "SELECT,INSERT,DELETE",
    feed: "gbfs_donkey",
    insert: `insert into public.gbfs_vehicles (system_id, seq, geom, observed_at, source_feed, source_publisher) values ('vf0450', 1, 'SRID=4326;POINT(9 50)', now(), 'gbfs_donkey', 'test')`,
    guard: OWNER,
  },
  station_equipment_ticks: {
    rights: "SELECT,INSERT",
    feed: "openstation_siri_fm",
    insert: "insert into public.station_equipment_ticks (observed_at, equipment_id, status, state, known_equipment) values (now(), 'vf0450', 'available', 'active', true)",
    guard: FEED_GUARD,
  },
  road_weather_forecast: {
    rights: "SELECT,INSERT,DELETE",
    feed: "dwd_road_forecast",
    insert: "insert into public.road_weather_forecast (station_id, valid_at, run_at, source_id) values ('vf0450', now(), now(), 'dwd_road')",
    guard: "guard_delay_feed",
  },
};
const OTHER = "vf0450_other";
/** The departed calls of every DELFI feed go with whichever feed runs next. */
const LATEST = /^delfi_siri_et_calls_latest$/;

describe.skipIf(url === undefined)("0450 the ingestor's remaining targets", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "rest0450");
  const q = async <T>(sql: string, p: unknown[] = []): Promise<T[]> => (await t.pool.query(sql, p)).rows as T[];

  /** One statement as the ingestor under `source`, in a savepoint kept only when it succeeds. */
  const as = async (c: pg.PoolClient, source: string, sql: string): Promise<number> => {
    await c.query("savepoint s");
    try {
      await c.query("select set_config('viafrei.source_id', $1, true)", [source]);
      await c.query("set local role viafrei_ingestor");
      const n = (await c.query(sql)).rowCount ?? 0;
      await c.query("reset role");
      return n;
    } catch (e) {
      await c.query("rollback to savepoint s");
      throw e;
    }
  };
  const publishedBy = (c: pg.PoolClient, feed: string, by: string): Promise<unknown> =>
    c.query("insert into public.feed_catalog (feed_key, provider, display_name, licence_id, published_by) values ($1, 't', 'T', 'x', $2) on conflict (feed_key) do update set published_by = excluded.published_by", [feed, by]);
  const refused = (guard: string): object => ({ code: "42501", message: expect.stringContaining(guard) as string });

  it("grants what the platform's writer does with each table and no more, and nothing on a partition", async () => {
    const held = await q<{ r: string; p: string }>(
      `select c.relname r, string_agg(p, ',' order by o) p from pg_class c cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) with ordinality u(p, o)
        where c.relnamespace = 'public'::regnamespace and c.relname = any($1) and has_table_privilege('viafrei_ingestor', c.oid, p) group by 1`,
      [Object.keys(TABLES)],
    );
    expect(Object.fromEntries(held.map((x) => [x.r, x.p]))).toEqual(Object.fromEntries(Object.entries(TABLES).map(([name, x]) => [name, x.rights])));
    expect(
      await q("select c.relname from pg_inherits i join pg_class c on c.oid = i.inhrelid where i.inhparent = 'public.delfi_siri_et_calls'::regclass and has_table_privilege('viafrei_ingestor', c.oid, 'select,insert,update,delete')"),
    ).toEqual([]);
  });

  it("each table takes the rows of its feed once that is handed over, and of no other; a delete asks for a feed of the ingestor", async () => {
    await t.planted(async (c) => {
      await publishedBy(c, OTHER, "ingestor");
      await c.query(
        `insert into public.traffic_count_sites (site_key, location_key, section_key, scope, vehicles_stream, name, geom, first_seen_at, last_seen_at, source_feed, source_publisher)
         values ('vf0450', 'l1', 's1', 'one', 'v1', 'Teststrasse', 'SRID=4326;POINT(10 53.5)', now(), now(), 'hh_verkehrszaehlstellen', 'test')`,
      );
      for (const [table, x] of Object.entries(TABLES)) {
        const del = `delete from public.${table}`;
        const deletes = x.rights.endsWith("DELETE");
        await publishedBy(c, x.feed, "platform");
        await expect(as(c, x.feed, x.insert), `${table}, not handed over`).rejects.toMatchObject(refused(x.guard));
        if (deletes) await expect(as(c, x.feed, del), `${table}, a delete, not handed over`).rejects.toMatchObject(refused(x.guard === OWNER ? FEED_GUARD : x.guard));
        await publishedBy(c, x.feed, "ingestor");
        // station_equipment_ticks names no feed, so its guard asks for a feed of the ingestor alone
        if (x.guard !== FEED_GUARD) await expect(as(c, OTHER, x.insert), `${table}, another feed`).rejects.toMatchObject(refused(x.guard));
        expect(await as(c, x.feed, x.insert), table).toBe(1);
        if (x.insert.includes("on conflict")) expect(await as(c, x.feed, x.insert), `${table}, again`).toBe(1);
        else await expect(as(c, x.feed, `update public.${table} set observed_at = now()`), `${table}, a change`).rejects.toMatchObject({ code: /weather/.test(table) ? "42703" : "42501" });
        if (LATEST.test(table)) {
          await c.query(x.insert.replace("'delfi_siri_et_bw'", "'delfi_siri_et_by'"));
          expect(await as(c, x.feed, `${del} where ctid = any (array(select ctid from public.${table} for update skip locked))`), `${table}, a delete of two feeds' calls`).toBe(2);
        } else if (deletes) expect(await as(c, x.feed, del), `${table}, a delete`).toBe(1);
        else await expect(as(c, x.feed, del), `${table}, a delete`).rejects.toMatchObject({ code: "42501", message: expect.stringContaining("permission denied") as string });
      }
    });
  });

  it("the platform's own writes pass as before, of a feed the ingestor owns too", async () => {
    await t.planted(async (c) => {
      await publishedBy(c, "gbfs_donkey", "ingestor");
      for (const table of ["gbfs_vehicles", "road_weather_forecast", "station_equipment_ticks", "delfi_siri_et_calls"]) {
        expect((await c.query(TABLES[table]?.insert ?? "")).rowCount, table).toBe(1);
        expect((await c.query(`delete from public.${table}`)).rowCount, table).toBeGreaterThan(0);
      }
    });
  });

  it("the guards stand: of the owner on every partition too, a later one included, of the feed once a statement", async () => {
    const triggers = await q<{ x: string }>(
      `select c.relname || ' ' || g.tgname || ' ' || substring(pg_get_triggerdef(g.oid) from 'BEFORE (.*) ON ') || ' ' || substring(pg_get_triggerdef(g.oid) from 'FOR EACH (ROW|STATEMENT)') x
         from pg_trigger g join pg_class c on c.oid = g.tgrelid where c.relnamespace = 'public'::regnamespace and c.relname = any($1) and g.tgname ~ '_ingestor_(owner|feed)$' order by 1`,
      [Object.keys(TABLES)],
    );
    expect(triggers.map((r) => r.x).sort()).toEqual(
      [
        ...Object.entries(TABLES).filter(([, x]) => x.guard === OWNER).map(([name]) => `${name} ${name}_ingestor_owner INSERT OR UPDATE ROW`),
        ...["delfi_siri_et_calls_latest", "traffic_count_profiles", "gbfs_vehicles"].map((name) => `${name} ${name}_ingestor_feed DELETE STATEMENT`),
        "station_equipment_ticks station_equipment_ticks_ingestor_feed INSERT STATEMENT",
        "road_weather_forecast road_weather_forecast_ingestor_feed INSERT OR DELETE STATEMENT",
      ].sort(),
    );
    const partitions = async (): Promise<{ n: number; held: number }[]> =>
      q(
        `select count(*)::int n, count(*) filter (where exists (select from pg_trigger g where g.tgrelid = i.inhrelid and g.tgfoid = 'ingestor.guard_owner()'::regprocedure))::int held
           from pg_inherits i where i.inhparent = any (array['public.delfi_siri_et_calls', 'public.vbn_siri_et_calls', 'public.traffic_count_ticks']::regclass[]) group by i.inhparent order by i.inhparent::regclass::text`,
      );
    const now = await partitions();
    await t.pool.query("select ensure_daily_partitions(40)");
    const later = await partitions();
    expect(later).toHaveLength(3);
    for (const [i, p] of later.entries()) {
      expect(p.held).toBe(p.n);
      expect(p.n).toBeGreaterThan(now[i]?.n ?? 0);
    }
  });

  it("puts the description right, and the file run again changes nothing", async () => {
    const state = async (): Promise<unknown[]> => [
      ...(await q("select to_jsonb(x) j from ingestor.target_tables x order by table_name")),
      ...(await q("select relname, relacl::text from pg_class where relnamespace = 'public'::regnamespace and relname = any($1) order by 1", [Object.keys(TABLES)])),
      ...(await q("select attrelid::regclass::text t, attname, attnotnull from pg_attribute where (attrelid, attname) in (('public.gbfs_systems'::regclass, 'closed_at'), ('public.road_weather_forecast'::regclass, 'source_run_id')) order by 1")),
    ];
    const before = await state();
    expect(
      await q(
        `select table_name t, writer w, written_with b, reader_columns r from ingestor.target_tables
          where table_name in ('public.city_traffic_pulls', 'public.city_traffic_segments', 'public.gbfs_systems', 'public.parking_facilities_sid') order by 1`,
      ),
    ).toEqual([
      { t: "public.city_traffic_pulls", w: "readings", b: "public.city_traffic_state", r: [] },
      { t: "public.city_traffic_segments", w: "readings", b: "public.city_traffic_state", r: [] },
      { t: "public.gbfs_systems", w: "state", b: "public.gbfs_stations", r: ["status_seen_at", "vehicles_seen_at"] },
      { t: "public.parking_facilities_sid", w: "state", b: null, r: ["last_seen_at"] },
    ]);
    expect(await q("select rights from ingestor.target_tables where table_name = 'public.station_equipment_state'")).toEqual([
      { rights: { "public.station_equipment_state": ["select", "insert", "update"], "public.station_equipment_ticks": ["select", "insert"] } },
    ]);
    expect(before.slice(-2)).toEqual([
      { t: "gbfs_systems", attname: "closed_at", attnotnull: false },
      { t: "road_weather_forecast", attname: "source_run_id", attnotnull: false },
    ]);
    await t.pool.query(`begin; ${FILE}; commit`);
    expect(await state()).toEqual(before);
  });

  it("takes its locks in the order of the platform's writers: the strongest on the forecast at once, systems before their vehicles", () => {
    const body = FILE.slice(FILE.indexOf("\nset local lock_timeout"));
    const at = (sql: string): number => {
      expect(body.split(sql), sql).toHaveLength(2);
      return body.indexOf(sql);
    };
    expect(at("alter table public.road_weather_forecast")).toBeLessThan(at("on public.road_weather_forecast\n"));
    expect(at("alter table public.gbfs_systems")).toBeLessThan(Math.min(at("before insert or update on public.gbfs_vehicles"), at("before delete on public.gbfs_vehicles")));
  });

  it("every table described as state can be closed", async () => {
    expect(
      await q(
        `select table_name from ingestor.target_tables x where writer = 'state' and owner_column in ('source_feed', 'feed_key')
            and not exists (select from pg_attribute a where a.attrelid = x.table_name::regclass and a.attname = 'closed_at') order by 1`,
      ),
    ).toEqual([]);
  });
});
