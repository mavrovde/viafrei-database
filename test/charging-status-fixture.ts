/**
 * What the charging-status newest tests (0354/0355 and 0367/0368) share: the carried columns, a migration file's
 * rollback statements, the hour instants, the read of one tick and the migration step. Each test keeps its own
 * tick writer and its own table read.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { DatabaseService } from "../src/service.js";
import type { DomainDb } from "./domain-db.js";

/** Fails the suite when VF_REQUIRE_DB=1 and no TEST_DATABASE_URL is set, so a skipped run is never read as a pass. */
export function requireDatabase(url: string | undefined, suite: string, file: string): void {
  if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
    describe(suite, () => {
      it("has a database to run against", () => {
        expect.fail(`VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the ${file} test did not run`);
      });
    });
  }
}

export const COLS = "evse_id, observed_at, feed_ts, last_updated, source_feed, status, operation_status, opening_status, exchange_protocol, confidentiality, source_run_id";
/** Every carried column as text, so a row compares whole. */
export const AS_TEXT = COLS.split(", ")
  .map((c) => `${c}::text as ${c}`)
  .join(", ");

/** The rollback statements of a migration file, in order. */
export const rollback = (file: string): string[] =>
  readFileSync(new URL(`../db/migrations/${file}`, import.meta.url), "utf8")
    .split("\n")
    .filter((l) => /^-- {3}(drop|delete) /.test(l))
    .map((l) => l.replace(/^-- {3}/, ""));

export type Row = Record<string, string | null>;

/** The instant `h` hours before the start of the current hour. */
export const at = (h: number): string => `date_trunc('hour', now()) - make_interval(hours => ${String(h)})`;

/** The reads and steps both suites run on their own database. */
export function chargingSteps(t: DomainDb, service: () => DatabaseService): {
  rowsOf: (table: string, evse: string) => Promise<Row[]>;
  tickRow: (evse: string, feed: string, tag: string) => Promise<Row>;
  migrate: (files: string[]) => Promise<void>;
} {
  return {
    /** The rows of `table` for `evse`, by feed, every column as text. */
    rowsOf: async (table, evse) =>
      (await t.pool.query<Row>(`select ${AS_TEXT} from ${table} where evse_id = $1 order by source_feed`, [evse])).rows,
    /** The tick of `evse` and `feed` with status `tag`, every carried column as text. */
    tickRow: async (evse, feed, tag) => {
      const r = await t.pool.query<Row>(`select ${AS_TEXT} from charging_point_status where evse_id = $1 and source_feed = $2 and status = $3`, [evse, feed, tag]);
      expect(r.rowCount).toBe(1);
      return r.rows[0] as Row;
    },
    /** Runs the migrator and expects exactly `files` applied, in order. */
    migrate: async (files) => {
      const r = await service().migrate("cli");
      expect(r.ok, r.lines.join("\n")).toBe(true);
      expect(r.lines.filter((l) => l.startsWith("applying")).map((l) => l.split(" ")[1])).toEqual(files);
    },
  };
}
