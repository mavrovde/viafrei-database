/**
 * 0456: api_reader reads the former page addresses of the charging sites and the fuel stations.
 *
 *  - it reads the rows of both kinds, as itself;
 *  - it writes none, and no other reader role gains the table;
 *  - the file applied again, its ledger row deleted, is a no-op.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { describe, expect, it } from "vitest";
import { API_READER_0456 } from "./api-reader-base.js";
import { requireDatabase } from "./charging-status-fixture.js";
import { READERS, rerunIsNoop } from "./domain-db.js";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];
requireDatabase(url, "0456 former page addresses", "0456");

describe.skipIf(url === undefined)("0456 former page addresses", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "addresses0456");

  it("api_reader reads the row a former address belonged to, of either kind", async () => {
    await t.planted(async (c) => {
      await c.query(
        `insert into public.energy_page_slug_history (kind, slug, source_feed, item_id)
         values ('charging', 'old-charging-street-1', 'made_up_feed', 'site-1'), ('fuel', 'old-fuel-street-1', '', 'station-1')`,
      );
      await c.query("set local role api_reader");
      const read = await c.query("select kind, source_feed, item_id from public.energy_page_slug_history where slug like 'old-%-street-1' order by kind");
      expect(read.rows).toEqual([
        { kind: "charging", source_feed: "made_up_feed", item_id: "site-1" },
        { kind: "fuel", source_feed: "", item_id: "station-1" },
      ]);
    });
  });

  it("api_reader selects and does nothing else to it; no other reader gains it", async () => {
    const held = await t.pool.query<{ g: string }>(
      `select r || ' ' || p as g from unnest($1::text[]) r
        cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p
       where has_table_privilege(r, $2, p) order by 1`,
      [["api_reader", ...READERS], API_READER_0456[0]],
    );
    expect(held.rows.map((x) => x.g)).toEqual(["api_reader SELECT"]);
  });

  it("applied again, changes nothing", async () => {
    await rerunIsNoop(t, "0456_api_reader_former_page_addresses.sql", "select c.relacl::text from pg_class c where c.oid = 'public.energy_page_slug_history'::regclass");
  });
});
