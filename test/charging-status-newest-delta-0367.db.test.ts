/**
 * 0367 and 0368: public.charging_point_status_newest_delta, the newest
 * deltaPull status tick of each (evse_id, source_feed), and
 * public.charging_point_status_held_since(), the oldest instant the day
 * partitions still hold. 0367 makes the table and the function and fills the
 * table from the ticks held; 0368 adds the row triggers and catches up the
 * deltaPull ticks written in between.
 *
 *  - a newer deltaPull tick (any case of the word) replaces the row, an older
 *    one never does, a snapshot tick never enters it, however new; feeds are
 *    kept apart; the row carries every column of the tick;
 *  - an update or a delete of the held tick takes the newest deltaPull tick
 *    left; an update into deltaPull is noted; none left, no row;
 *  - both files applied again from their rollbacks fill the newest deltaPull
 *    tick of each key;
 *  - 0368's catch-up takes the deltaPull ticks from 0367's start less an hour
 *    on, newer wins, and leaves a snapshot tick and a tick past its margin;
 *  - held_since is the lower bound of the oldest attached day; it moves when
 *    that day is detached; a DEFAULT partition's older tick and a MINVALUE
 *    bound lower it;
 *  - api_reader and viafrei_mcp read the table and run the function,
 *    viafrei_digest neither; the table has fillfactor 80.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0367-0368 charging_point_status_newest_delta", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0367 test did not run");
    });
  });
}

const COLS = "evse_id, observed_at, feed_ts, last_updated, source_feed, status, operation_status, opening_status, exchange_protocol, confidentiality, source_run_id";
/** Every carried column as text, so a row compares whole. */
const AS_TEXT = COLS.split(", ")
  .map((c) => `${c}::text as ${c}`)
  .join(", ");
/** The rollback statements of a migration file, in order. */
const rollback = (file: string): string[] =>
  readFileSync(new URL(`../db/migrations/${file}`, import.meta.url), "utf8")
    .split("\n")
    .filter((l) => /^-- {3}(drop|delete) /.test(l))
    .map((l) => l.replace(/^-- {3}/, ""));

type Row = Record<string, string | null>;

describe.skipIf(url === undefined)("0367-0368 charging_point_status_newest_delta", () => {
  const { t, service } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "cpsd0367");
  let run = 0;

  beforeAll(async () => {
    // the hour offsets below reach into yesterday's partition
    await t.pool.query("select ensure_daily_partitions(40)");
  });

  /** The instant `h` hours before the start of the current hour. */
  const at = (h: number): string => `date_trunc('hour', now()) - make_interval(hours => ${String(h)})`;
  /**
   * The instant `h` (0 to 12) hours before noon of one UTC day at most 36 hours back, so every such instant lies in
   * that day's partition whatever the hour the test runs at. An update that moves a tick to another partition is a
   * delete and an insert to PostgreSQL: it fires the insert trigger, never the update's branch.
   */
  const onDay = (h: number): string => `date_trunc('day', now() - interval '12 hours', 'UTC') + make_interval(hours => ${String(12 - h)})`;

  /** A tick of protocol `xp`, its every other carried column its own value, told apart by `tag`; observed `h` hours back (or at the SQL instant `when`). */
  const tick = async (evse: string, feed: string, h: number, tag: string, xp: string, when?: string): Promise<void> => {
    run += 1;
    await t.pool.query(
      `insert into public.charging_point_status
         (observed_at, feed_ts, last_updated, evse_id, source_feed, status, operation_status, opening_status, exchange_protocol, confidentiality, source_run_id, raw)
       select o, o - interval '5 minutes', o - interval '10 minutes', $1, $2, $3, $3 || '-op', $3 || '-open', $5, $3 || '-conf', $4, '{}'::jsonb
         from (select ${when ?? at(h)} as o) x`,
      [evse, feed, tag, run, xp],
    );
  };
  const delta = (evse: string, feed: string, h: number, tag: string, when?: string): Promise<void> => tick(evse, feed, h, tag, "deltaPull", when);
  const snapshot = (evse: string, feed: string, h: number, tag: string): Promise<void> => tick(evse, feed, h, tag, "snapshotPull");

  /** The delta table's rows of `evse`, by feed, every column as text. */
  const held = async (evse: string): Promise<Row[]> =>
    (await t.pool.query<Row>(`select ${AS_TEXT} from charging_point_status_newest_delta where evse_id = $1 order by source_feed`, [evse])).rows;

  /** The tick of `evse` and `feed` with status `tag`, every carried column as text. */
  const tickRow = async (evse: string, feed: string, tag: string): Promise<Row> => {
    const r = await t.pool.query<Row>(`select ${AS_TEXT} from charging_point_status where evse_id = $1 and source_feed = $2 and status = $3`, [evse, feed, tag]);
    expect(r.rowCount).toBe(1);
    return r.rows[0] as Row;
  };

  const migrate = async (files: string[]): Promise<void> => {
    const r = await service().migrate("cli");
    expect(r.ok, r.lines.join("\n")).toBe(true);
    expect(r.lines.filter((l) => l.startsWith("applying")).map((l) => l.split(" ")[1])).toEqual(files);
  };

  const heldSince = async (): Promise<string | null> =>
    ((await t.pool.query<{ e: string | null }>("select charging_point_status_held_since()::text as e")).rows[0] as { e: string | null }).e;

  /** The lower bound of the oldest attached day partition, read from its name. */
  const oldestDay = async (): Promise<{ part: string; lo: string }> =>
    (
      await t.pool.query<{ part: string; lo: string }>(
        `select c.relname as part, (to_date(right(c.relname, 8), 'YYYYMMDD')::timestamp at time zone 'UTC')::text as lo
           from pg_inherits h join pg_class c on c.oid = h.inhrelid
          where h.inhparent = 'public.charging_point_status'::regclass and c.relname ~ '_[0-9]{8}$'
          order by c.relname limit 1`,
      )
    ).rows[0] as { part: string; lo: string };

  it("a newer deltaPull tick replaces the point's row with every column of it, an older one never does, a snapshot tick never enters, and each feed keeps its own row", async () => {
    await delta("D1", "fa", 5, "a5");
    expect(await held("D1")).toEqual([await tickRow("D1", "fa", "a5")]);
    await tick("D1", "fa", 3, "a3", "DELTAPULL");
    expect(await held("D1")).toEqual([await tickRow("D1", "fa", "a3")]);
    await delta("D1", "fa", 9, "a9");
    expect(await held("D1")).toEqual([await tickRow("D1", "fa", "a3")]);
    await snapshot("D1", "fa", 1, "s1");
    expect(await held("D1")).toEqual([await tickRow("D1", "fa", "a3")]);
    await snapshot("D1", "fb", 2, "sb2");
    expect(await held("D1")).toEqual([await tickRow("D1", "fa", "a3")]);
    await delta("D1", "fb", 7, "b7");
    expect(await held("D1")).toEqual([await tickRow("D1", "fa", "a3"), await tickRow("D1", "fb", "b7")]);
    // 0354's row is the newest of any protocol, as before
    const n = await t.pool.query<{ status: string }>("select status from charging_point_status_newest where evse_id = 'D1' order by source_feed");
    expect(n.rows).toEqual([{ status: "s1" }, { status: "sb2" }]);
  });

  it("a delete of the held tick takes the newest deltaPull tick left, not a newer snapshot tick; none left, no row", async () => {
    await delta("D2", "fa", 8, "c8");
    await delta("D2", "fa", 4, "c4");
    await snapshot("D2", "fa", 2, "c2s");
    await t.pool.query("delete from charging_point_status where evse_id = 'D2' and status = 'c4'");
    expect(await held("D2")).toEqual([await tickRow("D2", "fa", "c8")]);
    await t.pool.query("delete from charging_point_status where evse_id = 'D2' and status = 'c8'");
    expect(await held("D2")).toEqual([]);
  });

  it("an update of the held tick out of deltaPull takes the next one; an update into deltaPull is noted; an update of another tick to an older instant leaves the row", async () => {
    // every instant of D3 in one day partition (06:00, 09:00, 03:00, 05:00), so each update stays an update
    await delta("D3", "fa", 6, "e6", onDay(6));
    await delta("D3", "fa", 3, "e3", onDay(3));
    await t.pool.query("update charging_point_status set exchange_protocol = 'snapshotPull' where evse_id = 'D3' and status = 'e3'");
    expect(await held("D3")).toEqual([await tickRow("D3", "fa", "e6")]);
    await t.pool.query("update charging_point_status set exchange_protocol = 'deltaPull', status = 'e3d' where evse_id = 'D3' and status = 'e3'");
    expect(await held("D3")).toEqual([await tickRow("D3", "fa", "e3d")]);
    await delta("D3", "fa", 9, "e9", onDay(9));
    await t.pool.query(`update charging_point_status set observed_at = ${onDay(7)}, status = 'e7' where evse_id = 'D3' and status = 'e9'`);
    expect(await held("D3")).toEqual([await tickRow("D3", "fa", "e3d")]);
  });

  it("0367 and 0368 applied again from their rollbacks fill the newest deltaPull tick of each point and feed, every column of it", async () => {
    await delta("D5", "fa", 8, "f8");
    await delta("D5", "fa", 4, "f4");
    await snapshot("D5", "fa", 1, "f1s");
    await delta("D5", "fb", 10, "g10");
    await snapshot("D6", "fa", 1, "only-snapshot");
    for (const s of [...rollback("0368_charging_point_status_newest_delta_triggers.sql"), ...rollback("0367_charging_point_status_newest_delta.sql")]) await t.pool.query(s);
    expect((await t.pool.query("select to_regclass('public.charging_point_status_newest_delta') as r")).rows[0]).toEqual({ r: null });
    await migrate(["0367_charging_point_status_newest_delta.sql", "0368_charging_point_status_newest_delta_triggers.sql"]);
    expect(await held("D5")).toEqual([await tickRow("D5", "fa", "f4"), await tickRow("D5", "fb", "g10")]);
    expect(await held("D6")).toEqual([]);
    expect(await held("D1")).toEqual([await tickRow("D1", "fa", "a3"), await tickRow("D1", "fb", "b7")]);
  });

  it("0368's catch-up takes the deltaPull ticks written between the files: newer wins over an older row, an equal or newer row is kept, a snapshot tick and a tick past the margin are left", async () => {
    await delta("K3", "fa", 2, "k3-held");
    await delta("K4", "fa", 0, "k4-held");
    await t.pool.query("update charging_point_status_newest_delta set status = 'k4-equal' where evse_id = 'K4'");
    await delta("K5", "fa", 0, "k5-tick");
    await t.pool.query("update charging_point_status_newest_delta set observed_at = observed_at + interval '2 hours', status = 'k5-newer' where evse_id = 'K5'");
    const k4 = await held("K4");
    const k5 = await held("K5");
    for (const s of rollback("0368_charging_point_status_newest_delta_triggers.sql")) await t.pool.query(s);
    // written while no trigger is there: the gap between 0367's fill and 0368
    await delta("K1", "fa", 0, "k1");
    await delta("K2", "fa", 3, "k2");
    await delta("K3", "fa", 0, "k3-new");
    await t.pool.query("delete from charging_point_status where evse_id = 'K4' and status = 'k4-held'");
    await delta("K4", "fa", 0, "k4-same");
    await snapshot("K6", "fa", 0, "k6-snapshot");
    expect(await held("K1")).toEqual([]);
    await migrate(["0368_charging_point_status_newest_delta_triggers.sql"]);
    expect(await held("K1")).toEqual([await tickRow("K1", "fa", "k1")]);
    expect(await held("K2")).toEqual([]);
    expect(await held("K3")).toEqual([await tickRow("K3", "fa", "k3-new")]);
    expect(await held("K4")).toEqual(k4);
    expect(await held("K5")).toEqual(k5);
    expect(await held("K6")).toEqual([]);
    // and the triggers are back
    await delta("K2", "fa", 1, "k2-after");
    expect(await held("K2")).toEqual([await tickRow("K2", "fa", "k2-after")]);
  });

  it("held_since is the lower bound of the oldest attached day partition, and moves when that day is detached", async () => {
    const first = await oldestDay();
    expect(await heldSince()).toBe((await t.pool.query<{ v: string }>("select $1::timestamptz::text as v", [first.lo])).rows[0]?.v);
    await t.pool.query(`alter table public.charging_point_status detach partition public.${first.part}`);
    try {
      const next = await oldestDay();
      expect(next.part > first.part).toBe(true);
      expect(await heldSince()).toBe((await t.pool.query<{ v: string }>("select $1::timestamptz::text as v", [next.lo])).rows[0]?.v);
    } finally {
      await t.pool.query(`alter table public.charging_point_status attach partition public.${first.part} for values from ('${first.lo}') to ('${first.lo}'::timestamptz + interval '1 day')`);
    }
    expect(await heldSince()).toBe((await t.pool.query<{ v: string }>("select $1::timestamptz::text as v", [first.lo])).rows[0]?.v);
  });

  it("a DEFAULT partition's older tick and a MINVALUE bound lower held_since; an empty DEFAULT partition does not", async () => {
    const first = await oldestDay();
    await t.pool.query("create table public.charging_point_status_dflt0367 partition of public.charging_point_status default");
    try {
      expect(await heldSince()).toBe((await t.pool.query<{ v: string }>("select $1::timestamptz::text as v", [first.lo])).rows[0]?.v);
      // a tick past every day partition lands in the DEFAULT one, younger than the edge: it does not move it
      await t.pool.query(
        `insert into public.charging_point_status (observed_at, evse_id, source_feed, status, exchange_protocol, raw)
         values (now() + interval '400 days', 'H1', 'fa', 'young', 'deltaPull', '{}'::jsonb)`,
      );
      expect(await heldSince()).toBe((await t.pool.query<{ v: string }>("select $1::timestamptz::text as v", [first.lo])).rows[0]?.v);
      await t.pool.query(
        `insert into public.charging_point_status (observed_at, evse_id, source_feed, status, exchange_protocol, raw)
         values ($1::timestamptz - interval '3 days 2 hours', 'H1', 'fa', 'old', 'deltaPull', '{}'::jsonb)`,
        [first.lo],
      );
      expect(await heldSince()).toBe((await t.pool.query<{ v: string }>("select ($1::timestamptz - interval '3 days 2 hours')::text as v", [first.lo])).rows[0]?.v);
    } finally {
      await t.pool.query("delete from public.charging_point_status where evse_id = 'H1'");
      await t.pool.query("drop table public.charging_point_status_dflt0367");
    }
    await t.pool.query(`create table public.charging_point_status_min0367 partition of public.charging_point_status for values from (minvalue) to ('${first.lo}')`);
    try {
      expect(await heldSince()).toBe("-infinity");
    } finally {
      await t.pool.query("drop table public.charging_point_status_min0367");
    }
    expect(await heldSince()).toBe((await t.pool.query<{ v: string }>("select $1::timestamptz::text as v", [first.lo])).rows[0]?.v);
  });

  it("api_reader and viafrei_mcp run held_since while a DEFAULT partition holds an older tick, though neither may read that partition", async () => {
    const first = await oldestDay();
    const c = await t.pool.connect();
    try {
      await c.query("begin");
      await c.query("create table public.charging_point_status_dflt0367r partition of public.charging_point_status default");
      await c.query(
        `insert into public.charging_point_status (observed_at, evse_id, source_feed, status, exchange_protocol, raw)
         values ($1::timestamptz - interval '2 days', 'H2', 'fa', 'old', 'deltaPull', '{}'::jsonb)`,
        [first.lo],
      );
      const want = (await c.query<{ v: string }>("select ($1::timestamptz - interval '2 days')::text as v", [first.lo])).rows[0]?.v;
      for (const role of ["api_reader", "viafrei_mcp"]) {
        await c.query(`set local role ${role}`);
        expect((await c.query<{ p: boolean }>("select has_table_privilege('public.charging_point_status_dflt0367r', 'select') as p")).rows[0]).toEqual({ p: false });
        expect((await c.query<{ e: string | null }>("select charging_point_status_held_since()::text as e")).rows[0]).toEqual({ e: want });
        await c.query("reset role");
      }
    } finally {
      await c.query("rollback");
      c.release();
    }
  });

  it("api_reader and viafrei_mcp read the table and run held_since; viafrei_digest neither; the table has fillfactor 80", async () => {
    const r = await t.pool.query<{ role: string; tbl: boolean; fn: boolean }>(
      `select r as role, has_table_privilege(r, 'public.charging_point_status_newest_delta', 'select') as tbl,
              has_function_privilege(r, 'public.charging_point_status_held_since()', 'execute') as fn
         from unnest(array['api_reader', 'viafrei_digest', 'viafrei_mcp']) r order by 1`,
    );
    expect(r.rows).toEqual([
      { role: "api_reader", tbl: true, fn: true },
      { role: "viafrei_digest", tbl: false, fn: false },
      { role: "viafrei_mcp", tbl: true, fn: true },
    ]);
    const o = await t.pool.query<{ o: string[] }>("select reloptions as o from pg_class where oid = 'public.charging_point_status_newest_delta'::regclass");
    expect(o.rows[0]?.o).toEqual(["fillfactor=80"]);
  });
});
