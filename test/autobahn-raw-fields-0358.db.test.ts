/**
 * 0358: is_blocked, average_speed and start_ts of autobahn_events, the three payload fields the road readers
 * take from raw on every read.
 *
 *  - autobahn_raw_fields answers what the readers read from the payload: isBlocked 'true'/'false' as boolean
 *    (anything else NULL, and its ::text then falls back to raw), averageSpeed and startTimestamp verbatim;
 *  - autobahn_events_raw_fields_backfill fills the rows of its window only, from the RESOLVED payload (a
 *    deduplicated row's payload is an earlier tick's), leaves a filled row alone, and returns the rows touched;
 *  - autobahn_events_derived_reset sets the three NULL when a column they come from is updated, never when
 *    another is (the backfill's own update does not reset them);
 *  - the backfill is not executable by PUBLIC;
 *  - run again over its own result, the file is a no-op.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { DatabaseService } from "../src/service.js";
import { DomainDb, endPool } from "./domain-db.js";
import { one, requireDb, rows, url } from "./schema-db.js";

requireDb("0358 autobahn raw fields");

const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };

describe.skipIf(url === undefined)("0358 autobahn raw fields", () => {
  const t = new DomainDb(url ?? "postgresql://x@127.0.0.1/x", "rawfields0358");

  beforeAll(async () => {
    await t.make([]);
  }, 900_000);

  afterAll(async () => {
    await t.drop();
  });

  it("autobahn_raw_fields reads isBlocked as boolean, averageSpeed and startTimestamp verbatim", async () => {
    const cases: [unknown, { is_blocked: boolean | null; average_speed: string | null; start_ts: string | null }][] = [
      [{ isBlocked: "true", averageSpeed: "40", startTimestamp: "2026-11-29T08:00:00+01:00" }, { is_blocked: true, average_speed: "40", start_ts: "2026-11-29T08:00:00+01:00" }],
      [{ isBlocked: "false", startTimestamp: "nicht lesbar" }, { is_blocked: false, average_speed: null, start_ts: "nicht lesbar" }],
      [{ isBlocked: "ja", averageSpeed: 55 }, { is_blocked: null, average_speed: "55", start_ts: null }],
      [{}, { is_blocked: null, average_speed: null, start_ts: null }],
      [null, { is_blocked: null, average_speed: null, start_ts: null }],
    ];
    for (const [raw, want] of cases) {
      expect(await one(t.pool, "select f.* from autobahn_raw_fields($1::jsonb) f", [raw === null ? null : JSON.stringify(raw)])).toEqual(want);
    }
    // the readers' fallback gives raw's text back for every case, the boolean's ::text included
    expect(
      await one(
        t.pool,
        `select bool_and(coalesce(f.is_blocked::text, r->>'isBlocked') is not distinct from r->>'isBlocked') as same
           from (values ('{"isBlocked":"true"}'::jsonb), ('{"isBlocked":"false"}'), ('{"isBlocked":"ja"}'), ('{}')) v(r)
          cross join lateral autobahn_raw_fields(r) f`,
      ),
    ).toEqual({ same: true });
  });

  it("the backfill fills its window from the resolved payload, leaves filled rows alone, counts what it touched, and counts down to 0", async () => {
    await t.planted(async (c) => {
      const p = { isBlocked: "true", averageSpeed: "30", startTimestamp: "2026-11-28T06:00:00+01:00" };
      await c.query(
        `insert into autobahn_events (observed_at, road, kind, ext_id, title, source, raw, raw_hash) values
           ('2026-11-28 10:00Z', 'A1', 'roadworks', 'bf-1', 'A1 | X', 'autobahn', $1::jsonb, '\\x01'::bytea),
           -- the next tick of the same item, its payload deduplicated against the first (raw NULL, same hash)
           ('2026-11-28 10:03Z', 'A1', 'roadworks', 'bf-1', 'A1 | X', 'autobahn', null, '\\x01'::bytea),
           -- outside the window
           ('2026-11-28 12:00Z', 'A1', 'roadworks', 'bf-2', 'A1 | Y', 'autobahn', '{"isBlocked":"false"}'::jsonb, '\\x02'::bytea),
           -- inside, already filled by a writer: not touched
           ('2026-11-28 10:30Z', 'A1', 'roadworks', 'bf-3', 'A1 | Z', 'autobahn', '{"isBlocked":"true"}'::jsonb, '\\x03'::bytea),
           -- inside, no isBlocked but an averageSpeed: written once, is_blocked stays NULL
           ('2026-11-28 10:40Z', 'A1', 'roadworks', 'bf-4', 'A1 | V', 'autobahn', '{"averageSpeed":"50"}'::jsonb, '\\x04'::bytea),
           -- inside, none of the three: nothing to write, never touched
           ('2026-11-28 10:50Z', 'A1', 'roadworks', 'bf-5', 'A1 | W', 'autobahn', '{}'::jsonb, '\\x05'::bytea)`,
        [JSON.stringify(p)],
      );
      await c.query("update autobahn_events set is_blocked = false, average_speed = 'w', start_ts = 'w' where ext_id = 'bf-3'");
      expect(await one(c, "select autobahn_events_raw_fields_backfill('2026-11-28 10:00Z', '2026-11-28 11:00Z') as n")).toEqual({ n: 3 });
      expect(
        await rows(c, "select ext_id, observed_at, is_blocked, average_speed, start_ts from autobahn_events where ext_id like 'bf-%' order by observed_at"),
      ).toEqual([
        { ext_id: "bf-1", observed_at: new Date("2026-11-28T10:00:00Z"), is_blocked: true, average_speed: "30", start_ts: "2026-11-28T06:00:00+01:00" },
        { ext_id: "bf-1", observed_at: new Date("2026-11-28T10:03:00Z"), is_blocked: true, average_speed: "30", start_ts: "2026-11-28T06:00:00+01:00" },
        { ext_id: "bf-3", observed_at: new Date("2026-11-28T10:30:00Z"), is_blocked: false, average_speed: "w", start_ts: "w" },
        { ext_id: "bf-4", observed_at: new Date("2026-11-28T10:40:00Z"), is_blocked: null, average_speed: "50", start_ts: null },
        { ext_id: "bf-5", observed_at: new Date("2026-11-28T10:50:00Z"), is_blocked: null, average_speed: null, start_ts: null },
        { ext_id: "bf-2", observed_at: new Date("2026-11-28T12:00:00Z"), is_blocked: null, average_speed: null, start_ts: null },
      ]);
      expect(await one(c, "select autobahn_events_raw_fields_backfill('2026-11-28 10:00Z', '2026-11-28 11:00Z') as n")).toEqual({ n: 0 });
    });
  });

  it("autobahn_events_derived_reset sets the three NULL when a column they come from is updated, never when another is", async () => {
    await t.planted(async (c) => {
      await c.query(
        `insert into autobahn_events (observed_at, road, kind, ext_id, title, source, raw, is_blocked, average_speed, start_ts)
         select now(), 'A1', 'roadworks', 'rf-' || x, 'A1 | X - Y', 'autobahn', '{}'::jsonb, true, '50', '2026-11-29T08:00:00Z'
           from unnest(array['raw', 'raw_hash', 'source']) x`,
      );
      await c.query(`update autobahn_events set raw = '{"isBlocked":"false"}'::jsonb where ext_id = 'rf-raw'`);
      await c.query(`update autobahn_events set raw_hash = '\\x00'::bytea where ext_id = 'rf-raw_hash'`);
      await c.query(`update autobahn_events set source = 'other' where ext_id = 'rf-source'`);
      const r = await rows<{ c: string; filled: number }>(
        c,
        "select substr(ext_id, 4) as c, num_nonnulls(is_blocked, average_speed, start_ts) as filled from autobahn_events where ext_id like 'rf-%' order by 1",
      );
      expect(Object.fromEntries(r.map((x) => [x.c, x.filled]))).toEqual({ raw: 0, raw_hash: 0, source: 3 });
    });
  });

  it("the backfill is the owner's: PUBLIC cannot execute it", async () => {
    expect(
      await one(t.pool, "select has_function_privilege('public', 'public.autobahn_events_raw_fields_backfill(timestamptz, timestamptz)', 'execute') as p"),
    ).toEqual({ p: false });
  });

  it("run again over its own result, the file is a no-op", async () => {
    const q = `select (select array_agg(attname::text || ':' || format_type(atttypid, atttypmod) order by attnum) from pg_attribute
                        where attrelid = 'public.autobahn_events'::regclass and attname in ('is_blocked', 'average_speed', 'start_ts')) as cols,
                      (select array_agg(p.oid::regprocedure::text || md5(p.prosrc) order by p.proname) from pg_proc p
                        where p.proname in ('autobahn_raw_fields', 'autobahn_events_raw_fields_backfill', 'autobahn_events_reset_derived')) as fns`;
    const before = await one(t.pool, q);
    await t.pool.query("delete from schema_migrations where version = 358");
    const svc = new DatabaseService({ config: loadConfig({ DATABASE_URL: t.url, DB_MIGRATE_LOCK_PAUSE_S: "1" }, "serve"), log: quiet });
    try {
      const run = await svc.migrate("cli");
      expect(run.ok, run.lines.join("\n")).toBe(true);
      expect(run.lines.filter((l) => l.startsWith("applying")).map((l) => l.split(" ")[1])).toEqual(["0358_autobahn_events_raw_fields.sql"]);
    } finally {
      await endPool(svc.pool, () => svc.close());
    }
    expect(await one(t.pool, q)).toEqual(before);
  });
});
