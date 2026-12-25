/**
 * 0345: api_reader reads the relations behind MCP answers viafrei-api
 * reproduces, each by name. The view weather_warnings_en_live and the function
 * weather_warning_english(bigint), the seventh and the eighth, went with 0452.
 *
 *  - SELECT on the six public relations, each present; nothing more on them;
 *  - api_reader reads every one as itself;
 *  - the domains.* tables of the same names, the table under the
 *    owner-rights view (vbn_siri_et_calls), the live German warnings and the partitions of
 *    the two day-partitioned delay tables stay unreadable to it;
 *  - its grants on them, applied again, change nothing.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { REPO } from "./helpers.js";
import { API_READER_0345, API_READER_0396 } from "./api-reader-base.js";
import { refusal } from "./domain-db.js";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0345 api_reader parity grants", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0345 test did not run");
    });
  });
}

const GRANTS = readFileSync(join(REPO, "db", "migrations", "0345_api_reader_parity_grants.sql"), "utf8").split("\n").filter((l) => l.startsWith("grant ") && !l.includes("weather_warning"));
const PRIVS = ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"];
/**
 * What api_reader must still not read after 0345: the domains twins, the table under its view, the live German warnings.
 * The one exception is 0396's: it grants api_reader domains.weather_warnings_en (API_READER_0396, proved by
 * test/weather-domains-api-read-0396), so that twin is named here and left out by name.
 */
const FORBIDDEN_AT_0345: readonly string[] = [
  "domains.road_weather_forecast",
  "domains.weather_warnings_en",
  "public.vbn_siri_et_calls",
  "public.weather_warnings_live",
];
const FORBIDDEN: readonly string[] = FORBIDDEN_AT_0345.filter((n) => !API_READER_0396.includes(n));
const EXPECTED = API_READER_0345.map((n) => `${n} SELECT`).sort((a, b) => a.localeCompare(b));

describe.skipIf(url === undefined)("0345 api_reader parity grants", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "parity0345");

  const as = async <R>(fn: (c: pg.PoolClient) => Promise<R>): Promise<R> =>
    t.planted(async (c) => {
      await c.query("set local role api_reader");
      return fn(c);
    });

  /** api_reader's privileges on each relation, as one sorted list. */
  const held = async (): Promise<string[]> => {
    const r = await t.pool.query<{ s: string }>(
      `select x.n || ' ' || p as s from unnest($1::text[]) x(n) cross join unnest($2::text[]) p where has_table_privilege('api_reader', x.n, p)`,
      [API_READER_0345, PRIVS],
    );
    return r.rows.map((x) => x.s).sort((a, b) => a.localeCompare(b));
  };

  it("names six relations, every one present", async () => {
    expect(API_READER_0345).toHaveLength(6);
    const r = await t.pool.query<{ n: string }>("select x.n from unnest($1::text[]) x(n) where to_regclass(x.n) is null", [API_READER_0345]);
    expect(r.rows).toEqual([]);
  });

  it("api_reader holds SELECT on each relation, and nothing more on them", async () => {
    expect(await held()).toEqual(EXPECTED);
  });

  it("api_reader reads every one of them, as itself", async () => {
    const failed: string[] = [];
    for (const n of API_READER_0345) {
      try {
        await as((c) => c.query(`select 1 from ${n} limit 0`));
      } catch (e) {
        failed.push(`${n}: ${(e as Error).message}`);
      }
    }
    expect(failed).toEqual([]);
  });

  it("api_reader still cannot read the domains twins, the table under its view, the live German warnings, nor a partition of the delay ticks", async () => {
    const missing = await t.pool.query<{ n: string }>("select x.n from unnest($1::text[]) x(n) where to_regclass(x.n) is null", [FORBIDDEN]);
    expect(missing.rows).toEqual([]);
    for (const n of FORBIDDEN) {
      expect(await refusal(as((c) => c.query(`select 1 from ${n} limit 0`))), n).toMatchObject({ code: "42501" });
    }
    const parts = await t.pool.query<{ p: string }>(
      "select inhrelid::regclass::text as p from pg_inherits where inhparent in ('public.vbb_transit_delays'::regclass, 'public.vrn_transit_delays'::regclass)",
    );
    expect(parts.rows.length).toBeGreaterThan(0);
    for (const { p } of parts.rows) expect(await refusal(as((c) => c.query(`select 1 from ${p} limit 0`))), p).toMatchObject({ code: "42501" });
  });

  it("its grants on them, applied again, change nothing", async () => {
    expect(GRANTS).toHaveLength(API_READER_0345.length);
    const acl = async (): Promise<unknown[]> => (await t.pool.query<{ n: string; a: string | null }>("select x.n, (select relacl::text from pg_class where oid = x.n::regclass) as a from unnest($1::text[]) x(n) order by 1", [API_READER_0345])).rows;
    const before = await acl();
    await t.pool.query(GRANTS.join("\n"));
    expect(await acl()).toEqual(before);
    expect(await held()).toEqual(EXPECTED);
  });
});
