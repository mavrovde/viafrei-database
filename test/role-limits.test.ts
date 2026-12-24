/**
 * The connection limits of viafrei-api's roles: deploy-time settings applied
 * by the role step (src/roles.ts ROLE_LIMITS), never a value a migration
 * asserts. Unset keeps today's limits; a value that is no whole number from 1
 * is refused before anything is sent; the server's own bound is in the script.
 */
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import type { PsqlResult, PsqlRunner } from "../src/psql.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { applyRoleLimits, ROLE_LIMITS, roleLimitsScript, roleLimitSettings, roleLimitValue } from "../src/roles.js";
import { REPO } from "./helpers.js";

const fake = (code = 0, stderr = ""): { run: PsqlRunner; sent: string[]; argv: (readonly string[])[] } => {
  const sent: string[] = [];
  const argv: (readonly string[])[] = [];
  const run: PsqlRunner = (script, args = []) => {
    sent.push(script.toString());
    argv.push(args);
    return Promise.resolve<PsqlResult>({ code, stdout: "", stderr });
  };
  return { run, sent, argv };
};

describe("the settings", () => {
  it("name api_reader, api_access, viafrei_kept, viafrei_translate and viafrei_ingestor, defaulting to 16, 8, 4, 4 and 60, under VF_DB_ROLE_CONNLIMIT_*", () => {
    expect(ROLE_LIMITS).toEqual([
      { role: "api_reader", env: "VF_DB_ROLE_CONNLIMIT_API_READER", fallback: 16 },
      { role: "api_access", env: "VF_DB_ROLE_CONNLIMIT_API_ACCESS", fallback: 8 },
      { role: "viafrei_kept", env: "VF_DB_ROLE_CONNLIMIT_KEPT", fallback: 4 },
      { role: "viafrei_translate", env: "VF_DB_ROLE_CONNLIMIT_TRANSLATE", fallback: 4 },
      { role: "viafrei_ingestor", env: "VF_DB_ROLE_CONNLIMIT_INGESTOR", fallback: 60 },
    ]);
  });

  it("each default is the CONNECTION LIMIT its migration creates the role with", () => {
    const created = (file: string, role: string): number => {
      const m = new RegExp(`CREATE ROLE ${role} WITH [A-Z ]+ CONNECTION LIMIT (\\d+);`).exec(readFileSync(join(REPO, "db", "migrations", file), "utf8"));
      return Number(m?.[1] ?? "NaN");
    };
    expect(ROLE_LIMITS.map((x) => [x.role, x.fallback])).toEqual([
      ["api_reader", created("0307_contract_read_model.sql", "api_reader")],
      ["api_access", created("0308_access_store.sql", "api_access")],
      ["viafrei_kept", created("0437_kept_answers.sql", "viafrei_kept")],
      ["viafrei_translate", created("../baseline/0293_baseline.sql", "viafrei_translate")],
      ["viafrei_ingestor", created("../baseline/0293_baseline.sql", "viafrei_ingestor")],
    ]);
  });

  it("unset or empty gives the default; a set value is taken as written", () => {
    const s = roleLimitSettings({ VF_DB_ROLE_CONNLIMIT_API_READER: " 24 ", VF_DB_ROLE_CONNLIMIT_API_ACCESS: "  " });
    expect(s.map((x) => [x.role, x.raw])).toEqual([
      ["api_reader", "24"],
      ["api_access", null],
      ["viafrei_kept", null],
      ["viafrei_translate", null],
      ["viafrei_ingestor", null],
    ]);
    expect(s.map((x) => roleLimitValue(x))).toEqual([
      { ok: true, value: 24 },
      { ok: true, value: 8 },
      { ok: true, value: 4 },
      { ok: true, value: 4 },
      { ok: true, value: 60 },
    ]);
    expect(roleLimitSettings({}).map((x) => roleLimitValue(x))).toEqual([
      { ok: true, value: 16 },
      { ok: true, value: 8 },
      { ok: true, value: 4 },
      { ok: true, value: 4 },
      { ok: true, value: 60 },
    ]);
  });

  it("loadConfig carries them to the role step", () => {
    const c = loadConfig({ DATABASE_URL: "postgresql://u@h/d", VF_DB_ROLE_CONNLIMIT_API_READER: "24" });
    expect(c.roleLimits.map((x) => x.raw)).toEqual(["24", null, null, null, null]);
  });

  it.each([["0"], ["-1"], ["24x"], ["2.5"], ["1e3"], ["016"], ["1000000"], ["sixteen"]])("refuses %s", (raw) => {
    const r = roleLimitValue({ role: "api_reader", env: "VF_DB_ROLE_CONNLIMIT_API_READER", fallback: 16, raw });
    expect(r.ok).toBe(false);
    expect(r.ok ? "" : r.why).toContain("VF_DB_ROLE_CONNLIMIT_API_READER must be a whole number from 1");
  });

  it("takes the largest value the pattern allows", () => {
    expect(roleLimitValue({ role: "api_reader", env: "E", fallback: 16, raw: "999999" })).toEqual({ ok: true, value: 999999 });
    expect(roleLimitValue({ role: "api_reader", env: "E", fallback: 16, raw: "1" })).toEqual({ ok: true, value: 1 });
  });
});

describe("the script", () => {
  const s = roleLimitsScript([
    { role: "api_reader", value: 24 },
    { role: "api_access", value: 8 },
  ]);

  it("is one DO block: every role's existence and the sum against the server's cap before any ALTER", () => {
    expect(s.match(/^DO \$\$$/gm)).toHaveLength(1);
    expect(s).toContain("current_setting('max_connections')::int - current_setting('superuser_reserved_connections')::int");
    expect(s).toContain("coalesce(nullif(current_setting('reserved_connections', true), '')::int, 0)");
    expect(s).toContain("RAISE EXCEPTION 'role api_reader does not exist after the migrations ran: no connection limit was set';");
    expect(s).toContain("RAISE EXCEPTION 'role api_access does not exist after the migrations ran: no connection limit was set';");
    expect(s).toContain("  IF 32 > cap THEN");
    expect(s).toContain("the connection limits (api_reader 24, api_access 8) add up to 32, more than the % connections");
    expect(s).toContain("  IF (SELECT rolconnlimit FROM pg_catalog.pg_roles WHERE rolname = 'api_reader') <> 24 THEN\n    ALTER ROLE api_reader CONNECTION LIMIT 24;");
    expect(s).toContain("ALTER ROLE api_access CONNECTION LIMIT 8;");
    const firstAlter = s.indexOf("ALTER ROLE");
    expect(firstAlter).toBeGreaterThan(s.indexOf("IF 32 > cap THEN"));
    expect(firstAlter).toBeGreaterThan(s.lastIndexOf("does not exist after the migrations ran"));
  });

  it.each([
    ["a role name with a quote", "api'reader", 24],
    ["a fractional limit", "api_reader", 2.5],
    ["a zero limit", "api_reader", 0],
  ])("refuses %s", (_n, role, value) => {
    expect(() => roleLimitsScript([{ role, value }])).toThrow("roleLimitsScript: not a role and a limit");
  });
});

describe("applyRoleLimits", () => {
  it("sends every role's script in one psql run and says where each value came from", async () => {
    const p = fake();
    const r = await applyRoleLimits(p.run, roleLimitSettings({ VF_DB_ROLE_CONNLIMIT_API_READER: "24" }));
    expect(r).toEqual({ ok: true, line: "  role limits: api_reader 24 (VF_DB_ROLE_CONNLIMIT_API_READER), api_access 8 (default), viafrei_kept 4 (default), viafrei_translate 4 (default), viafrei_ingestor 60 (default)" });
    expect(p.sent).toEqual([
      roleLimitsScript([
        { role: "api_reader", value: 24 },
        { role: "api_access", value: 8 },
        { role: "viafrei_kept", value: 4 },
        { role: "viafrei_translate", value: 4 },
        { role: "viafrei_ingestor", value: 60 },
      ]),
    ]);
    expect(p.argv).toEqual([["-f", "-"]]);
  });

  it("refuses an invalid value before sending anything", async () => {
    const p = fake();
    const r = await applyRoleLimits(p.run, roleLimitSettings({ VF_DB_ROLE_CONNLIMIT_API_ACCESS: "0" }));
    expect(r).toEqual({ ok: false, line: "✗ role limits: VF_DB_ROLE_CONNLIMIT_API_ACCESS must be a whole number from 1, got '0' — nothing set" });
    expect(p.sent).toEqual([]);
  });

  it("reports the server's refusal with its first line", async () => {
    const p = fake(3, "\nERROR:  the connection limits (api_reader 400, api_access 8) add up to 408, more than the 297 connections\nCONTEXT: x\n");
    const r = await applyRoleLimits(p.run, roleLimitSettings({ VF_DB_ROLE_CONNLIMIT_API_READER: "400" }));
    expect(r).toEqual({ ok: false, line: "✗ role limits could not be applied (psql exit 3): ERROR:  the connection limits (api_reader 400, api_access 8) add up to 408, more than the 297 connections" });
  });

  it("with nothing to set, sends nothing", async () => {
    const p = fake();
    expect(await applyRoleLimits(p.run, [])).toEqual({ ok: true, line: "  role limits: none to set" });
    expect(p.sent).toEqual([]);
  });
});
