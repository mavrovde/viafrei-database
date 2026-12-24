/**
 * 0431: the sources of a private person get neutral ids in every table.
 *
 * A new database holds the neutral ids already (0394 to 0404 spell them), so each case first gives the four sources
 * made-up old ids, in every table, and then runs the file.
 *
 *  - the offer with a status feed gets the first number, the others follow in the order of their ids;
 *  - no text, list or json column of any table holds an old id afterwards, and every table is as it was before the
 *    old ids were put in; found by the whole row (small tables) or by the columns that name the source (large ones);
 *  - a source that only the register knows, not the ingestor, gets its number too;
 *  - no trigger runs, run again the file changes nothing;
 *  - any other set of private persons' sources, a number that is taken and a row under both ids stop the file;
 *  - every column that names a source is one the file looks at in a large table;
 *  - ingestor.sources refuses a private person's source under any other id.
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

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0431 neutral source ids", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0431 test did not run");
    });
  });
}

const FILE = readFileSync(join(REPO, "db", "migrations", "0431_neutral_source_ids.sql"), "utf8");
/** Made-up old ids and the neutral id each must get: the pair comes first although its id is not the first. */
const OLD = {
  afir_somebody_stat: "afir_privat_laden_01_stat",
  afir_somebody_dyn: "afir_privat_laden_01_dyn",
  afir_anybody_stat: "afir_privat_laden_02_stat",
  afir_nobody_stat: "afir_privat_laden_03_stat",
} as const;
const SITE = "afir_somebody_stat";
const STATUS = "afir_somebody_dyn";
const NEW_SITE = OLD[SITE];
const NEW_STATUS = OLD[STATUS];
/** `large`: every table is treated as a large one, or each of more bytes than that. */
function file(large: boolean | number = false): string {
  expect(FILE).toContain("32 * 1024 * 1024");
  return large === false ? FILE : FILE.replace("32 * 1024 * 1024", large === true ? "-1" : String(large));
}

describe.skipIf(url === undefined)("0431 neutral source ids", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "neutral0431");
  const q = async <T = Record<string, unknown>>(c: pg.PoolClient, sql: string, p: unknown[] = []): Promise<T[]> => (await c.query(sql, p)).rows as T[];

  const tables = async (c: pg.PoolClient): Promise<string[]> =>
    (
      await q<{ rel: string }>(
        c,
        `select c.oid::regclass::text rel from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where c.relkind in ('r', 'p') and not c.relispartition and n.nspname !~ '^(pg_|information_schema)' and c.relname <> 'spatial_ref_sys' order by 1`,
      )
    ).map((r) => r.rel);
  /** Rows per table with `text` anywhere in them. */
  const holding = async (c: pg.PoolClient, text: string): Promise<Record<string, number>> => {
    const out: Record<string, number> = {};
    for (const rel of await tables(c)) {
      const [r] = await q<{ n: string }>(c, `select count(*) n from ${rel} x where strpos(x::text, $1) > 0`, [text]);
      if (r !== undefined && r.n !== "0") out[rel] = Number(r.n);
    }
    return out;
  };
  /** A fingerprint per table that holds a row with "afir_". */
  const state = async (c: pg.PoolClient): Promise<Record<string, string>> => {
    const out: Record<string, string> = {};
    for (const rel of Object.keys(await holding(c, "afir_"))) {
      const [r] = await q<{ h: string }>(c, `select md5(string_agg(x::text, e'\\n' order by x::text collate "C")) h from ${rel} x`);
      out[rel] = r?.h ?? "";
    }
    return out;
  };

  /** Rows of a load under the neutral ids; then every table's rows are given the old ids, as an older database holds them. */
  const plant = async (c: pg.PoolClient): Promise<Record<string, string>> => {
    await c.query("insert into ingestor.units (name, mode, members, config_sha256) values ('vf0431', 'cron', $1, repeat('0', 64))", [[NEW_SITE, "afir_eulektro_stat"]]);
    for (const id of Object.values(OLD)) await source(c, id, "Privatperson");
    await c.query("insert into public.feed_runs (feed_key, status, raw_path, finished_at) values ($1, 'ok', $2, now()), ($1, 'ok', null, now())", [NEW_SITE, `/raw/${NEW_SITE}/1.json`]);
    await c.query("insert into public.charging_sites (source_feed, site_id, geom) values ($1, 's1', 'SRID=4326;POINT(9 50)'), ('afir_eulektro_stat', 's1', 'SRID=4326;POINT(9 50)')", [NEW_SITE]);
    await c.query("insert into public.charging_points (source_feed, point_key, evse_id, site_id, geom) values ($1, 'p1', 'DE*VF*E1', 's1', 'SRID=4326;POINT(9 50)')", [NEW_SITE]);
    await c.query("insert into public.charging_point_status (observed_at, evse_id, source_feed, status, exchange_protocol, raw) values (now(), 'DE*VF*E1', $1, 'available', 'snapshot', '{}')", [NEW_STATUS]);
    const before = await state(c);
    await c.query("alter table ingestor.sources drop constraint sources_private_person_id");
    await c.query("set local session_replication_role = replica");
    const always = await q<{ off: string; on: string }>(
      c,
      `select format('alter table %s disable trigger %I', tgrelid::regclass, tgname) off, format('alter table %s enable always trigger %I', tgrelid::regclass, tgname) as on
         from pg_trigger where tgrelid = 'public.feed_runs'::regclass and tgenabled = 'A'`,
    );
    expect(always).not.toEqual([]);
    for (const x of always) await c.query(x.off);
    for (const [old, now] of Object.entries(OLD))
      for (const rel of Object.keys(await holding(c, now))) {
        const cols = await q<{ set: string }>(
          c,
          `select string_agg(format('%1$I = replace(%1$I::text, $1, $2)::%2$s', a.attname, format_type(a.atttypid, a.atttypmod)), ', ') as set
             from pg_attribute a where a.attrelid = $1::regclass and a.attnum > 0 and not a.attisdropped and a.attgenerated = ''
              and a.atttypid in ('text'::regtype, 'text[]'::regtype, 'jsonb'::regtype)`,
          [rel],
        );
        await c.query(`update ${rel} x set ${cols[0]?.set ?? ""} where strpos(x::text, $1) > 0`, [now, old]);
      }
    for (const x of always) await c.query(x.on);
    await c.query("set local session_replication_role = origin");
    return before;
  };
  /** Each trigger that is not enabled as most are. */
  const enabled = (c: pg.PoolClient): Promise<unknown[]> => q(c, "select tgrelid::regclass::text || ' ' || tgname g, tgenabled e from pg_trigger where not tgisinternal and tgenabled <> 'O' order by 1");
  const source = (c: pg.PoolClient, id: string, publisher: string): Promise<unknown> =>
    c.query(
      `insert into ingestor.sources (id, name, domain, provider, config_sha256, status, publisher, country, added_in, licence_id, attribution, schedule, registered_by)
       values ($1, 'x', 'charging', 'mobilithek', repeat('0', 64), 'enabled', $2, 'DE', '0.1.0', 'x', 'x', '{}', 'test')`,
      [id, publisher],
    );

  it("a new database holds the neutral ids, and the file changes nothing there", async () => {
    await t.planted(async (c) => {
      const before = await state(c);
      expect(Object.keys(before)).toContain("source_register");
      await c.query(file());
      expect(await state(c)).toEqual(before);
    });
  });

  it.each([
    ["small", false],
    ["large", true],
  ])("gives every row its neutral id, found as in a %s table", async (_, large) => {
    await t.planted(async (c) => {
      const before = await plant(c);
      const site = Object.keys(await holding(c, SITE));
      expect(site).toEqual(expect.arrayContaining(["ingestor.sources", "ingestor.units", "source_register", "source_family_rules", "source_rules", "feed_source_links", "charging_feed_register", "feed_runs", "charging_sites", "charging_points"]));
      expect(Object.keys(await holding(c, STATUS))).toContain("charging_point_status");
      // the pattern of a rule names no source by a column of its own; the rules are few, so the table is never a large one
      if (large) await c.query("update public.source_rules set pattern = replace(replace(replace(replace(pattern, $1, 'x1'), $2, 'x2'), $3, 'x3'), $4, 'x4')", Object.keys(OLD));

      // in a large table a row that names its source nowhere is not looked for: a note alone keeps its text
      const note = "select last_pod note from ingestor.units where name = 'vf0431-other'";
      await c.query("insert into ingestor.units (name, mode, members, config_sha256, last_pod) values ('vf0431-other', 'cron', '{x}', repeat('0', 64), $1)", [`as ${SITE}`]);
      const triggers = await enabled(c);
      await c.query(file(large));
      expect(await q(c, note)).toEqual([{ note: `as ${large ? SITE : NEW_SITE}` }]);
      await c.query("delete from ingestor.units where name = 'vf0431-other'");
      expect(await enabled(c)).toEqual(triggers);
      for (const old of Object.keys(OLD)) expect(await holding(c, old), old).toEqual({});
      const after = await state(c);
      if (large) for (const m of [before, after]) for (const k of ["source_rules", "source_family_rules"]) Reflect.deleteProperty(m, k);
      expect(after).toEqual(before);
      expect(await q(c, "show session_replication_role")).toEqual([{ session_replication_role: "origin" }]);

      const again = await state(c);
      await c.query(file(large));
      expect(await state(c)).toEqual(again);
    });
  });

  it.each([
    ["one of the four", ["afir_nobody_stat"]],
    ["none of the four", Object.keys(OLD)],
  ])("finds a source by the register alone: the ingestor has not registered %s", async (what, gone) => {
    await t.planted(async (c) => {
      const before = await plant(c);
      await c.query("delete from ingestor.sources where id = any ($1)", [gone]);
      await c.query(file());
      for (const old of Object.keys(OLD)) expect(await holding(c, old), old).toEqual({});
      const after = await state(c);
      for (const m of [before, after]) Reflect.deleteProperty(m, "ingestor.sources");
      expect(after, what).toEqual(before);
      expect(await q(c, "select id from ingestor.sources where id = any ($1) order by 1", [Object.values(OLD)])).toHaveLength(4 - gone.length);
    });
  });

  it("counts what a table keeps in its TOAST: a small one with a large text is a large table", async () => {
    await t.planted(async (c) => {
      await plant(c);
      await c.query(
        `insert into ingestor.units (name, mode, members, config_sha256, last_pod)
         select 'vf0431-other', 'cron', '{x}', repeat('0', 64), $1 || string_agg(md5(random()::text), '') from generate_series(1, 20000)`,
        [`as ${SITE} `],
      );
      const [size] = await q<{ heap: number; whole: number }>(c, "select pg_relation_size('ingestor.units')::int heap, pg_table_size('ingestor.units')::int whole");
      expect(size!.heap).toBeLessThan(100_000);
      expect(size!.whole).toBeGreaterThan(200_000);
      const note = async (): Promise<string | undefined> => (await q<{ w: string }>(c, "select split_part(last_pod, ' ', 2) w from ingestor.units where name = 'vf0431-other'"))[0]?.w;
      await c.query("update public.source_rules set pattern = 'x' where pattern ~ any ($1)", [Object.keys(OLD)]);
      await c.query("savepoint s");
      await c.query(file(100_000));
      expect(await note()).toBe(SITE);
      await c.query("rollback to savepoint s");
      await c.query(file(100_000_000));
      expect(await note()).toBe(NEW_SITE);
    });
  });

  it("stops at any other set, at a number that is taken and at a row under both ids, and changes nothing", async () => {
    const site = "insert into public.charging_sites (source_feed, site_id, geom) values ($1, 's1', 'SRID=4326;POINT(9 50)')";
    const cases: readonly [what: string, code: string, change: (c: pg.PoolClient) => Promise<unknown>][] = [
      ["a fifth source", "P0001", (c) => source(c, "afir_fifth_stat", "Privatperson")],
      ["a source of no kind", "P0001", (c) => source(c, "afir_fifth", "Eine Privatperson")],
      ["one of four has gone", "P0001", async (c) => {
        await c.query("update public.source_register set attribution_text = 'x' where source_id = 'afir_nobody_stat'");
        await c.query("update ingestor.sources set publisher = 'x' where id = 'afir_nobody_stat'");
      }],
      ["the number is taken", "P0001", (c) => source(c, NEW_SITE, "Firma")],
      ["a row under both ids", "23505", (c) => c.query(site, [NEW_SITE])],
    ];
    for (const [what, code, change] of cases)
      await t.planted(async (c) => {
        await plant(c);
        await change(c);
        const before = await state(c);
        await c.query("savepoint s");
        await expect(c.query(file()), what).rejects.toMatchObject({ code });
        await c.query("rollback to savepoint s");
        expect(await state(c), what).toEqual(before);
      });
  });

  it("looks at every column that names a source", async () => {
    await t.planted(async (c) => {
      const named = /v_named constant text := '([^']+)'/.exec(FILE)?.[1] ?? "";
      const missed = await q<{ col: string }>(
        c,
        `select distinct a.attname as col from pg_class c join pg_namespace n on n.oid = c.relnamespace
           join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped and a.atttypid in ('text'::regtype, 'text[]'::regtype)
          where c.relkind in ('r', 'p') and not c.relispartition and n.nspname !~ '^(pg_|information_schema)'
            and a.attname ~ '(source|feed|famil|member)' and a.attname !~ $1 order by 1`,
        [named],
      );
      // none of these is an id of a source: names, links, versions, words of a note, ids of the provider's own
      expect(missed.map((r) => r.col)).toEqual([
        "facilities_source",
        "families",
        "feed_version",
        "known_feeds", // feed keys, but 0438 made the column, after 0431 had renamed them
        "level_source",
        "licence_source",
        "position_source",
        "source_name",
        "source_note_de",
        "source_note_en",
        "source_publisher",
        "source_ref",
        "source_stop_ids",
        "source_url",
        "source_version",
      ]);
    });
  });

  it("a private person's source is taken under a neutral id alone", async () => {
    await t.planted(async (c) => {
      const add = async (id: string, publisher: string): Promise<string> => {
        await c.query("savepoint a");
        try {
          await source(c, id, publisher);
          return "taken";
        } catch (e) {
          return (e as { constraint?: string }).constraint ?? "?";
        } finally {
          await c.query("rollback to savepoint a");
        }
      };
      expect(await add(SITE, "Privatperson")).toBe("sources_private_person_id");
      expect(await add(SITE, "Eine Privatperson aus Musterstadt")).toBe("sources_private_person_id");
      expect(await add("afir_privat_somebody_01_stat", "Privatperson")).toBe("sources_private_person_id");
      expect(await add("afir_privat_laden_01_somebody", "Privatperson")).toBe("sources_private_person_id");
      expect(await add("somebody_privat_laden_01", "Privatperson")).toBe("sources_private_person_id");
      expect(await add("privat_parken_07", "Privatperson")).toBe("taken");
      expect(await add("afir_privat_laden_04_dyn", "Privatperson")).toBe("taken");
      expect(await add(SITE, "Somebody GmbH")).toBe("taken");
    });
  });
});
