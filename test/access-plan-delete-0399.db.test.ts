/**
 * 0399: the API's key tool may remove a probe whole (viafrei-api #111 A3) and record it:
 *
 *  - api_access deletes a plan no key names, and writes its 'plan_delete' audit record;
 *  - a plan a key names, a revoked key included, is still refused (the key's foreign key), so nothing cascades;
 *  - access.delete_probe_key removes a key of a probe-... plan with its usage and terms rows and records 'key_delete';
 *    it refuses a key of any other plan and a key once moved between plans, and api_access deletes no key directly;
 *  - the audit keeps refusing an action it does not list, and stays append-only for api_access.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { requireDatabase } from "./charging-status-fixture.js";
import { refusal } from "./domain-db.js";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];
requireDatabase(url, "0399 access plan delete", "0399");

const PLAN = (name: string): string =>
  `insert into access.plan (plan_name, use_class, tier, scopes, sources, changed_at, rate_per_second, burst, quota_day, quota_month)
   values ('${name}', 'consumer', 'standard', '{parking}', '{test_family}', now(), 1, 5, 0, 0)`;

const ID = "Abcdef0123";

/** A revoked key of plan `plan`; the MAC is a placeholder of the stored length, no secret. */
const KEY = (plan: string): string =>
  `insert into access.api_key (key_id, environment, plan_name, label, contact, mac, issued_at, expires_at, revoked_at, revoke_reason, changed_at)
   values ('${ID}', 'test', '${plan}', 'probe', 'ops', decode(repeat('00', 32), 'hex'), now(), now() + interval '1 day', now(), 'probe done', now())`;

/** The key's usage hour and accepted terms. */
const USED: readonly string[] = [
  `insert into access.usage (key_id, hour, operation, requests, not_modified, rate_limited, quota_exceeded, overloaded, deadline_exhausted, storage_ms)
   values ('${ID}', date_trunc('hour', now()), 'listParkingOptions', 3, 0, 0, 0, 0, 0, 0)`,
  `insert into access.terms_acceptance (key_id, source_family, terms_version, accepted_at) values ('${ID}', 'truckpark_static', 'sid-terms-1', now())`,
];

/** What is left of the key: its key row, usage rows, terms rows, and its key_delete records. */
const LEFT = `select (select count(*) from access.api_key where key_id = '${ID}')::int k, (select count(*) from access.usage where key_id = '${ID}')::int u,
  (select count(*) from access.terms_acceptance where key_id = '${ID}')::int t, (select count(*) from access.audit where key_id = '${ID}' and action = 'key_delete')::int d`;

type Left = { k: number; u: number; t: number; d: number };

const DELETE = `select access.delete_probe_key('${ID}', 'ops') as n`;

const AUDIT = (action: string): string => `insert into access.audit (at, action, plan_before, actor) values (now(), '${action}', 'p1', 'ops')`;

describe("0399: api_access deletes a plan no key names, and records it", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "plandel0399");

  /** Plants as the owner, then runs fn as api_access, in a transaction rolled back. */
  const asAccess = async <R>(plant: readonly string[], fn: (c: pg.PoolClient) => Promise<R>): Promise<R> =>
    t.planted(async (c) => {
      for (const s of plant) await c.query(s);
      await c.query("set local role api_access");
      return fn(c);
    });

  it("a plan no key names is deleted, and its plan_delete record written", async () => {
    const n = await asAccess([PLAN("p1")], async (c) => {
      const d = await c.query("delete from access.plan where plan_name = 'p1'");
      await c.query(AUDIT("plan_delete"));
      return d.rowCount;
    });
    expect(n).toBe(1);
  });

  it("a plan a revoked key still names is refused, and the key stays", async () => {
    expect(await refusal(asAccess([PLAN("p1"), KEY("p1")], (c) => c.query("delete from access.plan where plan_name = 'p1'")))).toMatchObject({ code: "23503" });
  });

  it("an action the audit does not list is refused; api_access may neither change nor delete a record", async () => {
    expect(await refusal(asAccess([], (c) => c.query(AUDIT("plan_drop"))))).toMatchObject({ code: "23514" });
    expect(await refusal(asAccess([AUDIT("plan_delete")], (c) => c.query("update access.audit set actor = 'x'")))).toMatchObject({ code: "42501" });
    expect(await refusal(asAccess([AUDIT("plan_delete")], (c) => c.query("delete from access.audit")))).toMatchObject({ code: "42501" });
  });

  it("a probe key goes with its usage and terms rows, its plan after it, and both deletes are recorded", async () => {
    const got = await asAccess([PLAN("probe-a3"), KEY("probe-a3"), ...USED], async (c) => {
      const n = (await c.query<{ n: string }>(DELETE)).rows[0]?.n;
      const left = (await c.query<Left>(LEFT)).rows[0];
      const plan = (await c.query("delete from access.plan where plan_name = 'probe-a3'")).rowCount;
      const rec = (await c.query<Record<string, string>>(`select action, plan_before, actor from access.audit where key_id = '${ID}'`)).rows;
      return { n, left, plan, rec };
    });
    expect(got).toEqual({ n: "3", left: { k: 0, u: 0, t: 0, d: 1 }, plan: 1, rec: [{ action: "key_delete", plan_before: "probe-a3", actor: "ops" }] });
  });

  it("a key of any other plan is refused, its key, usage and terms rows kept", async () => {
    for (const plan of ["standard", "site", "mcp", "a3-probe", "probex", "xprobe-a"]) {
      expect(await refusal(asAccess([PLAN(plan), KEY(plan), ...USED], (c) => c.query(DELETE))), plan).toMatchObject({ code: "42501" });
    }
    const kept = await asAccess([PLAN("standard"), KEY("standard"), ...USED], async (c) => {
      await c.query("savepoint s");
      await refusal(c.query(DELETE));
      await c.query("rollback to savepoint s");
      return (await c.query<Left>(LEFT)).rows[0];
    });
    expect(kept).toEqual({ k: 1, u: 1, t: 1, d: 0 });
  });

  it("a key moved onto a probe plan is refused, and an unknown key is no key", async () => {
    const moved = [
      PLAN("probe-a3"),
      KEY("probe-a3"),
      `insert into access.audit (at, action, key_id, plan_before, plan_after, actor) values (now(), 'plan_move', '${ID}', 'standard', 'probe-a3', 'ops')`,
    ];
    expect(await refusal(asAccess(moved, (c) => c.query(DELETE)))).toMatchObject({ code: "42501" });
    expect(await refusal(asAccess([], (c) => c.query(DELETE)))).toMatchObject({ code: "P0002" });
  });

  it("api_access deletes no key, usage or terms row itself, and PUBLIC may not run the function", async () => {
    for (const sql of ["delete from access.api_key", "delete from access.usage", "delete from access.terms_acceptance"]) {
      expect(await refusal(asAccess([], (c) => c.query(sql))), sql).toMatchObject({ code: "42501" });
    }
    const fn = (
      await t.pool.query(
        "select p.prosecdef d, p.proconfig c, has_function_privilege('public', p.oid, 'execute') pub from pg_proc p where p.oid = 'access.delete_probe_key(text, text)'::regprocedure",
      )
    ).rows;
    expect(fn).toEqual([{ d: true, c: ["search_path=pg_catalog, access, pg_temp"], pub: false }]);
  });
});
