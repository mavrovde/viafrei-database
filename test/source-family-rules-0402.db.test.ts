/**
 * 0402: public.source_family_rules holds each known family's first source_rules rule by priority whose pattern its
 * name matches, so a reader joins a family's rule by name instead of matching every pattern (viafrei-api #63).
 *
 *  - for every family production named on 2026-12-21 (test/families, 381, planted as catalogue rows) and every
 *    family of this database's registers, the row equals the pattern lookup, rule column for rule column; a known
 *    family no rule matches has a row of nulls;
 *  - the reader's lookup (the row when the name is known, else the patterns) equals the pattern lookup for every
 *    family above and for names no register holds;
 *  - the table follows the writes: a rule changed, added or removed re-resolves every family; a family added to,
 *    renamed in or removed from any of the three registers gains, moves or loses its row; a write of another
 *    catalogue column changes nothing;
 *  - api_reader may read it and may not write it, nor run the resolve.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0402 source family rules", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0402 test did not run");
    });
  });
}

const PROD = readFileSync(new URL("./families/contract-sources-2026-12-21.txt", import.meta.url), "utf8")
  .split("\n")
  .filter((l) => l !== "" && !l.startsWith("#"));

const COLS = "priority, excluded, audience, display_class, terms_gate, hold_reason, origin_restriction";

/** The first rule by priority whose pattern the name `f` matches (0398's rule, the readers' lookup before 0402). */
const BY_PATTERN = (f: string): string =>
  `(select ${COLS} from public.source_rules k where ${f} ~ k.pattern order by k.priority limit 1)`;

/** The readers' lookup after 0402: the known family's row, else (a name no register holds) the patterns. */
const BY_NAME = (f: string): string => `(select ${COLS} from (
    select ${COLS} from public.source_family_rules r where r.family = ${f} and r.priority is not null
    union all
    select ${COLS} from public.source_rules k where ${f} ~ k.pattern and not exists (select from public.source_family_rules r where r.family = ${f})
  ) k order by k.priority limit 1)`;

const UNKNOWN = ["delfi_rt_tu", "afir_never_registered_dyn", "tankerkoenig_hist_x", "x_traffic_bw", "", "zz_0402_none"];

describe.skipIf(url === undefined)("0402 source family rules", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "sfr0402");
  type Row = Record<string, unknown>;
  const q = async (sql: string, args: unknown[] = []): Promise<Row[]> => (await t.pool.query<Row>(sql, args)).rows;
  const families = async (): Promise<string[]> =>
    (await q("select c.feed_key f from public.feed_catalog c union select s.id from ingestor.sources s union select g.source_id from public.source_register g order by 1")).map((r) => r["f"] as string);
  /** The families whose row differs from the pattern lookup, with both sides. */
  const drift = async (): Promise<Row[]> =>
    q(`select f, r, p from (select n.f, (select row(${COLS})::text from public.source_family_rules r where r.family = n.f) r,
                                  coalesce((select row(${COLS})::text from ${BY_PATTERN("n.f")} k), row(null::int, null::bool, null, null, null, null, null)::text) p
                             from unnest($1::text[]) n(f)) x where r is distinct from p order by f`, [await families()]);
  const plant = async (keys: readonly string[]): Promise<void> => {
    await t.pool.query(
      `insert into public.feed_catalog (feed_key, provider, display_name, licence_id) select k, 'test', k, 'CC0-1.0' from unnest($1::text[]) k on conflict do nothing`,
      [keys],
    );
  };

  it("holds every family production named and every family of the registers, each with the pattern lookup's rule", async () => {
    await plant(PROD);
    const all = await families();
    expect(all.length).toBeGreaterThanOrEqual(PROD.length);
    expect((await q("select count(*)::int n from public.source_family_rules"))[0]).toEqual({ n: all.length });
    expect(await drift()).toEqual([]);
    const ruled = (await q("select count(*)::int n from public.source_family_rules where priority is not null"))[0]!["n"] as number;
    const open = (await q("select count(*)::int n from public.source_family_rules where priority is null"))[0]!["n"] as number;
    expect(ruled).toBeGreaterThan(100);
    expect(open).toBeGreaterThan(100);
  });

  it("the readers' lookup by name equals the pattern lookup for every family and for names no register holds", async () => {
    const names = [...(await families()), ...UNKNOWN];
    const rows = await q(`select n.f, (select row(${COLS})::text from ${BY_NAME("n.f")} k) a, (select row(${COLS})::text from ${BY_PATTERN("n.f")} k) b
                            from unnest($1::text[]) n(f)`, [names]);
    expect(rows.filter((r) => r["a"] !== r["b"])).toEqual([]);
    expect(rows.filter((r) => r["b"] !== null).length).toBeGreaterThan(100);
  });

  it("re-resolves every family when a rule is changed, added or removed", async () => {
    await t.pool.query("update public.source_rules set excluded = not excluded where priority = 5");
    expect(await drift()).toEqual([]);
    await t.pool.query("insert into public.source_rules (priority, pattern, excluded, audience) values (0, '^afir_vw_', true, 'own')");
    expect((await q("select priority, audience from public.source_family_rules where family = 'afir_vw_dyn'"))).toEqual([{ priority: 0, audience: "own" }]);
    expect(await drift()).toEqual([]);
    await t.pool.query("delete from public.source_rules where priority = 0");
    expect(await drift()).toEqual([]);
    await t.pool.query("update public.source_rules set excluded = not excluded where priority = 5");
    expect(await drift()).toEqual([]);
  });

  it("follows a family added to, renamed in or removed from each register", async () => {
    await plant(["afir_zz0402_dyn"]);
    expect(await q("select family, priority from public.source_family_rules where family = 'afir_zz0402_dyn'")).toEqual([{ family: "afir_zz0402_dyn", priority: 5 }]);
    await t.pool.query("update public.feed_catalog set feed_key = $1 where feed_key = $2", ["zz0402_moved", "afir_zz0402_dyn"]);
    expect(await q("select family, priority from public.source_family_rules where family in ('afir_zz0402_dyn', 'zz0402_moved') order by 1")).toEqual([{ family: "zz0402_moved", priority: null }]);
    await t.pool.query("delete from public.feed_catalog where feed_key = $1", ["zz0402_moved"]);
    expect(await q("select family from public.source_family_rules where family = 'zz0402_moved'")).toEqual([]);

    await t.pool.query(
      `insert into ingestor.sources (id, name, domain, provider, config_sha256, status, publisher, country, added_in, licence_id, attribution, trust, schedule, registered_by)
       values ('zz0402_tankerkoenig_src', 'x', 'energy', 'test', repeat('0', 64), 'enabled', 'Test', 'DE', '0.0.1', 'CC-BY-4.0', 'Test', 50, '{}'::jsonb, 'test')`,
    );
    expect(await q("select priority from public.source_family_rules where family = 'zz0402_tankerkoenig_src'")).toEqual([{ priority: 30 }]);
    await t.pool.query("delete from ingestor.sources where id = 'zz0402_tankerkoenig_src'");
    expect(await q("select family from public.source_family_rules where family = 'zz0402_tankerkoenig_src'")).toEqual([]);
    // The ingestor registers its sources as itself, with no right on the table: the trigger runs as the table's owner.
    const c = await t.pool.connect();
    try {
      await c.query("begin");
      await c.query("set local role viafrei_ingestor");
      await c.query(
        `insert into ingestor.sources (id, name, domain, provider, config_sha256, status, publisher, country, added_in, licence_id, attribution, trust, schedule, registered_by)
         values ('afir_zz0402_ingestor_stat', 'x', 'energy', 'test', repeat('0', 64), 'enabled', 'Test', 'DE', '0.0.1', 'CC-BY-4.0', 'Test', 50, '{}'::jsonb, 'test')`,
      );
      await c.query("reset role");
      expect((await c.query("select priority from public.source_family_rules where family = 'afir_zz0402_ingestor_stat'")).rows).toEqual([{ priority: 5 }]);
    } finally {
      await c.query("rollback");
      c.release();
    }

    const reg = (await q("select * from public.source_register limit 1"))[0]!;
    const cols = Object.keys(reg);
    await t.pool.query(
      `insert into public.source_register (${cols.join(", ")}) select ${cols.map((c) => (c === "source_id" ? "'zz0402_park_reg'" : c)).join(", ")} from public.source_register where source_id = $1`,
      [reg["source_id"]],
    );
    expect(await q("select priority from public.source_family_rules where family = 'zz0402_park_reg'")).toEqual([{ priority: null }]);
    await t.pool.query("update public.source_register set source_id = 'zz0402_truckpark_occ' where source_id = 'zz0402_park_reg'");
    expect(await q("select family, priority from public.source_family_rules where family like 'zz0402_%' order by 1")).toEqual([{ family: "zz0402_truckpark_occ", priority: 10 }]);
    await t.pool.query("delete from public.source_register where source_id = 'zz0402_truckpark_occ'");
    expect(await q("select family from public.source_family_rules where family like 'zz0402_%'")).toEqual([]);
    expect(await drift()).toEqual([]);
  });

  it("a write of another catalogue column changes no row", async () => {
    const before = await q("select family, xmin::text x from public.source_family_rules order by 1");
    await t.pool.query("update public.feed_catalog set display_name = display_name || '' where feed_key = $1", [PROD[0]]);
    expect(await q("select family, xmin::text x from public.source_family_rules order by 1")).toEqual(before);
  });

  it("PUBLIC may not run the resolve or the sync function (their ACL names no PUBLIC grant)", async () => {
    const rows = await q(
      `select p.proname, (p.proacl is null or exists (select from aclexplode(p.proacl) a where a.grantee = 0 and a.privilege_type = 'EXECUTE')) public_exec
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname in ('source_family_rules_resolve', 'source_family_rules_sync') order by p.proname`,
    );
    expect(rows).toEqual([
      { proname: "source_family_rules_resolve", public_exec: false },
      { proname: "source_family_rules_sync", public_exec: false },
    ]);
  });

  it("api_reader may read the table, and may neither write it nor run the resolve", async () => {
    const c = await t.pool.connect();
    try {
      await c.query("begin");
      await c.query("set local role api_reader");
      expect((await c.query<{ n: number }>("select count(*)::int n from public.source_family_rules")).rows[0]!.n).toBeGreaterThan(0);
      await expect(c.query("delete from public.source_family_rules")).rejects.toThrow(/permission denied/);
      await c.query("rollback");
      await c.query("begin");
      await c.query("set local role api_reader");
      await expect(c.query("select public.source_family_rules_resolve(true)")).rejects.toThrow(/permission denied/);
    } finally {
      await c.query("rollback");
      c.release();
    }
  });
});
