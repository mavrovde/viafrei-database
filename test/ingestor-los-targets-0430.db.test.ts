/**
 * 0430: the ingestor writes the measured level of service, and what a publisher marks confidential stays hidden.
 *
 *  - a new source with open facts writes a state and its tick, for sites and for lanes; api_reader reads the state as viafrei-api joins it;
 *  - no source writes another one's state or a tick for it, nor a state under the id of its site or lane; a held one
 *    writes none, and a tick is never changed;
 *  - a row marked confidential is stored and read by nobody: level of service, car parks and their readings;
 *  - the feeds of today are written as before, and no unknown one; the file applied again changes nothing.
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
import { changed, factsOf, HELD, registeredSource, type Json } from "./source-facts-fixture.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0430 ingestor level of service", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0430 test did not run");
    });
  });
}

const FILE = readFileSync(join(REPO, "db", "migrations", "0430_ingestor_level_of_service_targets.sql"), "utf8");
const ID = "vf0430_new";
const OTHER = "vf0430_other";

const SITE = (feed: string, site: string): string =>
  `insert into public.los_sites (site_id, carriageway, road, geom, first_seen_at, last_seen_at, source_feed, source_publisher)
   values ('${site}', 'hfb', 'A1', 'SRID=4326;POINT(9 50)', now(), now(), '${feed}', 'test')`;
const LANE = (feed: string, lane: string, site: string): string =>
  `insert into public.los_lane_sites (lane_id, site_id, lane, first_seen_at, last_seen_at, source_feed, source_publisher) values ('${lane}', '${site}', 1, now(), now(), '${feed}', 'test')`;
const STATE = (feed: string, site: string, mark = "null"): string =>
  `insert into public.los_state (site_id, status, measured_at, status_since, last_seen_at, confidentiality, source_feed, source_publisher) values ('${site}', 'heavy', now(), now(), now(), ${mark}, '${feed}', 'test')`;
const LANE_STATE = (feed: string, lane: string, site: string): string =>
  `insert into public.los_lane_state (lane_id, site_id, status, measured_at, status_since, last_seen_at, source_feed, source_publisher) values ('${lane}', '${site}', 'congested', now(), now(), now(), '${feed}', 'test')`;
const TICK = (id: string): string => `insert into public.los_ticks (observed_at, site_id, status) values (now(), '${id}', 'heavy')`;
const FACILITY = (id: string, mark: string): string =>
  `insert into public.parking_facilities (source_feed, external_id, kind, name, geom, attribution_id, confidentiality, facilities, facilities_absent, facilities_extra, facilities_source)
   values ('${ID}', '${id}', 'truck', '${id}', 'SRID=4326;POINT(9 50)', 'x', ${mark}, '{toilet}', '{shower}', '{equipment:refuseBin}', '${ID}')`;

/** The tables' rows as viafrei-api 2.22.0 takes them: open, and not marked confidential in any of the rows joined. */
const OPEN = (a: string): string => `coalesce(${a}.confidentiality, 'noRestriction') = 'noRestriction'`;
const READ = {
  sites: `select s.site_id id, t.status from public.los_sites s join public.los_state t on t.site_id = s.site_id where s.closed_at is null and ${OPEN("s")} and ${OPEN("t")} order by 1`,
  lanes: `select t.lane_id id, t.status from public.los_lane_state t join public.los_lane_sites s on s.lane_id = t.lane_id join public.los_sites c on c.site_id = t.site_id
           where s.closed_at is null and c.closed_at is null and ${OPEN("s")} and ${OPEN("t")} and ${OPEN("c")} order by 1`,
  parking: `select f.name, f.facilities, o.spaces_free free from public.parking_facilities f
             left join lateral (select t.spaces_free from public.parking_occupancy t where t.facility_id = f.id and ${OPEN("t")} order by t.observed_at desc limit 1) o on true
            where f.closed_at is null and f.deleted_at is null and ${OPEN("f")} order by 1`,
};

describe.skipIf(url === undefined)("0430 ingestor level of service", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "los0430");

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
  const read = (c: pg.PoolClient, sql: string): Promise<unknown[]> => as(c, "api_reader", "", sql);
  const register = async (c: pg.PoolClient, id: string, changes: Readonly<Record<string, Json>> = {}): Promise<void> => {
    await registeredSource(c, id);
    await as(c, "viafrei_ingestor", id, "select ingestor.register_source($1::jsonb)", [JSON.stringify(changed(factsOf(id), changes))]);
  };
  const refused = (word: string): object => ({ code: "42501", message: expect.stringContaining(word) as string });

  it("a new source writes a state and its tick, for a site and for a lane, and api_reader reads the states joined", async () => {
    await t.planted(async (c) => {
      await register(c, ID);
      for (const sql of [SITE(ID, "mq.1"), LANE(ID, "fs.1", "mq.1"), STATE(ID, "mq.1"), LANE_STATE(ID, "fs.1", "mq.1"), TICK("mq.1"), TICK("fs.1")]) await mine(c, sql);
      expect(await read(c, READ.sites)).toEqual([{ id: "mq.1", status: "heavy" }]);
      expect(await read(c, READ.lanes)).toEqual([{ id: "fs.1", status: "congested" }]);
      await mine(c, "update public.los_state set last_seen_at = now(), status = 'freeFlow'");
      for (const sql of ["update public.los_ticks set status = 'x'", "delete from public.los_ticks", "delete from public.los_state", "delete from public.los_lane_state"]) {
        await expect(mine(c, sql), sql).rejects.toMatchObject({ code: "42501" });
      }
    });
  });

  it("no source writes another one's state or a tick for it, and a held one writes none", async () => {
    await t.planted(async (c) => {
      await register(c, ID);
      await register(c, OTHER);
      for (const sql of [STATE(OTHER, "mq.2"), LANE_STATE(OTHER, "fs.2", "mq.2"), TICK("mq.2"), TICK("fs.2")]) await as(c, "viafrei_ingestor", OTHER, sql);
      for (const sql of [STATE(OTHER, "mq.3"), LANE_STATE(OTHER, "fs.3", "mq.3"), "update public.los_state set status = 'x'", "update public.los_lane_state set status = 'x'"]) {
        await expect(mine(c, sql), sql).rejects.toMatchObject(refused("ingestor.guard_owner"));
      }
      for (const id of ["mq.2", "fs.2", "mq.unknown"]) await expect(mine(c, TICK(id).replace("now()", "now() + interval '1 s'")), id).rejects.toMatchObject(refused("ingestor.guard_los_tick"));
      // a site is no lane of somebody else, and a lane no site: they share los_ticks
      await expect(mine(c, STATE(ID, "fs.2"))).rejects.toMatchObject(refused("ingestor.guard_los_id"));
      await expect(mine(c, LANE_STATE(ID, "mq.2", "mq.1"))).rejects.toMatchObject(refused("ingestor.guard_los_id"));
      await c.query(STATE("los_nrw", "mq.4"));
      await expect(as(c, "viafrei_ingestor", "los_nrw", TICK("mq.4"))).rejects.toMatchObject(refused("los_nrw is not the ingestor's"));
      for (const [what, changes] of HELD) {
        await register(c, ID, changes);
        for (const sql of [STATE(ID, "mq.5"), LANE_STATE(ID, "fs.5", "mq.5")]) await expect(mine(c, sql), what).rejects.toMatchObject(refused("ingestor.guard_shown_kept"));
      }
    });
  });

  it("a row marked confidential is stored and read by nobody: level of service, car parks and their readings", async () => {
    await t.planted(async (c) => {
      await register(c, ID);
      await mine(c, SITE(ID, "mq.1"));
      await mine(c, STATE(ID, "mq.1", "'restrictedToAuthorities'"));
      expect(await read(c, READ.sites)).toEqual([]);
      for (const [id, mark] of [["open", "null"], ["stated", "'noRestriction'"], ["marked", "'internalUse'"]] as const) await mine(c, FACILITY(id, mark));
      await mine(
        c,
        `insert into public.parking_occupancy (observed_at, facility_id, source_feed, raw, spaces_free, spaces_total, confidentiality)
         select now(), id, source_feed, '{}', 7, 10, case name when 'stated' then 'internalUse' else 'noRestriction' end from public.parking_facilities where source_feed = '${ID}'`,
      );
      expect(await read(c, READ.parking)).toEqual([
        { name: "open", facilities: ["toilet"], free: 7 },
        { name: "stated", facilities: ["toilet"], free: null },
      ]);
    });
    const mapped = await t.pool.query<{ t: string; n: string[] }>("select table_name t, not_mapped n from ingestor.target_tables where table_name in ('public.parking_facilities', 'public.parking_occupancy') order by 1");
    expect(mapped.rows.flatMap((r) => r.n).filter((x) => /^(confidentiality|facilities)/.test(x))).toEqual([]);
  });

  it("the feeds of today are written as before, and no unknown one", async () => {
    await t.planted(async (c) => {
      await c.query(STATE("los_nrw", "mq.1"));
      await c.query(LANE_STATE("los_nrw_lanes", "fs.1", "mq.1"));
      await c.query(TICK("mq.1"));
      for (const sql of [STATE("los_nrw_lanes", "mq.2"), LANE_STATE("los_nrw", "fs.2", "mq.2")]) {
        await c.query("savepoint today");
        await expect(c.query(sql), sql).rejects.toMatchObject(refused("ingestor.guard_shown_kept"));
        await c.query("rollback to savepoint today");
      }
    });
  });

  it("applied again, the file changes nothing", async () => {
    await t.planted(async (c) => {
      const state = async (): Promise<unknown[]> =>
        (
          await c.query<Record<string, unknown>>(
            `select 'trigger' k, pg_get_triggerdef(g.oid) v from pg_trigger g join pg_class r on r.oid = g.tgrelid where r.relname in ('los_state', 'los_lane_state', 'los_ticks')
             union all select 'right', relname || coalesce(relacl::text, '') from pg_class where relname in ('los_state', 'los_lane_state', 'los_ticks')
             union all select 'row', to_jsonb(x)::text from ingestor.target_tables x order by 1, 2`,
          )
        ).rows;
      const before = await state();
      await c.query(FILE);
      expect(await state()).toEqual(before);
    });
  });
});
