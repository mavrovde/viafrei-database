/**
 * 0451: two lists open to the ingestor to read, and the general tables of lifts take what db_facilities holds.
 *
 *  - viafrei_ingestor reads tmc_locations and db_stations, every column, and writes none of them;
 *  - every fact of a row of db_facilities has its column in the general tables;
 *  - past every guard, the ingestor writes a lift, its state and each change of it: of the KVB, whose list and faults are two feeds, and
 *    of the railway, whose feed is one; it closes a lift that is listed no more;
 *  - the reads of an open lift by station and around a point have their index;
 *  - the file run again changes nothing.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { requireDatabase } from "./charging-status-fixture.js";
import { REPO } from "./helpers.js";
import { migratedSuite } from "./no-transaction-index.js";
import { changed, factsOf, registeredSource } from "./source-facts-fixture.js";

const url = process.env["TEST_DATABASE_URL"];
requireDatabase(url, "0451 reads of the ingestor and the lifts of a station", "0451");
const FILE = readFileSync(join(REPO, "db", "migrations", "0451_ingestor_reads_and_station_lifts.sql"), "utf8");
const LISTS = ["db_stations", "tmc_locations"];

/** Each column of db_facilities a reader answers with, and where the general tables hold it. */
const PLACE: Readonly<Record<string, string>> = {
  equipment_no: "station_equipment.equipment_no",
  station_no: "station_equipment.station_no",
  kind: "station_equipment.kind",
  description: "station_equipment.description",
  operator: "station_equipment.operator",
  lon: "station_equipment.geom",
  lat: "station_equipment.geom",
  state: "station_equipment_state.state",
  state_explanation: "station_equipment_state.status_description",
  state_since: "station_equipment_state.status_since",
  resume_at: "station_equipment_state.resume_at",
};
const RAIL = "db_fasta";
/** One lift: the feed of the list, the feed of its state (one feed may be both), the provider, and its row. */
const LIFTS = [
  { list: "kvb_aufzuege", state: "kvb_aufzugsstoerung", provider: "kvb", id: "kvb:900-01", kind: "elevator" },
  { list: "kvb_fahrtreppen", state: "kvb_fahrtreppenstoerung", provider: "kvb", id: "kvb:900-51", kind: "escalator" },
  { list: RAIL, state: RAIL, provider: RAIL, id: "fasta:10000001", kind: "elevator" },
] as const;

describe.skipIf(url === undefined)("0451 reads of the ingestor and the lifts of a station", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "lifts0451");
  const q = async <T>(sql: string, p: unknown[] = []): Promise<T[]> => (await t.pool.query(sql, p)).rows as T[];

  it("the ingestor reads the two lists whole and writes none of them", async () => {
    const held = await q<{ x: string }>(
      `select r || ' ' || p x from unnest($1::text[]) r cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
        where has_table_privilege('viafrei_ingestor', 'public.' || r, p) order by 1`,
      [LISTS],
    );
    expect(held.map((h) => h.x)).toEqual(LISTS.map((l) => `${l} SELECT`));
    await t.planted(async (c) => {
      await c.query("set local role viafrei_ingestor");
      for (const l of LISTS) await c.query(`select * from public.${l} limit 1`);
    });
  });

  it("every fact of db_facilities has a column in the general tables, which may be null where 0451 added it", async () => {
    const own = /^(extras|first_seen_at|last_seen_at|source_.*|provider_updated_at|created_at|updated_at)$/;
    const facts = await q<{ a: string }>("select attname a from pg_attribute where attrelid = 'public.db_facilities'::regclass and attnum > 0 and not attisdropped");
    expect(facts.map((f) => f.a).filter((a) => !own.test(a)).sort()).toEqual(Object.keys(PLACE).sort());
    const have = await q<{ x: string; n: boolean }>(
      "select attrelid::regclass::text || '.' || attname x, attnotnull n from pg_attribute where attrelid = any ('{public.station_equipment,public.station_equipment_state}'::regclass[]) and attnum > 0 and not attisdropped",
    );
    expect(Object.values(PLACE).filter((p) => !have.some((h) => h.x === p))).toEqual([]);
    expect(have.filter((h) => /\.(station_no|operator|geom|resume_at)$/.test(h.x) && h.n)).toEqual([]);
  });

  it("past every guard, a lift, its state and the change of it are written, and a lift listed no more is closed", async () => {
    await t.planted(async (c) => {
      const as = async (source: string, sql: string, p: unknown[] = []): Promise<Record<string, unknown>[]> => {
        await c.query("select set_config('viafrei.source_id', $1, true)", [source]);
        await c.query("set local role viafrei_ingestor");
        const r = await c.query<Record<string, unknown>>(sql, p);
        await c.query("reset role");
        return r.rows;
      };
      // the railway's feed was never in these tables, so its facts have to allow it; the KVB's feeds are known to them
      await registeredSource(c, RAIL);
      await as(RAIL, "select ingestor.register_source($1::jsonb)", [JSON.stringify(changed(factsOf(RAIL), { "licence.id": RAIL, provider: RAIL }))]);
      for (const l of LIFTS) {
        for (const feed of new Set([l.list, l.state])) {
          await c.query(
            `insert into public.feed_catalog (feed_key, provider, display_name, licence_id, published_by) values ($1, $2, 'T', 'x', 'ingestor')
             on conflict (feed_key) do update set provider = excluded.provider, published_by = excluded.published_by`,
            [feed, l.provider],
          );
        }
        const list = `insert into public.station_equipment (equipment_id, kind, equipment_no, eva_no, station_no, station_name, operator, geom, extras, first_seen_at, last_seen_at, source_feed, source_publisher)
          values ($1, $2, '10000001', '8000001', '1', 'Teststadt', 'Test operator', 'SRID=4326;POINT(9 50)', '{}', now(), now(), $3, 'test')
          on conflict (equipment_id) do update set last_seen_at = excluded.last_seen_at, closed_at = null`;
        for (let i = 0; i < 2; i += 1) await as(l.list, list, [l.id, l.kind, l.list]);
        for (const state of ["active", "inactive"]) {
          await as(
            l.state,
            `insert into public.station_equipment_state (equipment_id, status, state, status_description, status_since, resume_at, feed_ts, last_seen_at, known_equipment, source_feed, source_publisher)
             values ($1, $2, $2, 'test', now(), '2026-12-28T08:00:00Z', now(), now(), true, $3, 'test')
             on conflict (equipment_id) do update set status = excluded.status, state = excluded.state, resume_at = excluded.resume_at`,
            [l.id, state, l.state],
          );
          await as(
            l.state,
            "insert into public.station_equipment_ticks (observed_at, equipment_id, status, state, previous_state, status_description, feed_ts, known_equipment) values (now() + $3 * interval '1 second', $1, $2, $2, $4, 'test', now(), true)",
            [l.id, state, state === "active" ? 0 : 1, state === "active" ? null : "active"],
          );
        }
        expect(
          await as(
            l.state,
            `select e.operator, st_x(e.geom::geometry) lon, s.state, s.resume_at = '2026-12-28T08:00:00Z' back, (select count(*)::int from public.station_equipment_ticks k where k.equipment_id = e.equipment_id) ticks
               from public.station_equipment e join public.station_equipment_state s using (equipment_id) where e.equipment_id = $1`,
            [l.id],
          ),
          l.list,
        ).toEqual([{ operator: "Test operator", lon: 9, state: "inactive", back: true, ticks: 2 }]);
        expect(await as(l.list, "update public.station_equipment set closed_at = now() where source_feed = $1 and closed_at is null returning equipment_id", [l.list]), l.list).toEqual([{ equipment_id: l.id }]);
      }
    });
  });

  it("the three tables are described as the ingestor writes them: a list with states beside it, and each change", async () => {
    expect(await q("select table_name t, writer w, written_with b, owner_column o, key_columns k from ingestor.target_tables where table_name like 'public.station\\_equipment%' order by 1")).toEqual([
      { t: "public.station_equipment", w: "state", b: null, o: "source_feed", k: ["equipment_id"] },
      { t: "public.station_equipment_state", w: "readings", b: null, o: "source_feed", k: ["equipment_id"] },
      { t: "public.station_equipment_ticks", w: "readings", b: "public.station_equipment_state", o: null, k: ["equipment_id"] },
    ]);
  });

  it("the reads by station and around a point have an index over the open rows", async () => {
    const r = await q<{ d: string }>("select pg_get_indexdef(indexrelid) d from pg_index where indrelid = 'public.station_equipment'::regclass and indisvalid order by 1");
    expect(r.map((x) => x.d).filter((d) => /\((station_no|geom)\)/.test(d))).toEqual([
      "CREATE INDEX station_equipment_geom_open ON public.station_equipment USING gist (geom) WHERE ((closed_at IS NULL) AND (geom IS NOT NULL))",
      "CREATE INDEX station_equipment_station_open ON public.station_equipment USING btree (station_no) WHERE ((closed_at IS NULL) AND (station_no IS NOT NULL))",
    ]);
  });

  it("the file run again changes nothing", async () => {
    const state = async (): Promise<unknown[]> => [
      ...(await q("select relname, relacl::text from pg_class where relnamespace = 'public'::regnamespace and relname = any($1) order by 1", [[...LISTS, "station_equipment", "station_equipment_state"]])),
      ...(await q("select attrelid::regclass::text t, attname, attnum, atttypid::regtype::text ty from pg_attribute where attrelid = any ('{public.station_equipment,public.station_equipment_state}'::regclass[]) and attnum > 0 order by 1, 3")),
      ...(await q("select indexrelid::regclass::text i from pg_index where indrelid = 'public.station_equipment'::regclass order by 1")),
    ];
    const before = await state();
    await t.pool.query(`begin; ${FILE}; commit`);
    expect(await state()).toEqual(before);
  });
});
