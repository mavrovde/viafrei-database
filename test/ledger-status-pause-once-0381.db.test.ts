/**
 * 0381: control.ledger_status reads the owner's pauses once per read (two grouped sets joined by key), not by
 * correlated subqueries copied into every column that uses the pause (viafrei-api #339).
 *
 *  - every row and column is the one 0360's text reads, over every pause path: a paused schedule row (with and
 *    without its instant), a 'source.' and a 'mobilithek.' switch, both, a switch set to 'false', a schedule row
 *    not paused, a key with a dot, a hold, a budget refusal, and no pause at all;
 *  - the whole read runs no subquery over source_schedule or runtime_config per row; a reader of one key still
 *    hands its key to the read, with no materialized step;
 *  - control.data_status keeps its rows; run again over its own result, the file is a no-op.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { DomainDb, rerunIsNoop } from "./domain-db.js";
import { one, requireDb, rows, url } from "./schema-db.js";

requireDb("0381 ledger status pause once");

/** 0360's select of control.ledger_status, the text this migration replaces. */
const before = (): string => {
  const m = readFileSync(new URL("../db/migrations/0360_data_status_families.sql", import.meta.url), "utf8");
  const head = "create or replace view control.ledger_status as\n";
  const from = m.indexOf(head);
  const to = m.indexOf(";\n\nrevoke all on table control.ledger_status");
  if (from < 0 || to < from) throw new Error("0360's ledger_status select not found");
  return m.slice(from + head.length, to);
};

type State = { key: string; ledger?: "feed" | "ingest"; refused?: string | null; budget?: string };
const plant = async (c: pg.ClientBase, states: readonly State[]): Promise<void> => {
  for (const s of states) {
    await c.query(
      `insert into control.feed_state (ledger, key, budget_key, cadence_s, last_attempt_at, last_success_at, last_changed_at, refused_since, updated_at)
       values ($1, $2, $4, 600, now() - interval '1 hour', now() - interval '1 hour', now() - interval '2 hours', $3::timestamptz, now())
       on conflict (ledger, key) do update set budget_key = excluded.budget_key, refused_since = excluded.refused_since`,
      [s.ledger ?? "ingest", s.key, s.refused ?? null, s.budget ?? null],
    );
  }
};
const schedule = (c: pg.ClientBase, key: string, state: string, pausedAt: string | null): Promise<pg.QueryResult> =>
  c.query(
    `insert into source_schedule (source_key, host, state, declared_cadence_s, granted_cadence_s, floor_s, paused_by, paused_at, paused_reason)
     values ($1, 'ingest-dwd', $2, 600, 600, 60, 'owner', $3::timestamptz, 'paused by the test')
     on conflict (source_key) do update set state = excluded.state, paused_at = excluded.paused_at`,
    [key, state, pausedAt],
  );
const switchOf = (c: pg.ClientBase, key: string, value: string, at: string): Promise<pg.QueryResult> =>
  c.query("insert into runtime_config (key, value, changed_by, reason, changed_at) values ($1, $2, 'owner', 'set by the test', $3::timestamptz)", [key, value, at]);
const except = async (c: pg.ClientBase, a: string, b: string): Promise<number> =>
  (await one<{ n: number }>(c, `select count(*)::int as n from ((select * from ${a}) except all (select * from ${b})) d`)).n;

describe.skipIf(url === undefined)("0381 ledger status pause once", () => {
  const t = new DomainDb(url ?? "postgresql://x@127.0.0.1/x", "pause0381");

  beforeAll(async () => {
    await t.make([]);
  }, 900_000);

  afterAll(async () => {
    await t.drop();
  });

  it("every row and column is 0360's, over every pause path", async () => {
    await t.planted(async (c) => {
      await c.query(`create temp view ledger_0360 as ${before()}`);
      await c.query("select set_config('viafrei.reason', 'planted by the 0381 test', true)");
      // a budget held for an hour (its shape trigger is deferred to a commit the rollback never reaches)
      await c.query("insert into control.budgets (budget_key, window_s, licence_max, licence_source, ceiling, hold_s) values ('t_budget', 3600, 10, 'the test', 10, 300)");
      await c.query("insert into control.budget_state (budget_key, held_until) values ('t_budget', now() + interval '1 hour')");
      await plant(c, [
        { key: "t_sched" },
        { key: "t_sched_null" },
        { key: "t_source" },
        { key: "t_both" },
        { key: "t_false" },
        { key: "t_active" },
        { key: "t.dot" },
        { key: "t_none" },
        { key: "t_refused", refused: "2026-12-17 08:00Z" },
        { key: "t_feed", ledger: "feed" },
        { key: "t_hold", budget: "t_budget" },
      ]);
      await schedule(c, "t_sched", "paused", "2026-12-17 06:00Z");
      await schedule(c, "t_sched_null", "paused", null);
      await schedule(c, "t_source", "active", null);
      await schedule(c, "t_both", "active", null);
      await schedule(c, "t_false", "active", null);
      await schedule(c, "t_active", "active", "2026-12-17 05:00Z");
      await switchOf(c, "source.t_sched_null.paused", "true", "2026-12-17 07:00Z");
      await switchOf(c, "source.t_source.paused", "true", "2026-12-17 07:30Z");
      await switchOf(c, "source.t_both.paused", "true", "2026-12-17 07:45Z");
      await switchOf(c, "mobilithek.t_both.paused", "true", "2026-12-17 07:15Z");
      await switchOf(c, "source.t_false.paused", "false", "2026-12-17 07:00Z");
      await switchOf(c, "mobilithek.t.dot.paused", "true", "2026-12-17 06:30Z");
      await switchOf(c, "mobilithek.t_feed.paused", "true", "2026-12-17 06:45Z");

      expect(await except(c, "control.ledger_status", "ledger_0360")).toBe(0);
      expect(await except(c, "ledger_0360", "control.ledger_status")).toBe(0);
      expect(await one(c, "select count(*)::int as n from control.ledger_status")).toEqual(await one(c, "select count(*)::int as n from ledger_0360"));

      const paused = await rows<{ key: string; pause_reason: string | null; paused_since: Date | null }>(
        c,
        "select key, pause_reason, paused_since from control.ledger_status where key like 't%' order by key",
      );
      expect(paused).toEqual([
        { key: "t.dot", pause_reason: "owner", paused_since: new Date("2026-12-17T06:30:00Z") },
        { key: "t_active", pause_reason: null, paused_since: null },
        { key: "t_both", pause_reason: "owner", paused_since: new Date("2026-12-17T07:15:00Z") },
        { key: "t_false", pause_reason: null, paused_since: null },
        { key: "t_feed", pause_reason: "owner", paused_since: new Date("2026-12-17T06:45:00Z") },
        { key: "t_hold", pause_reason: "hold", paused_since: expect.any(Date) as Date },
        { key: "t_none", pause_reason: null, paused_since: null },
        { key: "t_refused", pause_reason: "budget", paused_since: new Date("2026-12-17T08:00:00Z") },
        { key: "t_sched", pause_reason: "owner", paused_since: new Date("2026-12-17T06:00:00Z") },
        { key: "t_sched_null", pause_reason: "owner", paused_since: new Date("2026-12-17T07:00:00Z") },
        { key: "t_source", pause_reason: "owner", paused_since: new Date("2026-12-17T07:30:00Z") },
      ]);
    });
  });

  it("the whole read runs no subquery over the pauses per row; a reader of one key hands its key to the read", async () => {
    const plan = async (sql: string): Promise<string> =>
      (await rows<{ "QUERY PLAN": string }>(t.pool, `explain ${sql}`)).map((r) => r["QUERY PLAN"]).join("\n");
    const whole = await plan("select * from control.ledger_status");
    expect(whole, whole).toMatch(/source_schedule/);
    expect(whole, whole).toMatch(/runtime_config/);
    for (const s of whole.split(/\n(?=\s*SubPlan )/).slice(1)) expect(s, whole).not.toMatch(/source_schedule|runtime_config/);
    const keyed = await plan("select * from control.data_status where ledger = 'feed' and key = 'parkapi_bw'");
    expect(keyed, keyed).toMatch(/key = 'parkapi_bw'::text/);
    expect(keyed, keyed).not.toMatch(/CTE/);
  });

  it("control.data_status keeps its rows over the new text", async () => {
    await t.planted(async (c) => {
      await c.query(`create temp view ledger_0360 as ${before()}`);
      await plant(c, [{ key: "zhv" }, { key: "gazetteer" }]);
      await schedule(c, "zhv", "paused", "2026-12-17 06:00Z");
      const ds = (await rows<{ v: string }>(c, "select pg_get_viewdef('control.data_status'::regclass) as v"))[0]?.v ?? "";
      expect(ds.split("control.ledger_status").length - 1, ds).toBe(2);
      await c.query(`create temp view data_status_0360 as ${ds.replaceAll("control.ledger_status", "pg_temp.ledger_0360")}`);
      expect(await except(c, "control.data_status", "data_status_0360")).toBe(0);
      expect(await except(c, "data_status_0360", "control.data_status")).toBe(0);
      expect(await one(c, "select paused, pause_reason from control.data_status where key = 'delfi_zhv'")).toEqual({ paused: false, pause_reason: null });
    });
  });

  it("run again over its own result, the file is a no-op", async () => {
    await rerunIsNoop(t, "0381_ledger_status_pause_once.sql", "select pg_get_viewdef('control.ledger_status'::regclass) as v");
  });
});
