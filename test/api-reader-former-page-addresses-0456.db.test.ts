/**
 * 0456: api_reader reads the former page addresses of the charging sites; since 0457 those of the fuel stations too.
 *
 *  - it reads the rows as itself, the fuel rows by 0457's policy;
 *  - the owner, who writes the table, is under no policy;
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

  it("api_reader reads the rows a former address belonged to", async () => {
    await t.planted(async (c) => {
      await c.query(
        `insert into public.energy_page_slug_history (kind, slug, source_feed, item_id, retired_at)
         values ('charging', 'old-charging-street-1', 'made_up_feed', 'site-1', now()), ('fuel', 'old-fuel-street-1', '', 'station-1', now())`,
      );
      const both = "select kind, source_feed, item_id from public.energy_page_slug_history where slug like 'old-%-street-1' order by kind";
      expect((await c.query(both)).rowCount).toBe(2);
      await c.query("set local role api_reader");
      expect((await c.query(both)).rows).toEqual([
        { kind: "charging", source_feed: "made_up_feed", item_id: "site-1" },
        { kind: "fuel", source_feed: "", item_id: "station-1" },
      ]);
      // It narrows what the other policy lets through, and lets nothing through itself.
      const narrows = "select polpermissive p from pg_policy where polname = 'energy_page_slug_history_api_charging_only' and polrelid = 'public.energy_page_slug_history'::regclass";
      expect((await c.query(narrows)).rows).toEqual([{ p: false }]);
      // Since 0457 the policies let every kind of today through, so the rows alone no longer show that the policies are in force.
      const secured = "select relrowsecurity s from pg_class where oid = 'public.energy_page_slug_history'::regclass";
      expect((await c.query(secured)).rows).toEqual([{ s: true }]);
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
    await rerunIsNoop(t, "0456_api_reader_former_page_addresses.sql", "select c.relacl::text, c.relrowsecurity, c.relforcerowsecurity, (select string_agg(p.polname, ' ' order by p.polname) from pg_policy p where p.polrelid = c.oid) policies from pg_class c where c.oid = 'public.energy_page_slug_history'::regclass");
  });
});
