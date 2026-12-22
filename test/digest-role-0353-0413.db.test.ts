/**
 * The retired digest's role, viafrei_digest: 0353 gave it random_page_cost 1.1
 * in every database, and 0413 drops it.
 *
 * 0353, on a server that still holds the role (production before 0413):
 *  - a migration sets the row, and no IN DATABASE row of it exists;
 *  - the file applied again over the row (production's case) leaves it as it is;
 *  - over a server without the role the file is a no-op, not an error.
 *
 * 0413:
 *  - at head the role is gone, and nothing of it is left in the database;
 *  - over the role as production held it (table, column, schema and function
 *    grants, a default privilege, the two read policies of 0370, its IN
 *    DATABASE settings and its setting in every database) it drops all of it
 *    and the role;
 *  - a role that owns an object stops the file, loudly, and leaves the object,
 *    the role and its grants as they were;
 *  - while another database of the server still grants it, the role stays and
 *    this database is cleaned; that database's own run then drops it;
 *  - over a server without the role it is a no-op.
 *
 * The role is the server's, not the test database's: each case makes it again
 * as the baseline does and deletes 0413's ledger row, so 0413 takes it away.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { DIGEST_ROLE_AS_BASELINE } from "./domain-db.js";
import { REPO } from "./helpers.js";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0353 and 0413 viafrei_digest", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0353 and 0413 test did not run");
    });
  });
}

const FILE = "0353_digest_random_page_cost.sql";
const DROP = "0413_drop_digest_role.sql";

describe.skipIf(url === undefined)("0353 and 0413 viafrei_digest", () => {
  const { t, service } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "digest0413");

  /** Every pg_db_role_setting row of the role naming random_page_cost: the database ('*' = every database) and the value. */
  const rows = async (role = "viafrei_digest"): Promise<string[]> =>
    (
      await t.pool.query<{ r: string }>(
        `select coalesce(d.datname, '*') || ' ' || x as r
           from pg_db_role_setting s join pg_roles o on o.oid = s.setrole
           left join pg_database d on d.oid = s.setdatabase
           cross join unnest(s.setconfig) x
          where o.rolname = $1 and x like 'random_page_cost=%' order by 1`,
        [role],
      )
    ).rows.map((r) => r.r);

  /** Deletes the ledger rows of `versions` and migrates; the run's outcome, its lines and the files it applied. */
  const migrate = async (versions: number[]): Promise<{ ok: boolean; text: string; applied: string[] }> => {
    await t.pool.query("delete from schema_migrations where version = any($1::int[])", [versions]);
    const run = await service().migrate("cli");
    return { ok: run.ok, text: run.lines.join("\n"), applied: run.lines.filter((l) => l.startsWith("applying")).map((l) => l.split(" ")[1] ?? "") };
  };

  const migrateFile = async (): Promise<void> => {
    const r = await migrate([353]);
    expect(r.ok, r.text).toBe(true);
    expect(r.applied).toEqual([FILE]);
  };

  /** What of the role is left on the server and in this database. */
  const left = async (): Promise<{ role: number; acl: number; cols: number; ns: number; fn: number; defacl: number; pol: number; set: number }> =>
    (
      await t.pool.query<{ role: number; acl: number; cols: number; ns: number; fn: number; defacl: number; pol: number; set: number }>(
        `select (select count(*)::int from pg_roles where rolname = 'viafrei_digest') as role,
                (select count(*)::int from pg_class c cross join lateral aclexplode(c.relacl) a where a.grantee::regrole::text = 'viafrei_digest') as acl,
                (select count(*)::int from pg_attribute t cross join lateral aclexplode(t.attacl) a where a.grantee::regrole::text = 'viafrei_digest') as cols,
                (select count(*)::int from pg_namespace n cross join lateral aclexplode(n.nspacl) a where a.grantee::regrole::text = 'viafrei_digest') as ns,
                (select count(*)::int from pg_proc p cross join lateral aclexplode(p.proacl) a where a.grantee::regrole::text = 'viafrei_digest') as fn,
                (select count(*)::int from pg_default_acl d cross join lateral aclexplode(d.defaclacl) a where a.grantee::regrole::text = 'viafrei_digest') as defacl,
                (select count(*)::int from pg_policies where 'viafrei_digest' = any(roles)) as pol,
                (select count(*)::int from pg_db_role_setting s where s.setrole::regrole::text = 'viafrei_digest') as set`,
      )
    ).rows[0]!;
  const NOTHING = { role: 0, acl: 0, cols: 0, ns: 0, fn: 0, defacl: 0, pol: 0, set: 0 };

  it("0413: at head the role is gone, and nothing of it is left in the database", async () => {
    expect(await left()).toEqual(NOTHING);
  });

  it("0353: on a server holding the role, sets its random_page_cost to 1.1 in every database, the one row of that setting, none IN DATABASE", async () => {
    await t.pool.query(DIGEST_ROLE_AS_BASELINE);
    expect(await rows()).toEqual([]);
    await migrateFile();
    expect(await rows()).toEqual(["* random_page_cost=1.1"]);
  });

  it("0353: applied again over the row production holds, leaves it as it is", async () => {
    const was = (await t.pool.query<{ c: string[] }>("select setconfig as c from pg_db_role_setting where setrole = 'viafrei_digest'::regrole and setdatabase = 0")).rows;
    expect(was).toHaveLength(1);
    await migrateFile();
    expect((await t.pool.query<{ c: string[] }>("select setconfig as c from pg_db_role_setting where setrole = 'viafrei_digest'::regrole and setdatabase = 0")).rows).toEqual(was);
  });

  it("0413: over the role as production held it, drops its grants, default privilege, policies and settings, then the role", async () => {
    await t.pool.query(DIGEST_ROLE_AS_BASELINE);
    for (const q of [
      "grant usage on schema public, control to viafrei_digest",
      "grant select on public.place_slugs, public.energy_page_keys, public.energy_page_key_heads to viafrei_digest",
      "grant select (kind, generation) on public.energy_page_key_heads to viafrei_digest",
      "grant execute on function public.weather_warning_english(bigint) to viafrei_digest",
      "alter default privileges in schema public grant select on tables to viafrei_digest",
      "create policy energy_page_keys_digest_read on public.energy_page_keys as permissive for select to viafrei_digest using (true)",
      "create policy energy_page_key_heads_digest_read on public.energy_page_key_heads as permissive for select to viafrei_digest using (true)",
      "alter role viafrei_digest set random_page_cost to '1.1'",
    ]) {
      await t.pool.query(q);
    }
    await t.pool.query(`DO $$ BEGIN EXECUTE format('ALTER ROLE viafrei_digest IN DATABASE %I SET work_mem TO ''64MB''', current_database()); END $$`);
    expect(await left()).toEqual({ role: 1, acl: 3, cols: 2, ns: 2, fn: 1, defacl: 1, pol: 2, set: 2 });
    const r = await migrate([413]);
    expect(r.ok, r.text).toBe(true);
    expect(r.applied).toEqual([DROP]);
    expect(await left()).toEqual(NOTHING);
    expect((await t.pool.query("select 1 from pg_shdepend where refobjid not in (select oid from pg_authid) and refclassid = 'pg_authid'::regclass")).rowCount).toBe(0);
    // The policies the API reads by stay.
    expect((await t.pool.query<{ p: string }>("select policyname p from pg_policies where tablename in ('energy_page_keys', 'energy_page_key_heads') order by 1")).rows.map((x) => x.p)).toEqual([
      "energy_page_key_heads_api_charging_only",
      "energy_page_key_heads_api_read",
      "energy_page_keys_api_charging_only",
      "energy_page_keys_api_read",
    ]);
  });

  it("0413: a role that owns an object stops the file, loudly, and leaves the object, the role and its grants as they were", async () => {
    await t.pool.query(DIGEST_ROLE_AS_BASELINE);
    await t.pool.query("grant select on public.place_slugs to viafrei_digest");
    await t.pool.query("create table public.vf_test_owned_0413 (x int)");
    await t.pool.query("alter table public.vf_test_owned_0413 owner to viafrei_digest");
    try {
      const r = await migrate([413]);
      expect(r.ok).toBe(false);
      expect(r.text).toContain("viafrei_digest still owns 1 object(s) on this server");
      expect((await t.pool.query("select 1 from pg_tables where tablename = 'vf_test_owned_0413' and tableowner = 'viafrei_digest'")).rowCount).toBe(1);
      expect((await left()).role).toBe(1);
      expect((await left()).acl).toBe(1);
    } finally {
      await t.pool.query("drop table if exists public.vf_test_owned_0413");
    }
    const again = await migrate([413]);
    expect(again.ok, again.text).toBe(true);
    expect(await left()).toEqual(NOTHING);
  });

  it("0413: while another database of the server grants the role, keeps it and cleans this one; that database's run drops it", async () => {
    await t.pool.query(DIGEST_ROLE_AS_BASELINE);
    await t.pool.query("grant select on public.place_slugs to viafrei_digest");
    const other = `${t.name}_other`;
    const admin = new pg.Pool({ connectionString: url, max: 1 });
    const there = new URL(t.url);
    there.pathname = `/${other}`;
    try {
      await admin.query(`drop database if exists ${other} with (force)`);
      await admin.query(`create database ${other}`);
      const o = new pg.Pool({ connectionString: there.toString(), max: 1 });
      try {
        await o.query("grant usage on schema public to viafrei_digest");
        const r = await migrate([413]);
        expect(r.ok, r.text).toBe(true);
        expect(r.applied).toEqual([DROP]);
        expect(await left()).toEqual({ ...NOTHING, role: 1 });
        // That database's run: the same file, over its one grant.
        const body = readFileSync(join(REPO, "db", "migrations", DROP), "utf8");
        await o.query("create table if not exists public.energy_page_keys (x int)");
        await o.query("create table if not exists public.energy_page_key_heads (x int)");
        await o.query(`begin; ${body} commit;`);
        expect((await t.pool.query("select 1 from pg_roles where rolname = 'viafrei_digest'")).rowCount).toBe(0);
      } finally {
        await o.end();
      }
    } finally {
      await admin.query(`drop database if exists ${other} with (force)`);
      await admin.end();
    }
  });

  it("0413 and 0353: over a server without the role, each is a no-op, not an error", async () => {
    expect((await t.pool.query("select 1 from pg_roles where rolname = 'viafrei_digest'")).rowCount).toBe(0);
    const r = await migrate([413, 353]);
    expect(r.ok, r.text).toBe(true);
    expect(r.applied).toEqual([FILE, DROP]);
    expect(await left()).toEqual(NOTHING);
    const absent = `vf_absent_${String(process.pid)}`;
    const body = readFileSync(join(REPO, "db", "migrations", FILE), "utf8")
      .split("\n")
      .filter((l) => l.startsWith("DO $$"))
      .join("\n");
    expect(body).toContain("viafrei_digest");
    await t.pool.query(body.replaceAll("viafrei_digest", absent));
    expect(await rows(absent)).toEqual([]);
  });
});
