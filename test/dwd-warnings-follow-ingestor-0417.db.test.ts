/**
 * 0417: the DWD warnings' status, holdings and held-rows figure follow viafrei-ingestor, whose tables the API answers
 * from.
 *
 *  - the morning of 2026-12-22 again, through the run ledger: the main app's runs succeed, the ingestor's last good run
 *    is 40 minutes old and its runs since failed: dwd_warnings reads as stale; the next good run ends it;
 *  - the main app stopped and the ingestor running: the families read as fresh;
 *  - each family has one status row, the fold of the ingestor's; its own ledger row stays in control.ledger_status;
 *  - with no ledger row of the ingestor the family keeps its own; every other key reads as before;
 *  - the holdings name the API's families from domains.weather_warnings; the rollup's figure is that table's;
 *  - the file refuses a superseding key without a cadence and a rollup function without its entry; run again over its
 *    own result, it is a no-op;
 *  - the rollback note, run as it is written, gives 0360's status, 0363's holdings and the rollup's old entry back; the
 *    file applies again after it.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { DomainDb, rerunIsNoop } from "./domain-db.js";
import { one, refused, requireDb, rows, url } from "./schema-db.js";

requireDb("0417 DWD warnings follow the ingestor");

const FILE = "0417_dwd_warnings_follow_ingestor.sql";
const text = (file: string): string => readFileSync(new URL(`../db/migrations/${file}`, import.meta.url), "utf8");
const DE = "dwd-warnungen-gemeinden";
const EN = "dwd-cap-en";

/** A finished run in the ledger, `ago` before now; 0306's trigger folds it into control.feed_state. */
const run = (c: pg.ClientBase, key: string, ago: string, status: "ok" | "error" = "ok"): Promise<unknown> =>
  c.query(
    `insert into feed_runs (feed_key, started_at, finished_at, status, items_seen, items_inserted, error)
     values ($1, now() - $2::interval - interval '5 seconds', now() - $2::interval, $3, 7255, 0, case when $3 = 'error' then 'statement timeout' end)`,
    [key, ago, status],
  );
/** No ledger row of the four keys, then their cadences as production declares them. */
const clean = async (c: pg.ClientBase): Promise<void> => {
  await c.query("delete from control.feed_state where key = any($1)", [["dwd_warnings", "dwd_warnings_en", DE, EN]]);
};
const cadence = (c: pg.ClientBase): Promise<unknown> =>
  c.query("update control.feed_state set cadence_s = case key when 'dwd_warnings' then 330 else 300 end where key = any($1)", [["dwd_warnings", "dwd_warnings_en", DE, EN]]);
const status = (c: pg.ClientBase, key: string): Promise<Record<string, unknown>[]> =>
  rows(c, "select ledger, cadence_s, round(held_age_s / 60.0)::int as minutes, paused, stale from control.data_status where key = $1 order by ledger", [key]);

/** 0360's text of control.data_status over the mapping rows it knew (none supersedes), as the temporary view data_status_0360. */
const view0360 = async (c: pg.ClientBase): Promise<void> => {
  const m = text("0360_data_status_families.sql");
  const head = "create or replace view control.data_status as\n";
  const from = m.indexOf(head);
  const to = m.indexOf(";\n\ncomment on view control.data_status");
  expect(from).toBeGreaterThan(0);
  expect(to).toBeGreaterThan(from);
  const parts = m.slice(from + head.length, to).split("FROM control.family_status_sources f\n");
  expect(parts).toHaveLength(3);
  await c.query(`create temp view data_status_0360 as ${parts.join("FROM (select * from control.family_status_sources where not supersedes) f\n")}`);
};
/** How many rows of `a` are not in `b`. */
const except = async (c: pg.ClientBase, a: string, b: string, where = ""): Promise<number> =>
  (await one<{ n: number }>(c, `select count(*)::int as n from ((select * from ${a} ${where}) except all (select * from ${b} ${where})) d`)).n;
/** The statements of 0417's rollback note between its begin and its commit, without the comment marks. */
const rollbackNote = (): string => {
  const lines = text(FILE).split("\n");
  const from = lines.indexOf("--   begin;");
  const to = lines.indexOf("--   commit;");
  expect(from).toBeGreaterThan(0);
  expect(to).toBeGreaterThan(from);
  const body = lines.slice(from + 1, to);
  expect(body.filter((l) => !l.startsWith("--   "))).toEqual([]);
  return body.map((l) => l.slice(5)).join("\n");
};

describe.skipIf(url === undefined)("0417 DWD warnings follow the ingestor", () => {
  const t = new DomainDb(url ?? "postgresql://x@127.0.0.1/x", "follow0417");

  beforeAll(async () => {
    await t.make([]);
  }, 900_000);

  afterAll(async () => {
    await t.drop();
  });

  it("the main app's runs succeed, the ingestor's last good run is 40 minutes old: the status says stale", async () => {
    await t.planted(async (c) => {
      await clean(c);
      for (const m of [38, 33, 28, 22, 17, 11, 6, 1]) await run(c, "dwd_warnings", `${String(m)} minutes`);
      await run(c, DE, "50 minutes");
      await run(c, DE, "40 minutes");
      for (const m of [30, 20, 5]) await run(c, DE, `${String(m)} minutes`, "error");
      await cadence(c);
      expect(await status(c, "dwd_warnings")).toEqual([{ ledger: "family", cadence_s: 300, minutes: 40, paused: false, stale: true }]);
      // the main app's own row is what hid it: fresh, and still in the ledger's view
      expect(await rows(c, "select key, stale from control.ledger_status where key = any($1) order by key collate \"C\"", [["dwd_warnings", DE]])).toEqual([
        { key: DE, stale: true },
        { key: "dwd_warnings", stale: false },
      ]);
      await run(c, DE, "0 minutes");
      await cadence(c);
      expect(await status(c, "dwd_warnings")).toEqual([{ ledger: "family", cadence_s: 300, minutes: 0, paused: false, stale: false }]);
    });
  });

  it("the main app stopped a week ago, the ingestor runs: both families are fresh", async () => {
    await t.planted(async (c) => {
      await clean(c);
      for (const key of ["dwd_warnings", "dwd_warnings_en"]) await run(c, key, "7 days");
      for (const key of [DE, EN]) await run(c, key, "2 minutes");
      await cadence(c);
      for (const key of ["dwd_warnings", "dwd_warnings_en"]) {
        expect(await status(c, key), key).toEqual([{ ledger: "family", cadence_s: 300, minutes: 2, paused: false, stale: false }]);
      }
    });
  });

  it("three cadences is the bound: fresh at 14 minutes, stale at 16", async () => {
    await t.planted(async (c) => {
      await clean(c);
      await run(c, DE, "14 minutes");
      await run(c, EN, "16 minutes");
      await cadence(c);
      expect((await status(c, "dwd_warnings"))[0]).toMatchObject({ stale: false });
      expect((await status(c, "dwd_warnings_en"))[0]).toMatchObject({ stale: true });
    });
  });

  it("with no ledger row of the ingestor the family keeps its own; a family that does not supersede still yields to its own row", async () => {
    await t.planted(async (c) => {
      await clean(c);
      await run(c, "dwd_warnings", "2 minutes");
      await cadence(c);
      expect(await status(c, "dwd_warnings")).toEqual([{ ledger: "feed", cadence_s: 330, minutes: 2, paused: false, stale: false }]);
      expect(await status(c, "dwd_warnings_en")).toEqual([]);
      for (const key of ["leipzig_pr", "leipzig_pr_standorte"]) await run(c, key, "3 minutes");
      expect((await status(c, "leipzig_pr_standorte")).map((r) => r["ledger"])).toEqual(["feed"]);
    });
  });

  it("every other key has the row 0360's view gives it", async () => {
    await t.planted(async (c) => {
      await clean(c);
      for (const key of ["dwd_warnings", DE, EN, "parkapi_bw", "leipzig_pr", "hh_tld", "hh_lichtsignalanlagen", "flix-stops"]) await run(c, key, "4 minutes");
      await cadence(c);
      await view0360(c);
      const both = "where key <> all('{dwd_warnings,dwd_warnings_en}')";
      expect(await one(c, `select count(*)::int > 20 as some from control.data_status ${both}`)).toEqual({ some: true });
      expect(await except(c, "control.data_status", "data_status_0360", both)).toBe(0);
      expect(await except(c, "data_status_0360", "control.data_status", both)).toBe(0);
      // and the two families did change: 0360 shows the main app's row, and no row of the unmapped English family
      expect(await rows(c, "select ledger, key from data_status_0360 where key in ('dwd_warnings', 'dwd_warnings_en')")).toEqual([{ ledger: "feed", key: "dwd_warnings" }]);
      expect(await rows(c, "select ledger, key from control.data_status where key in ('dwd_warnings', 'dwd_warnings_en') order by key")).toEqual([
        { ledger: "family", key: "dwd_warnings" },
        { ledger: "family", key: "dwd_warnings_en" },
      ]);
    });
  });

  it("the warnings' holdings are the families of domains.weather_warnings under the API's names, recounted by the ingestor's call", async () => {
    await t.planted(async (c) => {
      const held = (): Promise<unknown[]> => rows(c, "select source_ref, ruled from control.family_holdings where dataset = 'warnings' order by 1");
      const refresh = (table: string): Promise<unknown> => one(c, "select control.family_holdings_refresh(array[$1]) as n", [table]);
      await c.query("delete from domains.weather_warnings");
      for (const source of [DE, "zz-other-warnings"]) {
        await c.query(
          `insert into domains.weather_warnings (source_id, external_id, identifier, warncell_id, version, level, official_sha256, valid_from, area_sha256)
           values ($1, 'a:801000001:1', 'a', '801000001', 1, 2, repeat('a', 64), now(), repeat('b', 64))`,
          [source],
        );
      }
      expect(await refresh("domains.weather_warnings")).toEqual({ n: 1 });
      expect(await held()).toEqual([
        { source_ref: "dwd_warnings", ruled: null },
        { source_ref: "zz-other-warnings", ruled: null },
      ]);
      await c.query("delete from domains.weather_warnings where source_id = $1", [DE]);
      expect(await refresh("public.weather_warnings")).toEqual({ n: 0 });
      expect(await refresh("domains.weather_warnings")).toEqual({ n: 1 });
      expect(await held()).toEqual([{ source_ref: "zz-other-warnings", ruled: null }]);
    });
  });

  it("the rollup's weather_warnings figure is the domain table's estimate, not the old table's", async () => {
    await t.planted(async (c) => {
      await c.query("update pg_class set reltuples = 11 where oid = 'public.weather_warnings'::regclass");
      await c.query("update pg_class set reltuples = 22 where oid = 'domains.weather_warnings'::regclass");
      await c.query("select * from ops_rollup_refresh(now() - interval '1 hour', now())");
      expect(await rows(c, "select approx_rows::int as n from ops_rollup_held where kind = 'weather_warnings' and day = (now() at time zone 'Europe/Berlin')::date")).toEqual([{ n: 22 }]);
    });
  });

  it("the file refuses a superseding key without a cadence, and a rollup function without its entry", async () => {
    const sql = text(FILE);
    await t.planted(async (c) => {
      await clean(c);
      await run(c, DE, "2 minutes");
      await c.query("update public.feed_catalog set cadence_s = null where feed_key = $1", [DE]);
      await c.query("update control.feed_state set cadence_s = null where key = $1", [DE]);
      expect((await refused(c, sql))?.message).toMatch(/0417: dwd-warnungen-gemeinden has no cadence, so dwd_warnings would never read as stale/);
      await c.query("update control.feed_state set cadence_s = 300 where key = $1", [DE]);
      expect(await refused(c, sql)).toBeNull();
    });
    await t.planted(async (c) => {
      const { def } = await one<{ def: string }>(c, "select pg_get_functiondef('public.ops_rollup_refresh(timestamptz, timestamptz)'::regprocedure) as def");
      await c.query(def.replace("('domains.weather_warnings', 'weather_warnings')", "('domains.other', 'weather_warnings')"));
      expect((await refused(c, sql))?.message).toMatch(/0417: public\.ops_rollup_refresh does not list .* exactly once/);
    });
  });

  it("the rollback note, run as written: 0360's status for every key, 0363's holdings, the rollup's old entry; stale once the main app stopped; the file applies again", async () => {
    await t.planted(async (c) => {
      await clean(c);
      for (const key of ["dwd_warnings", "dwd_warnings_en"]) await run(c, key, "7 days");
      for (const key of [DE, EN, "parkapi_bw", "leipzig_pr", "flix-stops"]) await run(c, key, "2 minutes");
      await cadence(c);
      await view0360(c);
      // the two families differ from 0360's rows before the rollback, so the comparison after it says something
      expect(await except(c, "control.data_status", "data_status_0360")).toBe(2);
      const rollup = async (): Promise<string> => (await one<{ def: string }>(c, "select pg_get_functiondef('public.ops_rollup_refresh(timestamptz, timestamptz)'::regprocedure) as def")).def;
      const rollupBefore = await rollup();

      await c.query(rollbackNote());

      expect(await one(c, "select count(*)::int > 20 as some from control.data_status")).toEqual({ some: true });
      expect(await except(c, "control.data_status", "data_status_0360")).toBe(0);
      expect(await except(c, "data_status_0360", "control.data_status")).toBe(0);
      for (const key of ["dwd_warnings", "dwd_warnings_en"]) {
        expect((await status(c, key)).map((r) => [r["ledger"], r["stale"]]), key).toEqual([["feed", true]]);
      }
      const families0363 = /\('warnings', array\['public\.weather_warnings'\]::regclass\[\],\n\s*\$q\$([\s\S]*?)\$q\$\)/.exec(text("0363_family_holdings.sql"))?.[1];
      expect(families0363).toBeDefined();
      const held = await one<{ reads: boolean; families: string }>(c, "select reads::oid[] = array['public.weather_warnings'::regclass::oid] as reads, families from control.family_holdings_datasets where dataset = 'warnings'");
      const flat = (q: string | undefined): string | undefined => q?.replace(/\s+/g, " ");
      expect({ ...held, families: flat(held.families) }).toEqual({ reads: true, families: flat(families0363) });
      expect(await rollup()).toBe(rollupBefore.replace("('domains.weather_warnings', 'weather_warnings')", "('weather_warnings', 'weather_warnings')"));
      expect(await rows(c, "select version from schema_migrations where version = 417")).toEqual([]);

      await c.query(text(FILE));
      for (const key of ["dwd_warnings", "dwd_warnings_en"]) {
        expect((await status(c, key)).map((r) => [r["ledger"], r["stale"]]), key).toEqual([["family", false]]);
      }
      expect(await rollup()).toBe(rollupBefore);
    });
  });

  it("run again over its own result, the file is a no-op", async () => {
    await rerunIsNoop(
      t,
      FILE,
      `select pg_get_viewdef('control.data_status'::regclass) as v,
              pg_get_functiondef('public.ops_rollup_refresh(timestamptz, timestamptz)'::regprocedure) as f,
              (select array_agg(s::text order by s::text) from control.family_status_sources s) as m,
              (select row(d.reads, d.families)::text from control.family_holdings_datasets d where d.dataset = 'warnings') as h`,
    );
  });
});
