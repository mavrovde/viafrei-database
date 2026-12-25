/**
 * 0455: thirteen charging feeds under the licence their offers name, and the DWD's note on the borders of its warnings.
 *
 *  - each row word for word, open to the three use classes; its page and may_translate as before;
 *  - the note under both warning feeds, the same words in de and en;
 *  - from the rows 0404 wrote the file makes these, and touches no other row or note;
 *  - run again it changes nothing, and a row or note somebody has changed since is left as it is;
 *  - contract.source and contract.source_note answer with them over the ingestor's catalogue.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { describe, expect, it } from "vitest";
import { requireDatabase } from "./charging-status-fixture.js";
import { NAMED_LICENCES } from "./named-licences-0455.js";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];
requireDatabase(url, "0455 register: named licences", "0455");

const IDS = NAMED_LICENCES.map((n) => n.id);
const ALL = ["consumer", "non_commercial", "commercial"];
const NOTE = "© GeoBasis-DE / BKG 2021 (Daten modifiziert)";
const DWD = ["dwd_cap_en", "dwd_warnungen_gemeinden"];
const UNNAMED = "Open Data (freie Nutzung), keine benannte Lizenz";

type Rows = Record<string, unknown>[];

describe.skipIf(url === undefined)("0455 register: named licences", () => {
  const { t, service } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "reg0455");

  const rowsOf = async (table: string): Promise<Rows> =>
    (await t.pool.query<{ r: Record<string, unknown> }>(`select to_jsonb(g) r from public.${table} g order by to_jsonb(g)::text`)).rows.map((x) => x.r);
  const held = async (): Promise<{ register: Rows; notes: Rows }> => ({ register: await rowsOf("source_register"), notes: await rowsOf("source_register_notes") });
  const again = async (): Promise<void> => {
    await t.pool.query("delete from schema_migrations where version = 455");
    const run = await service().migrate("cli");
    expect(run.ok, run.lines.join("\n")).toBe(true);
  };

  it("holds each row word for word, open to every use class", async () => {
    const { register } = await held();
    expect(IDS).toHaveLength(13);
    for (const n of NAMED_LICENCES) {
      expect(register.find((r) => r["source_id"] === n.id), n.id).toEqual({
        source_id: n.id, attribution_text: n.line, source_url: "https://mobilithek.info/", licence_label: n.label, share_alike: false, share_alike_database: false,
        changes_statement: n.changes, use_classes: ALL, consumer_answers_only: false, no_redistribution: false, verified_on: "2026-12-25", register_version: "2026-12-25",
        answers: null, may_translate: false,
      });
    }
  });

  it("both warning feeds carry the DWD's note, the same words in de and en, and no other source does", async () => {
    const { notes } = await held();
    const said = notes.filter((n) => n["body"] === NOTE).map((n) => `${String(n["source_id"])} ${String(n["note_kind"])} ${String(n["lang"])}`);
    expect(said.sort()).toEqual(DWD.flatMap((id) => [`${id} condition de`, `${id} condition en`]));
  });

  it("makes them of the rows 0404 wrote, and touches no other row or note", async () => {
    const was = await held();
    await t.pool.query(
      `update public.source_register set licence_label = $2, changes_statement = null, use_classes = '{consumer}', verified_on = '2026-12-20', register_version = '2026-12-20',
              attribution_text = 'Ladepunkte und Verfügbarkeit: ' || substring(attribution_text from ': (.*) via Mobilithek, ') || ' via Mobilithek, Open Data (freie Nutzung)'
        where source_id = any($1)`,
      [IDS, UNNAMED],
    );
    await t.pool.query("delete from public.source_register_notes where source_id = any($1)", [DWD]);
    expect((await held()).register.filter((r) => r["licence_label"] === UNNAMED).length).toBeGreaterThanOrEqual(IDS.length);
    await again();
    expect(await held()).toEqual(was);
  });

  it("contract.source and contract.source_note answer with them over the ingestor's catalogue", async () => {
    const feeds = [...NAMED_LICENCES.map((n) => [n.id, n.label]), ["dwd-warnungen-gemeinden", "CC BY 4.0"], ["dwd-cap-en", "CC BY 4.0"]];
    const got = await t.planted(async (c) => {
      for (const feed of feeds) {
        await c.query(
          `insert into public.feed_catalog (feed_key, provider, display_name, licence_id, licence_label, attribution, published_by)
           values ($1, 'test', $1, 'vf0455', $2, 'the catalogue''s own line', 'ingestor')`,
          feed,
        );
      }
      const sources = await c.query<{ id: string }>(
        `select source_ref id, attribution_text line, licence_code label, changes_statement changes, use_classes, register_version::text ver
           from contract.source where source_ref = any($1)`,
        [IDS],
      );
      const notes = await c.query<{ n: string }>("select concat_ws(' ', source_ref, note_kind, lang) n from contract.source_note where body = $1", [NOTE]);
      return { sources: sources.rows, notes: notes.rows.map((r) => r.n).sort() };
    });
    expect(got.sources).toHaveLength(IDS.length);
    for (const n of NAMED_LICENCES) expect(got.sources.find((r) => r.id === n.id), n.id).toEqual({ ...n, use_classes: ALL, ver: "2026-12-25" });
    expect(got.notes).toEqual(["dwd-cap-en condition de", "dwd-cap-en condition en", "dwd-warnungen-gemeinden condition de", "dwd-warnungen-gemeinden condition en"]);
  });

  it("run again changes nothing, and leaves a row or note somebody has changed since", async () => {
    const was = await held();
    await again();
    expect(await held()).toEqual(was);
    // one of the three values the file asks for is somebody's, the other two are 0404's
    const line = "Ladepunkte und Verfügbarkeit: Virta International GmbH via Mobilithek, Open Data (freie Nutzung)";
    await t.pool.query("update public.source_register_notes set body = 'another note' where source_id = 'dwd_cap_en' and lang = 'en'");
    for (const values of [["another line", UNNAMED, "{consumer}"], [line, "another licence", "{consumer}"], [line, UNNAMED, "{consumer,non_commercial}"]]) {
      await t.pool.query("update public.source_register set attribution_text = $1, licence_label = $2, use_classes = $3 where source_id = 'afir_virta_stat'", values);
      const now = await held();
      await again();
      expect(await held()).toEqual(now);
    }
  });
});
