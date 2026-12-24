/**
 * 0445: the register rows of eleven lists of cities and districts (loading zones, coach parking, cycling).
 *
 *  - each row word for word, open to the three use classes, not share-alike, and tied to its feed;
 *  - over a catalogue that holds the eleven feeds, contract.source answers each by its register row: the line, the
 *    statement of change, the classes; and the register id is no source of its own;
 *  - the file run again changes nothing, and a row somebody has changed since is left as it is.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { requireDatabase } from "./charging-status-fixture.js";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];
requireDatabase(url, "0445 register: parking and cycling lists", "0445");

const ALL = ["consumer", "non_commercial", "commercial"];
/** Feed key, register id, line, page, licence label, statement of change; and the label of the feed's catalogue row. */
const LISTS: readonly (readonly [string, string, string, string, string, string | null, string])[] = [
  ["hh-ladezonen", "hh_ladezonen", "Quellenvermerk: Freie und Hansestadt Hamburg, Behörde für Verkehr und Mobilitätswende, Datenlizenz Deutschland – Namensnennung – Version 2.0 (www.govdata.de/dl-de/by-2-0), Datensatz: https://suche.transparenz.hamburg.de/dataset/liefer-und-ladezonen-hamburg1, bearbeitet", "https://suche.transparenz.hamburg.de/dataset/liefer-und-ladezonen-hamburg1", "dl-de/by-2-0", "bearbeitet", "Datenlizenz Deutschland – Namensnennung – Version 2.0"],
  ["koeln-busparkplaetze", "koeln_busparkplaetze", "Daten: Stadt Köln, Datenlizenz Deutschland – Zero – Version 2.0 (www.govdata.de/dl-de/zero-2-0)", "https://open.nrw/dataset/busparkplatze-in-koln-k", "dl-de/zero-2-0", null, "Datenlizenz Deutschland – Zero – Version 2.0"],
  ["rostock-reisebusparkplaetze", "rostock_reisebusparkplaetze", "Daten: Hanse- und Universitätsstadt Rostock, CC0 1.0 (https://www.opendata-hro.de/dataset/reisebusparkplaetze_terminals)", "https://www.opendata-hro.de/dataset/reisebusparkplaetze_terminals", "CC0 1.0", null, "Creative Commons Zero 1.0 Universal (CC0 1.0)"],
  ["karlsruhe-busparkplaetze", "karlsruhe_busparkplaetze", "Busparkplätze: Stadt Karlsruhe, Tiefbauamt – Digitale Mobilität, CC BY 4.0, bearbeitet", "https://www.govdata.de/daten/-/details/busparkplatzec886f", "CC BY 4.0", "bearbeitet", "CC BY 4.0"],
  ["hh-radrouten", "hh_radrouten", "Radnetz Hamburg: Freie und Hansestadt Hamburg, Behörde für Verkehr und Mobilitätswende, Datenlizenz Deutschland – Namensnennung – Version 2.0 (www.govdata.de/dl-de/by-2-0), bearbeitet", "https://suche.transparenz.hamburg.de/dataset/radnetz-hamburg3", "dl-de/by-2-0", "bearbeitet", "Datenlizenz Deutschland – Namensnennung – Version 2.0"],
  ["muensterland-radknotenpunkte", "muensterland_radknotenpunkte", "Radwege-Knotenpunktnetz Münsterland: Stadt Münster (Daten: Landesbehörden NRW, Radroutenplaner NRW), Datenlizenz Deutschland – Zero – Version 2.0, bearbeitet", "https://opendata.stadt-muenster.de/dataset/radwege-knotenpunktnetz-im-m%C3%BCnsterland", "dl-de/zero-2-0", "bearbeitet", "Datenlizenz Deutschland – Zero – Version 2.0"],
  ["krefeld-radknotenpunkte", "krefeld_radknotenpunkte", "Radknotenpunkte: Stadt Krefeld, Datenlizenz Deutschland – Zero – Version 2.0, bearbeitet", "https://registry.gdi-de.org/id/de.nw/74e928b4-242a-47cf-aba2-f548b20dd47e", "dl-de/zero-2-0", "bearbeitet", "Datenlizenz Deutschland – Zero – Version 2.0"],
  ["viersen-radrouten", "viersen_radrouten", "Radrouten: Kreis Viersen, Datenlizenz Deutschland – Zero – Version 2.0, bearbeitet", "https://registry.gdi-de.org/id/de.nw/543c87d2-f37e-4753-8fc8-2867ab391b46", "dl-de/zero-2-0", "bearbeitet", "Datenlizenz Deutschland – Zero – Version 2.0"],
  ["freiburg-radnetz", "freiburg_radnetz", "Radwegenetz — Datengrundlage: Stadt Freiburg, www.freiburg.de, Datenlizenz Deutschland – Namensnennung – Version 2.0 (www.govdata.de/dl-de/by-2-0), bearbeitet", "https://registry.gdi-de.org/id/de.bw.fr/e9b20a29-c7af-4e0b-89db-569b6ae42bbd", "dl-de/by-2-0", "bearbeitet", "Datenlizenz Deutschland – Namensnennung – Version 2.0"],
  ["augsburg-radwege", "augsburg_radwege", "Radwege: Stadt Augsburg, CC BY 4.0, bearbeitet", "https://open.bydata.de/datasets/radwege-augsburg", "CC BY 4.0", "bearbeitet", "CC BY 4.0"],
  ["wuppertal-radwege", "wuppertal_radwege", "Radwege: Stadt Wuppertal, Ressort Vermessung, Katasteramt und Geodaten, CC BY 4.0, bearbeitet", "https://www.offenedaten-wuppertal.de/dataset/radwege-wuppertal", "CC BY 4.0", "bearbeitet", "CC BY 4.0"],
];
const KEYS = LISTS.map((l) => l[0]);
const IDS = LISTS.map((l) => l[1]);

describe.skipIf(url === undefined)("0445 register: parking and cycling lists", () => {
  const { t, service } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "reg0445");

  const register = async (): Promise<Record<string, unknown>[]> =>
    (await t.pool.query<{ r: Record<string, unknown> }>("select to_jsonb(g) r from public.source_register g order by g.source_id")).rows.map((x) => x.r);
  const links = async (): Promise<{ feed_key: string; source_id: string }[]> =>
    (await t.pool.query<{ feed_key: string; source_id: string }>("select feed_key, source_id from public.feed_source_links order by 1")).rows;
  const again = async (): Promise<void> => {
    await t.pool.query("delete from schema_migrations where version = 445");
    const run = await service().migrate("cli");
    expect(run.ok, run.lines.join("\n")).toBe(true);
  };
  /** The eleven feeds as the ingestor registers them, under a licence id that names no register row. */
  const catalogue = async (c: pg.PoolClient): Promise<void> => {
    for (const [key, , , page, , , label] of LISTS) {
      await c.query(
        `insert into public.feed_catalog (feed_key, provider, display_name, licence_id, licence_label, attribution, offer_url, published_by)
         values ($1, 'test', $1, 'vf0445', $2, 'the catalogue''s own line', $3, 'ingestor')`,
        [key, label, page],
      );
    }
  };

  it("holds each row word for word, open to every use class, and ties it to its feed", async () => {
    const rows = await register();
    for (const [, id, line, page, licence, changes] of LISTS) {
      expect(rows.find((r) => r["source_id"] === id), id).toMatchObject({
        source_id: id, attribution_text: line, source_url: page, licence_label: licence, share_alike: false, share_alike_database: false,
        changes_statement: changes, use_classes: ALL, consumer_answers_only: false, no_redistribution: false, verified_on: "2026-12-24", register_version: "2026-12-24",
      });
    }
    const tied = await links();
    expect(tied.filter((l) => KEYS.includes(l.feed_key)).map((l) => `${l.feed_key} ${l.source_id}`).sort()).toEqual(LISTS.map((l) => `${l[0]} ${l[1]}`).sort());
  });

  it("contract.source answers each feed by its register row, and no register id as a source of its own", async () => {
    const rows = await t.planted(async (c) => {
      await catalogue(c);
      return (
        await c.query<{ source_ref: string }>(
          `select source_ref, attribution_text, changes_statement, licence_code, use_classes, display_class, audience, register_version::text ver
             from contract.source where source_ref = any($1) or source_ref = any($2)`,
          [KEYS, IDS],
        )
      ).rows;
    });
    expect(rows).toHaveLength(LISTS.length);
    for (const [key, , line, , , changes, label] of LISTS) {
      expect(rows.find((r) => r.source_ref === key), key).toEqual({
        source_ref: key, attribution_text: line, changes_statement: changes, licence_code: label, use_classes: ALL, display_class: "open", audience: "public", ver: "2026-12-24",
      });
    }
  });

  it("without the links and the rows the file writes them, and touches no other", async () => {
    const [was, tied] = [await register(), await links()];
    await t.pool.query("delete from public.feed_source_links where feed_key = any($1)", [KEYS]);
    await t.pool.query("delete from public.source_register where source_id = any($1)", [IDS]);
    expect(await register()).toHaveLength(was.length - LISTS.length);
    await again();
    expect(await register()).toEqual(was);
    expect(await links()).toEqual(tied);
  });

  it("run again changes nothing, and leaves a row somebody has changed since", async () => {
    await t.pool.query("update public.source_register set attribution_text = 'another line' where source_id = 'viersen_radrouten'");
    const was = await register();
    await again();
    expect(await register()).toEqual(was);
  });
});
