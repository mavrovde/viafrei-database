/**
 * 0457: the addresses of motorway exits and stops beside those of charging sites and fuel stations.
 *
 *  - both tables take the two new kinds and refuse any other;
 *  - an address has its kind's shape, and the rule of the old kinds is unchanged;
 *  - api_reader reads the earlier addresses of the four kinds, and still writes none; of the page lists it still reads the
 *    charging rows alone;
 *  - a closed object's last address stays readable after its current row is gone;
 *  - the earlier addresses of one object are read from an index, the newest first, and the way back drops it;
 *  - the file applied again, its ledger row deleted, is a no-op.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { requireDatabase } from "./charging-status-fixture.js";
import { rerunIsNoop } from "./domain-db.js";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];
requireDatabase(url, "0457 page addresses of exits and stops", "0457");

const CURRENT = "insert into public.energy_page_slugs (kind, source_feed, item_id, slug, assigned_at) values ($1, $2, $3, $4, now())";
const FORMER = "insert into public.energy_page_slug_history (kind, source_feed, item_id, slug, retired_at) values ($1, $2, $3, $4, now())";

/** The constraint that refuses the insert, or null when it is taken; the insert is undone either way. */
async function refusedBy(c: pg.ClientBase, sql: string, values: readonly string[]): Promise<string | null> {
  await c.query("savepoint one");
  try {
    await c.query(sql, [...values]);
    return null;
  } catch (e) {
    return (e as { constraint?: string }).constraint ?? String(e);
  } finally {
    await c.query("rollback to savepoint one");
  }
}

describe.skipIf(url === undefined)("0457 page addresses of exits and stops", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "addresses0457");

  it("an address has the shape of its kind", async () => {
    const shape = "energy_page_slugs_slug_check";
    await t.planted(async (c) => {
      for (const [kind, slug, by] of [
        ["exit", "a7/exit-138-nesselwang", null],
        ["exit", "a995/exit-hamburg-elbinsel", null],
        ["exit", "exit-138-nesselwang", shape],
        ["exit", "a7/nesselwang", shape],
        ["exit", "b7/exit-138-nesselwang", shape],
        ["exit", `a7/exit-${"x".repeat(82)}`, null],
        ["exit", `a7/exit-${"x".repeat(83)}`, shape],
        ["stop", "de-05315-11212", null],
        ["stop", `de-05315-A_b.${"x".repeat(56)}`, null],
        ["stop", `de-05315-${"x".repeat(61)}`, shape],
        ["stop", "de-0531-11212", shape],
        ["charging", "made-up-operator-town-street-1", null],
        ["charging", "x".repeat(80), null],
        ["charging", "x".repeat(81), shape],
        ["charging", "made-up-12345", shape],
        ["charging", "a7/exit-138-nesselwang", shape],
      ] as const) {
        expect(await refusedBy(c, CURRENT, [kind, "made_up_feed", "item-1", slug]), `${kind} ${slug}`).toBe(by);
      }
    });
  });

  it("both tables take the four kinds and no fifth", async () => {
    await t.planted(async (c) => {
      const slugs = { charging: "made-up-1", fuel: "made-up-1", exit: "a7/exit-1-made-up", stop: "de-05315-1" };
      for (const [kind, slug] of Object.entries(slugs)) {
        const values = [kind, kind === "fuel" ? "" : "made_up_feed", "item-1", slug];
        expect(await refusedBy(c, CURRENT, values), kind).toBeNull();
        expect(await refusedBy(c, FORMER, values), kind).toBeNull();
      }
      const fifth = ["place", "made_up_feed", "item-1", "made-up-1"];
      expect(await refusedBy(c, FORMER, fifth)).toBe("energy_page_slug_history_kind_check");
      expect(await refusedBy(c, CURRENT, fifth)).toBe("energy_page_slugs_kind_check");
    });
  });

  it("api_reader reads the earlier addresses of the four kinds, a closed object's last one too, and writes none", async () => {
    await t.planted(async (c) => {
      await c.query(CURRENT, ["charging", "made_up_feed", "site-1", "made-up-closed"]);
      await c.query(
        `with gone as (delete from public.energy_page_slugs where kind = 'charging' and source_feed = 'made_up_feed' and item_id = 'site-1' returning kind, slug, source_feed, item_id)
         insert into public.energy_page_slug_history (kind, slug, source_feed, item_id, retired_at) select kind, slug, source_feed, item_id, now() from gone`,
      );
      await c.query(FORMER, ["fuel", "", "station-1", "made-up-fuel"]);
      await c.query(FORMER, ["exit", "made_up_feed", "exit-1", "a7/exit-1-made-up"]);
      await c.query(FORMER, ["stop", "made_up_feed", "stop-1", "de-05315-1"]);
      await c.query("set local role api_reader");
      const read = await c.query("select kind, slug, item_id from public.energy_page_slug_history order by kind");
      expect(read.rows).toEqual([
        { kind: "charging", slug: "made-up-closed", item_id: "site-1" },
        { kind: "exit", slug: "a7/exit-1-made-up", item_id: "exit-1" },
        { kind: "fuel", slug: "made-up-fuel", item_id: "station-1" },
        { kind: "stop", slug: "de-05315-1", item_id: "stop-1" },
      ]);
      await expect(c.query(FORMER, ["exit", "made_up_feed", "exit-2", "a7/exit-2-made-up"])).rejects.toMatchObject({ code: "42501" });
    });
  });

  it("the page lists stay closed to api_reader but for their charging rows, and a kind added later to the history too", async () => {
    await t.planted(async (c) => {
      const said = await c.query<{ t: string; q: string }>(
        `select tablename t, qual q from pg_policies where schemaname = 'public' and permissive = 'RESTRICTIVE' and 'api_reader' = any(roles)
            and tablename in ('energy_page_keys', 'energy_page_key_heads') order by 1`,
      );
      expect(said.rows).toEqual([
        { t: "energy_page_key_heads", q: "(kind = 'charging'::text)" },
        { t: "energy_page_keys", q: "(kind = 'charging'::text)" },
      ]);
      await c.query("alter table public.energy_page_slug_history drop constraint energy_page_slug_history_kind_check");
      await c.query(FORMER, ["later", "made_up_feed", "later-1", "made-up-later"]);
      await c.query("set local role api_reader");
      expect((await c.query("select 1 from public.energy_page_slug_history where slug = 'made-up-later'")).rowCount).toBe(0);
    });
  });

  it("the last address of an object is one index entry, without a sort", async () => {
    await t.planted(async (c) => {
      await c.query(
        `insert into public.energy_page_slug_history (kind, source_feed, item_id, slug, retired_at)
         select 'charging', 'made_up_feed', 'site-' || g, 'made-up-' || g, now() - g * interval '1 minute' from generate_series(1, 5000) g`,
      );
      await c.query("analyze public.energy_page_slug_history");
      const plan = await c.query<{ "QUERY PLAN": string }>(
        "explain select slug from public.energy_page_slug_history where kind = 'charging' and source_feed = 'made_up_feed' and item_id = 'site-7' order by retired_at desc limit 1",
      );
      const said = plan.rows.map((r) => r["QUERY PLAN"]).join("\n");
      expect(said).toContain("Index Scan using energy_page_slug_history_item");
      expect(said).not.toContain("Sort");
    });
  });

  it("the way back in the file's head restores what 0456 left", async () => {
    const { readFileSync } = await import("node:fs");
    const head = readFileSync(new URL("../db/migrations/0457_page_addresses_of_exits_and_stops.sql", import.meta.url), "utf8");
    const back = [...head.slice(head.indexOf("-- rollback:"), head.indexOf("set local lock_timeout = '1500ms';\n\nalter")).matchAll(/^-- {3}(.*)$/gmu)].map((m) => m[1] ?? "").filter((l) => !/^(?:begin;|commit;)/u.test(l));
    expect(back.length).toBeGreaterThan(5);
    await t.planted(async (c) => {
      await c.query(back.join("\n"));
      const left = await c.query<{ checks: string; policy: string; idx: string | null; ledger: number }>(
        `select (select string_agg(pg_get_constraintdef(oid), ' ' order by conname) from pg_constraint where conname like 'energy_page_slug%kind_check') checks,
                (select pg_get_expr(polqual, polrelid) from pg_policy where polname = 'energy_page_slug_history_api_charging_only') policy,
                to_regclass('public.energy_page_slug_history_item')::text idx, (select count(*)::int from schema_migrations where version = 457) ledger`,
      );
      expect(left.rows[0]?.checks).not.toContain("exit");
      expect(left.rows[0]).toMatchObject({ policy: "(kind = 'charging'::text)", idx: null, ledger: 0 });
    });
  });

  it("applied again, changes nothing", async () => {
    await rerunIsNoop(
      t,
      "0457_page_addresses_of_exits_and_stops.sql",
      `select c.relname, obj_description(c.oid, 'pg_class') told,
              (select string_agg(k.conname || ' ' || pg_get_constraintdef(k.oid), ' ' order by k.conname) from pg_constraint k where k.conrelid = c.oid) checks,
              (select string_agg(p.polname || ' ' || pg_get_expr(p.polqual, p.polrelid), ' ' order by p.polname) from pg_policy p where p.polrelid = c.oid) policies
         from pg_class c where c.oid in ('public.energy_page_slugs'::regclass, 'public.energy_page_slug_history'::regclass) order by 1`,
    );
  });
});
