/**
 * 0449: viafrei-ingestor writes the low-emission zones into the platform's table (viafrei-ingestor #80, #243).
 *
 *  - grants: select, insert and update on lez_zones, no delete; select, insert and delete on the derived lez_zone_overlaps;
 *  - lez_zones_ingestor_owner runs 0416's guard;
 *  - a feed is written once it is taken, with its version and its pairs, and closed; before that, and another feed's zone, not;
 *  - the platform's writer is as before;
 *  - the table is described in ingestor.target_tables (its truth is held by the test of 0427); the file run again changes nothing.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { requireDatabase } from "./charging-status-fixture.js";
import { REPO } from "./helpers.js";
import { migratedSuite } from "./no-transaction-index.js";
import { registeredSource } from "./source-facts-fixture.js";

const url = process.env["TEST_DATABASE_URL"];
requireDatabase(url, "0449 the ingestor writes low-emission zones", "0449");

const FILE = readFileSync(join(REPO, "db", "migrations", "0449_lez_zones_ingestor_writes.sql"), "utf8");
const FEED = "vf0449_city";
const OTHER = "vf0449_other";
const box = (x0: number, x1: number): string =>
  `ST_GeomFromText('POLYGON((${String(x0)} 50,${String(x1)} 50,${String(x1)} 51,${String(x0)} 51,${String(x0)} 50))', 4326)`;
const zone = (feed: string, id: string, geom: string): string =>
  `insert into public.lez_zones (source_feed, source_publisher, zone_id, role, name, props, geom, content_hash, first_seen_at, last_seen_at)
   values ('${feed}', 'Test', '${id}', 'zone', 'Zone ${id}', '{}', ${geom}, 'h1', now(), now())
   on conflict (source_feed, zone_id) do update set geom = excluded.geom, content_hash = excluded.content_hash, last_seen_at = excluded.last_seen_at`;
const VERSION = `insert into public.lez_zone_versions (source_feed, zone_id, content_hash, observed_at, role, name, props, geom)
   select source_feed, zone_id, content_hash, now(), role, name, props, geom from public.lez_zones where source_feed = '${FEED}' on conflict do nothing`;

describe.skipIf(url === undefined)("0449 the ingestor writes low-emission zones", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "lez0449");

  /** One statement as the ingestor under `source`, in a savepoint kept only when it succeeds. */
  const as = async (c: pg.PoolClient, source: string, sql: string): Promise<number> => {
    await c.query("savepoint s");
    try {
      await c.query("select set_config('viafrei.source_id', $1, true)", [source]);
      await c.query("set local role viafrei_ingestor");
      const n = (await c.query(sql)).rowCount ?? 0;
      await c.query("reset role");
      return n;
    } catch (e) {
      await c.query("rollback to savepoint s");
      throw e;
    }
  };
  /** Two feeds of the platform, one zone each, which do not meet; the ingestor knows a source of each name. */
  const planted = (fn: (c: pg.PoolClient) => Promise<void>): Promise<void> =>
    t.planted(async (c) => {
      for (const [id, geom] of [[FEED, box(0, 1)], [OTHER, box(2, 3)]] as const) {
        await registeredSource(c, id);
        await c.query("update public.feed_catalog set published_by = 'platform' where feed_key = $1", [id]);
        await c.query("insert into public.feed_catalog (feed_key, provider, display_name, licence_id, published_by) values ($1, 't', 'T', 'x', 'platform') on conflict (feed_key) do nothing", [id]);
        await c.query(zone(id, "z", geom));
      }
      await fn(c);
    });
  const pairs = async (c: pg.PoolClient): Promise<string[]> =>
    (await c.query<{ x: string }>("select source_feed || '>' || other_feed || ' ' || round(shared_area::numeric, 1) x from public.lez_zone_overlaps where source_feed ~ '^vf0449' order by 1")).rows.map((r) => r.x);
  const guard = { code: "42501", message: expect.stringContaining("guard_owner") as string };

  it("grants select, insert and update on the zones, and select, insert and delete on their derived pairs", async () => {
    const held = async (table: string): Promise<string[]> =>
      (await t.pool.query<{ p: string }>("select p from unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) with ordinality u(p, o) where has_table_privilege('viafrei_ingestor', $1, p) order by o", [table])).rows.map((r) => r.p);
    expect(await held("public.lez_zones")).toEqual(["SELECT", "INSERT", "UPDATE"]);
    expect(await held("public.lez_zone_overlaps")).toEqual(["SELECT", "INSERT", "DELETE"]);
    expect(await held("public.lez_zone_versions")).toEqual(["SELECT", "INSERT"]);
  });

  it("runs 0416's guard of the owner for each row, before it is written", async () => {
    const { rows } = await t.pool.query("select tgfoid::regproc::text f, pg_get_triggerdef(oid) d from pg_trigger where tgrelid = 'public.lez_zones'::regclass and tgname = 'lez_zones_ingestor_owner'");
    expect(rows).toEqual([{ f: "ingestor.guard_owner", d: "CREATE TRIGGER lez_zones_ingestor_owner BEFORE INSERT OR UPDATE ON public.lez_zones FOR EACH ROW EXECUTE FUNCTION ingestor.guard_owner()" }]);
  });

  it("a feed is written once it is taken: its zones with their pairs and versions, and closed; never another feed's", async () => {
    await planted(async (c) => {
      await expect(as(c, FEED, zone(FEED, "z", box(0, 2.5)))).rejects.toMatchObject(guard);
      await c.query("select ingestor.take_feed($1, $1)", [FEED]);

      // the zone the platform wrote, moved: it meets the other feed's now
      expect(await as(c, FEED, zone(FEED, "z", box(0, 2.5)))).toBe(1);
      expect(await pairs(c)).toEqual([`${FEED}>${OTHER} 0.5`, `${OTHER}>${FEED} 0.5`]);
      expect(await as(c, FEED, zone(FEED, "new", box(5, 6)))).toBe(1);
      expect([await as(c, FEED, VERSION), await as(c, FEED, VERSION)]).toEqual([2, 0]);

      await expect(as(c, FEED, zone(OTHER, "z2", box(5, 6)))).rejects.toMatchObject(guard);
      await expect(as(c, FEED, `update public.lez_zones set closed_at = now() where source_feed = '${OTHER}'`)).rejects.toMatchObject(guard);
      await expect(as(c, FEED, `update public.lez_zones set source_feed = '${FEED}' where source_feed = '${OTHER}'`)).rejects.toMatchObject(guard);
      await expect(as(c, OTHER, zone(OTHER, "z", box(2, 3)))).rejects.toMatchObject(guard);

      expect(await as(c, FEED, `update public.lez_zones set closed_at = now() where source_feed = '${FEED}' and zone_id = 'z'`)).toBe(1);
      expect(await pairs(c)).toEqual([]);
      await expect(as(c, FEED, `delete from public.lez_zones where source_feed = '${FEED}'`)).rejects.toMatchObject({ code: "42501" });

      // the platform's writer, whose own feed this still is, under no source
      expect((await c.query(zone(OTHER, "z", box(2, 4)))).rowCount).toBe(1);
      await c.query("select ingestor.give_feed($1, 'platform')", [FEED]);
      await expect(as(c, FEED, zone(FEED, "z", box(0, 1)))).rejects.toMatchObject(guard);
    });
  });

  it("the table is described as the ingestor writes it, and the file run again changes nothing", async () => {
    const state = async (): Promise<unknown[]> =>
      (
        await t.pool.query<{ j: unknown }>(
          `select to_jsonb(x) || jsonb_build_object('acl', (select array_agg(relacl::text order by relname) from pg_class where oid = any (array['public.lez_zones', 'public.lez_zone_overlaps']::regclass[])),
                  'triggers', (select array_agg(tgname::text order by tgname) from pg_trigger where tgrelid = 'public.lez_zones'::regclass and not tgisinternal)) j
             from ingestor.target_tables x where table_name = 'public.lez_zones'`,
        )
      ).rows;
    const before = await state();
    expect(before).toEqual([
      {
        j: expect.objectContaining({
          writer: "state",
          written_with: null,
          owner_column: "source_feed",
          key_columns: ["zone_id"],
          unique_columns: ["source_feed", "zone_id"],
          reader_columns: ["last_seen_at"],
          not_mapped: ["geom_m"],
          rights: { "public.lez_zones": ["select", "insert", "update"], "public.lez_zone_overlaps": ["select", "insert", "delete"] },
          history: {
            table: "public.lez_zone_versions",
            owned: true,
            copied: ["role", "name", "props"],
            hashed: { role: "role", name: "name", props: "props", geometry: "geom" },
            point_as_lat_lon: false,
            digits: 32,
            unhashed: [],
            key_as_sent: false,
          },
          triggers: ["lez_zones_ingestor_owner", "lez_zones_overlaps_insert", "lez_zones_overlaps_update"],
        }) as unknown,
      },
    ]);
    await t.pool.query(`begin; ${FILE}; commit`);
    expect(await state()).toEqual(before);
  });
});
