/**
 * 0429: the ingestor writes a sharing system whole.
 *
 *  - a new source with open facts writes its system, stations and counts, and api_reader reads them as viafrei-api joins them;
 *  - no source writes another one's system or a count for it, a held one admits none, and a count needs a feed handed over;
 *  - a source held back later is read by nobody at once and can withdraw its system;
 *  - a system without an admitted licence is stored and joined by no reader; the two publishers of today are written as before;
 *  - the file applied again changes nothing.
 * The rows of ingestor.target_tables are held against the catalogue by the suite of 0427.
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
import { migratedSuite } from "./no-transaction-index.js";
import { changed, factsOf, HELD, registeredSource, type Facts, type Json } from "./source-facts-fixture.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0429 ingestor sharing targets", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0429 test did not run");
    });
  });
}

const FILE = readFileSync(join(REPO, "db", "migrations", "0429_ingestor_sharing_targets.sql"), "utf8");
const ID = "vf0429_new";
const OTHER = "vf0429_other";

const SYSTEM = (feed: string, system: string, admitted = true): string =>
  `insert into public.gbfs_systems (system_id, publisher, name, license_id, admitted, licence_basis, refused_reason, licence_read_at, first_seen_at, last_seen_at, status_seen_at, source_feed, source_publisher)
   values ('${system}', '${feed}', 'x', ${admitted ? "'CC0-1.0', true, 'stated', null" : "null, false, null, 'no open licence stated'"}, now(), now(), now(), now(), '${feed}', 'test')`;
const STATION = (feed: string, system: string): string =>
  `insert into public.gbfs_stations (system_id, station_id, name, geom, first_seen_at, last_seen_at, source_feed, source_publisher)
   values ('${system}', 's1', 'Bahnhof', 'SRID=4326;POINT(9 50)', now(), now(), '${feed}', 'test')`;
const COUNT = (system: string): string => `insert into public.gbfs_station_status (observed_at, system_id, station_id, vehicles_available) values (now(), '${system}', 's1', 3)`;
/** The stations of admitted systems with their count, as viafrei-api 2.22.0 joins them. */
const READ = `select s.source_feed feed, t.vehicles_available::int n from public.gbfs_stations s join public.gbfs_systems y using (system_id)
  left join public.gbfs_station_status t on t.system_id = s.system_id and t.station_id = s.station_id where s.closed_at is null and y.admitted order by 1`;

describe.skipIf(url === undefined)("0429 ingestor sharing targets", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "sharing0429");

  /** Runs one statement as `role` under `source`, inside a savepoint kept only when it succeeds. */
  const as = async (c: pg.PoolClient, role: string, source: string, sql: string, p: unknown[] = []): Promise<unknown[]> => {
    await c.query("savepoint s");
    try {
      await c.query("select set_config('viafrei.source_id', $1, true)", [source]);
      await c.query(`set local role ${role}`);
      const r = await c.query<Record<string, unknown>>(sql, p);
      await c.query("reset role");
      return r.rows;
    } catch (e) {
      await c.query("rollback to savepoint s");
      throw e;
    }
  };
  const mine = (c: pg.PoolClient, sql: string): Promise<unknown[]> => as(c, "viafrei_ingestor", ID, sql);
  const register = async (c: pg.PoolClient, id: string, changes: Readonly<Record<string, Json>> = {}): Promise<void> => {
    const facts: Facts = changed(factsOf(id), changes);
    await registeredSource(c, id);
    await as(c, "viafrei_ingestor", id, "select ingestor.register_source($1::jsonb)", [JSON.stringify(facts)]);
  };
  const refused = (word: string): object => ({ code: "42501", message: expect.stringContaining(word) as string });

  it("a new source writes its system, its stations and their counts, and api_reader reads them joined", async () => {
    await t.planted(async (c) => {
      await register(c, ID);
      for (const sql of [SYSTEM(ID, "sys1"), STATION(ID, "sys1"), COUNT("sys1")]) await mine(c, sql);
      expect(await as(c, "api_reader", "", READ)).toEqual([{ feed: ID, n: 3 }]);
      await mine(c, "update public.gbfs_systems set status_seen_at = now() where system_id = 'sys1'");
      for (const sql of ["update public.gbfs_station_status set vehicles_available = 0", "delete from public.gbfs_station_status", "delete from public.gbfs_systems"]) {
        await expect(mine(c, sql), sql).rejects.toMatchObject({ code: "42501" });
      }
    });
  });

  it("no source writes another one's system or a count for it, a held one admits none, and a count needs a feed handed over", async () => {
    await t.planted(async (c) => {
      await register(c, ID);
      await register(c, OTHER);
      await as(c, "viafrei_ingestor", OTHER, SYSTEM(OTHER, "sys2"));
      await expect(mine(c, SYSTEM(OTHER, "sys3"))).rejects.toMatchObject(refused("ingestor.guard_owner"));
      await expect(mine(c, "update public.gbfs_systems set name = 'y' where system_id = 'sys2'")).rejects.toMatchObject(refused("ingestor.guard_owner"));
      for (const system of ["sys2", "sys_unknown"]) await expect(mine(c, COUNT(system)), system).rejects.toMatchObject(refused(`system ${system} is of`));
      await as(c, "viafrei_ingestor", OTHER, COUNT("sys2"));
      await c.query(SYSTEM("gbfs_nextbike", "sys4"));
      await expect(as(c, "viafrei_ingestor", "gbfs_nextbike", COUNT("sys4"))).rejects.toMatchObject(refused("gbfs_nextbike is not the ingestor's"));
      await c.query(COUNT("sys4"));
      for (const [what, changes] of HELD) {
        await register(c, ID, changes);
        await expect(mine(c, SYSTEM(ID, "sys1")), what).rejects.toMatchObject(refused("ingestor.guard_shown_kept"));
      }
    });
  });

  it("a source held back later is read by nobody at once, admitted or not, and can withdraw its system", async () => {
    for (const [what, changes] of HELD) {
      await t.planted(async (c) => {
        await register(c, ID);
        for (const sql of [SYSTEM(ID, "sys1"), STATION(ID, "sys1"), COUNT("sys1")]) await mine(c, sql);
        await register(c, ID, changes);
        expect(await as(c, "api_reader", "", READ), what).toEqual([]);
        expect(await as(c, "api_reader", "", "select 1 from public.source_rules where priority < 0 and $1 ~ pattern", [ID]), what).toHaveLength(1);
        await expect(mine(c, "update public.gbfs_systems set status_seen_at = now()"), what).rejects.toMatchObject(refused("ingestor.guard_shown_kept"));
        await mine(c, "update public.gbfs_systems set admitted = false, licence_basis = null, refused_reason = 'held'");
        expect((await c.query("select admitted from public.gbfs_systems where system_id = 'sys1'")).rows, what).toEqual([{ admitted: false }]);
      });
    }
  });

  it("a system without an admitted licence is stored and read by nobody; the publishers of today are written as before, and no unknown one", async () => {
    await t.planted(async (c) => {
      await register(c, ID);
      await expect(mine(c, SYSTEM(ID, "sys1").replace("'CC0-1.0'", "'CC-BY-4.0'"))).rejects.toMatchObject({ code: "23514", constraint: "gbfs_systems_admitted_licence" });
      await mine(c, SYSTEM(ID, "sys1", false));
      await mine(c, STATION(ID, "sys1"));
      expect(await as(c, "api_reader", "", READ)).toEqual([]);
      for (const feed of ["gbfs_nextbike", "gbfs_donkey"]) await c.query(SYSTEM(feed, feed));
      await expect(c.query(SYSTEM("gbfs_unknown", "sys9"))).rejects.toMatchObject(refused("ingestor.guard_shown_kept"));
    });
  });

  it("applied again, the file changes nothing", async () => {
    await t.planted(async (c) => {
      const state = async (): Promise<unknown[]> =>
        (
          await c.query<Record<string, unknown>>(
            `select 'trigger' k, pg_get_triggerdef(oid) v from pg_trigger where tgrelid in ('public.gbfs_systems'::regclass, 'public.gbfs_station_status'::regclass)
             union all select 'right', relname || coalesce(relacl::text, '') from pg_class where relname in ('gbfs_systems', 'gbfs_station_status')
             union all select 'check', pg_get_constraintdef(oid) from pg_constraint where conrelid = 'public.gbfs_systems'::regclass
             union all select 'row', to_jsonb(x)::text from ingestor.target_tables x order by 1, 2`,
          )
        ).rows;
      const before = await state();
      await c.query(FILE);
      expect(await state()).toEqual(before);
    });
  });
});
