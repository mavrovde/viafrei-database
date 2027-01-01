/**
 * A copy of the template (template-db.ts) is what a migration from empty makes, in what `create database … template`
 * does NOT copy: the role settings held IN DATABASE (they change plans and time limits) and the database's own grants.
 * The booted service sets them again (db/roles/settings.sql); this holds the copy to the migrated database.
 */
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { utcDay } from "../src/retain.js";
import { DomainDb } from "./domain-db.js";
import { templateDb } from "./template-db.js";

const url = process.env["TEST_DATABASE_URL"];

if (process.env["VF_REQUIRE_DB"] === "1") {
  describe("VF_REQUIRE_DB", () => {
    it("has a database to run against", () => {
      expect(url).toBeTruthy();
    });
  });
}

describe.skipIf(url === undefined)("the template database", () => {
  const at = url ?? "postgresql://x@127.0.0.1/x";
  const copy = new DomainDb(at, "copy_of_tpl");
  const empty = new DomainDb(at, "from_empty");
  const admin = new pg.Pool({ connectionString: at, max: 1 });

  beforeAll(async () => {
    await copy.make([]);
    vi.stubEnv("VF_DB_TEMPLATE", "0");
    await empty.make([]);
    vi.unstubAllEnvs();
  }, 900_000);

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await copy.drop();
    await empty.drop();
    await admin.end();
  });

  it.skipIf(process.env["VF_DB_TEMPLATE"] === "0")("is one per tree and day: asked again, the same finished database, which nobody connects to", async () => {
    const day = utcDay(new Date());
    const name = await templateDb(at, day);
    expect(await templateDb(at, day)).toBe(name);
    const r = await admin.query("select datname, datistemplate, datallowconn from pg_database where starts_with(datname, 'test_vfdb_tpl_')");
    expect(r.rows).toEqual([{ datname: name, datistemplate: true, datallowconn: false }]);
  });

  it("gives a copy the role settings and grants of a database migrated from empty", async () => {
    const settings = async (d: DomainDb): Promise<unknown[]> =>
      (
        await admin.query<{ role: string; c: string }>(
          `select coalesce(r.rolname, '') as role, c from pg_db_role_setting s join pg_database b on b.oid = s.setdatabase and b.datname = $1
             left join pg_roles r on r.oid = s.setrole cross join unnest(s.setconfig) c order by 1, 2`,
          [d.name],
        )
      ).rows;
    const migrated = await settings(empty);
    expect(migrated.length).toBeGreaterThan(10);
    expect(await settings(copy)).toEqual(migrated);
    const acl = async (d: DomainDb): Promise<unknown> => (await admin.query("select datacl::text as acl from pg_database where datname = $1", [d.name])).rows;
    expect(await acl(copy)).toEqual(await acl(empty));
  });

  it("gives a copy the ledger of a database migrated from empty", async () => {
    const ledger = async (d: DomainDb): Promise<unknown[]> => (await d.pool.query<{ version: number; checksum: string }>("select version, checksum from schema_migrations order by version")).rows;
    const migrated = await ledger(empty);
    expect(migrated.length).toBeGreaterThan(100);
    expect(await ledger(copy)).toEqual(migrated);
  });
});
