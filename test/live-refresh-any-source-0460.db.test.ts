/**
 * 0460: a refresh request of any live source, and what the subject of a request can never hold, whatever its source: a decimal
 * point, a comma, a blank, a second value beside the public id. The two sources of 0315 keep their stricter checks
 * (test/live-refresh.db.test.ts).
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
const FILE = "0460_refresh_requests_of_any_live_source.sql";
requireDatabase(url, "0460 refresh requests of any live source", "0460");

/** "ok", or the check that refused the request; its effect is undone. */
async function asked(c: pg.PoolClient, source: string, subject: unknown, key: string): Promise<string> {
  await c.query("savepoint t");
  const s = await c.query("insert into live.refresh_requests (source, subject, subject_key, requested_by) values ($1, $2::jsonb, $3, 'site')", [source, JSON.stringify(subject), key]).then(
    () => "ok",
    (e: unknown) => (e as { constraint?: string }).constraint ?? String(e),
  );
  await c.query("rollback to savepoint t");
  return s;
}
const SHAPE = "refresh_requests_public_subject";
/** What the table and its subject say of themselves. */
const SAYS = `select obj_description('live.refresh_requests'::regclass, 'pg_class') as "table",
  col_description('live.refresh_requests'::regclass, (select attnum from pg_attribute where attrelid = 'live.refresh_requests'::regclass and attname = 'subject')) as subject`;
const HELD = "select conname, pg_get_constraintdef(oid) as def, convalidated from pg_constraint where conrelid = 'live.refresh_requests'::regclass and contype = 'c' order by 1";

describe.skipIf(url === undefined)("0460 refresh requests of any live source", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "refresh0460");

  it("a source no migration has heard of is asked about a public id", async () => {
    await t.planted(async (c) => {
      await c.query("set local role api_access");
      for (const id of ["DE:ABC:E123-4", "station_77", "8000261", "x".repeat(64)]) expect(await asked(c, "car-parks-de", { site: id }, id), id).toBe("ok");
      expect(await asked(c, `a${"b".repeat(63)}`, { s: "1" }, "1")).toBe("ok");
    });
  });

  it("no subject holds a decimal point, a comma, a blank or a second value beside the id, whatever its source", async () => {
    await t.planted(async (c) => {
      const one = (key: string): Promise<string> => asked(c, "car-parks-de", { at: key }, key);
      for (const key of ["48.137,11.575", "48.137_11.575", "pt:48-137_11-575", "PT:1", "cell:48135:true", "München Hbf", "Marienplatz 1", "a b", "", "x".repeat(65), "a\nb"]) expect([SHAPE, "refresh_requests_subject_key_check"], key).toContain(await one(key));
      const x = "id-1";
      for (const subject of [{ at: x, near: "48.1,11.5" }, { at: x, snap: true }, { at: x, again: x }, {}, { at: "id-2" }, { at: { id: x } }, { at: [x] }, { at: null }, { "48.137,11.575": x }, { "at home": x }, { [`a${"b".repeat(32)}`]: x }, [x], x, 1]) expect(await asked(c, "car-parks-de", subject, x), JSON.stringify(subject)).toBe(SHAPE);
      expect(await asked(c, "car-parks-de", { at: 8000261 }, "8000261")).toBe(SHAPE);
    });
  });

  it("a source is written as an id", async () => {
    await t.planted(async (c) => {
      for (const source of ["", "Car-parks", "1x", "-x", "a b", "a_b", "a\nb", `a${"b".repeat(64)}`]) expect(await asked(c, source, { s: "1" }, "1"), source).toBe("refresh_requests_source_check");
    });
  });

  it("the two sources of 0315 keep their own checks", async () => {
    await t.planted(async (c) => {
      expect(await asked(c, "fuel-prices-de", { at: "ags:09162000" }, "ags:09162000")).toBe("ok");
      expect(await asked(c, "fuel-prices-de", { at: "station-1" }, "station-1")).toBe("refresh_requests_fuel_subject");
      expect(await asked(c, "fuel-prices-de", { ags: "ags:09162000" }, "ags:09162000")).toBe("refresh_requests_fuel_subject");
      expect(await asked(c, "train-board-de", { eva: "8000261" }, "8000261")).toBe("ok");
      expect(await asked(c, "train-board-de", { eva: "80002x7" }, "80002x7")).toBe("refresh_requests_train_board_subject");
    });
  });

  it("the table and its subject promise no more than the check holds, and name who holds the rest", async () => {
    const said = (await t.pool.query<{ table: string; subject: string }>(SAYS)).rows[0];
    for (const x of [said?.table, said?.subject]) {
      expect(x).toMatch(/registry/);
      expect(x).toMatch(/the API/);
      expect(x).not.toMatch(/Holds public ids only|never a position/);
    }
  });

  it("the way back in the file's head puts the list of two sources back; the file applied again is a no-op", async () => {
    const sql = readFileSync(new URL(`../db/migrations/${FILE}`, import.meta.url), "utf8");
    const back = [...sql.slice(sql.indexOf("-- rollback:")).matchAll(/^-- {3}(.*)$/gmu)].map((m) => m[1] ?? "").filter((l) => !/^(?:begin;|commit;)/u.test(l));
    expect(back).toHaveLength(5);
    await t.planted(async (c) => {
      for (const l of back) await c.query(l);
      const { rows } = await c.query<{ conname: string; def: string }>(HELD);
      expect(rows.map((r) => r.conname)).not.toContain(SHAPE);
      expect(rows.find((r) => r.conname === "refresh_requests_source_check")?.def).toBe("CHECK ((source = ANY (ARRAY['fuel-prices-de'::text, 'train-board-de'::text])))");
      const old = readFileSync(new URL("../db/migrations/0315_live_refresh_requests.sql", import.meta.url), "utf8");
      const said = (await c.query<{ table: string; subject: string }>(SAYS)).rows[0];
      for (const x of [said?.table, said?.subject]) expect(old).toContain(`is '${x ?? "none"}';`);
      expect((await c.query("select 1 from schema_migrations where version = 460")).rowCount).toBe(0);
    });
    await rerunIsNoop(t, FILE, HELD);
  });
});
