/**
 * 0461: the reasons and comments of public.partition_retention promise no dump of a day, and partition_archives is
 * described as the ledger of an archive that ended; no window and no flag changes.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { requireDatabase } from "./charging-status-fixture.js";
import { rerunIsNoop } from "./domain-db.js";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];
const FILE = "0461_retention_says_what_it_does.sql";
requireDatabase(url, "0461 retention texts", "0461");

type Row = { schema_name: string; table_name: string; keep_days: number; archive: boolean; reason: string };
const ROWS = "select schema_name, table_name, keep_days, archive, reason from public.partition_retention order by 1, 2";
const TEXTS = `select a.attname as at, col_description(a.attrelid, a.attnum) as says from pg_attribute a
   where a.attrelid = 'public.partition_retention'::regclass and a.attname in ('keep_days', 'archive')
  union all select 'table', obj_description('public.partition_retention'::regclass, 'pg_class') order by 1`;
const LEDGER = "select obj_description('public.partition_archives'::regclass, 'pg_class') as says";
const COLD = /cold store|dumped to|verified|not read by/i;

describe.skipIf(url === undefined)("0461 retention texts", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "retain0461");

  it("no reason and no comment promises a dump; the reasons of the archive tables say what happens at the end of the window or why it is so long", async () => {
    const rows = (await t.pool.query<Row>(ROWS)).rows;
    const said = Object.fromEntries(rows.filter((r) => r.archive).map((r) => [`${r.schema_name}.${r.table_name}`, r.reason]));
    expect(Object.keys(said)).toHaveLength(14);
    for (const [name, reason] of Object.entries(said)) expect(reason, name).toMatch(/\d days, (?:because .+|(?:.+, )?then dropped)$/);
    expect(said["public.fuel_prices"]).toBe("28 days, the fuel sample's history window, then dropped");
    expect(said["public.parking_occupancy"]).toBe("14 days, because an occupancy feed offers each observation once");
    const texts = (await t.pool.query<{ at: string; says: string }>(TEXTS)).rows;
    expect(texts.map((x) => x.at)).toEqual(["archive", "keep_days", "table"]);
    for (const s of [...rows.map((r) => r.reason), ...texts.map((x) => x.says)]) expect(s).not.toMatch(COLD);
    expect(texts[0]?.says).toMatch(/^Protects nothing: a day is dropped without a dump either way\./);
  });

  it("keep_days is a least time, and says which table is kept longer; partition_archives is a ledger retain does not ask", async () => {
    const kept = (await t.pool.query<{ at: string; says: string }>(TEXTS)).rows.find((x) => x.at === "keep_days")?.says;
    expect(kept).toMatch(/^How many days are kept, at least;/);
    expect(kept).toContain("The days of road_event_ticks are kept longer where the facts of an enabled source ask for it");
    const ledger = (await t.pool.query<{ says: string }>(LEDGER)).rows[0]?.says;
    expect(ledger).toMatch(/^The ledger of the dumps of day partitions taken until the archive ended/);
    expect(ledger).toContain("`partitions retain` does not ask it");
    expect(ledger).not.toMatch(/written before the partition is detached|for the next pass/i);
  });

  it("the way back in the file's head restores each text as it was and moves no window; the file applied after it gives this head's texts again", async () => {
    const sql = readFileSync(new URL(`../db/migrations/${FILE}`, import.meta.url), "utf8");
    const back = [...sql.slice(sql.indexOf("-- rollback:")).matchAll(/^-- {3}(.*)$/gmu)].map((m) => m[1] ?? "").filter((l) => !/^(?:begin;|commit;)/u.test(l));
    expect(back).toHaveLength(6);
    const released = ["0299_domain_parking.sql", "0305_tick_brin_and_public_retention.sql", "0408_domain_traffic_flow.sql"].map((f) => readFileSync(new URL(`../db/migrations/${f}`, import.meta.url), "utf8")).join("\n");
    const first = readFileSync(new URL("../db/migrations/0296_domain_charging_point_status_hydrogen_stations.sql", import.meta.url), "utf8");
    const quoted = (s: string): string => `'${s.replaceAll("'", "''")}'`;
    await t.planted(async (c) => {
      const head = [(await c.query<Row>(ROWS)).rows, (await c.query(TEXTS)).rows, (await c.query(LEDGER)).rows];
      for (const l of back) await c.query(l);
      const was = (await c.query<Row>(ROWS)).rows;
      const windows = (rows: readonly Row[]): unknown[] => rows.map((r) => ({ ...r, reason: null }));
      expect(windows(was)).toEqual(windows(head[0] as Row[]));
      for (const r of was.filter((x) => x.archive)) expect(released, `${r.schema_name}.${r.table_name}`).toContain(quoted(r.reason));
      for (const x of (await c.query<{ says: string }>(TEXTS)).rows) expect(first).toContain(`is ${quoted(x.says)};`);
      const carried = readFileSync(new URL("../db/migrations/0303_carried_comments.sql", import.meta.url), "utf8");
      expect(carried).toContain(`COMMENT ON TABLE public.partition_archives IS ${quoted((await c.query<{ says: string }>(LEDGER)).rows[0]?.says ?? "none")};`);
      expect((await c.query("select 1 from schema_migrations where version = 461")).rowCount).toBe(0);
      await c.query(sql);
      expect([(await c.query(ROWS)).rows, (await c.query(TEXTS)).rows, (await c.query(LEDGER)).rows]).toEqual(head);
    });
    await rerunIsNoop(t, FILE, ROWS);
  });
});
