/**
 * 0443: the credit lines of Hamburg's traffic cameras and construction sites
 * name the licence's text and that the data was changed.
 *
 *  - the two lines, word for word, and the cameras' statement of change;
 *  - no other register row moves;
 *  - a line somebody has changed since is left as it is.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { describe, expect, it } from "vitest";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0443 register: Hamburg's credit lines", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0443 test did not run");
    });
  });
}

const CAMERAS = "Verkehrskameras: Freie und Hansestadt Hamburg, Behörde für Verkehr und Mobilitätswende, (BVM), Datenlizenz Deutschland – Namensnennung – Version 2.0";
const WORKS = "Baustellen (Bauweiser): Freie und Hansestadt Hamburg, Behörde für Verkehr und Mobilitätswende, Datenlizenz Deutschland – Namensnennung – Version 2.0";
const LINK = " (www.govdata.de/dl-de/by-2-0), bearbeitet";
type Row = { source_id: string; attribution_text: string; changes_statement: string | null };

describe.skipIf(url === undefined)("0443 register: Hamburg's credit lines", () => {
  const { t, service } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "reg0443");

  const rows = async (): Promise<Row[]> => (await t.pool.query<Row>("select source_id, attribution_text, changes_statement from public.source_register order by 1")).rows;
  const mine = async (): Promise<Row[]> => (await rows()).filter((r) => r.source_id === "hh_verkehrskameras" || r.source_id === "hh_bauweiser");
  const again = async (): Promise<void> => {
    await t.pool.query("delete from schema_migrations where version = 443");
    const run = await service().migrate("cli");
    expect(run.ok, run.lines.join("\n")).toBe(true);
  };
  const FIXED: Row[] = [
    { source_id: "hh_bauweiser", attribution_text: `${WORKS}${LINK}`, changes_statement: "bearbeitet" },
    { source_id: "hh_verkehrskameras", attribution_text: `${CAMERAS}${LINK}`, changes_statement: "bearbeitet" },
  ];

  it("both lines name the licence's text and the change", async () => {
    expect(await mine()).toEqual(FIXED);
  });

  it("the lines of before become these, and no other row moves", async () => {
    const was = await rows();
    await t.pool.query("update public.source_register set attribution_text = $1, changes_statement = null where source_id = 'hh_verkehrskameras'", [CAMERAS]);
    await t.pool.query("update public.source_register set attribution_text = $1 where source_id = 'hh_bauweiser'", [`${WORKS}, bearbeitet`]);
    await again();
    expect(await rows()).toEqual(was);
  });

  it("a line somebody has changed since is left as it is", async () => {
    await t.pool.query("update public.source_register set attribution_text = 'another line' where source_id in ('hh_verkehrskameras', 'hh_bauweiser')");
    await again();
    expect((await mine()).map((r) => r.attribution_text)).toEqual(["another line", "another line"]);
  });
});
