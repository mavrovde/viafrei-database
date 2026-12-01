/**
 * 0369: api_reader reads the statement statistics through the function
 * pg_stat_statements(boolean), and no more of the extension than PUBLIC holds.
 *
 *  - api_reader may execute the function; calling it as itself is never a
 *    privilege refusal (where the library is not preloaded, as on a test
 *    server, the extension itself refuses with 55000);
 *  - the views and the info view stay revoked from it, and it may run no
 *    reset function (the info function, a count of evictions, stays as the
 *    extension made it, executable by PUBLIC);
 *  - no other reader role is granted the function, and api_reader is no
 *    member of pg_read_all_stats;
 *  - the file applied again, its ledger row deleted, is a no-op.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { describe, expect, it } from "vitest";
import { READERS, refusal } from "./domain-db.js";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0369 api_reader statement statistics", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0369 test did not run");
    });
  });
}

const FILE = "0369_api_reader_statement_statistics.sql";
const FN = "public.pg_stat_statements(boolean)";

describe.skipIf(url === undefined)("0369 api_reader statement statistics", () => {
  const { t, service } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "pgss0369");

  /** Whether role may execute fn. */
  const may = async (role: string, fn = FN): Promise<boolean> =>
    (await t.pool.query<{ ok: boolean }>("select has_function_privilege($1, $2, 'EXECUTE') ok", [role, fn])).rows[0]?.ok ?? false;

  it("api_reader may execute the function, and calling it as itself is never refused for privilege", async () => {
    expect(await may("api_reader")).toBe(true);
    const r = await t.planted(async (c) => {
      await c.query("set local role api_reader");
      return refusal(
        c.query(
          `select s.queryid, s.calls, s.plans from public.pg_stat_statements(false) s
            where s.userid = (select oid from pg_roles where rolname = current_user) and s.toplevel limit 1`,
        ),
      );
    });
    // Answered (the library preloaded), or refused by the extension because
    // it is not: never 42501.
    if (r !== null) expect(r.code).toBe("55000");
  });

  it("the views stay revoked from it, it may run no reset function, and no other reader holds the function", async () => {
    for (const view of ["public.pg_stat_statements", "public.pg_stat_statements_info"]) {
      const v = await t.pool.query<{ ok: boolean }>("select has_table_privilege('api_reader', $1, 'SELECT') ok", [view]);
      expect(v.rows[0]?.ok, view).toBe(false);
    }
    const fns = await t.pool.query<{ f: string; ok: boolean }>(
      `select p.oid::regprocedure::text f, has_function_privilege('api_reader', p.oid, 'EXECUTE') ok
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname like 'pg_stat_statements%' order by 1`,
    );
    const runs = fns.rows.filter((r) => r.ok).map((r) => r.f);
    expect(runs).toEqual(["pg_stat_statements(boolean)", "pg_stat_statements_info()"]);
    expect(fns.rows.some((r) => r.f.startsWith("pg_stat_statements_reset"))).toBe(true);
    for (const role of READERS) expect(await may(role), role).toBe(false);
    const stats = await t.pool.query<{ ok: boolean }>("select pg_has_role('api_reader', 'pg_read_all_stats', 'MEMBER') ok");
    expect(stats.rows[0]?.ok).toBe(false);
  });

  it("applied again, its ledger row deleted, applies that file alone and changes nothing", async () => {
    await t.pool.query("delete from schema_migrations where version = 369");
    const run = await service().migrate("cli");
    expect(run.ok, run.lines.join("\n")).toBe(true);
    expect(run.lines.filter((l) => l.startsWith("applying")).map((l) => l.split(" ")[1])).toEqual([FILE]);
    expect(await may("api_reader")).toBe(true);
  });
});
