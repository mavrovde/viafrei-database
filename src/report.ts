/**
 * `report`: what the database's own upkeep leaves behind. It reads the
 * statistics and the catalogue in a read-only transaction and changes nothing.
 *
 *   A table lags when its dead rows are VF_DB_REPORT_DEAD_FACTOR times or more
 *   what its OWN autovacuum setting lets stand (threshold + scale factor of its
 *   rows, the table's options before the server's), from
 *   VF_DB_REPORT_DEAD_MIN dead rows on; or when its oldest transaction id is
 *   older than VF_DB_REPORT_FREEZE_PCT per cent of autovacuum_freeze_max_age,
 *   where autovacuum should have frozen it long before.
 *
 *   An index is unused when it has had no scan for VF_DB_REPORT_UNUSED_DAYS days
 *   (or none since the statistics began) and is VF_DB_REPORT_UNUSED_MB large or
 *   larger. Unique indexes and the indexes of partitions are left out: the first
 *   hold a rule, the second come and go with their day.
 *
 * Exit: 0 no table lags (unused indexes are named all the same), 4 one does.
 */
import type pg from "pg";

export type ReportSettings = {
  readonly deadFactor: number;
  readonly deadMin: number;
  readonly freezePct: number;
  readonly unusedDays: number;
  readonly unusedMb: number;
};

export type TableRow = { readonly name: string; readonly dead: number; readonly allowed: number; readonly age: number; readonly ageMax: number; readonly vacuumed: string | null };
export type IndexRow = { readonly name: string; readonly bytes: number; readonly days: number | null };

const option = (name: string): string => `coalesce((select o.option_value from pg_options_to_table(c.reloptions) o where o.option_name = '${name}'), current_setting('${name}'))::float8`;

export const TABLES_SQL = `select s.schemaname || '.' || s.relname as name, s.n_dead_tup::float8 as dead,
       ${option("autovacuum_vacuum_threshold")} + ${option("autovacuum_vacuum_scale_factor")} * greatest(c.reltuples, 0) as allowed,
       age(c.relfrozenxid)::float8 as age, current_setting('autovacuum_freeze_max_age')::float8 as "ageMax",
       to_char(greatest(s.last_vacuum, s.last_autovacuum) at time zone 'UTC', 'YYYY-MM-DD HH24:MI') as vacuumed
  from pg_stat_user_tables s join pg_class c on c.oid = s.relid
 where c.relkind in ('r', 'm')
 order by 1`;

export const INDEXES_SQL = `select s.schemaname || '.' || s.indexrelname as name, pg_relation_size(s.indexrelid)::float8 as bytes,
       (extract(epoch from now() - s.last_idx_scan) / 86400)::float8 as days
  from pg_stat_user_indexes s join pg_index i on i.indexrelid = s.indexrelid join pg_class c on c.oid = s.indexrelid
 where not i.indisunique and not c.relispartition
 order by 2 desc, 1`;

const MB = 1024 * 1024;

/** The verdict over what was read; pure. */
export function judgeReport(tables: readonly TableRow[], indexes: readonly IndexRow[], o: ReportSettings): { readonly ok: boolean; readonly lines: string[]; readonly exitCode: number } {
  if (tables.length === 0) return { ok: false, exitCode: 1, lines: ["✗ report read no table: a report over nothing is not a pass"] };
  const lines: string[] = [];
  let lag = 0;
  for (const t of tables) {
    const why: string[] = [];
    if (t.dead >= o.deadMin && t.dead >= o.deadFactor * t.allowed) why.push(`${String(t.dead)} dead rows, its autovacuum should start at ${String(Math.round(t.allowed))}`);
    if (t.age >= (o.freezePct / 100) * t.ageMax) why.push(`its oldest transaction id is ${String(Math.round(t.age / 1e6))} million old, freezing should start at ${String(Math.round(t.ageMax / 1e6))}`);
    if (why.length === 0) continue;
    lag++;
    lines.push(`⚠ ${t.name}: ${why.join("; ")}; last vacuumed ${t.vacuumed === null ? "never" : `${t.vacuumed} UTC`}`);
  }
  let unused = 0;
  for (const i of indexes) {
    if (i.bytes < o.unusedMb * MB || (i.days !== null && i.days < o.unusedDays)) continue;
    unused++;
    lines.push(`– ${i.name}: ${String(Math.round(i.bytes / MB))} MB, ${i.days === null ? "no scan since the statistics began" : `no scan for ${String(Math.floor(i.days))} days`}`);
  }
  lines.push(`${lag === 0 ? "✓" : "⚠"} report: ${String(lag)} of ${String(tables.length)} table(s) lag behind their vacuum, ${String(unused)} unused index(es); nothing was changed`);
  return { ok: lag === 0, exitCode: lag === 0 ? 0 : 4, lines };
}

export async function report(pool: pg.Pool, o: ReportSettings): Promise<{ readonly ok: boolean; readonly lines: string[]; readonly exitCode: number }> {
  const c = await pool.connect();
  try {
    await c.query("begin read only");
    const tables = (await c.query<TableRow>(TABLES_SQL)).rows;
    const indexes = (await c.query<IndexRow>(INDEXES_SQL)).rows;
    return judgeReport(tables, indexes, o);
  } finally {
    // The transaction ends with the connection: it read, and holds nothing.
    c.release(true);
  }
}
