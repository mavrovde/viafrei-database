/**
 * 0458: when a filling station was first reported missing, and the live ingestor's rights to record it.
 *
 *  - fuel_station_watch.missing_since is empty until a word is recorded, and says what it means;
 *  - viafrei_live_ingestor records the first word, with a watch row or without one, withdraws the station and takes both back;
 *  - it writes no other column of either table than before, and deletes no row;
 *  - no other service role writes any of these columns, and api_reader does not read the watch table;
 *  - the way back in the file's head restores what 0457 left; the file applied again is a no-op.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { readFileSync } from "node:fs";
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { requireDatabase } from "./charging-status-fixture.js";
import { rerunIsNoop } from "./domain-db.js";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];
const FILE = "0458_fuel_station_missing_since.sql";
requireDatabase(url, "0458 fuel station missing since", "0458");

/** The SQLSTATE a statement fails with, or "ok"; its effect is undone. */
async function tried(c: pg.PoolClient, sql: string): Promise<string> {
  await c.query("savepoint t");
  const s = await c.query(sql).then(
    () => "ok",
    (e: unknown) => (e as { code?: string }).code ?? String(e),
  );
  await c.query("rollback to savepoint t");
  return s;
}

const POINT = "ST_SetSRID(ST_MakePoint(10, 48.4), 4326)::geography";
/** Two stations; only `seen` has a watch row. */
async function plant(c: pg.PoolClient): Promise<void> {
  await c.query(`insert into fuel_stations (id, brand, geom) select i, 'Made up', ${POINT} from unnest(array['seen', 'new']) i`);
  await c.query("insert into fuel_station_watch (station_id, reason) values ('seen', 'user')");
}

const WORD = `insert into fuel_station_watch (station_id, tier, refresh_interval_s, reason, priority, missing_since)
  select i, 'live', 1800, 'user', 10, $1::timestamptz from unnest(array['seen', 'new']) i
  on conflict (station_id) do update set missing_since = coalesce(fuel_station_watch.missing_since, excluded.missing_since)`;
const WATCH = "select station_id, missing_since from fuel_station_watch order by 1";

describe.skipIf(url === undefined)("0458 fuel station missing since", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "missing0458");

  it("a watched station is not reported missing until somebody says so", async () => {
    await t.planted(async (c) => {
      await plant(c);
      expect((await c.query(WATCH)).rows).toEqual([{ station_id: "seen", missing_since: null }]);
      const col = await c.query<{ type: string; attnotnull: boolean; told: string }>(
        "select format_type(a.atttypid, a.atttypmod) as type, a.attnotnull, col_description(a.attrelid, a.attnum) as told from pg_attribute a where a.attrelid = 'public.fuel_station_watch'::regclass and a.attname = 'missing_since'",
      );
      expect(col.rows[0]).toMatchObject({ type: "timestamp with time zone", attnotnull: false });
      expect(col.rows[0]?.told).toContain("null = not reported missing");
    });
  });

  it("viafrei_live_ingestor records the first word, withdraws the station and takes both back", async () => {
    const [first, second] = [new Date("2026-12-01T06:00:00Z"), new Date("2026-12-02T07:00:00Z")];
    await t.planted(async (c) => {
      await plant(c);
      await c.query("set local role viafrei_live_ingestor");
      await c.query(WORD, [first]);
      await c.query(WORD, [second]);
      expect((await c.query(WATCH)).rows).toEqual([
        { station_id: "new", missing_since: first },
        { station_id: "seen", missing_since: first },
      ]);
      await c.query("update fuel_stations set deleted_at = $1, deleted_reason = 'made up', deleted_run_id = 7 where id = 'new'", [second]);
      const live = "select id from fuel_stations_live order by 1";
      expect((await c.query(live)).rows).toEqual([{ id: "seen" }]);
      await c.query("update fuel_stations set deleted_at = null, deleted_reason = null, deleted_run_id = null where id = 'new'");
      await c.query("update fuel_station_watch set missing_since = null");
      expect((await c.query(live)).rows).toEqual([{ id: "new" }, { id: "seen" }]);
      expect((await c.query<{ missing_since: Date | null }>(WATCH)).rows.map((r) => r.missing_since)).toEqual([null, null]);
    });
  });

  it("viafrei_live_ingestor writes no other column of either table than before, and deletes no row", async () => {
    await t.planted(async (c) => {
      await plant(c);
      await c.query("set local role viafrei_live_ingestor");
      for (const sql of [
        ...["active = false", "reason = 'user'", "added_at = now()", "city_ags = null", "sample_role = null", "detail_errors = 0", "detail_attempted_at = now()", "station_id = station_id"].map((s) => `update fuel_station_watch set ${s}`),
        ...["id = id", "first_seen_at = now()", "created_at = now()", "opening_times = null", "overrides = null", "state = null", "detail_refreshed_at = now()", "land = null"].map((s) => `update fuel_stations set ${s}`),
        "insert into fuel_station_watch (station_id, active) values ('new', false)",
        ...["deleted_at", "deleted_reason", "deleted_run_id"].map((k) => `insert into fuel_stations (id, geom, ${k}) values ('x', ${POINT}, null)`),
        "delete from fuel_station_watch",
        "delete from fuel_stations",
      ]) expect(await tried(c, sql), sql).toBe("42501");
    });
  });

  it("no other service role writes these columns, and api_reader does not read the watch table", async () => {
    await t.planted(async (c) => {
      const { rows } = await c.query<{ role: string; may: string }>(
        `select r.rolname as role, x.rel || '.' || x.col || ' ' || p.priv as may
           from pg_roles r
           cross join (values ('fuel_station_watch', 'missing_since'), ('fuel_stations', 'deleted_at'), ('fuel_stations', 'deleted_reason'), ('fuel_stations', 'deleted_run_id')) x(rel, col)
           cross join (values ('INSERT'), ('UPDATE')) p(priv)
          where not r.rolsuper and (r.rolname ~ '^(viafrei|api)_') and has_column_privilege(r.oid, 'public.' || x.rel, x.col, p.priv)`,
      );
      expect(rows.sort((a, b) => (a.may < b.may ? -1 : 1))).toEqual(
        ["fuel_station_watch.missing_since INSERT", "fuel_station_watch.missing_since UPDATE", "fuel_stations.deleted_at UPDATE", "fuel_stations.deleted_reason UPDATE", "fuel_stations.deleted_run_id UPDATE"].map((may) => ({ role: "viafrei_live_ingestor", may })),
      );
      await c.query("set local role api_reader");
      expect(await tried(c, "select missing_since from fuel_station_watch")).toBe("42501");
      expect(await tried(c, "select deleted_at from fuel_stations")).toBe("ok");
    });
  });

  it("the way back in the file's head restores what 0457 left", async () => {
    const sql = readFileSync(new URL(`../db/migrations/${FILE}`, import.meta.url), "utf8");
    const back = [...sql.slice(sql.indexOf("-- rollback:")).matchAll(/^-- {3}(.*)$/gmu)].map((m) => m[1] ?? "").filter((l) => !/^(?:begin;|commit;)/u.test(l));
    expect(back).toHaveLength(3);
    await t.planted(async (c) => {
      await c.query(back.join("\n"));
      const left = await c.query(
        `select (select count(*)::int from pg_attribute where attrelid = 'public.fuel_station_watch'::regclass and attname = 'missing_since' and not attisdropped) as col,
                (select count(*)::int from unnest(array['deleted_at', 'deleted_reason', 'deleted_run_id']) k where has_column_privilege('viafrei_live_ingestor', 'public.fuel_stations', k, 'UPDATE')) as withdraws,
                has_column_privilege('viafrei_live_ingestor', 'public.fuel_stations', 'last_seen_at', 'UPDATE') as sees,
                (select count(*)::int from schema_migrations where version = 458) as ledger`,
      );
      expect(left.rows).toEqual([{ col: 0, withdraws: 0, sees: true, ledger: 0 }]);
    });
  });

  it("applied again, changes nothing", async () => {
    await rerunIsNoop(
      t,
      FILE,
      `select c.relname, a.attname, a.attnum, a.attacl::text as acl, col_description(c.oid, a.attnum) as told
         from pg_class c join pg_attribute a on a.attrelid = c.oid and a.attnum > 0
        where c.oid in ('public.fuel_station_watch'::regclass, 'public.fuel_stations'::regclass) order by 1, 3`,
    );
  });
});
