/**
 * 0404: the source register rows of viafrei-ingestor's 37 shown AFIR families (the data steward's 52 rulings of
 * 2026-12-20), so viafrei-api's gate reads their use classes instead of refusing them as unreviewed.
 *
 *  - the shown families of the ingestor's configs (test/families/afir-ingestor-licences.json, written by
 *    scripts/afir-ingestor-licences.ts from a viafrei-ingestor checkout) each have one row keyed by the family, its
 *    attribution and licence label the config's word for word; the 15 held families (class B) have none, and the
 *    configs' held set is exactly the families source_rules rule 1 holds;
 *    thirteen shown rows are held to what 0455 made of them since;
 *  - use classes by the ruling's class: A and C consumer; D companies all three; D private persons consumer;
 *  - with the catalogue as the ingestor writes it (one licence id shared by fifteen families), contract_sources joins
 *    each shown family to its own row through feed_source_links: register id, attribution and licence code are the
 *    family's; a held family still has none;
 *  - every licence label a published source carries resolves to a URL (lesson unmapped-licence-label: one label with
 *    no link answered 503 on every page with provenance, 2026-12-21), and so does every register row's label;
 *  - the file names no offer, subscription or contract id.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseConfig, type AfirLicence } from "../scripts/afir-ingestor-licences.js";
import { requireDatabase } from "./charging-status-fixture.js";
import { NAMED_LICENCES } from "./named-licences-0455.js";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];
requireDatabase(url, "0404 source register ingestor AFIR", "0404");

const SQL = readFileSync(new URL("../db/migrations/0404_source_register_ingestor_afir.sql", import.meta.url), "utf8");
/** The rows 0455 ruled again on 2026-12-25, by feed. */
const RULED_SINCE = new Map(NAMED_LICENCES.map((n) => [n.id, n]));
const CONFIGS = (JSON.parse(readFileSync(new URL("families/afir-ingestor-licences.json", import.meta.url), "utf8")) as { sources: AfirLicence[] }).sources.map((s) => {
  const now = RULED_SINCE.get(s.id);
  return now === undefined ? s : { ...s, attribution: now.line, label: now.label };
});
const SHOWN = CONFIGS.filter((s) => s.display === "show");
const HELD = CONFIGS.filter((s) => s.display === "held");
const IDS = CONFIGS.map((s) => s.id);
/** Class D's private persons (P1-P4): CC0, but no sale until a data-protection ruling. */
const PRIVATE = new Set(["afir_privat_laden_03_stat", "afir_privat_laden_01_dyn", "afir_privat_laden_01_stat", "afir_privat_laden_02_stat"]);
const ALL = ["consumer", "non_commercial", "commercial"];

function classesOf(s: AfirLicence): string[] {
  if (RULED_SINCE.has(s.id)) return ALL;
  if (s.licence_id === "cc0-1.0") return PRIVATE.has(s.id) ? ["consumer"] : ALL;
  if (s.licence_id === "afir-art-20-no-licence" || s.licence_id === "open-data-free-use") return ["consumer"];
  throw new Error(`no ruled class for ${s.id} (${s.licence_id})`);
}

/**
 * The link of the label `c` as viafrei-api's licenceURL takes it (0400's RESOLVE, without the terms-link fallback).
 * `own: false` leaves out the register row's own page as well: a register row always links its label that way, so
 * for the rows of this file it would prove nothing; their labels must name a licence text or a known licence.
 */
const RESOLVE = (c: string, own = true): string => `coalesce((select t.url from public.licence_texts t where t.licence_label = ${c}),
  case when ${c} ~* '^CC BY-SA 4\\.0' then 'https://creativecommons.org/licenses/by-sa/4.0/'
       when ${c} ~* '^CC BY 4\\.0' then 'https://creativecommons.org/licenses/by/4.0/'
       when ${c} ~* '^CC BY 3\\.0 DE' then 'https://creativecommons.org/licenses/by/3.0/de/'
       when ${c} ~* '(^CC0|Creative Commons Zero)' then 'https://creativecommons.org/publicdomain/zero/1.0/'
       when ${c} ~* '(ODbL|Open Database License)' then 'https://opendatacommons.org/licenses/odbl/1-0/'
       when ${c} ~* '(dl-de/zero|Datenlizenz Deutschland – Zero)' then 'https://www.govdata.de/dl-de/zero-2-0'
       when ${c} ~* '(dl-de/by|Datenlizenz Deutschland – Namensnennung)' then 'https://www.govdata.de/dl-de/by-2-0'
       when ${c} ~* 'GeoNutzV' then 'https://www.gesetze-im-internet.de/geonutzv/' end${
         own ? `,
  (select min(g.source_url) from public.source_register g where g.licence_label = ${c})` : ""
       })`;

const SEED = `insert into public.feed_catalog (feed_key, provider, display_name, licence_id, licence_label, attribution, offer_url, cadence_s)
  values ($1, 'mobilithek', $1, $2, $3, $4, 'https://offers.example.test/' || $1, 300) on conflict do nothing`;

describe("0404 the ingestor configs' copy", () => {
  it("holds the 52 rulings: 37 shown, 15 held, every shown one in a ruled class", () => {
    expect(CONFIGS).toHaveLength(52);
    expect(SHOWN).toHaveLength(37);
    expect(HELD).toHaveLength(15);
    expect(HELD.every((s) => s.licence_id === "restricted-use-free-of-charge")).toBe(true);
    for (const s of SHOWN) expect(classesOf(s).length, s.id).toBeGreaterThan(0);
  });

  it("the generator reads a config's licence block word for word", () => {
    const yaml = [
      "id: afir_x_stat",
      "status: enabled",
      "licence:",
      "  id: open-data-free-use",
      '  label: "Open Data (freie Nutzung), keine benannte Lizenz"',
      '  attribution: "Ladepunkte und Verfügbarkeit: A \\"B\\" & C via Mobilithek, Open Data (freie Nutzung)"',
      '  url: "secret://X"',
      "fetch:",
      "  display: held",
    ].join("\n");
    expect(parseConfig(yaml)).toEqual({
      id: "afir_x_stat",
      status: "enabled",
      licence_id: "open-data-free-use",
      label: "Open Data (freie Nutzung), keine benannte Lizenz",
      attribution: 'Ladepunkte und Verfügbarkeit: A "B" & C via Mobilithek, Open Data (freie Nutzung)',
      display: "show",
    });
    expect(() => parseConfig("id: x\nstatus: enabled\n")).toThrow(/no licence block/);
    expect(() => parseConfig("id: x\nstatus: enabled\nlicence:\n  id: a\n  label: b\n  attribution: c\n  display: maybe\n")).toThrow(/display maybe/);
  });

  it("the file names no offer, subscription or contract id", () => {
    expect(SQL).not.toMatch(/mobilithek\.info\/offers/);
    expect(SQL).not.toMatch(/\d{12,}/);
  });
});

describe.skipIf(url === undefined)("0404 source register ingestor AFIR", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "reg0404");

  it("the configs' held set is exactly the families source_rules rule 1 holds", async () => {
    const held = (
      await t.pool.query<{ id: string }>(
        "select id from unnest($1::text[]) id where exists (select from public.source_rules r where r.priority = 1 and id ~ r.pattern) order by 1",
        [IDS],
      )
    ).rows.map((r) => r.id);
    expect(held).toEqual(HELD.map((s) => s.id).sort());
  });

  it("each shown family has its own row, word for word, in its ruled use classes; no held family has one", async () => {
    type Reg = { source_id: string; attribution_text: string; licence_label: string; use_classes: string[]; share_alike: boolean; source_url: string; verified_on: string };
    const rows = (
      await t.pool.query<Reg>(
        "select source_id, attribution_text, licence_label, use_classes, share_alike, source_url, verified_on::text from public.source_register where source_id = any($1) order by 1",
        [IDS],
      )
    ).rows;
    expect(rows.map((r) => r.source_id)).toEqual(SHOWN.map((s) => s.id).sort());
    for (const r of rows) {
      const s = SHOWN.find((x) => x.id === r.source_id)!;
      expect(r.attribution_text, s.id).toBe(s.attribution);
      expect(r.licence_label, s.id).toBe(s.label);
      expect(r.use_classes, s.id).toEqual(classesOf(s));
      expect([r.share_alike, r.source_url, r.verified_on], s.id).toEqual([false, "https://mobilithek.info/", RULED_SINCE.has(s.id) ? "2026-12-25" : "2026-12-20"]);
    }
  });

  it("contract_sources joins each shown family to its own row over the ingestor's catalogue; a held family to none", async () => {
    await t.planted(async (c) => {
      for (const s of CONFIGS) await c.query(SEED, [s.id, s.licence_id, s.label, s.attribution]);
      type Row = { source_ref: string; register_id: string | null; attribution_text: string; licence_code: string; u: string[] };
      const got = (
        await c.query<Row>(
          `select s.source_ref, s.register_id, s.attribution_text, s.licence_code, coalesce(g.use_classes, '{}') u
             from public.contract_sources s left join public.source_register g on g.source_id = s.register_id
            where s.source_ref = any($1) order by 1`,
          [IDS],
        )
      ).rows;
      expect(got.map((r) => r.source_ref)).toEqual([...IDS].sort());
      for (const r of got) {
        const s = CONFIGS.find((x) => x.id === r.source_ref)!;
        expect(r.register_id, s.id).toBe(s.display === "show" ? s.id : null);
        expect([r.attribution_text, r.licence_code], s.id).toEqual([s.attribution, s.label]);
        // the use classes viafrei-api's gate reads: the ruled ones, empty (unreviewed) for a held family
        expect(r.u, s.id).toEqual(s.display === "show" ? classesOf(s) : []);
      }
    });
  });

  it("every licence label a published source carries resolves to a URL; this file's labels to a licence's own", async () => {
    await t.planted(async (c) => {
      for (const s of CONFIGS) await c.query(SEED, [s.id, s.licence_id, s.label, s.attribution]);
      const published = `select distinct s.licence_code l from public.contract_sources s
         where s.licence_code is not null
           and not coalesce((select k.excluded from public.source_rules k where s.source_ref ~ k.pattern order by k.priority limit 1), false)`;
      const labels = (await c.query<{ l: string }>(published)).rows.map((r) => r.l);
      expect(labels).toEqual(expect.arrayContaining([...new Set(SHOWN.map((s) => s.label))]));
      const unresolved = async (sql: string, own = true): Promise<string[]> =>
        (await c.query<{ l: string }>(`select l from (${sql}) x where ${RESOLVE("x.l", own)} is null order by 1`)).rows.map((r) => r.l);
      expect(await unresolved(published)).toEqual([]);
      expect(await unresolved("select distinct licence_label l from public.source_register")).toEqual([]);
      const mine = `select distinct licence_label l from public.source_register where source_id in (${SHOWN.map((s) => `'${s.id}'`).join(", ")})`;
      expect(await unresolved(mine, false)).toEqual([]);
    });
  });
});
