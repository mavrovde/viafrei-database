/**
 * 0452: the old tables of the English weather warnings and of one source's check are gone, with what stood on them.
 *
 *  - none of the five objects is left; the tables of the domain and public.weather_warnings are;
 *  - no function or view names one of them any more;
 *  - the file run again changes nothing, and it stops, dropping nothing, while something stands on a table.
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

const url = process.env["TEST_DATABASE_URL"];
requireDatabase(url, "0452 unread source tables", "0452");
const FILE = readFileSync(join(REPO, "db", "migrations", "0452_drop_unread_source_tables.sql"), "utf8");
const TABLES = ["public.parkapi_stray_latch", "public.weather_warnings_en"];
const GONE = [...TABLES, "public.weather_warnings_area_live", "public.weather_warnings_en_live"];
const KEPT = ["domains.weather_warnings", "domains.weather_warnings_en", "public.weather_warnings", "public.weather_warnings_live"];

describe.skipIf(url === undefined)("0452 unread source tables", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "unread0452");

  it("the tables, their views and the function are gone, the warnings of the domain are not", async () => {
    const r = await t.pool.query<{ n: string }>("select n from unnest($1::text[]) n where to_regclass(n) is not null", [[...GONE, ...KEPT]]);
    expect(r.rows.map((x) => x.n).sort()).toEqual(KEPT);
    expect((await t.pool.query("select to_regproc('public.weather_warning_english') is null as gone")).rows).toEqual([{ gone: true }]);
  });

  it("no function or view names one of them", async () => {
    const r = await t.pool.query("select f from (select oid::regprocedure::text f, prosrc d from pg_proc union all select schemaname || '.' || viewname, definition from pg_views) x where d ~ '(^|[^.a-z_])(public\\.)?(weather_warnings_en|weather_warning_english|weather_warnings_area_live|parkapi_stray_latch)'");
    expect(r.rows).toEqual([]);
  });

  it("run again changes nothing; it stops while something stands on a table", async () => {
    await t.planted(async (c) => {
      await c.query(FILE);
      for (const table of TABLES) {
        await c.query("savepoint s");
        await c.query(`create table ${table} (id int); create view public.stands_on_it as select id from ${table}`);
        await c.query("savepoint planted");
        await expect(c.query(FILE), table).rejects.toMatchObject({ code: "2BP01" });
        await c.query("rollback to savepoint planted");
        await c.query("drop view public.stands_on_it");
        await c.query(FILE);
        expect((await c.query("select to_regclass($1) is null as gone", [table])).rows, table).toEqual([{ gone: true }]);
        await c.query("rollback to savepoint s");
      }
    });
  });
});
