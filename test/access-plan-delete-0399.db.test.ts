/**
 * 0399: the API's key tool may remove a probe whole (viafrei-api #111 A3) and record it:
 *
 *  - api_access deletes a plan no key names, and writes its 'plan_delete' audit record;
 *  - a plan a key names, a revoked key included, is still refused (the key's foreign key), so nothing cascades;
 *  - access.delete_probe_key(key) removes a key of a probe-... plan with every row referencing it (usage, terms,
 *    live refresh askers) and returns the count; an unknown key is 0; the key tool records 'key_delete' itself;
 *    it refuses (P0001) while any other foreign key references access.api_key;
 *    it refuses (P0001) a key unless both the plan it was issued on (access.key_origins, written by a trigger at the insert
 *    and closed to api_access) and its current plan are probe plans, so a key moved onto a probe plan is refused with
 *    or without an audit record; a plan change is recorded by the database itself; api_access deletes no key directly;
 *  - the audit keeps refusing an action it does not list, and stays append-only for api_access.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { readFileSync } from "node:fs";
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

/** The key's usage hour, accepted terms and a live refresh it asked for. */
const USED: readonly string[] = [
  `insert into access.usage (key_id, hour, operation, requests, not_modified, rate_limited, quota_exceeded, overloaded, deadline_exhausted, storage_ms)
   values ('${ID}', date_trunc('hour', now()), 'listParkingOptions', 3, 0, 0, 0, 0, 0, 0)`,
  `insert into access.terms_acceptance (key_id, source_family, terms_version, accepted_at) values ('${ID}', 'truckpark_static', 'sid-terms-1', now())`,
  `with r as (insert into live.refresh_requests (source, subject, subject_key, requested_by) values ('train-board-de', '{"eva": "8000105"}', '8000105', 'dev') returning id)
   insert into live.refresh_askers (request_id, key_id, asked_at) select r.id, '${ID}', now() from r`,
];

/** What is left of the key (read as the owner): its key row, usage, terms, refresh asker and key_origins rows. */
const LEFT = `select (select count(*) from access.api_key where key_id = '${ID}')::int k, (select count(*) from access.usage where key_id = '${ID}')::int u,
  (select count(*) from access.terms_acceptance where key_id = '${ID}')::int t, (select count(*) from live.refresh_askers where key_id = '${ID}')::int a,
  (select count(*) from access.key_origins where key_id = '${ID}')::int o`;

type Left = { k: number; u: number; t: number; a: number; o: number };

const DELETE = `select access.delete_probe_key('${ID}') as n`;

const AUDIT = (action: string): string =>
  `insert into access.audit (at, action, plan_before, actor) values (now(), '${action}', 'p1', 'ops')`;

describe("0399: api_access deletes a plan no key names, and records it", () => {
  const { t } = migratedSuite(
    url ?? "postgresql://x@127.0.0.1/x",
    "plandel0399",
  );

  /** Plants as the owner, then runs fn as api_access, in a transaction rolled back. */
  const asAccess = async <R>(
    plant: readonly string[],
    fn: (c: pg.PoolClient) => Promise<R>,
  ): Promise<R> =>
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
    expect(
      await refusal(
        asAccess([PLAN("p1"), KEY("p1")], (c) =>
          c.query("delete from access.plan where plan_name = 'p1'"),
        ),
      ),
    ).toMatchObject({ code: "23503" });
  });

  it("an action the audit does not list is refused; api_access may neither change nor delete a record", async () => {
    expect(
      await refusal(asAccess([], (c) => c.query(AUDIT("plan_drop")))),
    ).toMatchObject({ code: "23514" });
    expect(
      await refusal(
        asAccess([AUDIT("plan_delete")], (c) =>
          c.query("update access.audit set actor = 'x'"),
        ),
      ),
    ).toMatchObject({ code: "42501" });
    expect(
      await refusal(
        asAccess([AUDIT("plan_delete")], (c) =>
          c.query("delete from access.audit"),
        ),
      ),
    ).toMatchObject({ code: "42501" });
  });

  it("a probe key goes with its usage, terms and refresh asker rows, its plan after it, and the tool records both", async () => {
    const got = await asAccess(
      [PLAN("probe-a3"), KEY("probe-a3"), ...USED],
      async (c) => {
        const n = (await c.query<{ n: string }>(DELETE)).rows[0]?.n;
        await c.query(
          `insert into access.audit (at, action, key_id, plan_before, actor) values (now(), 'key_delete', '${ID}', 'probe-a3', 'ops')`,
        );
        const plan = (
          await c.query("delete from access.plan where plan_name = 'probe-a3'")
        ).rowCount;
        await c.query(AUDIT("plan_delete"));
        await c.query("reset role");
        const left = (await c.query<Left>(LEFT)).rows[0];
        return { n, left, plan };
      },
    );
    expect(got).toEqual({
      n: "4",
      left: { k: 0, u: 0, t: 0, a: 0, o: 0 },
      plan: 1,
    });
  });

  it("an unknown key is 0, and nothing is removed", async () => {
    expect(
      await asAccess(
        [],
        async (c) => (await c.query<{ n: string }>(DELETE)).rows[0]?.n,
      ),
    ).toBe("0");
  });

  it("any other foreign key to access.api_key refuses the delete before anything goes, naming the table", async () => {
    const got = await t.planted(async (c) => {
      for (const s of [PLAN("probe-a3"), KEY("probe-a3"), ...USED])
        await c.query(s);
      await c.query(
        "create table access.zz_other_ref (key_id text references access.api_key)",
      );
      await c.query("set local role api_access");
      await c.query("savepoint s");
      const e = await refusal(c.query(DELETE));
      await c.query("rollback to savepoint s");
      await c.query("reset role");
      return {
        code: e?.code,
        named: String(e?.message).includes("zz_other_ref"),
        left: (await c.query<Left>(LEFT)).rows[0],
      };
    });
    expect(got).toEqual({
      code: "P0001",
      named: true,
      left: { k: 1, u: 1, t: 1, a: 1, o: 1 },
    });
  });

  it("a key of any other plan is refused, its key, usage, terms and refresh asker rows kept", async () => {
    for (const plan of [
      "standard",
      "site",
      "mcp",
      "a3-probe",
      "probex",
      "xprobe-a",
    ]) {
      expect(
        await refusal(
          asAccess([PLAN(plan), KEY(plan), ...USED], (c) => c.query(DELETE)),
        ),
        plan,
      ).toMatchObject({ code: "P0001" });
    }
    const kept = await asAccess(
      [PLAN("standard"), KEY("standard"), ...USED],
      async (c) => {
        await c.query("savepoint s");
        await refusal(c.query(DELETE));
        await c.query("rollback to savepoint s");
        await c.query("reset role");
        return (await c.query<Left>(LEFT)).rows[0];
      },
    );
    expect(kept).toEqual({ k: 1, u: 1, t: 1, a: 1, o: 1 });
  });

  it("a key issued on a customer plan and moved onto a probe plan is refused, with and without the tool's audit record", async () => {
    for (const record of [false, true]) {
      const got = await asAccess(
        [PLAN("standard"), PLAN("probe-a3"), KEY("standard"), ...USED],
        async (c) => {
          await c.query(
            `update access.api_key set plan_name = 'probe-a3' where key_id = '${ID}'`,
          );
          if (record)
            await c.query(
              `insert into access.audit (at, action, key_id, plan_before, plan_after, actor) values (now(), 'plan_move', '${ID}', 'standard', 'probe-a3', 'ops')`,
            );
          // The move is recorded by the database whether or not the tool records it.
          const moved = (
            await c.query<Record<string, string>>(
              `select plan_before, plan_after from access.audit where key_id = '${ID}' and action = 'key_plan_changed'`,
            )
          ).rows;
          await c.query("savepoint s");
          const e = await refusal(c.query(DELETE));
          await c.query("rollback to savepoint s");
          await c.query("reset role");
          return {
            moved,
            e: e?.code,
            left: (await c.query<Left>(LEFT)).rows[0],
          };
        },
      );
      expect(got, `tool record ${String(record)}`).toEqual({
        moved: [{ plan_before: "standard", plan_after: "probe-a3" }],
        e: "P0001",
        left: { k: 1, u: 1, t: 1, a: 1, o: 1 },
      });
    }
  });

  it("a probe key that is not revoked is refused, its rows kept", async () => {
    const got = await asAccess(
      [
        PLAN("probe-a3"),
        KEY("probe-a3"),
        ...USED,
        `update access.api_key set revoked_at = null, revoke_reason = null where key_id = '${ID}'`,
      ],
      async (c) => {
        await c.query("savepoint s");
        const e = await refusal(c.query(DELETE));
        await c.query("rollback to savepoint s");
        await c.query("reset role");
        return { code: e?.code, left: (await c.query<Left>(LEFT)).rows[0] };
      },
    );
    expect(got).toEqual({
      code: "P0001",
      left: { k: 1, u: 1, t: 1, a: 1, o: 1 },
    });
  });

  it("both plans must start with probe-: a key issued on a3-probe and moved to probe-a3, or the other way round, is refused", async () => {
    for (const [issued, now] of [
      ["a3-probe", "probe-a3"],
      ["probe-a3", "a3-probe"],
    ] as const) {
      const plant = [
        PLAN(issued),
        PLAN(now),
        KEY(issued),
        `update access.api_key set plan_name = '${now}' where key_id = '${ID}'`,
      ];
      expect(
        await refusal(asAccess(plant, (c) => c.query(DELETE))),
        `${issued} -> ${now}`,
      ).toMatchObject({ code: "P0001" });
    }
  });

  it("0399 records every key the store already holds with its plan at that moment", async () => {
    const file = readFileSync(
      new URL("../db/migrations/0399_access_plan_delete.sql", import.meta.url),
      "utf8",
    );
    const got = await t.planted(async (c) => {
      for (const s of [
        "drop function access.delete_probe_key(text)",
        "drop trigger api_key_plan_changed on access.api_key",
        "drop trigger api_key_origin on access.api_key",
        "drop function access.api_key_plan_changed()",
        "drop function access.api_key_origin()",
        "drop table access.key_origins",
        PLAN("standard"),
        KEY("standard"),
      ])
        await c.query(s);
      await c.query(file);
      return (
        await c.query<Record<string, string>>(
          "select key_id, issued_plan_name from access.key_origins",
        )
      ).rows;
    });
    expect(got).toEqual([{ key_id: ID, issued_plan_name: "standard" }]);
  });

  it("a probe key moved off its probe plan, or with no recorded issue, is refused", async () => {
    const off = [
      PLAN("probe-a3"),
      PLAN("standard"),
      KEY("probe-a3"),
      `update access.api_key set plan_name = 'standard' where key_id = '${ID}'`,
    ];
    expect(await refusal(asAccess(off, (c) => c.query(DELETE)))).toMatchObject({
      code: "P0001",
    });
    // A key with no key_origins row (none is left by 0399's backfill and trigger) is refused as well.
    const bare = [
      PLAN("probe-a3"),
      KEY("probe-a3"),
      `delete from access.key_origins where key_id = '${ID}'`,
    ];
    expect(await refusal(asAccess(bare, (c) => c.query(DELETE)))).toMatchObject(
      { code: "P0001" },
    );
  });

  it("a key's issued plan is written at its insert from the key, and api_access can neither change, write nor remove it", async () => {
    const issued = await asAccess([PLAN("standard")], async (c) => {
      await c.query(KEY("standard"));
      await c.query(
        `update access.api_key set label = 'x' where key_id = '${ID}'`,
      );
      return null;
    });
    expect(issued).toBeNull();
    const origin = await t.planted(async (c) => {
      await c.query(PLAN("standard"));
      await c.query(PLAN("probe-a3"));
      await c.query("set local role api_access");
      await c.query(KEY("standard"));
      await c.query(
        `update access.api_key set plan_name = 'probe-a3' where key_id = '${ID}'`,
      );
      await c.query("reset role");
      return (
        await c.query<Record<string, string>>(
          `select key_id, issued_plan_name from access.key_origins where key_id = '${ID}'`,
        )
      ).rows;
    });
    expect(origin).toEqual([{ key_id: ID, issued_plan_name: "standard" }]);
    for (const sql of [
      `update access.key_origins set issued_plan_name = 'probe-a3'`,
      `insert into access.key_origins values ('Other00000', 'probe-a3')`,
      "delete from access.key_origins",
      "select 1 from access.key_origins",
    ]) {
      expect(
        await refusal(
          asAccess([PLAN("standard"), KEY("standard")], (c) => c.query(sql)),
        ),
        sql,
      ).toMatchObject({ code: "42501" });
    }
  });

  it("api_access deletes no key, usage, terms or refresh asker row itself, and PUBLIC may run none of the functions", async () => {
    for (const sql of [
      "delete from access.api_key",
      "delete from access.usage",
      "delete from access.terms_acceptance",
      "delete from live.refresh_askers",
    ]) {
      expect(
        await refusal(asAccess([], (c) => c.query(sql))),
        sql,
      ).toMatchObject({ code: "42501" });
    }
    const fn = (
      await t.pool.query(
        "select p.proname f, p.prosecdef d, p.proconfig c, has_function_privilege('public', p.oid, 'execute') pub from pg_proc p where p.oid in ('access.delete_probe_key(text)'::regprocedure, 'access.api_key_origin()'::regprocedure, 'access.api_key_plan_changed()'::regprocedure) order by 1",
      )
    ).rows;
    const pinned = {
      d: true,
      c: ["search_path=pg_catalog, access, pg_temp"],
      pub: false,
    };
    expect(fn).toEqual(
      ["api_key_origin", "api_key_plan_changed", "delete_probe_key"].map(
        (f) => ({ f, ...pinned }),
      ),
    );
  });
});
