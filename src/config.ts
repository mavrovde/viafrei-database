/**
 * Configuration from the environment. Every key is listed here and nowhere
 * else; a value that does not parse stops the process at boot, naming the key
 * and never its value.
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DROP_LOCK_TIMEOUT_MS, RETAIN_MAX_DAYS } from "./retain.js";
import type { AddressSettings } from "./addresses.js";
import type { ReindexSettings } from "./reindex.js";
import type { ReportSettings } from "./report.js";
import { roleLimitSettings, type RoleLimitSetting } from "./roles.js";

/** The repository (or image) root: this file lives one level below it, in src/ or dist/. */
export const APP_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export type Config = {
  readonly databaseUrl: string;
  readonly migrationsDir: string;
  readonly baselineDir: string;
  readonly rolesSqlDir: string;
  /** The mounted Secret directory with one password file per role; null = the role step is skipped. */
  readonly roleSecretDir: string | null;
  /** The service roles' connection limits as the environment gives them (VF_DB_ROLE_CONNLIMIT_*), judged by the role step. */
  readonly roleLimits: readonly RoleLimitSetting[];
  readonly psqlBin: string;
  readonly lockAttempts: number;
  readonly lockPauseS: number;
  readonly partitionDays: number;
  /** How long `partitions retain` waits for a lock of a drop. */
  readonly retainLockTimeoutMs: number;
  /** How many days one `partitions retain` drops at most. */
  readonly retainMaxDays: number;
  /** What `reindex` looks at and what it gives way to (VF_DB_REINDEX_*). */
  readonly reindex: ReindexSettings;
  /** From when `report` names a table or an index (VF_DB_REPORT_*). */
  readonly report: ReportSettings;
  /** The guards and distances of `addresses` (VF_DB_ADDRESSES_*). */
  readonly addresses: AddressSettings;
  readonly readyPort: number;
  readonly httpPort: number;
  readonly bind: string;
  /** The interface's host name (for example db.example.test); null = the interface port is not opened. */
  readonly interfaceHost: string | null;
  readonly allowCidr: string;
  readonly trustedProxyCidr: string;
  readonly ownerTokenSha256: string | null;
  readonly sessionSecret: string | null;
  readonly recheckS: number;
  readonly partitionsEveryH: number;
};

function int(env: NodeJS.ProcessEnv, key: string, fallback: number, min: number, max: number): number {
  const raw = env[key];
  if (raw === undefined || raw.trim() === "") return fallback;
  if (!/^\d+$/.test(raw.trim())) throw new ConfigError(`${key} must be a whole number`);
  const n = Number(raw.trim());
  if (n < min || n > max) throw new ConfigError(`${key} must be between ${String(min)} and ${String(max)}`);
  return n;
}

const opt = (env: NodeJS.ProcessEnv, key: string): string | null => {
  const v = env[key]?.trim();
  return v === undefined || v === "" ? null : v;
};

/** A comma-separated list, each name once and of the given form; `fallback` when the key is unset. */
function list(env: NodeJS.ProcessEnv, key: string, fallback: readonly string[], form: RegExp, what: string): string[] {
  const raw = opt(env, key);
  if (raw === null) return [...fallback];
  const names = raw.split(",").map((n) => n.trim());
  if (names.some((n) => !form.test(n))) throw new ConfigError(`${key} must be a comma-separated list of ${what}`);
  return [...new Set(names)];
}

const NAMES = /^[a-z0-9_*-]+$/;

function reindexSettings(env: NodeJS.ProcessEnv): ReindexSettings {
  const tables = (key: string): string[] => {
    const names = list(env, key, [], /^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?$/, "tables, table or schema.table");
    return [...new Set(names.map((t) => (t.includes(".") ? t : `public.${t}`)))];
  };
  return {
    tables: tables("VF_DB_REINDEX_TABLES"),
    uniqueTables: tables("VF_DB_REINDEX_UNIQUE_TABLES"),
    clientCheckS: int(env, "VF_DB_REINDEX_CLIENT_CHECK_S", 10, 1, 600),
    bloatPct: int(env, "VF_DB_REINDEX_BLOAT_PCT", 50, 10, 99),
    minMb: int(env, "VF_DB_REINDEX_MIN_MB", 100, 1, 1_000_000),
    maxMin: int(env, "VF_DB_REINDEX_MAX_MIN", 60, 1, 1440),
    waitMin: int(env, "VF_DB_REINDEX_WAIT_MIN", 10, 0, 1440),
    cleanupMin: int(env, "VF_DB_REINDEX_CLEANUP_MIN", 30, 1, 1440),
    reserveGb: int(env, "VF_DB_REINDEX_RESERVE_GB", 20, 1, 100_000),
    diskPath: opt(env, "VF_DB_REINDEX_DISK_PATH"),
    yieldRuns: list(env, "VF_DB_REINDEX_YIELD_RUNS", ["delfi_static", "gtfs_*", "connect_gtfs", "connect_gtfs_roll", "connect_static", "osm_*", "osm-*"], NAMES, "names with * for any characters"),
    yieldTables: list(env, "VF_DB_REINDEX_YIELD_TABLES", ["osm_*", "stop_times", "trips", "gtfs_*"], NAMES, "names with * for any characters"),
  };
}

/** Where the image's schema lives; read without a database (the `version` verb). */
export function schemaDirs(env: NodeJS.ProcessEnv = process.env, root: string = APP_ROOT): { migrationsDir: string; baselineDir: string } {
  return {
    migrationsDir: opt(env, "VF_DB_MIGRATIONS_DIR") ?? join(root, "db", "migrations"),
    baselineDir: opt(env, "VF_DB_BASELINE_DIR") ?? join(root, "db", "baseline"),
  };
}

/** `serve` retries a lock timeout (4 × 20 s); a CLI run makes one attempt. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env, mode: "serve" | "cli" = "cli"): Config {
  const databaseUrl = opt(env, "DATABASE_URL");
  if (databaseUrl === null) throw new ConfigError("DATABASE_URL not set");
  if (!/^postgres(ql)?:\/\//.test(databaseUrl)) throw new ConfigError("DATABASE_URL must be a postgresql:// URL");
  const ownerTokenSha256 = opt(env, "DB_OWNER_TOKEN_SHA256");
  if (ownerTokenSha256 !== null && !/^[0-9a-f]{64}$/.test(ownerTokenSha256)) throw new ConfigError("DB_OWNER_TOKEN_SHA256 must be 64 lower-case hex characters");
  const sessionSecret = opt(env, "DB_SESSION_SECRET");
  if (sessionSecret !== null && sessionSecret.length < 32) throw new ConfigError("DB_SESSION_SECRET must be at least 32 characters");
  if ((ownerTokenSha256 === null) !== (sessionSecret === null)) throw new ConfigError("DB_OWNER_TOKEN_SHA256 and DB_SESSION_SECRET are set together or not at all");
  const interfaceHost = opt(env, "DB_HOST");
  if (interfaceHost !== null && !/^[a-z0-9.-]+$/.test(interfaceHost.toLowerCase())) throw new ConfigError("DB_HOST must be a host name");
  const readyPort = int(env, "VF_DB_READY_PORT", 8080, 1, 65535);
  const httpPort = int(env, "VF_DB_HTTP_PORT", 8090, 1, 65535);
  // One port for both would route the readiness answers through the edge, or the interface past it.
  if (readyPort === httpPort) throw new ConfigError("VF_DB_READY_PORT and VF_DB_HTTP_PORT must differ");
  return {
    databaseUrl,
    ...schemaDirs(env),
    rolesSqlDir: opt(env, "VF_DB_ROLES_SQL_DIR") ?? join(APP_ROOT, "db", "roles"),
    roleSecretDir: opt(env, "VF_DB_ROLE_DIR"),
    roleLimits: roleLimitSettings(env),
    psqlBin: opt(env, "VF_DB_PSQL") ?? "psql",
    lockAttempts: int(env, "DB_MIGRATE_LOCK_ATTEMPTS", mode === "serve" ? 4 : 1, 1, 100),
    lockPauseS: int(env, "DB_MIGRATE_LOCK_PAUSE_S", 20, 0, 3600),
    partitionDays: int(env, "VF_DB_PARTITION_DAYS", mode === "serve" ? 30 : 7, 0, 400),
    // From 100 ms: 0 would switch PostgreSQL's limit off, and a wait without one holds up every reader behind it.
    retainLockTimeoutMs: int(env, "VF_DB_RETAIN_LOCK_TIMEOUT_MS", DROP_LOCK_TIMEOUT_MS, 100, 60_000),
    retainMaxDays: int(env, "VF_DB_RETAIN_MAX_DAYS", RETAIN_MAX_DAYS, 1, 1000),
    reindex: reindexSettings(env),
    report: {
      deadFactor: int(env, "VF_DB_REPORT_DEAD_FACTOR", 2, 1, 1000),
      deadMin: int(env, "VF_DB_REPORT_DEAD_MIN", 100_000, 1, 1_000_000_000),
      freezePct: int(env, "VF_DB_REPORT_FREEZE_PCT", 150, 100, 1000),
      unusedDays: int(env, "VF_DB_REPORT_UNUSED_DAYS", 30, 1, 3650),
      unusedMb: int(env, "VF_DB_REPORT_UNUSED_MB", 100, 1, 1_000_000),
    },
    addresses: {
      sharePct: int(env, "VF_DB_ADDRESSES_SHARE_PCT", 10, 1, 100),
      freeRows: int(env, "VF_DB_ADDRESSES_FREE_ROWS", 20, 0, 100_000),
      freeSharePct: int(env, "VF_DB_ADDRESSES_FREE_SHARE_PCT", 25, 0, 100),
      minRemain: int(env, "VF_DB_ADDRESSES_MIN_REMAIN", 1, 0, 100_000),
      sourceMaxAgeH: int(env, "VF_DB_ADDRESSES_SOURCE_MAX_AGE_H", 48, 1, 2160),
      waitDays: int(env, "VF_DB_ADDRESSES_WAIT_DAYS", 14, 0, 365),
      sameSiteM: int(env, "VF_DB_ADDRESSES_SAME_SITE_M", 500, 1, 10_000),
      anewH: int(env, "VF_DB_ADDRESSES_ANEW_H", 24, 0, 8760),
      recoverNameSites: int(env, "VF_DB_ADDRESSES_RECOVER_NAME_SITES", 3, 1, 100_000),
      copyRadiusM: int(env, "VF_DB_ADDRESSES_COPY_RADIUS_M", 60, 1, 1000),
      lockTimeoutMs: int(env, "VF_DB_ADDRESSES_LOCK_TIMEOUT_MS", 3000, 100, 60_000),
      statementTimeoutS: int(env, "VF_DB_ADDRESSES_STATEMENT_TIMEOUT_S", 120, 1, 3600),
    },
    readyPort,
    httpPort,
    bind: opt(env, "VF_DB_BIND") ?? "0.0.0.0",
    interfaceHost: interfaceHost?.toLowerCase() ?? null,
    allowCidr: opt(env, "DB_ALLOW_CIDR") ?? "",
    trustedProxyCidr: opt(env, "DB_TRUSTED_PROXY_CIDR") ?? "",
    ownerTokenSha256,
    sessionSecret,
    recheckS: int(env, "VF_DB_RECHECK_S", 30, 5, 3600),
    partitionsEveryH: int(env, "VF_DB_PARTITIONS_EVERY_H", 24, 1, 168),
  };
}
