/**
 * 0412: viafrei-api reads the city roadworks viafrei-ingestor writes (domains.road_works).
 *
 *  - api_reader selects the table as itself (its read policy is every role's) and writes it not; no other reader gains it;
 *  - api_reader selects the source catalogue as a whole table (which source is on, its cadence) and writes it not; no column grant;
 *  - the API's read around a point takes an index of the geometry, with no index of its own;
 *  - the file applied again changes nothing.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { describe, expect, it } from "vitest";
import { requireDatabase } from "./charging-status-fixture.js";
import { READERS, refusal, rerunIsNoop } from "./domain-db.js";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];
requireDatabase(url, "0412 road works API read", "0412");

const FILE = "0412_road_works_api_read.sql";
const WORKS = "domains.road_works";
const SOURCE = "bochum-baustellen";
/** Each table privilege api_reader holds on the two tables, and each column grant of the catalogue (none: a whole-table read). */
const ACL = `select t.k || ' ' || p.p as g from (values ('works', '${WORKS}'), ('catalogue', 'public.feed_catalog')) t(k, rel)
    cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p(p)
   where has_table_privilege('api_reader', t.rel, p.p)
  union all
  select 'column ' || a.attname from pg_attribute a
   where a.attrelid = 'public.feed_catalog'::regclass and a.attnum > 0 and not a.attisdropped and a.attacl is not null
  order by 1`;
const HELD = ["catalogue SELECT", "works SELECT"];

describe.skipIf(url === undefined)("0412 road works API read", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "rw0412");

  it("api_reader selects the works and the catalogue as whole tables, and no more; no other reader gains the works", async () => {
    expect((await t.pool.query<{ g: string }>(ACL)).rows.map((x) => x.g)).toEqual(HELD);
    for (const role of READERS) {
      expect((await t.pool.query("select has_table_privilege($1, $2, 'SELECT') ok", [role, WORKS])).rows, role).toEqual([{ ok: false }]);
    }
  });

  it("api_reader reads every source's works as itself, sees which source is on, and writes nothing", async () => {
    const read = await t.planted(async (c) => {
      await c.query(`insert into ${WORKS} (source_id, external_id, title, geom)
        values ($1, '1/2026:1:1', 'Leitungsarbeiten', st_setsrid(st_makepoint(7.2, 51.5), 4326)),
               ('rostock-baustellen', 'a', 'Leitungsarbeiten', st_setsrid(st_makepoint(12.1, 54.1), 4326))`, [SOURCE]);
      await c.query(`insert into public.feed_catalog (feed_key, provider, display_name, licence_id, enabled) values ($1, 'test', 'Test', 'cc0-1.0', false)`, [SOURCE]);
      await c.query("set local role api_reader");
      const works = (await c.query<{ s: string }>(`select source_id s from ${WORKS} order by 1`)).rows.map((x) => x.s);
      const on = (await c.query("select enabled, cadence_s is not distinct from cadence_s as cadence from public.feed_catalog where feed_key = $1", [SOURCE])).rows;
      await c.query("savepoint s");
      const label = await refusal(c.query("update public.feed_catalog set enabled = true where feed_key = $1", [SOURCE]));
      await c.query("rollback to savepoint s");
      const insert = await refusal(c.query(`insert into ${WORKS} (source_id, external_id, title) values ($1, 'b', 'x')`, [SOURCE]));
      return { works, on, label: label?.code, insert: insert?.code };
    });
    expect(read).toEqual({ works: [SOURCE, "rostock-baustellen"], on: [{ enabled: false, cadence: true }], label: "42501", insert: "42501" });
  });

  it("the works around a point are read by an index of their geometry", async () => {
    const plan = await t.planted(async (c) => {
      await c.query(`insert into ${WORKS} (source_id, external_id, title, geom)
        select $1, 'w' || g, 'Leitungsarbeiten', st_setsrid(st_makepoint(6 + (g % 90) * 0.1, 47.5 + (g / 90) * 0.2), 4326) from generate_series(1, 3000) g`, [SOURCE]);
      await c.query(`analyse ${WORKS}`);
      return JSON.stringify(
        (
          await c.query(`explain (format json) select w.external_id from ${WORKS} w
             where w.closed_at is null and w.geom && st_expand(st_setsrid(st_makepoint(7.2, 51.5), 4326), 0.05)`)
        ).rows,
      );
    });
    expect(plan).toMatch(/"road_works_(geom|anchor)"/);
    expect(plan).not.toContain("Seq Scan");
  });

  it("applied again, changes nothing", async () => {
    await rerunIsNoop(t, FILE, ACL);
  });
});
