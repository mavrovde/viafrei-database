/**
 * The service roles' passwords, applied after the migrations that create the
 * roles.
 *
 * The deployment keeps the secrets; this repository owns the SQL (db/roles/). Each
 * password arrives as a FILE in a mounted Secret directory (`VF_DB_ROLE_DIR`,
 * one file per role, named exactly like the role) and goes to psql as the
 * first line of stdin, `\set pw <value>`, followed by the role's SQL file,
 * which binds it as `:'pw'` and switches statement logging off for the session.
 * Never an argument, never `-v`: argv is readable by every process.
 *
 * Severity: a missing ROLE is fatal for the roles a service
 * cannot run without (mcp, translate, ops, ingestor) and a warning for the one
 * whose service degrades to "unavailable" (status; the digest's role went in
 * 0413, and its password with it), and a warning for
 * viafrei-api's three (api_reader, api_access, viafrei_kept, 0307, 0308 and 0437) and the live
 * ingestor's (viafrei_live_ingestor, 0315), so a deployment that runs neither
 * stays ready without mounting their secrets. A missing FILE
 * is a secret the deployment did not mount: reported, and fatal for the fatal ones.
 */
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { PsqlRunner } from "./psql.js";

export type RoleSpec = { readonly role: string; readonly sqlFile: string; readonly fatal: boolean };

export const ROLES: readonly RoleSpec[] = [
  { role: "viafrei_status", sqlFile: "status-role-password.sql", fatal: false },
  { role: "viafrei_mcp", sqlFile: "mcp-role-password.sql", fatal: true },
  { role: "viafrei_translate", sqlFile: "translate-role-password.sql", fatal: true },
  { role: "viafrei_ops", sqlFile: "ops-role-password.sql", fatal: true },
  { role: "viafrei_ingestor", sqlFile: "ingestor-role-password.sql", fatal: true },
  { role: "api_reader", sqlFile: "api-reader-role-password.sql", fatal: false },
  { role: "api_access", sqlFile: "api-access-role-password.sql", fatal: false },
  { role: "viafrei_live_ingestor", sqlFile: "live-ingestor-role-password.sql", fatal: false },
  { role: "viafrei_kept", sqlFile: "kept-role-password.sql", fatal: false },
];

/**
 * A password psql's `\set` can carry as ONE word: no whitespace, no quote, no
 * backslash. The deploy generates them with `openssl rand -hex`, so this
 * refuses nothing real and stops a value that would be split or escaped.
 */
export function passwordUsable(pw: string): boolean {
  return pw.length >= 16 && pw.length <= 200 && /^[A-Za-z0-9._~+=-]+$/.test(pw);
}

/** The stdin of one role step: the `\set` line, then the SQL file. */
export function roleScript(pw: string, sql: string): string {
  return `\\set pw ${pw}\n${sql}`;
}

export const ROLE_EXISTS = (role: string): string => `select coalesce((select 1 from pg_roles where rolname = '${role}'), 0)`;

export type RoleOutcome = { readonly role: string; readonly outcome: "applied" | "no-file" | "no-role" | "unusable" | "failed"; readonly fatal: boolean };

export type RolesResult = { readonly ok: boolean; readonly outcomes: readonly RoleOutcome[] };

export async function applyRolePasswords(o: {
  readonly psql: PsqlRunner;
  readonly secretDir: string;
  readonly sqlDir: string;
  readonly roles?: readonly RoleSpec[];
  readonly log?: (line: string) => void;
}): Promise<RolesResult> {
  const log = o.log ?? ((l: string): void => void process.stdout.write(`${l}\n`));
  const outcomes: RoleOutcome[] = [];
  for (const spec of o.roles ?? ROLES) {
    const add = (outcome: RoleOutcome["outcome"], line: string): void => {
      outcomes.push({ role: spec.role, outcome, fatal: spec.fatal && outcome !== "applied" });
      log(line);
    };
    const file = join(o.secretDir, spec.role);
    if (!existsSync(file)) {
      add("no-file", `${spec.fatal ? "✗" : "⚠"} ${spec.role}: no password file was mounted — the password was NOT applied`);
      continue;
    }
    const pw = readFileSync(file, "utf8").replace(/\r?\n$/, "");
    if (!passwordUsable(pw)) {
      add("unusable", `✗ ${spec.role}: the mounted password is not one word of 16-200 letters, digits or ._~+=- — not applied (its value is not printed)`);
      continue;
    }
    const exists = await o.psql("", ["-Atq", "-c", ROLE_EXISTS(spec.role)]);
    if (exists.code !== 0) {
      add("failed", `✗ ${spec.role}: the database could not be asked whether the role exists`);
      continue;
    }
    if (exists.stdout.trim() !== "1") {
      add("no-role", `${spec.fatal ? "✗" : "⚠"} ${spec.role}: the role does not exist after the migrations ran — the password was NOT applied`);
      continue;
    }
    const sql = readFileSync(join(o.sqlDir, spec.sqlFile), "utf8");
    const r = await o.psql(roleScript(pw, sql), ["-f", "-"]);
    // psql's error text could echo the statement; it is never logged here.
    if (r.code !== 0) add("failed", `✗ ${spec.role}: the password could not be applied (psql exit ${String(r.code)})`);
    else add("applied", `  ${spec.role}: password applied from the mounted secret (idempotent)`);
  }
  return { ok: !outcomes.some((x) => x.fatal), outcomes };
}

/**
 * The role settings (db/roles/settings.sql): ALTER ROLE ... IN DATABASE for
 * the database the psql runner points at. Held per database, so a database
 * copied from a template has none; `migrate` applies them after every
 * successful run and `roles settings` alone. No secret is involved.
 */
export const SETTINGS_FILE = "settings.sql";

export async function applyRoleSettings(psql: PsqlRunner, sqlDir: string): Promise<{ readonly ok: boolean; readonly line: string }> {
  let sql: string;
  try {
    sql = readFileSync(join(sqlDir, SETTINGS_FILE), "utf8");
  } catch {
    return { ok: false, line: `✗ role settings: ${SETTINGS_FILE} could not be read from the roles directory` };
  }
  const n = (sql.match(/^DO /gm) ?? []).length;
  if (n === 0) return { ok: false, line: `✗ role settings: ${SETTINGS_FILE} holds no statement — refused rather than reported as applied` };
  const r = await psql(sql, ["-f", "-"]);
  if (r.code !== 0) {
    const first = r.stderr.split("\n").find((l) => l.trim() !== "") ?? "(no message)";
    return { ok: false, line: `✗ role settings could not be applied (psql exit ${String(r.code)}): ${first.slice(0, 300)}` };
  }
  return { ok: true, line: `  role settings: ${String(n)} applied to this database (idempotent)` };
}

/**
 * The connection limits of viafrei-api's three roles, of viafrei_translate and of viafrei_ingestor are deploy-time settings,
 * not migration text: 0307, 0308 and 0437 create the roles with a first value and
 * their role checks assert none, so a cluster whose limit was raised still
 * migrates a fresh database (db/baseline/aliases.tsv records the checksums
 * the first two files had before). The baseline creates viafrei_translate and
 * viafrei_ingestor and does assert their 4 and 60: in a cluster where one was raised, a fresh database needs
 * the role at that value first, and gets the configured limit when it is migrated. `migrate` applies them after every good run and
 * `roles settings` alone, on every database it runs against; a role is a
 * cluster-wide object, so the last run in the cluster sets it.
 *
 * Unset (or empty), a role gets its default (16 for api_reader, 8 for
 * api_access, 4 for viafrei_kept and viafrei_translate, 60 for viafrei_ingestor) — a limit raised by hand is reset to it at the next migrate, so
 * a deployment that raises a limit carries the setting on every deploy.
 * Lowering a limit refuses new sessions beyond it; it ends none that are open.
 *
 * All or nothing, in one DO block: every role must exist, and the SUM of the
 * configured limits must fit what non-superusers can open at all
 * (max_connections less superuser_reserved_connections and
 * reserved_connections, read from the server when the step runs) before any
 * limit is altered. A value that is no whole number from 1 is refused before
 * anything is sent.
 */
export type RoleLimitSpec = { readonly role: string; readonly env: string; readonly fallback: number };

export const ROLE_LIMITS: readonly RoleLimitSpec[] = [
  { role: "api_reader", env: "VF_DB_ROLE_CONNLIMIT_API_READER", fallback: 16 },
  { role: "api_access", env: "VF_DB_ROLE_CONNLIMIT_API_ACCESS", fallback: 8 },
  { role: "viafrei_kept", env: "VF_DB_ROLE_CONNLIMIT_KEPT", fallback: 4 },
  { role: "viafrei_translate", env: "VF_DB_ROLE_CONNLIMIT_TRANSLATE", fallback: 4 },
  { role: "viafrei_ingestor", env: "VF_DB_ROLE_CONNLIMIT_INGESTOR", fallback: 60 },
];

/** A role's setting as the environment gave it: the raw text, or null when unset or empty. */
export type RoleLimitSetting = RoleLimitSpec & { readonly raw: string | null };

export function roleLimitSettings(env: NodeJS.ProcessEnv): RoleLimitSetting[] {
  return ROLE_LIMITS.map((s) => {
    const raw = env[s.env]?.trim() ?? "";
    return { ...s, raw: raw === "" ? null : raw };
  });
}

/**
 * The limit a setting asks for, or why it is refused. The pattern only keeps
 * the text a plain whole number (no sign, no leading zero, at most six
 * digits); the real bound is the server's, checked by roleLimitsScript.
 */
export function roleLimitValue(s: RoleLimitSetting): { readonly ok: true; readonly value: number } | { readonly ok: false; readonly why: string } {
  if (s.raw === null) return { ok: true, value: s.fallback };
  if (!/^[1-9][0-9]{0,5}$/.test(s.raw)) return { ok: false, why: `${s.env} must be a whole number from 1, got '${s.raw.slice(0, 20)}'` };
  return { ok: true, value: Number(s.raw) };
}

export type RoleLimit = { readonly role: string; readonly value: number };

/**
 * Every role's limit in ONE DO block, so the step is all or nothing: first
 * every role must exist and the sum must fit the server's cap, then each
 * limit that differs is altered.
 */
export function roleLimitsScript(limits: readonly RoleLimit[]): string {
  for (const l of limits) {
    if (!/^[a-z_][a-z0-9_]*$/.test(l.role) || !Number.isInteger(l.value) || l.value < 1) throw new Error(`roleLimitsScript: not a role and a limit: ${l.role} ${String(l.value)}`);
  }
  const sum = limits.reduce((s, l) => s + l.value, 0);
  const said = limits.map((l) => `${l.role} ${String(l.value)}`).join(", ");
  return [
    "DO $$",
    "DECLARE",
    "  cap int := current_setting('max_connections')::int - current_setting('superuser_reserved_connections')::int",
    "             - coalesce(nullif(current_setting('reserved_connections', true), '')::int, 0);",
    "BEGIN",
    ...limits.flatMap((l) => [
      `  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = '${l.role}') THEN`,
      `    RAISE EXCEPTION 'role ${l.role} does not exist after the migrations ran: no connection limit was set';`,
      "  END IF;",
    ]),
    `  IF ${String(sum)} > cap THEN`,
    `    RAISE EXCEPTION 'the connection limits (${said}) add up to ${String(sum)}, more than the % connections non-superusers can open on this server (max_connections less the reserved ones): no limit was set', cap;`,
    "  END IF;",
    ...limits.flatMap((l) => [
      `  IF (SELECT rolconnlimit FROM pg_catalog.pg_roles WHERE rolname = '${l.role}') <> ${String(l.value)} THEN`,
      `    ALTER ROLE ${l.role} CONNECTION LIMIT ${String(l.value)};`,
      "  END IF;",
    ]),
    "END $$;",
    "",
  ].join("\n");
}

export async function applyRoleLimits(psql: PsqlRunner, settings: readonly RoleLimitSetting[]): Promise<{ readonly ok: boolean; readonly line: string }> {
  const said: string[] = [];
  const limits: RoleLimit[] = [];
  for (const s of settings) {
    const v = roleLimitValue(s);
    if (!v.ok) return { ok: false, line: `✗ role limits: ${v.why} — nothing set` };
    limits.push({ role: s.role, value: v.value });
    said.push(`${s.role} ${String(v.value)}${s.raw === null ? " (default)" : ` (${s.env})`}`);
  }
  if (limits.length === 0) return { ok: true, line: "  role limits: none to set" };
  const r = await psql(roleLimitsScript(limits), ["-f", "-"]);
  if (r.code !== 0) {
    const stderrLine = r.stderr.split("\n").find((l) => l.trim() !== "") ?? "(no message)";
    return { ok: false, line: `✗ role limits could not be applied (psql exit ${String(r.code)}): ${stderrLine.slice(0, 300)}` };
  }
  return { ok: true, line: `  role limits: ${said.join(", ")}` };
}
