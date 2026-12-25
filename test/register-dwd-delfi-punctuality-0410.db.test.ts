/**
 * 0410: the source register rows of dwd-warnungen-gemeinden, dwd-cap-en and delfi-punctuality (the data steward's
 * ruling of 2026-12-22), so viafrei-api's gate reads their use classes instead of refusing them as unreviewed.
 *
 *  - each family has its own register row, every column copied from its old key's row (dwd, delfi_rt_tu) but the
 *    ruling's dates; the DWD rows CC BY 4.0 in all three classes, delfi-punctuality CC BY-SA in consumer and
 *    non_commercial and NOT commercial;
 *  - over the catalogue as production holds it (the ingestor's licence ids and labels, no terms link), contract.source
 *    gives each family its use classes, attribution, changes statement and domain (weather, weather, transit), and
 *    the DWD families the terms page of dwd_warnings; no new row is listed as a source of its own;
 *  - the domain of every contract source before 0410 (0343's contract_source_domains) and after: the two DWD keys
 *    move from roads to weather and nothing else moves, a key that only contains them stays;
 *  - the closing check refuses a copied row that does not hold the ruling;
 *  - the file applied again is a no-op.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { requireDatabase } from "./charging-status-fixture.js";
import { REPO } from "./helpers.js";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];
requireDatabase(url, "0410 register dwd warnings and delfi punctuality", "0410");

const FILE = "0410_register_dwd_warnings_delfi_punctuality.sql";
const SQL = readFileSync(join(REPO, "db", "migrations", FILE), "utf8");
const ALL = ["consumer", "non_commercial", "commercial"];
const DWD_TERMS = "https://www.dwd.de/copyright";
const ROWS = ["delfi_punctuality", "dwd_cap_en", "dwd_warnungen_gemeinden"];

/** The catalogue as production held it on 2026-12-22 (licence id, label, attribution; no offer_url), and keys near them. */
const FEEDS: readonly (readonly [string, string, string, string, string | null])[] = [
  ["dwd-warnungen-gemeinden", "cc-by-4.0", "Creative Commons Attribution 4.0", "Quelle: Deutscher Wetterdienst", null],
  ["dwd-cap-en", "cc-by-4.0", "Creative Commons Attribution 4.0", "Quelle: Deutscher Wetterdienst", null],
  ["delfi-punctuality", "cc-by-sa", "CC BY-SA", "Echtzeitdaten: DELFI e.V. via Mobilithek, CC BY-SA, bearbeitet", null],
  ["dwd_warnings", "dwd", "CC BY 4.0", "Quelle: Deutscher Wetterdienst", DWD_TERMS],
  ["delfi_rt_tu", "delfi_rt_tu", "CC BY-SA", "Echtzeitdaten: DELFI e.V. via Mobilithek, CC BY-SA, bearbeitet", null],
  ["dwd-cap-en-archive", "cc-by-4.0", "Creative Commons Attribution 4.0", "Quelle: Deutscher Wetterdienst", null],
  ["mobilithek_bab_messages", "autobahn", "open data (Autobahn GmbH)", "Test", null],
];

/** Each contract source and the domain the gate gives it: the first pattern by priority that matches. */
const DOMAINS = `select s.source_ref, d.domain
  from public.contract_sources s
  left join lateral (select d.domain from public.contract_source_domains d where s.source_ref ~ d.pattern order by d.priority limit 1) d on true
 order by s.source_ref collate "C"`;

type Source = {
  source_ref: string;
  domain: string;
  licence_code: string;
  attribution_text: string;
  changes_statement: string | null;
  terms_url: string | null;
  use_classes: string[];
  register_version: string;
};

/** 0343's create or replace view statement of contract_source_domains. */
function view0343(): string {
  const text = readFileSync(join(REPO, "db", "migrations", "0343_tripupdates_transit.sql"), "utf8");
  const m = /create or replace view public\.contract_source_domains as\n[\s\S]*?;\n/.exec(text);
  if (m === null) throw new Error("0343 has no create or replace view public.contract_source_domains");
  return m[0];
}

/** The file's closing check, the do block, alone. */
function closingCheck(): string {
  const m = /\ndo \$\$[\s\S]*?end \$\$;\n/.exec(SQL);
  if (m === null) throw new Error("0410 has no closing check");
  return m[0];
}

async function domains(c: pg.Pool | pg.PoolClient): Promise<Map<string, string>> {
  return new Map((await c.query<{ source_ref: string; domain: string }>(DOMAINS)).rows.map((r) => [r.source_ref, r.domain]));
}

describe.skipIf(url === undefined)("0410 register dwd warnings and delfi punctuality", () => {
  const { t, service } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "reg0410");

  /** The catalogue rows as the ingestor writes them, then 0410 again: production's order (rows first, file after). */
  async function seedAndReapply(): Promise<void> {
    for (const [key, id, label, attribution, offer] of FEEDS) {
      await t.pool.query(
        `insert into public.feed_catalog (feed_key, provider, display_name, licence_id, licence_label, attribution, offer_url, published_by)
         values ($1, 'test', $1, $2, $3, $4, $5, 'ingestor') on conflict do nothing`,
        [key, id, label, attribution, offer],
      );
    }
    await t.pool.query("delete from schema_migrations where version = 410");
    const run = await service().migrate("cli");
    expect(run.ok, run.lines.join("\n")).toBe(true);
    expect(run.lines.filter((l) => l.startsWith("applying")).map((l) => l.split(" ")[1])).toEqual([FILE]);
  }

  it("each family's register row is its old key's, copied, in the ruled use classes", async () => {
    const cols = "attribution_text, source_url, licence_label, share_alike, share_alike_database, changes_statement, use_classes, consumer_answers_only, no_redistribution";
    const { rows } = await t.pool.query<{ source_id: string; same: boolean; use_classes: string[]; attribution_text: string; source_url: string; licence_label: string; share_alike: boolean; changes_statement: string | null; v: string; r: string }>(
      `select n.source_id, row(${cols}) is not distinct from (select row(${cols}) from public.source_register o where o.source_id = n.copied_from) same,
              n.use_classes, n.attribution_text, n.source_url, n.licence_label, n.share_alike, n.changes_statement, n.verified_on::text v, n.register_version::text r
         from (select g.*, case when g.source_id = 'delfi_punctuality' then 'delfi_rt_tu' else 'dwd' end copied_from
                 from public.source_register g where g.source_id = any($1)) n order by n.source_id collate "C"`,
      [ROWS],
    );
    expect(rows.map((r) => r.source_id)).toEqual(ROWS);
    for (const r of rows) expect([r.source_id, r.same, r.v, r.r]).toEqual([r.source_id, true, "2026-12-22", "2026-12-22"]);
    const terms = rows.map((r) => [r.source_id, r.use_classes, r.attribution_text, r.licence_label, r.share_alike, r.changes_statement]);
    expect(terms).toEqual([
      ["delfi_punctuality", ["consumer", "non_commercial"], "Echtzeitdaten: DELFI e.V. via Mobilithek, CC BY-SA, bearbeitet", "CC BY-SA", true, "bearbeitet"],
      ["dwd_cap_en", ALL, "Quelle: Deutscher Wetterdienst", "CC BY 4.0", false, null],
      ["dwd_warnungen_gemeinden", ALL, "Quelle: Deutscher Wetterdienst", "CC BY 4.0", false, null],
    ]);
    expect(rows.find((r) => r.source_id === "delfi_punctuality")?.use_classes).not.toContain("commercial");
    for (const r of rows.filter((x) => x.source_id.startsWith("dwd"))) expect(r.source_url).toBe(DWD_TERMS);
  });

  it("over production's catalogue, contract.source gives each family its classes, credit, domain and terms link", async () => {
    const was = await t.planted(async (c) => {
      await c.query(view0343());
      for (const [key, id, label, attribution, offer] of FEEDS) {
        await c.query(
          `insert into public.feed_catalog (feed_key, provider, display_name, licence_id, licence_label, attribution, offer_url, published_by)
           values ($1, 'test', $1, $2, $3, $4, $5, 'ingestor') on conflict do nothing`,
          [key, id, label, attribution, offer],
        );
      }
      await c.query("delete from public.feed_source_links where source_id = any($1)", [ROWS]);
      // the notes 0455 gave two of them since go first
      await c.query("delete from public.source_register_notes where source_id = any($1)", [ROWS]);
      await c.query("delete from public.source_register where source_id = any($1)", [ROWS]);
      return domains(c);
    });
    await seedAndReapply();
    const now = await domains(t.pool);
    // Every source keeps its domain but the two DWD keys, roads before, weather after; the set of sources is the same.
    expect([...now.keys()]).toEqual([...was.keys()]);
    expect([...now].filter(([k, d]) => was.get(k) !== d)).toEqual([
      ["dwd-cap-en", "weather"],
      ["dwd-warnungen-gemeinden", "weather"],
    ]);
    expect([was.get("dwd-cap-en"), was.get("dwd-warnungen-gemeinden")]).toEqual(["roads", "roads"]);
    expect(now.get("dwd-cap-en-archive")).toBe("roads");
    for (const id of ROWS) expect(now.has(id), id).toBe(false);

    const { rows } = await t.pool.query<Source>(
      `select source_ref, domain, licence_code, attribution_text, changes_statement, terms_url, use_classes, register_version::text
         from contract.source where source_ref in ('dwd-warnungen-gemeinden', 'dwd-cap-en', 'delfi-punctuality', 'dwd_warnings') order by source_ref collate "C"`,
    );
    const pick = (r: Source): unknown[] => [r.source_ref, r.domain, r.attribution_text, r.changes_statement, r.terms_url, r.use_classes, r.register_version];
    expect(rows.map(pick)).toEqual([
      ["delfi-punctuality", "transit", "Echtzeitdaten: DELFI e.V. via Mobilithek, CC BY-SA, bearbeitet", "bearbeitet", null, ["consumer", "non_commercial"], "2026-12-22"],
      ["dwd-cap-en", "weather", "Quelle: Deutscher Wetterdienst", null, DWD_TERMS, ALL, "2026-12-22"],
      ["dwd-warnungen-gemeinden", "weather", "Quelle: Deutscher Wetterdienst", null, DWD_TERMS, ALL, "2026-12-22"],
      ["dwd_warnings", "weather", "Quelle: Deutscher Wetterdienst", null, DWD_TERMS, ALL, "2026-11-14"],
    ]);
    expect(rows.find((r) => r.source_ref === "delfi-punctuality")?.use_classes).not.toContain("commercial");
    // The catalogue's label stays the ingestor's: CC BY 4.0 spelled out, which 0400 links.
    expect(rows.find((r) => r.source_ref === "dwd-cap-en")?.licence_code).toBe("Creative Commons Attribution 4.0");
  });

  it("the closing check refuses a copied row that does not hold the ruling", async () => {
    await expect(
      t.planted(async (c) => {
        await c.query("update public.source_register set use_classes = $1 where source_id = 'delfi_punctuality'", [ALL]);
        await c.query(closingCheck());
      }),
    ).rejects.toThrow(/do not hold the ruling/);
    await t.planted(async (c) => {
      await c.query(closingCheck());
    });
  });

  it("the file applied again is a no-op", async () => {
    const read = async (): Promise<unknown[]> =>
      (
        await t.pool.query<Record<string, unknown>>(
          `select (select json_agg(g order by g.source_id) from public.source_register g where g.source_id = any($1)) r,
                  (select json_agg(l order by l.feed_key) from public.feed_source_links l where l.source_id = any($1)) l,
                  (select json_agg(json_build_array(c.feed_key, c.offer_url) order by c.feed_key) from public.feed_catalog c where c.feed_key ~ '^dwd') c,
                  (select json_agg(d order by d.priority) from public.contract_source_domains d) d`,
          [ROWS],
        )
      ).rows;
    const was = await read();
    await t.pool.query("delete from schema_migrations where version = 410");
    const run = await service().migrate("cli");
    expect(run.ok, run.lines.join("\n")).toBe(true);
    expect(await read()).toEqual(was);
  });
});
