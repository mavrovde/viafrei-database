/**
 * 0399: the API's key tool may delete a plan (viafrei-api #111 A3) and record it:
 *
 *  - api_access deletes a plan no key names, and writes its 'plan_delete' audit record;
 *  - a plan a key names, a revoked key included, is still refused (the key's foreign key), so nothing cascades;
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

/** A revoked key of plan `plan`; the MAC is a placeholder of the stored length, no secret. */
const KEY = (plan: string): string =>
  `insert into access.api_key (key_id, environment, plan_name, label, contact, mac, issued_at, expires_at, revoked_at, revoke_reason, changed_at)
   values ('Abcdef0123', 'test', '${plan}', 'probe', 'ops', decode(repeat('00', 32), 'hex'), now(), now() + interval '1 day', now(), 'probe done', now())`;

const AUDIT = (action: string): string => `insert into access.audit (at, action, plan_before, actor) values (now(), '${action}', 'p1', 'ops')`;

describe("0399: api_access deletes a plan no key names, and records it", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "plandel0399");

  /** Plants as the owner, then runs fn as api_access, in a transaction rolled back. */
  const asAccess = async <R>(plant: string[], fn: (c: pg.PoolClient) => Promise<R>): Promise<R> =>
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
});
