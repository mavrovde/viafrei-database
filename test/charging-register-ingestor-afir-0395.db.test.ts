/**
 * 0395: viafrei-ingestor's 52 AFIR feeds in public.charging_feed_register.
 *
 *  - every key is an 'ingestor' row in the role its suffix names: 30 site feeds ranked 50 to 79 in key order, after
 *    the platform's and before bnetza_lsr; 22 status feeds with the usual AFIR age limits, each pointing at its static
 *    twin where the register holds one (afir_pump_dyn at the platform's afir_pump_stat);
 *  - the platform's rows are untouched;
 *  - with a key's register row the ingestor may write that feed's runs (0394), and only then;
 *  - applied again it changes nothing; a platform row of a key in the same role is moved to the ingestor and keeps its
 *    rank; a row in the other role aborts the migration and changes nothing (fail-closed);
 *  - the file holds feed keys only: no offer, subscription or contract id.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { requireDatabase } from "./charging-status-fixture.js";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];
requireDatabase(url, "0395 charging register ingestor AFIR", "0395");

const FILE = "0395_charging_register_ingestor_afir.sql";
const SQL = readFileSync(new URL(`../db/migrations/${FILE}`, import.meta.url), "utf8");

type Row = {
  feed_key: string;
  source_id: string;
  role: string;
  writer: string;
  site_rank: number | null;
  stale_after_s: number | null;
  statement_max_age_s: number | null;
  frozen_after_s: number | null;
  points_from: string | null;
};
const ROWS = `select feed_key, source_id, role, writer, site_rank, stale_after_s, statement_max_age_s, frozen_after_s, points_from
                from public.charging_feed_register order by feed_key`;

describe.skipIf(url === undefined)("0395 charging register ingestor AFIR", () => {
  const { t, service } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "reg0395");
  const rows = async (): Promise<Row[]> => (await t.pool.query<Row>(ROWS)).rows;
  const ingestor = async (): Promise<Row[]> => (await rows()).filter((r) => r.writer === "ingestor");
  const migrateAgain = async () => {
    await t.pool.query("delete from schema_migrations where version = 395");
    return service().migrate("cli");
  };

  it("0395: 52 ingestor rows, 30 site and 22 status, each in the role its suffix names, its source named for its key", async () => {
    const got = await ingestor();
    expect(got).toHaveLength(52);
    expect(got.filter((r) => r.role === "site")).toHaveLength(30);
    for (const r of got) {
      expect(r.role, r.feed_key).toBe(r.feed_key.endsWith("_stat") ? "site" : "status");
      expect(r.feed_key, r.feed_key).toMatch(/^afir_[a-z0-9_]+_(stat|dyn)$/);
      expect(r.source_id, r.feed_key).toBe(r.feed_key);
    }
    expect(got.some((r) => r.feed_key.includes("monta"))).toBe(false);
  });

  it("0395: the site feeds rank 50 to 79 in key order, after every platform site feed and before bnetza_lsr", async () => {
    const all = await rows();
    const sites = all.filter((r) => r.writer === "ingestor" && r.role === "site");
    expect(sites.map((r) => r.site_rank)).toEqual(Array.from({ length: 30 }, (_, i) => 50 + i));
    const platform = all.filter((r) => r.writer === "app" && r.role === "site" && r.feed_key !== "bnetza_lsr").map((r) => r.site_rank!);
    expect(Math.max(...platform)).toBeLessThan(50);
    expect(all.find((r) => r.feed_key === "bnetza_lsr")!.site_rank).toBe(90);
  });

  it("0395: the status feeds carry the AFIR age limits and point at their static twin where the register holds one", async () => {
    const all = await rows();
    const keys = new Set(all.map((r) => r.feed_key));
    for (const r of all.filter((x) => x.writer === "ingestor" && x.role === "status")) {
      expect([r.stale_after_s, r.statement_max_age_s, r.frozen_after_s], r.feed_key).toEqual([2700, 1800, 86400]);
      const twin = r.feed_key.replace(/_dyn$/, "_stat");
      expect(r.points_from, r.feed_key).toBe(keys.has(twin) ? twin : null);
    }
    const by = (k: string) => all.find((r) => r.feed_key === k)!;
    expect(by("afir_pump_dyn").points_from).toBe("afir_pump_stat");
    expect(by("afir_pump_stat").writer).toBe("app");
    expect(by("afir_virta_dyn").points_from).toBe("afir_virta_stat");
  });

  it("0395: the platform's rows are as 0350 left them", async () => {
    const app = (await rows()).filter((r) => r.writer === "app");
    expect(app).toHaveLength(65);
    expect(app.some((r) => r.feed_key === "afir_enerando_dyn" && r.points_from === null)).toBe(true);
  });

  it("0395: the ingestor may write a run of a registered feed under its source, and not of a feed the register lacks", async () => {
    const insert = (feed: string) =>
      t.planted(async (c) => {
        await c.query("set local role viafrei_ingestor");
        await c.query("select set_config('viafrei.source_id', $1, true)", [feed]);
        await c.query("insert into public.feed_runs (feed_key, started_at, finished_at, status, items_seen) values ($1, now(), now(), 'ok', 1)", [feed]);
      });
    await expect(insert("afir_virta_stat")).resolves.toBeUndefined();
    await expect(insert("afir_unregistered_stat")).rejects.toMatchObject({ code: "42501" });
  });

  it("0395: applied again it applies that file alone and changes nothing", async () => {
    const before = await rows();
    const run = await migrateAgain();
    expect(run.ok, run.lines.join("\n")).toBe(true);
    expect(run.lines.filter((l) => l.startsWith("applying")).map((l) => l.split(" ")[1])).toEqual([FILE]);
    expect(await rows()).toEqual(before);
  });

  it("0395: a platform row of a key in the same role moves to the ingestor and keeps its rank and age limits", async () => {
    await t.pool.query("update public.charging_feed_register set writer = 'app', site_rank = 8 where feed_key = 'afir_virta_stat'");
    await t.pool.query("update public.charging_feed_register set writer = 'app', stale_after_s = 900 where feed_key = 'afir_virta_dyn'");
    const run = await migrateAgain();
    expect(run.ok, run.lines.join("\n")).toBe(true);
    const all = await rows();
    expect(all.find((r) => r.feed_key === "afir_virta_stat")).toMatchObject({ writer: "ingestor", site_rank: 8 });
    expect(all.find((r) => r.feed_key === "afir_virta_dyn")).toMatchObject({ writer: "ingestor", stale_after_s: 900 });
    await t.pool.query("update public.charging_feed_register set site_rank = 78 where feed_key = 'afir_virta_stat'");
    await t.pool.query("update public.charging_feed_register set stale_after_s = 2700 where feed_key = 'afir_virta_dyn'");
  });

  it("0395: a key held in the other role aborts the migration, which changes nothing, not even a row it would move", async () => {
    await t.pool.query("delete from public.charging_feed_register where feed_key = 'afir_ahbet_dyn'");
    await t.pool.query(
      "insert into public.charging_feed_register (feed_key, source_id, role, site_rank, writer) values ('afir_ahbet_dyn', 'x', 'site', 99, 'app')",
    );
    await t.pool.query("update public.charging_feed_register set writer = 'app' where feed_key = 'afir_evry_stat'");
    const before = await rows();
    const run = await migrateAgain();
    expect(run.ok).toBe(false);
    expect(run.lines.join("\n")).toMatch(/afir_ahbet_dyn \(app, site\)/);
    expect(await rows()).toEqual(before);
    await t.pool.query("delete from public.charging_feed_register where feed_key = 'afir_ahbet_dyn'");
    await t.pool.query("update public.charging_feed_register set writer = 'ingestor' where feed_key = 'afir_evry_stat'");
    expect((await migrateAgain()).ok).toBe(true);
    expect((await ingestor()).find((r) => r.feed_key === "afir_ahbet_dyn")).toMatchObject({ role: "status", points_from: "afir_ahbet_stat" });
  });

  it("0395: the file names feed keys only, no offer, subscription or contract id", () => {
    expect(SQL).not.toMatch(/[0-9]{6,}/);
    expect(SQL).not.toMatch(/subscriptionID|offers\/|mobilithek\.info/i);
  });
});
