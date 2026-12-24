/**
 * 0398: the fixed lists behind contract_source_rules and contract_sources become tables (viafrei-api #509), and both
 * views keep identical rows:
 *
 *  - public.source_rules holds exactly the rules 0394's view listed, and contract_source_rules reads exactly them;
 *  - public.feed_source_links holds exactly the links 0342's view listed, and contract_sources answers row for row
 *    what 0342's view answered, over a catalogue that names every linked feed, a feed of a register id, a
 *    register-only source and the SID;
 *  - both are tables, api_reader may select them and write neither, and the views stay readable to api_reader.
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
import { refusal } from "./domain-db.js";
import { REPO } from "./helpers.js";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];
requireDatabase(url, "0398 contract lists as tables", "0398");

/** The `create or replace view public.<view>` statement of a migration file, verbatim. */
function viewOf(file: string, view: string): string {
  const text = readFileSync(join(REPO, "db", "migrations", file), "utf8");
  const m = new RegExp(`create or replace view public\\.${view} as\\n[\\s\\S]*?;\\n`).exec(text);
  if (m === null) throw new Error(`${file} has no create or replace view public.${view}`);
  return m[0];
}

/** The rows of a select, each as its JSON text, sorted: a multiset any order compares equal. */
async function rowsOf(c: pg.Pool | pg.PoolClient, sql: string): Promise<string[]> {
  return (await c.query<{ r: string }>(`select to_jsonb(x)::text as r from (${sql}) x`)).rows.map((x) => x.r).sort();
}

/** The thirteen feed keys 0342 linked to a register row other than their own key. */
const LINKED = [
  "flix-agencies", "flix-stops", "flix-routes", "flix-trips", "flix-stop-times", "flix-service-dates", "flix-trip-updates",
  "bochum-baustellen", "rostock-baustellen", "bonn-messorte", "norderstedt-baustellen", "hannover-routenempfehlungen",
  "stuttgart-strategisches-routing",
];

/** The three links 0410 added later (the steward's ruling of 2026-12-22), each to a register row keyed apart from its feed. */
const LINKED_0410: Record<string, string> = {
  "dwd-warnungen-gemeinden": "dwd_warnungen_gemeinden", "dwd-cap-en": "dwd_cap_en", "delfi-punctuality": "delfi_punctuality",
};
/** The eleven links 0445 added (the steward's ruling of 2026-12-24), each to a register row keyed apart from its feed. */
const LINKED_0445: Record<string, string> = {
  "hh-ladezonen": "hh_ladezonen",
  "koeln-busparkplaetze": "koeln_busparkplaetze",
  "rostock-reisebusparkplaetze": "rostock_reisebusparkplaetze",
  "karlsruhe-busparkplaetze": "karlsruhe_busparkplaetze",
  "hh-radrouten": "hh_radrouten",
  "muensterland-radknotenpunkte": "muensterland_radknotenpunkte",
  "krefeld-radknotenpunkte": "krefeld_radknotenpunkte",
  "viersen-radrouten": "viersen_radrouten",
  "freiburg-radnetz": "freiburg_radnetz",
  "augsburg-radwege": "augsburg_radwege",
  "wuppertal-radwege": "wuppertal_radwege",
};
const LINKED_LATER = { ...LINKED_0410, ...LINKED_0445 };

describe("0398: the contract lists are tables, the views' rows unchanged", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "lists0398");

  /** A catalogue naming every linked feed, a feed keyed by a register id, one by licence id, and the SID. */
  async function seed(c: pg.PoolClient): Promise<void> {
    const feeds: [string, string][] = [
      ...LINKED.map((k): [string, string] => [k, "test_licence"]),
      ["truckpark_sid_dyn", "toll_collect_sid"],
      ["some_feed_x", "geonames"],
      ["osm", "osm"],
    ];
    for (const [key, licence] of feeds) {
      await c.query(
        `insert into public.feed_catalog (feed_key, provider, display_name, licence_id, licence_label, attribution, cadence_s)
         values ($1, 'test', $1, $2, 'Test licence', 'Test: ' || $1, 300) on conflict do nothing`,
        [key, licence],
      );
    }
  }

  it("source_rules holds exactly 0394's eleven rules, and contract_source_rules reads exactly them", async () => {
    const old = viewOf("0394_feed_runs_ingestor_insert.sql", "contract_source_rules").replace(/^create or replace view public\.contract_source_rules as\n/, "").replace(/;\n$/, "");
    const before = await rowsOf(t.pool, old);
    expect(before).toHaveLength(11);
    expect(await rowsOf(t.pool, "select * from public.source_rules")).toEqual(before);
    expect(await rowsOf(t.pool, "select * from public.contract_source_rules")).toEqual(before);
    // The SID's gate, the rule a parking read takes it by, is a row of the table.
    expect((await t.pool.query("select terms_gate from public.source_rules where 'truckpark_sid_dyn' ~ pattern order by priority limit 1")).rows).toEqual([{ terms_gate: "sid-terms-1" }]);
  });

  it("feed_source_links holds exactly 0342's thirteen links, 0410's three and 0445's eleven, beside 0404's 37 own-key links", async () => {
    // 0404's links tie a family to a register row of its own key (the predicate the 0342 test's GATE leaves out)
    const counts = (await t.pool.query<{ own: number; other: number }>(
      "select count(*) filter (where feed_key = source_id)::int own, count(*) filter (where feed_key <> source_id)::int other from public.feed_source_links",
    )).rows;
    // 0410 added three links of its own later and 0445 eleven, so 0398's thirteen are twenty-seven at head
    expect(counts).toEqual([{ own: 37, other: 27 }]);
    const links = (await t.pool.query<{ k: string; s: string }>("select feed_key k, source_id s from public.feed_source_links where feed_key <> source_id order by 1")).rows;
    expect(links.map((x) => x.k).sort()).toEqual([...LINKED, ...Object.keys(LINKED_LATER)].sort());
    expect(Object.fromEntries(links.filter((x) => x.k in LINKED_LATER).map((x) => [x.k, x.s]))).toEqual(LINKED_LATER);
    expect(Object.fromEntries(links.map((x) => [x.k, x.s]))).toMatchObject({
      "flix-stops": "flix_transit", "flix-trip-updates": "flix_transit", "bochum-baustellen": "bochum_baustellen",
      "stuttgart-strategisches-routing": "stuttgart_strategisches_routing",
    });
  });

  it("contract_sources answers row for row what 0342's view answered, over every linked feed and the SID", async () => {
    await t.planted(async (c) => {
      await seed(c);
      // 0404's own-key links of the ingestor's AFIR families and 0410's and 0445's links came later; 0342's view never knew
      // them, so it lists their register rows as register-only sources of their own, which the table's view does not
      const ROWS = `select * from public.contract_sources s
         where not exists (select from public.feed_source_links l where l.feed_key = s.source_ref and l.source_id = s.source_ref)
           and s.source_ref <> all(array[${Object.values(LINKED_LATER).map((v) => `'${v}'`).join(", ")}])`;
      const after = await rowsOf(c, ROWS);
      await c.query("savepoint old");
      await c.query(viewOf("0342_register_h2_flix_roads.sql", "contract_sources"));
      const before = await rowsOf(c, ROWS);
      await c.query("rollback to savepoint old");
      expect(after).toEqual(before);
      // Every linked feed resolves to its register row, and the SID asks for acceptance.
      const linked = (await c.query<{ n: number }>("select count(*)::int n from public.contract_sources where source_ref = any($1) and register_id is not null", [LINKED])).rows[0];
      expect(linked?.n).toBe(LINKED.length);
      expect((await c.query("select acceptance_required from public.contract_sources where source_ref = 'truckpark_sid_dyn'")).rows).toEqual([{ acceptance_required: true }]);
    });
  });

  it("both are tables, no new view; api_reader selects them and the views, and writes neither table", async () => {
    const kinds = (await t.pool.query("select relname, relkind from pg_class where relnamespace = 'public'::regnamespace and relname in ('source_rules', 'feed_source_links') order by 1")).rows;
    expect(kinds).toEqual([{ relname: "feed_source_links", relkind: "r" }, { relname: "source_rules", relkind: "r" }]);
    const asReader = async <R>(fn: (c: pg.PoolClient) => Promise<R>): Promise<R> =>
      t.planted(async (c) => {
        await c.query("set local role api_reader");
        return fn(c);
      });
    expect((await asReader((c) => c.query("select count(*)::int n from public.source_rules"))).rows).toEqual([{ n: 11 }]);
    expect((await asReader((c) => c.query("select count(*)::int n from public.feed_source_links where feed_key <> source_id"))).rows).toEqual([{ n: 27 }]);
    expect((await asReader((c) => c.query("select count(*)::int n from public.contract_source_rules"))).rows).toEqual([{ n: 11 }]);
    expect(await asReader((c) => c.query("select 1 from public.contract_sources limit 1"))).toBeTruthy();
    expect(await refusal(asReader((c) => c.query("update public.source_rules set excluded = false")))).toMatchObject({ code: "42501" });
    expect(await refusal(asReader((c) => c.query("insert into public.feed_source_links values ('x', 'y')")))).toMatchObject({ code: "42501" });
  });
});
