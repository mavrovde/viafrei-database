/**
 * 0372: the curated low-emission-zone list carries its own words.
 *
 *  - lez_list_entries holds six text columns after source_name: zone_de and
 *    zone_en NOT NULL, excluded_de, excluded_en, to_verify_de, to_verify_en
 *    nullable;
 *  - every entry's six texts equal test/rules/lez-entry-texts.json, the curated
 *    list's texts as today's site renders them, byte for byte, and a few are
 *    pinned here in full;
 *  - an entry with no such text holds NULL: one closed-licence sentence
 *    (Düsseldorf), three doubts (München, Stuttgart, Hamburg), a zone on all 59;
 *  - every entry keeps a zone text, and only an uncovered entry may hold the
 *    closed-licence sentence;
 *  - the excluded and to-verify pairs are each NULL in both languages or in
 *    neither;
 *  - api_reader reads the six as itself;
 *  - the file applied again, its ledger row deleted, writes no row.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { refusal, rerunIsNoop } from "./domain-db.js";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0372 lez_list_entries texts", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0372 test did not run");
    });
  });
}

const FILE = "0372_lez_list_entry_texts.sql";
const COLUMNS = ["zone_de", "zone_en", "excluded_de", "excluded_en", "to_verify_de", "to_verify_en"] as const;
type Texts = { entry_key: string } & Record<(typeof COLUMNS)[number], string | null>;

const SOURCE = JSON.parse(readFileSync(join(import.meta.dirname, "rules", "lez-entry-texts.json"), "utf8")) as Texts[];
const SELECT = `select entry_key, ${COLUMNS.join(", ")} from public.lez_list_entries order by entry_key`;
const byKey = (rows: readonly Texts[]): Texts[] => [...rows].sort((a, b) => (a.entry_key < b.entry_key ? -1 : a.entry_key > b.entry_key ? 1 : 0));

describe.skipIf(url === undefined)("0372 lez_list_entries texts", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "lez0372");
  const rows = async (): Promise<Texts[]> => (await t.pool.query<Texts>(SELECT)).rows;
  const one = async (key: string): Promise<Texts | undefined> => (await rows()).find((r) => r.entry_key === key);

  it("the six texts are text columns after source_name, in their order, the zone pair NOT NULL", async () => {
    const r = await t.pool.query<{ column_name: string; data_type: string; is_nullable: string }>(
      `select column_name, data_type, is_nullable from information_schema.columns
        where table_schema = 'public' and table_name = 'lez_list_entries' and ordinal_position > 10 order by ordinal_position`,
    );
    expect(r.rows).toEqual(COLUMNS.map((c) => ({ column_name: c, data_type: "text", is_nullable: c.startsWith("zone_") ? "NO" : "YES" })));
  });

  it("every entry's texts equal the curated list's, byte for byte", async () => {
    expect(SOURCE).toHaveLength(59);
    expect(await rows()).toEqual(byKey(SOURCE));
  });

  it("pins Düsseldorf's closed-licence sentence, München's doubt and a lifted zone's description", async () => {
    const d = await one("duesseldorf");
    expect(d?.zone_de).toBe("Düsseldorf hat eine Umweltzone — welche Straßen dazugehören, steht hier aber nicht.");
    expect(d?.excluded_de).toBe(
      "Die Zonendaten für Düsseldorf stehen unter einer geschlossenen Lizenz, die uns die Weitergabe verbietet. Das heißt ausdrücklich nicht, dass es keine Zone gibt: ohne grüne Plakette besser nicht hineinfahren und die Angaben der Stadt Düsseldorf sowie die Liste des Umweltbundesamts prüfen.",
    );
    expect(d?.excluded_en).toBe(
      "The zone data for Düsseldorf is under a closed licence that forbids us to pass it on. This expressly does not mean there is no zone: without a green plaque do not drive in, and check the City of Düsseldorf's own information and the Umweltbundesamt list.",
    );
    const m = await one("muenchen");
    expect(m?.to_verify_de).toBe("ob zusätzlich ein Diesel-Fahrverbot gilt und für welche Euro-Normen");
    expect(m?.to_verify_en).toBe("whether an additional diesel ban applies and to which Euro classes");
    const h = await one("hannover");
    expect(h?.zone_en).toBe("The low-emission zone was lifted on 22.02.2024 (Umweltbundesamt); no plaque is needed there any more — the signs on the spot still decide.");
    const p = await one("pforzheim");
    expect(p?.zone_de).toBe("Umweltzone laut Umweltbundesamt, nur mit grüner Plakette seit 01.01.2013; welche Straßen dazugehören, zeigt die Beschilderung (Zeichen 270.1).");
  });

  it("an entry with no such text holds NULL: a zone on every entry, one closed-licence sentence, three doubts", async () => {
    const r = await rows();
    const holding = (c: (typeof COLUMNS)[number]): string[] => r.filter((x) => x[c] !== null).map((x) => x.entry_key);
    expect(holding("zone_de")).toHaveLength(59);
    expect(holding("zone_en")).toHaveLength(59);
    expect(holding("excluded_de")).toEqual(["duesseldorf"]);
    expect(holding("excluded_en")).toEqual(["duesseldorf"]);
    expect(holding("to_verify_de")).toEqual(["hamburg", "muenchen", "stuttgart"]);
    expect(holding("to_verify_en")).toEqual(["hamburg", "muenchen", "stuttgart"]);
    const covered = await t.pool.query<{ k: string }>("select entry_key k from public.lez_list_entries where not covered");
    expect(covered.rows.map((x) => x.k)).toEqual(["duesseldorf"]);
  });

  it("a zone text on every entry, and a closed-licence sentence only on an uncovered one", async () => {
    for (const c of ["zone_de", "zone_en"] as const) {
      const got = await t.planted(async (x) => refusal(x.query(`update public.lez_list_entries set ${c} = null where entry_key = 'berlin'`)));
      expect(got?.code, c).toBe("23502");
    }
    const covered = await t.planted(async (x) => refusal(x.query("update public.lez_list_entries set excluded_de = 'x', excluded_en = 'x' where entry_key = 'berlin'")));
    expect(covered?.code).toBe("23514");
    expect((covered as { constraint?: string } | null)?.constraint).toBe("lez_list_entries_excluded_uncovered_check");
    const uncovered = await t.planted(async (x) => refusal(x.query("update public.lez_list_entries set excluded_de = 'x', excluded_en = 'x', covered = false where entry_key = 'berlin'")));
    expect(uncovered).toBeNull();
  });

  it("the excluded and to-verify pairs are each NULL in both languages or in neither", async () => {
    for (const [de, en] of [["excluded_de", "excluded_en"], ["to_verify_de", "to_verify_en"]] as const) {
      const got = await t.planted(async (c) => refusal(c.query(`update public.lez_list_entries set ${de} = 'x', ${en} = null where entry_key = 'berlin'`)));
      expect(got?.code, de).toBe("23514");
      expect((got as { constraint?: string } | null)?.constraint, de).toBe(`lez_list_entries_${de.slice(0, -3)}_pair_check`);
    }
  });

  it("api_reader reads the six texts as itself", async () => {
    const r = await t.planted(async (c) => {
      await c.query("set local role api_reader");
      return (await c.query<Texts>(SELECT.replace("order by entry_key", "where entry_key = 'hamburg'"))).rows;
    });
    expect(r).toEqual(SOURCE.filter((x) => x.entry_key === "hamburg"));
  });

  it("applied again, its ledger row deleted, applies that file alone and writes no row", async () => {
    const probe = `select e.xmin::text as x, e.entry_key, ${COLUMNS.map((c) => `e.${c}`).join(", ")},
                          (select string_agg(conname || ' ' || pg_get_constraintdef(oid), '; ' order by conname)
                             from pg_constraint where conrelid = 'public.lez_list_entries'::regclass) as checks
                     from public.lez_list_entries e order by e.entry_key`;
    await rerunIsNoop(t, FILE, probe);
  });
});
