/**
 * 0360: control.data_status carries a row for every loaded source family the ledgers hold under other keys
 * (viafrei-api #154), folded from control.family_status_sources.
 *
 *  - a family's row folds its loaded parts: the latest change, the OLDEST confirmation (none while a part has
 *    none), the longest cadence, paused only when every part is, stale when any part is;
 *  - a family with no loaded part has no row; a family with a ledger row of its own keeps that row alone;
 *  - the driving rules are dated by their newest reviewed_on, a constant by its changed_at;
 *  - the view keeps its columns and types, every mapped family is a registered source, the table's shape refuses a
 *    constant without its instant and a rules or constant row keyed elsewhere, and api_reader reads the family rows;
 *  - run again over its own result, the file is a no-op.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { loadConfig } from "../src/config.js";
import { DatabaseService } from "../src/service.js";
import { DomainDb, endPool } from "./domain-db.js";
import { one, refused, requireDb, rows, url } from "./schema-db.js";

requireDb("0360 data status families");

const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };

type State = { ledger: "feed" | "ingest"; key: string; cadence?: number; success?: string | null; changed?: string | null; refused?: string | null };
const plant = async (c: pg.ClientBase, states: readonly State[]): Promise<void> => {
  for (const s of states) {
    await c.query(
      `insert into control.feed_state (ledger, key, cadence_s, last_attempt_at, last_success_at, last_changed_at, refused_since, updated_at)
       values ($1, $2, $3, $4::timestamptz, $4::timestamptz, $5::timestamptz, $6::timestamptz, now())
       on conflict (ledger, key) do update set cadence_s = excluded.cadence_s, last_attempt_at = excluded.last_attempt_at,
         last_success_at = excluded.last_success_at, last_changed_at = excluded.last_changed_at, refused_since = excluded.refused_since`,
      [s.ledger, s.key, s.cadence ?? null, s.success === undefined ? "2026-11-29 08:00Z" : s.success, s.changed ?? null, s.refused ?? null],
    );
  }
};
const family = (c: pg.ClientBase, key: string): Promise<Record<string, unknown>[]> =>
  rows(c, "select ledger, key, cadence_s, held_since, last_changed_at, paused, pause_reason, stale from control.data_status where key = $1 order by ledger", [key]);

describe.skipIf(url === undefined)("0360 data status families", () => {
  const t = new DomainDb(url ?? "postgresql://x@127.0.0.1/x", "families0360");

  beforeAll(async () => {
    await t.make([]);
  }, 900_000);

  afterAll(async () => {
    await t.drop();
  });

  it("a family's row folds its loaded parts: latest change, oldest confirmation, longest cadence", async () => {
    await t.planted(async (c) => {
      await c.query("delete from control.feed_state where key in ('zhv', 'gazetteer')");
      await plant(c, [
        { ledger: "ingest", key: "zhv", cadence: 3600, success: "2026-11-29 01:05Z", changed: "2026-11-24 00:46Z" },
        { ledger: "ingest", key: "gazetteer", cadence: 86400, success: "2026-11-28 01:05Z", changed: "2026-11-29 01:05Z" },
      ]);
      expect(await family(c, "delfi_zhv")).toEqual([
        {
          ledger: "family",
          key: "delfi_zhv",
          cadence_s: 86400,
          held_since: new Date("2026-11-28T01:05:00Z"),
          last_changed_at: new Date("2026-11-29T01:05:00Z"),
          paused: false,
          pause_reason: null,
          stale: true,
        },
      ]);
      // a part never confirmed: the family is not confirmed either
      await plant(c, [{ ledger: "ingest", key: "zhv", cadence: 3600, success: null, changed: "2026-11-24 00:46Z" }]);
      expect((await family(c, "delfi_zhv"))[0]).toMatchObject({ held_since: null, last_changed_at: new Date("2026-11-29T01:05:00Z") });
    });
  });

  it("paused only when every part is, with the parts' reason", async () => {
    await t.planted(async (c) => {
      await c.query("delete from control.feed_state where key in ('zhv', 'gazetteer')");
      await plant(c, [
        { ledger: "ingest", key: "zhv", cadence: 3600, changed: "2026-11-24 00:46Z", refused: "2026-11-29 07:00Z" },
        { ledger: "ingest", key: "gazetteer", cadence: 86400, changed: "2026-11-29 01:05Z" },
      ]);
      expect((await family(c, "delfi_zhv"))[0]).toMatchObject({ paused: false, pause_reason: null });
      await plant(c, [{ ledger: "ingest", key: "gazetteer", cadence: 86400, changed: "2026-11-29 01:05Z", refused: "2026-11-29 07:00Z" }]);
      expect((await family(c, "delfi_zhv"))[0]).toMatchObject({ paused: true, pause_reason: "budget" });
    });
  });

  it("one ledger row serves many families, and a family with no loaded part has none", async () => {
    await t.planted(async (c) => {
      await c.query("delete from control.feed_state where key = 'parkapi_bw'");
      expect(await one(c, "select count(*)::int as n from control.data_status where key like 'parkapi\\_bw\\_%'")).toEqual({ n: 0 });
      await plant(c, [{ ledger: "feed", key: "parkapi_bw", changed: "2026-11-29 09:55Z" }]);
      expect(
        await one(c, "select count(*)::int as n, min(last_changed_at) as at from control.data_status where ledger = 'family' and key like 'parkapi\\_bw\\_%'"),
      ).toEqual({ n: 15, at: new Date("2026-11-29T09:55:00Z") });
    });
  });

  it("a family with a ledger row of its own keeps that row alone", async () => {
    await t.planted(async (c) => {
      await plant(c, [
        { ledger: "ingest", key: "tmc_lcl", changed: "2026-10-12 10:47Z" },
        { ledger: "ingest", key: "bast_lcl", changed: "2026-11-01 00:00Z" },
      ]);
      expect((await family(c, "bast_lcl")).map((r) => [r["ledger"], r["last_changed_at"]])).toEqual([["ingest", new Date("2026-11-01T00:00:00Z")]]);
    });
  });

  it("the driving rules are dated by their newest review, a constant by its instant", async () => {
    await t.planted(async (c) => {
      const want = await one<{ at: Date }>(
        c,
        `select (greatest((select max(reviewed_on) from public.driving_rule_topics), (select max(reviewed_on) from public.driving_rule_facts),
                          (select max(reviewed_on) from public.lez_list_entries))::timestamp at time zone 'UTC') as at`,
      );
      expect((await family(c, "viafrei_rules"))[0]).toMatchObject({ ledger: "family", last_changed_at: want.at, held_since: want.at, paused: false, stale: false });
      await c.query("update public.driving_rule_facts set reviewed_on = '2099-01-02' where fact_key = (select min(fact_key) from public.driving_rule_facts)");
      expect((await family(c, "viafrei_rules"))[0]).toMatchObject({ last_changed_at: new Date("2099-01-02T00:00:00Z") });
      expect(await family(c, "destatis_gv_laender")).toEqual([
        { ledger: "family", key: "destatis_gv_laender", cadence_s: null, held_since: new Date("2026-11-03T17:01:27Z"), last_changed_at: new Date("2026-11-03T17:01:27Z"), paused: false, pause_reason: null, stale: false },
      ]);
    });
  });

  it("the view keeps its columns and types; every mapped family is a registered source", async () => {
    expect(
      (
        await rows<{ c: string }>(
          t.pool,
          `select attname || ':' || format_type(atttypid, atttypmod) as c from pg_attribute
            where attrelid = 'control.data_status'::regclass and attnum > 0 and not attisdropped order by attnum`,
        )
      ).map((r) => r.c),
    ).toEqual([
      "ledger:text",
      "key:text",
      "budget_key:text",
      "cadence_s:integer",
      "next_due_at:timestamp with time zone",
      "held_since:timestamp with time zone",
      "held_age_s:bigint",
      "last_changed_at:timestamp with time zone",
      "paused:boolean",
      "pause_reason:text",
      "budget_hit:text",
      "paused_since:timestamp with time zone",
      "resumes_at:timestamp with time zone",
      "stale:boolean",
    ]);
    expect(
      await rows(t.pool, "select distinct f.family from control.family_status_sources f where not exists (select from public.source_register g where g.source_id = f.family)"),
    ).toEqual([]);
    expect(await one(t.pool, "select count(distinct family)::int as n from control.family_status_sources")).toEqual({ n: 31 });
  });

  it("a reader's ledger and key still reach the ledger rows: no materialized step, no family branch for a ledger read", async () => {
    const plan = async (sql: string): Promise<string> =>
      (await rows<{ "QUERY PLAN": string }>(t.pool, `explain ${sql}`)).map((r) => r["QUERY PLAN"]).join("\n");
    const keyed = await plan("select * from control.data_status where ledger = 'feed' and key = 'parkapi_bw'");
    expect(keyed).not.toMatch(/CTE/);
    expect(keyed).not.toMatch(/family_status_sources/);
    expect(await plan("select * from control.data_status where key = 'flix_transit'")).not.toMatch(/CTE/);
  });

  it("the table refuses a constant without its instant, a rules or constant row keyed elsewhere, a bad family, ledger, key or loader", async () => {
    await t.planted(async (c) => {
      const ins = (v: string): Promise<unknown> => refused(c, `insert into control.family_status_sources (family, ledger, key, changed_at, loader) values ${v}`);
      expect(await ins("('x_const', 'constant', 'x_const', null, 'l')")).toMatchObject({ code: "23514" });
      expect(await ins("('x_feed', 'feed', 'k', now(), 'l')")).toMatchObject({ code: "23514" });
      expect(await ins("('x_rules', 'rules', 'other', null, 'l')")).toMatchObject({ code: "23514" });
      expect(await ins("('x_feed', 'feed', 'k', null, ' ')")).toMatchObject({ code: "23514" });
      expect(await ins("('X-Feed', 'feed', 'k', null, 'l')")).toMatchObject({ code: "23514" });
      expect(await ins("('x_feed', 'other', 'k', null, 'l')")).toMatchObject({ code: "23514" });
      expect(await ins("('x_feed', 'feed', ' ', null, 'l')")).toMatchObject({ code: "23514" });
      expect(await ins("('x_feed', 'feed', 'k', null, 'l')")).toBeNull();
    });
  });

  it("api_reader reads the family rows; PUBLIC reads nothing of the table", async () => {
    await t.planted(async (c) => {
      await c.query("set local role api_reader");
      expect(await one(c, "select count(*)::int > 0 as some from control.data_status where ledger = 'family'")).toEqual({ some: true });
    });
    expect(await one(t.pool, "select has_table_privilege('public', 'control.family_status_sources', 'select') as p")).toEqual({ p: false });
  });

  it("run again over its own result, the file is a no-op", async () => {
    const q = `select pg_get_viewdef('control.data_status'::regclass) as v,
                      (select array_agg(f::text order by f::text) from control.family_status_sources f) as m`;
    const before = await one(t.pool, q);
    await t.pool.query("delete from schema_migrations where version = 360");
    const svc = new DatabaseService({ config: loadConfig({ DATABASE_URL: t.url, DB_MIGRATE_LOCK_PAUSE_S: "1" }, "serve"), log: quiet });
    try {
      const run = await svc.migrate("cli");
      expect(run.ok, run.lines.join("\n")).toBe(true);
      expect(run.lines.filter((l) => l.startsWith("applying")).map((l) => l.split(" ")[1])).toEqual(["0360_data_status_families.sql"]);
    } finally {
      await endPool(svc.pool, () => svc.close());
    }
    expect(await one(t.pool, q)).toEqual(before);
  });
});
