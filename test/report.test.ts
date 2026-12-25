/** `report` (src/report.ts): which table lags, which index is unused, the settings, and that it only reads. */
import { describe, expect, it } from "vitest";
import type pg from "pg";
import { loadConfig } from "../src/config.js";
import { INDEXES_SQL, type IndexRow, judgeReport, report, type TableRow, TABLES_SQL } from "../src/report.js";
import { DatabaseService } from "../src/service.js";

const MB = 1024 * 1024;
const O = { deadFactor: 2, deadMin: 1000, freezePct: 150, unusedDays: 30, unusedMb: 100 };
const table = (name: string, o: Partial<TableRow> = {}): TableRow => ({ name, dead: 0, allowed: 10_000, age: 0, ageMax: 200e6, vacuumed: "2026-12-24 21:21", ...o });
const index = (name: string, o: Partial<IndexRow> = {}): IndexRow => ({ name, bytes: 200 * MB, days: 0, ...o });

describe("report", () => {
  it("a table lags from twice its own autovacuum's start on, and not for a handful of rows", () => {
    const r = judgeReport([table("public.a", { dead: 20_000 }), table("public.b", { dead: 19_999 }), table("public.c", { dead: 999, allowed: 50 }), table("public.d", { dead: 1000, allowed: 50, vacuumed: null })], [], O);
    expect(r).toEqual({
      ok: false,
      exitCode: 4,
      lines: [
        "⚠ public.a: 20000 dead rows, its autovacuum should start at 10000; last vacuumed 2026-12-24 21:21 UTC",
        "⚠ public.d: 1000 dead rows, its autovacuum should start at 50; last vacuumed never",
        "⚠ report: 2 of 4 table(s) lag behind their vacuum, 0 unused index(es); nothing was changed",
      ],
    });
  });

  it("a table lags whose oldest transaction id should have been frozen long ago", () => {
    expect(judgeReport([table("public.a", { age: 300e6 }), table("public.b", { age: 299e6 })], [], O).lines[0]).toBe(
      "⚠ public.a: its oldest transaction id is 300 million old, freezing should start at 200; last vacuumed 2026-12-24 21:21 UTC",
    );
  });

  it("an unused index is named and is no failure; a small or a scanned one is not named", () => {
    const r = judgeReport([table("public.a")], [index("public.never", { days: null }), index("public.old", { days: 30.9 }), index("public.used", { days: 29.9 }), index("public.small", { days: null, bytes: 100 * MB - 1 })], O);
    expect(r).toEqual({
      ok: true,
      exitCode: 0,
      lines: [
        "– public.never: 200 MB, no scan since the statistics began",
        "– public.old: 200 MB, no scan for 30 days",
        "✓ report: 0 of 1 table(s) lag behind their vacuum, 2 unused index(es); nothing was changed",
      ],
    });
  });

  it("a read of no table is a failure, not a clean bill", () => {
    expect(judgeReport([], [], O)).toMatchObject({ ok: false, exitCode: 1 });
  });

  it("the service reads in a read-only transaction, by the settings, and lets the connection go", async () => {
    const sent: string[] = [];
    let destroyed: unknown;
    const query = (sql: string): Promise<{ rows: unknown[] }> => {
      sent.push(sql);
      return Promise.resolve({ rows: sql === TABLES_SQL ? [table("public.a", { dead: 50_000 })] : sql === INDEXES_SQL ? [index("public.i", { days: 8 })] : [] });
    };
    const pool = { query: () => Promise.reject(new Error("no ledger here")), connect: () => Promise.resolve({ query, release: (d: unknown) => void (destroyed = d) }) } as unknown as pg.Pool;
    const log = { info: () => undefined, warn: () => undefined, error: () => undefined };
    const service = (env: Record<string, string>): DatabaseService => new DatabaseService({ config: loadConfig({ DATABASE_URL: "postgresql://x@127.0.0.1/x", ...env }), log, pool, files: [] });
    expect(await service({}).report("cli")).toMatchObject({ action: "report", ok: true, exitCode: 0 });
    expect(sent).toEqual(["begin read only", TABLES_SQL, INDEXES_SQL]);
    expect(destroyed).toBe(true);
    const r = await service({ VF_DB_REPORT_DEAD_MIN: "50000", VF_DB_REPORT_DEAD_FACTOR: "5", VF_DB_REPORT_UNUSED_DAYS: "7", VF_DB_REPORT_UNUSED_MB: "200" }).report("cli");
    expect([r.exitCode, r.lines.length]).toEqual([4, 3]);
    await expect(report({ connect: () => Promise.resolve({ query: () => Promise.reject(new Error("down")), release: () => undefined }) } as unknown as pg.Pool, O)).rejects.toThrow("down");
  });

  it("the settings have defaults and bounds", () => {
    const cfg = (env: Record<string, string> = {}): unknown => loadConfig({ DATABASE_URL: "postgresql://x@127.0.0.1/x", ...env }).report;
    expect(cfg()).toEqual({ deadFactor: 2, deadMin: 100_000, freezePct: 150, unusedDays: 30, unusedMb: 100 });
    for (const [k, v] of [["DEAD_FACTOR", "0"], ["DEAD_MIN", "0"], ["FREEZE_PCT", "99"], ["FREEZE_PCT", "1001"], ["UNUSED_DAYS", "0"], ["UNUSED_MB", "0"]] as const) expect(() => cfg({ [`VF_DB_REPORT_${k}`]: v }), k).toThrow(new RegExp(`^VF_DB_REPORT_${k} must be between`));
  });
});
