/**
 * 0420: the ingestor writes into six more existing platform tables for the feeds handed to it: the car parks, their
 * readings and forecast, the bays' state and ticks, and DELFI's trip delays.
 *
 *  - grants: SELECT, INSERT, UPDATE on the three state tables, SELECT and INSERT alone on the three reading tables, no
 *    DELETE; USAGE on the id sequence of the car parks;
 *  - the trigger <table>_ingestor_owner on the four tables with an owner column and on every partition of
 *    parking_occupancy, a partition made later too;
 *  - as viafrei_ingestor: its owned feed's car park and readings pass, another feed's are refused (42501), a reading
 *    cannot be changed; a bay's state and tick and a trip's delay are appended;
 *  - the trigger <table>_ingestor_feed on the two reading tables without an owner column, once per statement: the
 *    ingestor appends there only under a source that is a feed of its own, refused (42501) under another or none;
 *  - the platform's own writes pass untouched, under no source too.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { describe, expect, it } from "vitest";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0420 ingestor parking and delay tables", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0420 test did not run");
    });
  });
}

const STATE = ["parking_facilities", "parking_forecast_profiles", "street_bay_state"];
const READINGS = ["parking_occupancy", "street_bay_ticks", "transit_delays"];
const OWNED = ["parking_facilities", "parking_forecast_profiles", "parking_occupancy", "street_bay_state"];
const FEED = "vf0420_park";
const OTHER = "vf0420_other";
const BAYS = "dortmund_parksensoren";
const DELAYS = "delfi_rt_tu";

describe.skipIf(url === undefined)("0420 ingestor parking and delay tables", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "ing0420");
  const q = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []): Promise<T[]> => (await t.pool.query(sql, p)).rows as T[];

  /** Runs `fn` as the ingestor with viafrei.source_id = `source`, in a transaction rolled back after. */
  const as = async <T>(source: string, fn: (run: (sql: string) => Promise<unknown[]>) => Promise<T>): Promise<T> => {
    const c = await t.pool.connect();
    try {
      await c.query("begin");
      await c.query("set local role viafrei_ingestor");
      await c.query("select set_config('viafrei.source_id', $1, true)", [source]);
      return await fn(async (sql) => (await c.query<Record<string, unknown>>(sql)).rows);
    } finally {
      await c.query("rollback");
      c.release();
    }
  };

  const catalogue = async (key: string, publisher: string): Promise<void> => {
    await t.pool.query(
      `insert into public.feed_catalog (feed_key, display_name, provider, licence_id, licence_label, attribution, cadence_s, min_interval_s, enabled, registry_version, published_by)
       values ($1, $1, 'test', 'CC-BY-4.0', 'x', 'x', 3600, 60, true, 'test', $2)
       on conflict (feed_key) do update set published_by = excluded.published_by`,
      [key, publisher],
    );
  };

  const park = (feed: string, key: string): string =>
    `insert into public.parking_facilities (source_feed, external_id, kind, name, geom, attribution_id)
     values ('${feed}', '${key}', 'car_park', 'Parkhaus', ST_SetSRID(ST_MakePoint(9.18, 48.78), 4326)::geography, '${feed}') returning id`;
  const reading = (feed: string, facility = 1): string =>
    `insert into public.parking_occupancy (observed_at, facility_id, source_feed, raw, spaces_free, spaces_total) values (now(), ${String(facility)}, '${feed}', '{}', 10, 100)`;

  it("grants SELECT, INSERT and UPDATE on the three state tables, SELECT and INSERT alone on the three reading tables, and USAGE on the id sequence", async () => {
    for (const table of [...STATE, ...READINGS]) {
      const [r] = await q<Record<string, boolean>>(
        `select has_table_privilege('viafrei_ingestor', $1, 'select') s, has_table_privilege('viafrei_ingestor', $1, 'insert') i,
                has_table_privilege('viafrei_ingestor', $1, 'update') u, has_table_privilege('viafrei_ingestor', $1, 'delete') d`,
        [`public.${table}`],
      );
      expect(r, table).toEqual({ s: true, i: true, u: STATE.includes(table), d: false });
    }
    expect(await q("select has_sequence_privilege('viafrei_ingestor', 'public.parking_facilities_id_seq', 'usage') ok")).toEqual([{ ok: true }]);
  });

  it("has the trigger on the four tables with an owner column, and on every partition of parking_occupancy, a later one too", async () => {
    expect(
      await q(
        `select c.relname t, tg.tgname g from pg_trigger tg join pg_class c on c.oid = tg.tgrelid
          where tg.tgfoid = 'ingestor.guard_owner()'::regprocedure and c.relname = any($1) order by 1`,
        [[...STATE, ...READINGS]],
      ),
    ).toEqual(OWNED.map((x) => ({ t: x, g: `${x}_ingestor_owner` })));
    const partitions = async (): Promise<{ all: number; held: number }> =>
      (
        await q<{ all: number; held: number }>(
          `select count(*)::int "all", count(*) filter (where exists (select 1 from pg_trigger tg where tg.tgrelid = i.inhrelid and tg.tgfoid = 'ingestor.guard_owner()'::regprocedure))::int held
             from pg_inherits i where i.inhparent = 'public.parking_occupancy'::regclass`,
        )
      )[0]!;
    const now = await partitions();
    expect(now.all).toBeGreaterThan(0);
    expect(now.held).toBe(now.all);
    await t.pool.query("select ensure_daily_partitions(40)");
    const later = await partitions();
    expect(later.all).toBeGreaterThan(now.all);
    expect(later.held).toBe(later.all);
  });

  it("as the ingestor: its own feed's car park and reading pass, another feed's are refused, and a reading cannot be changed", async () => {
    await catalogue(FEED, "ingestor");
    await catalogue(OTHER, "platform");
    await as(FEED, async (run) => {
      const [made] = (await run(park(FEED, "p1"))) as { id: string }[];
      await run(`update public.parking_facilities set name = 'Parkhaus Mitte' where source_feed = '${FEED}'`);
      await run(reading(FEED, Number(made!.id)));
      expect(await run(`select count(*)::int n from public.parking_occupancy where source_feed = '${FEED}'`)).toEqual([{ n: 1 }]);
    });
    await expect(as(FEED, (run) => run(park(OTHER, "p2")))).rejects.toMatchObject({ code: "42501" });
    await expect(as(FEED, (run) => run(reading(OTHER))), "another source's reading").rejects.toThrow(/guard_owner: a row for public\.parking_occupancy\S* names vf0420_other/);
    await expect(as(OTHER, (run) => run(reading(OTHER))), "a feed not handed over").rejects.toThrow(/guard_owner: feed_key vf0420_other is not the ingestor's/);
    await expect(as(FEED, (run) => run("update public.parking_occupancy set spaces_free = 0"))).rejects.toMatchObject({ code: "42501" });
  });

  it("as the ingestor: a bay's state passes for its feed alone, and a bay's tick and a trip's delay are appended", async () => {
    const bay = `insert into public.street_bay_state (bay_id, state, message_at, last_seen_at, source_feed, source_publisher)
                 values ('dortmund:vf1', 'free', now(), now(), '${BAYS}', 'test')`;
    await catalogue(BAYS, "ingestor");
    await as(BAYS, async (run) => {
      await run(bay);
      await run("insert into public.street_bay_ticks (observed_at, bay_id, state, message_at) values (now(), 'dortmund:vf1', 'free', now())");
    });
    // since 0427 a delay's feed is the table's own, or a source of its licence
    await catalogue(DELAYS, "ingestor");
    await as(DELAYS, async (run) => {
      await run(
        `insert into public.transit_delays (observed_at, feed_ts, trip_id, stop_id, stop_sequence, delay_s, schedule_relationship, source, raw)
         values (now(), now(), 'vf-trip', 'de:05315:1', 1, 60, 'SCHEDULED', 'delfi_rt_tu', '{}')`,
      );
      expect(await run("select count(*)::int n from public.transit_delays where trip_id = 'vf-trip'")).toEqual([{ n: 1 }]);
    });
    await expect(as(FEED, (run) => run(bay))).rejects.toThrow(/guard_owner: a row for public\.street_bay_state/);
    await expect(as(DELAYS, (run) => run("update public.transit_delays set delay_s = 0"))).rejects.toMatchObject({ code: "42501" });
  });

  it("on the bays' ticks, which have no owner column, the ingestor appends under a feed of its own alone, and no other role is asked", async () => {
    expect(
      await q(
        `select c.relname t, tg.tgname g, pg_get_triggerdef(tg.oid) ~ 'BEFORE INSERT ON [^ ]+ FOR EACH STATEMENT' s from pg_trigger tg join pg_class c on c.oid = tg.tgrelid
          where tg.tgfoid = 'ingestor.guard_feed()'::regprocedure and c.relname = 'street_bay_ticks' order by 1`,
      ),
    ).toEqual([{ t: "street_bay_ticks", g: "street_bay_ticks_ingestor_feed", s: true }]);
    await catalogue(FEED, "ingestor");
    await catalogue(OTHER, "platform");
    const appends = {
      street_bay_ticks: "insert into public.street_bay_ticks (observed_at, bay_id, state, message_at) values (now(), 'dortmund:vf2', 'free', now())",
    };
    for (const [table, append] of Object.entries(appends)) {
      await as(FEED, (run) => run(append));
      // the empty setting is what a transaction without a source reads after an earlier one set it
      for (const source of [OTHER, "vf0420_unknown", ""]) {
        await expect(as(source, (run) => run(append)), `${table} under '${source}'`).rejects.toMatchObject({ code: "42501", message: expect.stringContaining(`guard_feed: public.${table}`) as string });
      }
      const c = await t.pool.connect();
      try {
        await c.query("begin");
        expect((await c.query(append)).rowCount, `${table}, the platform under no source`).toBe(1);
      } finally {
        await c.query("rollback");
        c.release();
      }
    }
  });

  it("the platform's own writes pass untouched, of a feed the ingestor owns too", async () => {
    await catalogue(FEED, "ingestor");
    const [made] = await q<{ id: string }>(park(FEED, "own"));
    await t.pool.query(reading(FEED, Number(made!.id)));
    await t.pool.query(`update public.parking_occupancy set spaces_free = 9 where source_feed = '${FEED}'`);
    expect(await q("select spaces_free n from public.parking_occupancy where source_feed = $1", [FEED])).toEqual([{ n: 9 }]);
    await t.pool.query("delete from public.parking_occupancy where source_feed = $1", [FEED]);
    await t.pool.query("delete from public.parking_facilities where source_feed = $1", [FEED]);
  });
});
