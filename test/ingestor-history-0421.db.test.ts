/**
 * 0421: the ingestor appends to the platform's four history tables for the feeds handed to it.
 *
 *  - grants: SELECT and INSERT alone on each of the four, no UPDATE, no DELETE;
 *  - the trigger <table>_ingestor_owner on each: guard_owner where the row names its owner, guard_version_owner on
 *    hh_roadwork_versions, whose owner is the feed of the site it is a version of;
 *  - as viafrei_ingestor: a version of its own feed is appended, and the same content again is no second row; another
 *    source's version, one of a feed not handed over and one of a site nobody holds are refused (42501), and so is a change;
 *  - the platform's own append passes untouched, of a feed the ingestor owns and under no source too.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { describe, expect, it } from "vitest";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0421 ingestor history tables", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0421 test did not run");
    });
  });
}

const FEED = "vf0421_mine";
const OTHER = "vf0421_other";
const HH = "hh_bauweiser";
const POINT = "ST_SetSRID(ST_MakePoint(10, 53.5), 4326)";

/** A version of the feed's row `k`, in each table whose rows name their owner. */
const OWNED: Readonly<Record<string, (feed: string) => string>> = {
  lez_zone_versions: (feed) =>
    `insert into public.lez_zone_versions (source_feed, zone_id, content_hash, observed_at, role, name, props, geom)
     values ('${feed}', 'k', 'h1', now(), 'zone', 'Zone', '{}', ${POINT}) on conflict (source_feed, zone_id, content_hash) do nothing`,
  opendata_roadwork_versions: (feed) =>
    `insert into public.opendata_roadwork_versions (source_feed, site_id, content_hash, observed_at, props, geom)
     values ('${feed}', 'k', 'h1', now(), '{}', ${POINT}) on conflict (source_feed, site_id, content_hash) do nothing`,
  road_context_feature_versions: (feed) =>
    `insert into public.road_context_feature_versions (source_feed, feature_id, content_hash, observed_at, props, geom)
     values ('${feed}', 'k', 'h1', now(), '{}', ${POINT}) on conflict (source_feed, feature_id, content_hash) do nothing`,
};
const SITE = `insert into public.hh_roadworks (site_id, title, released, props, geom, content_hash, first_seen_at, last_seen_at, source_feed, source_publisher)
  values ('vf-site', 'Baustelle', true, '{}', ${POINT}, 'h1', now(), now(), '${HH}', 'test')`;
const siteVersion = (site = "vf-site"): string =>
  `insert into public.hh_roadwork_versions (site_id, content_hash, observed_at, released, props, geom)
   values ('${site}', 'h1', now(), true, '{}', ${POINT}) on conflict (site_id, content_hash) do nothing`;
const TABLES = ["hh_roadwork_versions", ...Object.keys(OWNED)];

describe.skipIf(url === undefined)("0421 ingestor history tables", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "ing0421");
  const q = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []): Promise<T[]> => (await t.pool.query(sql, p)).rows as T[];

  /** Runs `fn` in a transaction rolled back after: as the ingestor under `source`, or as the platform (null) under none. */
  const as = async <T>(source: string | null, fn: (run: (sql: string) => Promise<number>) => Promise<T>): Promise<T> => {
    const c = await t.pool.connect();
    try {
      await c.query("begin");
      if (source !== null) {
        await c.query("set local role viafrei_ingestor");
        await c.query("select set_config('viafrei.source_id', $1, true)", [source]);
      }
      return await fn(async (sql) => (await c.query(sql)).rowCount ?? 0);
    } finally {
      await c.query("rollback");
      c.release();
    }
  };

  const catalogue = async (key: string, publisher: string): Promise<void> => {
    await t.pool.query(
      `insert into public.feed_catalog (feed_key, display_name, provider, licence_id, licence_label, attribution, cadence_s, min_interval_s, enabled, registry_version, published_by)
       values ($1, $1, 'test', 'CC-BY-4.0', 'x', 'x', 3600, 60, true, 'test', $2)
       on conflict (feed_key) do update set published_by = excluded.published_by`,
      [key, publisher],
    );
  };

  it("grants SELECT and INSERT alone on the four history tables", async () => {
    for (const table of TABLES) {
      const [r] = await q<Record<string, boolean>>(
        `select has_table_privilege('viafrei_ingestor', $1, 'select') s, has_table_privilege('viafrei_ingestor', $1, 'insert') i,
                has_table_privilege('viafrei_ingestor', $1, 'update') u, has_table_privilege('viafrei_ingestor', $1, 'delete') d`,
        [`public.${table}`],
      );
      expect(r, table).toEqual({ s: true, i: true, u: false, d: false });
    }
  });

  it("has the trigger <table>_ingestor_owner on each of the four, for each row", async () => {
    expect(
      await q(
        `select c.relname t, tg.tgname g, tg.tgfoid::regprocedure::text f, pg_get_triggerdef(tg.oid) ~ 'FOR EACH ROW' r from pg_trigger tg join pg_class c on c.oid = tg.tgrelid
          where c.relnamespace = 'public'::regnamespace and c.relname = any($1) and not tg.tgisinternal order by 1`,
        [TABLES],
      ),
    ).toEqual(TABLES.map((x) => ({ t: x, g: `${x}_ingestor_owner`, f: x in OWNED ? "ingestor.guard_owner()" : "ingestor.guard_version_owner()", r: true })));
  });

  it("where a version names its owner, the ingestor appends for its own feed alone, a content once, and changes nothing", async () => {
    await catalogue(FEED, "ingestor");
    await catalogue(OTHER, "platform");
    for (const [table, version] of Object.entries(OWNED)) {
      await as(FEED, async (run) => {
        expect([await run(version(FEED)), await run(version(FEED))], table).toEqual([1, 0]);
      });
      await expect(as(FEED, (run) => run(version(OTHER))), table).rejects.toThrow(`guard_owner: a row for public.${table} names ${OTHER}`);
      await expect(as(OTHER, (run) => run(version(OTHER))), table).rejects.toThrow(`guard_owner: feed_key ${OTHER} is not the ingestor's`);
      await expect(as(FEED, (run) => run(`update public.${table} set props = '{}'`)), table).rejects.toMatchObject({ code: "42501" });
      await expect(as(FEED, (run) => run(`delete from public.${table}`)), table).rejects.toMatchObject({ code: "42501" });
    }
  });

  it("a version of a Hamburg site is judged by the site's row: its feed's own source appends, after the site, and nobody else", async () => {
    await catalogue(FEED, "ingestor");
    await catalogue(HH, "ingestor");
    await as(HH, async (run) => {
      expect([await run(SITE), await run(siteVersion()), await run(siteVersion())]).toEqual([1, 1, 0]);
    });
    const refused = { code: "42501", message: expect.stringContaining("guard_version_owner: a version for public.hh_roadwork_versions is of site vf-site, held by") as string };
    await expect(as(HH, (run) => run(siteVersion())), "no such site").rejects.toMatchObject(refused);
    await t.pool.query(SITE);
    try {
      await expect(as(FEED, (run) => run(siteVersion())), "another feed of the ingestor").rejects.toMatchObject(refused);
      await expect(as("", (run) => run(siteVersion())), "no source").rejects.toMatchObject(refused);
      await expect(as(HH, (run) => run("update public.hh_roadwork_versions set released = false"))).rejects.toMatchObject({ code: "42501" });
      await catalogue(HH, "platform");
      await expect(as(HH, (run) => run(siteVersion())), "not handed over").rejects.toThrow(`guard_version_owner: feed_key ${HH} is not the ingestor's`);
    } finally {
      await t.pool.query("delete from public.hh_roadworks where site_id = 'vf-site'");
    }
  });

  it("the platform's own append passes untouched, of a feed the ingestor owns and before its site too", async () => {
    await catalogue(FEED, "ingestor");
    await as(null, async (run) => {
      for (const [table, version] of Object.entries(OWNED)) expect(await run(version(FEED)), table).toBe(1);
      expect(await run(siteVersion("vf-nobody"))).toBe(1);
    });
  });
});
