/**
 * 0400: every licence label a published source carries resolves to a URL, so viafrei-api's provenance read, which
 * links each source's licence, never meets a NULL link (production 2026-12-21, 10:00 to 12:12 Berlin: three labels with
 * no row and no pattern, 37 % of requests answered 503).
 *
 *  - every label production's published sources carried on 2026-12-21 (`PROD_LABELS`, read from contract.source)
 *    resolves through licence_texts, the known-licence patterns viafrei-api's licenceURL and contract.licence share,
 *    or the register row that carries it; before 0400 three did not;
 *  - every label of a published source in this database (contract.source) resolves the same way;
 *  - the three rows are the ones production was given by hand, and the file run again over a row already there
 *    (production's case) changes nothing.
 *
 * The terms-link fallback (the one terms link every source under a label shares) is left out on purpose: it depends
 * on which sources are registered at the time, so a label resolving only through it is one new source away from NULL.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { describe, expect, it } from "vitest";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0400 licence labels resolve", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0400 test did not run");
    });
  });
}

/** The labels of production's published sources, 2026-12-21 (select distinct licence_code from contract.source). */
const PROD_LABELS = [
  "AFIR Art. 20, keine Lizenz angegeben",
  "CC0 1.0",
  "CC BY",
  "CC BY 3.0 DE",
  "CC BY 4.0",
  "CC BY 4.0 plus the MTS-K purpose limitation",
  "CC BY-SA",
  "CC BY-SA 4.0",
  "Creative Commons Attribution 4.0",
  "Creative Commons Zero 1.0 Universal (CC0 1.0)",
  "Datenlizenz Deutschland – Namensnennung – Version 2.0",
  "dl-de/by-2-0",
  "dl-de/zero-2-0",
  "GeoNutzV",
  "Keine Lizenz gesetzt (AFIR-Datenbereitstellung, Art. 20 VO (EU) 2023/1804)",
  "LICENSE_FREE_USE_OPEN_DATA",
  "LICENSE_RESTRICTED_USE_FREE_OF_CHARGE",
  "lizenzfrei (conditionForUse)",
  "Nutzungsbedingungen Toll Collect SID 1.0",
  "ODbL 1.0",
  "open data (Autobahn GmbH)",
  "Open Database License 1.0",
  "Open Database License 1.0 (ODbL 1.0)",
  "Open Data (freie Nutzung), keine benannte Lizenz",
  "ViaFrei editorial content (informational, not legal advice)",
  "ViaFrei service metadata (no provider data)",
];

/** The link of the label `c`: its licence_texts row, the known licence's (viafrei-api's licenceURL, verbatim), or the register row's. */
const RESOLVE = (c: string): string => `coalesce((select t.url from public.licence_texts t where t.licence_label = ${c}),
  case when ${c} ~* '^CC BY-SA 4\\.0' then 'https://creativecommons.org/licenses/by-sa/4.0/'
       when ${c} ~* '^CC BY 4\\.0' then 'https://creativecommons.org/licenses/by/4.0/'
       when ${c} ~* '^CC BY 3\\.0 DE' then 'https://creativecommons.org/licenses/by/3.0/de/'
       when ${c} ~* '(^CC0|Creative Commons Zero)' then 'https://creativecommons.org/publicdomain/zero/1.0/'
       when ${c} ~* '(ODbL|Open Database License)' then 'https://opendatacommons.org/licenses/odbl/1-0/'
       when ${c} ~* '(dl-de/zero|Datenlizenz Deutschland – Zero)' then 'https://www.govdata.de/dl-de/zero-2-0'
       when ${c} ~* '(dl-de/by|Datenlizenz Deutschland – Namensnennung)' then 'https://www.govdata.de/dl-de/by-2-0'
       when ${c} ~* 'GeoNutzV' then 'https://www.gesetze-im-internet.de/geonutzv/' end,
  (select min(g.source_url) from public.source_register g where g.licence_label = ${c}))`;

const THREE = [
  { l: "Creative Commons Attribution 4.0", u: "https://creativecommons.org/licenses/by/4.0/", k: "licence_text" },
  { l: "Keine Lizenz gesetzt (AFIR-Datenbereitstellung, Art. 20 VO (EU) 2023/1804)", u: "https://eur-lex.europa.eu/eli/reg/2023/1804/oj", k: "statute" },
  { l: "Open Data (freie Nutzung), keine benannte Lizenz", u: "https://mobilithek.info/", k: "rights_class" },
];

describe.skipIf(url === undefined)("0400 licence labels resolve", () => {
  const { t, service } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "lic0400");
  const unresolved = async (labels: readonly string[]): Promise<string[]> =>
    (await t.pool.query<{ l: string }>(`select l from unnest($1::text[]) l where ${RESOLVE("l")} is null order by l`, [labels])).rows.map((r) => r.l);

  it("every label production's published sources carried on 2026-12-21 resolves to a URL", async () => {
    expect(await unresolved(PROD_LABELS)).toEqual([]);
  });

  it("every label of a published source in this database resolves to a URL", async () => {
    const labels = (await t.pool.query<{ c: string }>("select distinct licence_code c from contract.source where licence_code is not null")).rows.map((r) => r.c);
    expect(labels.length).toBeGreaterThan(0);
    expect(await unresolved(labels)).toEqual([]);
  });

  it("holds the three rows production was given by hand; run again over a row already there, it changes nothing", async () => {
    const rows = async (): Promise<unknown[]> =>
      (await t.pool.query<Record<string, unknown>>("select licence_label l, url u, url_kind k from public.licence_texts where licence_label = any($1::text[]) order by 1", [THREE.map((r) => r.l)])).rows;
    expect(await rows()).toEqual(THREE);
    await t.pool.query("update public.licence_texts set note = 'kept' where licence_label = $1", [THREE[0]!.l]);
    await t.pool.query("delete from schema_migrations where version = 400");
    const run = await service().migrate("cli");
    expect(run.ok, run.lines.join("\n")).toBe(true);
    expect(run.lines.filter((l) => l.startsWith("applying")).map((l) => l.split(" ")[1])).toEqual(["0400_licence_texts_afir_open_data_cc_by.sql"]);
    expect(await rows()).toEqual(THREE);
    expect((await t.pool.query("select note from public.licence_texts where licence_label = $1", [THREE[0]!.l])).rows).toEqual([{ note: "kept" }]);
  });
});
