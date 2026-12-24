/**
 * The API roles' connection limits as deploy-time settings, on a real cluster.
 * 0307 and 0308 assert no limit any more (their old checksums are recorded in
 * db/baseline/aliases.tsv), so a cluster where the role step raised a limit
 * still migrates a fresh database to head; the role step sets the configured
 * value after every migrate, today's when unset, and refuses a value that is
 * no whole number from 1 or that the server could never serve. A ledger that
 * holds 0307 and 0308 under the checksums production applied them with is at
 * head and ready.
 */
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { DatabaseService } from "../src/service.js";
import { endPool } from "../scripts/end-pool.js";

const base = process.env["TEST_DATABASE_URL"] ?? "";
const admin = new pg.Pool({ connectionString: base, max: 1 });
const A = `test_vfdb_limits_a_${String(process.pid)}`;
const B = `test_vfdb_limits_b_${String(process.pid)}`;
const urlOf = (db: string): string => {
  const u = new URL(base);
  u.pathname = `/${db}`;
  return u.toString();
};
const log = { info: () => undefined, warn: () => undefined, error: () => undefined };

async function migrateWith(db: string, env: Record<string, string>): Promise<{ ok: boolean; lines: readonly string[]; ready: boolean }> {
  const svc = new DatabaseService({ config: loadConfig({ DATABASE_URL: urlOf(db), DB_MIGRATE_LOCK_PAUSE_S: "1", ...env }, "cli"), log });
  try {
    const r = await svc.migrate("cli");
    await svc.refresh();
    return { ok: r.ok, lines: r.lines, ready: svc.snapshot().schemaReadiness.ready };
  } finally {
    await endPool(svc.pool, () => svc.close());
  }
}

const limits = async (): Promise<Record<string, number>> =>
  Object.fromEntries((await admin.query<{ r: string; n: number }>("select rolname as r, rolconnlimit as n from pg_roles where rolname in ('api_reader', 'api_access', 'viafrei_kept', 'viafrei_translate', 'viafrei_ingestor') order by 1")).rows.map((x) => [x.r, x.n]));

async function headOf(db: string): Promise<number> {
  const c = new pg.Client({ connectionString: urlOf(db) });
  await c.connect();
  try {
    return (await c.query<{ v: number }>("select max(version)::int as v from schema_migrations")).rows[0]?.v ?? 0;
  } finally {
    await c.end();
  }
}

afterAll(async () => {
  // The roles are the cluster's: leave them at the defaults for the files after this one.
  await admin.query("alter role api_reader connection limit 16").catch(() => undefined);
  await admin.query("alter role api_access connection limit 8").catch(() => undefined);
  await admin.query("alter role viafrei_kept connection limit 4").catch(() => undefined);
  await admin.query("alter role viafrei_translate connection limit 4").catch(() => undefined);
  await admin.query("alter role viafrei_ingestor connection limit 60").catch(() => undefined);
  for (const db of [A, B]) await admin.query(`drop database if exists ${db} with (force)`);
  await admin.end();
});

describe("the API roles' connection limits", () => {
  it("a fresh database migrated with VF_DB_ROLE_CONNLIMIT_API_READER=20 leaves api_reader at 20, api_access at its default", async () => {
    for (const db of [A, B]) {
      await admin.query(`drop database if exists ${db} with (force)`);
      await admin.query(`create database ${db}`);
    }
    const r = await migrateWith(A, { VF_DB_ROLE_CONNLIMIT_API_READER: "20" });
    expect(r.ok, r.lines.join("\n")).toBe(true);
    expect(r.lines).toContain("  role limits: api_reader 20 (VF_DB_ROLE_CONNLIMIT_API_READER), api_access 8 (default), viafrei_kept 4 (default), viafrei_translate 4 (default), viafrei_ingestor 60 (default)");
    expect(await limits()).toEqual({ api_access: 8, api_reader: 20, viafrei_ingestor: 60, viafrei_kept: 4, viafrei_translate: 4 });
  });

  it("a second fresh database in that cluster reaches head past 0307 and 0308, and unset gives 16 again", async () => {
    expect((await limits())["api_reader"]).toBe(20);
    const r = await migrateWith(B, {});
    expect(r.ok, r.lines.join("\n")).toBe(true);
    expect(await headOf(B)).toBe(await headOf(A));
    expect(r.lines).toContain("  role limits: api_reader 16 (default), api_access 8 (default), viafrei_kept 4 (default), viafrei_translate 4 (default), viafrei_ingestor 60 (default)");
    expect(await limits()).toEqual({ api_access: 8, api_reader: 16, viafrei_ingestor: 60, viafrei_kept: 4, viafrei_translate: 4 });
  });

  it("api_access's setting is applied the same way", async () => {
    const r = await migrateWith(B, { VF_DB_ROLE_CONNLIMIT_API_ACCESS: "12" });
    expect(r.ok, r.lines.join("\n")).toBe(true);
    expect(await limits()).toEqual({ api_access: 12, api_reader: 16, viafrei_ingestor: 60, viafrei_kept: 4, viafrei_translate: 4 });
  });

  it("viafrei_kept's setting is applied the same way", async () => {
    const r = await migrateWith(B, { VF_DB_ROLE_CONNLIMIT_API_ACCESS: "12", VF_DB_ROLE_CONNLIMIT_KEPT: "5" });
    expect(r.ok, r.lines.join("\n")).toBe(true);
    expect(await limits()).toEqual({ api_access: 12, api_reader: 16, viafrei_ingestor: 60, viafrei_kept: 5, viafrei_translate: 4 });
    await migrateWith(B, { VF_DB_ROLE_CONNLIMIT_API_ACCESS: "12" });
    expect((await limits())["viafrei_kept"]).toBe(4);
  });

  it("viafrei_translate's setting is applied the same way, and unset gives the baseline's 4 again", async () => {
    const r = await migrateWith(B, { VF_DB_ROLE_CONNLIMIT_API_ACCESS: "12", VF_DB_ROLE_CONNLIMIT_TRANSLATE: "5" });
    expect(r.ok, r.lines.join("\n")).toBe(true);
    expect((await limits())["viafrei_translate"]).toBe(5);
    await migrateWith(B, { VF_DB_ROLE_CONNLIMIT_API_ACCESS: "12" });
    expect((await limits())["viafrei_translate"]).toBe(4);
  });

  it("viafrei_ingestor's setting is applied the same way, and unset gives the baseline's 60 again", async () => {
    const r = await migrateWith(B, { VF_DB_ROLE_CONNLIMIT_API_ACCESS: "12", VF_DB_ROLE_CONNLIMIT_INGESTOR: "61" });
    expect(r.ok, r.lines.join("\n")).toBe(true);
    expect((await limits())["viafrei_ingestor"]).toBe(61);
    await migrateWith(B, { VF_DB_ROLE_CONNLIMIT_API_ACCESS: "12" });
    expect((await limits())["viafrei_ingestor"]).toBe(60);
  });

  it.each([
    ["no whole number", "24x", "✗ role limits: VF_DB_ROLE_CONNLIMIT_API_READER must be a whole number from 1, got '24x' — nothing set"],
    ["zero", "0", "✗ role limits: VF_DB_ROLE_CONNLIMIT_API_READER must be a whole number from 1, got '0' — nothing set"],
    ["more than the server can open", "99999", "the connection limits (api_reader 99999, api_access 9, viafrei_kept 4, viafrei_translate 4, viafrei_ingestor 60) add up to 100076, more than the"],
  ])("refuses %s, fails the run and changes no limit", async (_n, value, said) => {
    const r = await migrateWith(B, { VF_DB_ROLE_CONNLIMIT_API_READER: value, VF_DB_ROLE_CONNLIMIT_API_ACCESS: "9" });
    expect(r.ok).toBe(false);
    expect(r.lines.at(-1)).toContain(said);
    expect(await limits()).toEqual({ api_access: 12, api_reader: 16, viafrei_ingestor: 60, viafrei_kept: 4, viafrei_translate: 4 });
  });

  it("a valid api_reader beside an api_access that breaks the sum sets neither: all or nothing", async () => {
    const cap = (await admin.query<{ c: number }>("select current_setting('max_connections')::int - current_setting('superuser_reserved_connections')::int - coalesce(nullif(current_setting('reserved_connections', true), '')::int, 0) as c")).rows[0]?.c ?? 0;
    const r = await migrateWith(B, { VF_DB_ROLE_CONNLIMIT_API_READER: "20", VF_DB_ROLE_CONNLIMIT_API_ACCESS: String(cap - 87) });
    expect(r.ok).toBe(false);
    expect(r.lines.at(-1)).toContain(`add up to ${String(cap + 1)}, more than the ${String(cap)} connections`);
    expect(await limits()).toEqual({ api_access: 12, api_reader: 16, viafrei_ingestor: 60, viafrei_kept: 4, viafrei_translate: 4 });
    const fits = await migrateWith(B, { VF_DB_ROLE_CONNLIMIT_API_READER: "20", VF_DB_ROLE_CONNLIMIT_API_ACCESS: String(cap - 88) });
    expect(fits.ok, fits.lines.join("\n")).toBe(true);
    expect(await limits()).toEqual({ api_access: cap - 88, api_reader: 20, viafrei_ingestor: 60, viafrei_kept: 4, viafrei_translate: 4 });
    await migrateWith(B, { VF_DB_ROLE_CONNLIMIT_API_ACCESS: "12" });
  });

  it("a ledger holding 0307 and 0308 under production's checksums is at head and ready, and a third checksum is not", async () => {
    const c = new pg.Client({ connectionString: urlOf(B) });
    await c.connect();
    try {
      await c.query("update schema_migrations set checksum = 'a1798ba046cc3c661c4017565e59bdc163f6c09b08af54a4a02a54961f81ec44' where version = 307");
      await c.query("update schema_migrations set checksum = 'e52cbef89b0e19c33b4e055a62b10f393191d51910a18116234147fa950994b1' where version = 308");
      const r = await migrateWith(B, { VF_DB_ROLE_CONNLIMIT_API_READER: "20" });
      expect(r.ok, r.lines.join("\n")).toBe(true);
      expect(r.lines.some((l) => /^✓ 0 migration\(s\) applied; head = \d+$/.test(l))).toBe(true);
      expect(r.ready).toBe(true);
      expect(await limits()).toEqual({ api_access: 8, api_reader: 20, viafrei_ingestor: 60, viafrei_kept: 4, viafrei_translate: 4 });
      await c.query("update schema_migrations set checksum = repeat('0', 64) where version = 307");
      const bad = await migrateWith(B, {});
      expect(bad.ok).toBe(false);
      expect(bad.lines.join("\n")).toContain("0307_contract_read_model.sql is applied with a different checksum than the file or a recorded alias");
      expect(bad.ready).toBe(false);
    } finally {
      await c.end();
    }
  });
});
