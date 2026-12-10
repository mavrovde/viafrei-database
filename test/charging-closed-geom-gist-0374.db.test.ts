/**
 * 0374: the closed charging sites get their own nearest-first GiST.
 *
 *  - the spot read's closed arm (closed_at is not null, ordered by distance,
 *    limited) is an index scan of charging_sites_closed_geom_gist, ordered by
 *    the index, with no sort;
 *  - it returns the rows the sequential scan and sort return, in the same order;
 *  - the open arm keeps charging_sites_geom_gist;
 *  - the file applied again, its ledger row deleted, is a no-op.
 *
 * The arms carry the predicates of viafrei-api's spot read (spotCharging):
 * not deleted, not private, of the asked feeds, within the charging radius.
 * enable_seqscan and enable_bitmapscan off prove the index can order the
 * closed arm; that the planner picks it on production's statistics rests on
 * the production measurement in the migration's header.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { rerunIsNoop } from "./domain-db.js";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0374 charging closed geom gist", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0374 test did not run");
    });
  });
}

const FILE = "0374_charging_sites_closed_geom_gist.sql";
const HERE = "'SRID=4326;POINT(13.4 52.5)'::geography";
/** The spot read's charging arm over the sites `open` keeps, within 25 km of HERE. */
const arm = (open: string): string =>
  `select site_id from public.charging_sites
    where ${open} and deleted_at is null and not access_private and source_feed = any(array['f0374'])
      and st_dwithin(geom, ${HERE}, 25000)`;
const closedArm = `${arm("closed_at is not null")} order by geom <-> ${HERE}, site_id limit 5`;
const closedArmPlain = `${arm("closed_at is not null")} order by geom <-> ${HERE} limit 5`;
const openArm = `${arm("closed_at is null")} order by geom <-> ${HERE} limit 5`;

/** Plants 40 sites around Berlin, every third one closed. */
async function plant(c: pg.PoolClient): Promise<void> {
  await c.query(
    `insert into public.charging_sites (source_feed, site_id, geom, closed_at)
     select 'f0374', 's' || lpad(i::text, 2, '0'),
            st_setsrid(st_makepoint(13.0 + i * 0.02, 52.3 + (i % 7) * 0.05), 4326)::geography,
            case when i % 3 = 0 then now() - interval '1 day' end
       from generate_series(1, 40) i`,
  );
  // Closed sites at HERE itself that the arm's other predicates refuse: deleted, private, another feed.
  await c.query(
    `insert into public.charging_sites (source_feed, site_id, name, geom, closed_at, deleted_at) values
       ('f0374', 'gone', null, ${HERE}, now(), now()),
       ('f0374', 'priv', 'Privat', ${HERE}, now(), null),
       ('other', 'away', null, ${HERE}, now(), null)`,
  );
}

const planOf = async (c: pg.PoolClient, sql: string): Promise<string> =>
  (await c.query<{ "QUERY PLAN": string }>(`explain ${sql}`)).rows.map((r) => r["QUERY PLAN"]).join("\n");

describe.skipIf(url === undefined)("0374 charging closed geom gist", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "chclosed0374");

  it("the closed arm is an index-ordered scan of charging_sites_closed_geom_gist, with no sort", async () => {
    const plan = await t.planted(async (c) => {
      await plant(c);
      await c.query("analyze public.charging_sites");
      await c.query("set local enable_seqscan = off");
      await c.query("set local enable_bitmapscan = off");
      return planOf(c, closedArmPlain);
    });
    expect(plan).toMatch(/Index Scan using charging_sites_closed_geom_gist/);
    expect(plan).toMatch(/Order By: \(geom <->/);
    expect(plan).not.toMatch(/Sort/);
  });

  it("returns the rows the sequential scan returns, in the same order", async () => {
    const [byIndex, byScan] = await t.planted(async (c) => {
      await plant(c);
      await c.query("analyze public.charging_sites");
      await c.query("set local enable_seqscan = off");
      await c.query("set local enable_bitmapscan = off");
      const plan = await planOf(c, closedArm);
      expect(plan).toMatch(/charging_sites_closed_geom_gist/);
      const a = (await c.query<{ site_id: string }>(closedArm)).rows.map((r) => r.site_id);
      await c.query("set local enable_seqscan = on");
      await c.query("set local enable_indexscan = off");
      expect(await planOf(c, closedArm)).toMatch(/Seq Scan on charging_sites/);
      const b = (await c.query<{ site_id: string }>(closedArm)).rows.map((r) => r.site_id);
      return [a, b];
    });
    expect(byIndex).toHaveLength(5);
    expect(byIndex).not.toContain("gone");
    expect(byIndex).not.toContain("priv");
    expect(byIndex).not.toContain("away");
    expect(byIndex).toEqual(byScan);
  });

  it("the open arm keeps charging_sites_geom_gist", async () => {
    const plan = await t.planted(async (c) => {
      await plant(c);
      await c.query("analyze public.charging_sites");
      await c.query("set local enable_seqscan = off");
      await c.query("set local enable_bitmapscan = off");
      return planOf(c, openArm);
    });
    expect(plan).toMatch(/Index Scan using charging_sites_geom_gist /);
  });

  it("applied again, its ledger row deleted, applies that file alone and changes nothing", async () => {
    await rerunIsNoop(t, FILE, "select indexdef from pg_indexes where indexname = 'charging_sites_closed_geom_gist'");
  });
});
