/**
 * 0411: the Toll Collect SID terms' purpose clause is the purpose note of the
 * register row toll_collect_sid, verbatim, under de and en (steward ruling
 * 2026-12-22).
 *
 *  - two notes, purpose in de and en, both the German sentence byte for byte;
 *  - the condition notes of toll_collect_sid and every other note stay;
 *  - every purpose note of the register, whole table, holds the same bytes under
 *    en as under de;
 *  - the file applied again is a no-op, and a deleted note comes back.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { describe, expect, it } from "vitest";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0411 register: SID purpose note", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0411 test did not run");
    });
  });
}

const FILE = "0411_register_sid_purpose_note.sql";
const SENTENCE =
  "Die bereitgestellten Daten dienen ausschließlich als Hilfsmittel zur Identifizierung belegten Parkraums und ermöglichen keine verlässliche oder exakte Vorhersage über tatsächlich verfügbare Stellplätze oder Parkstände.";

describe.skipIf(url === undefined)("0411 register: SID purpose note", () => {
  const { t, service } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "reg0411");

  const notes = async (): Promise<string[][]> =>
    (
      await t.pool.query<{ source_id: string; note_kind: string; lang: string; body: string }>(
        "select source_id, note_kind, lang, body from public.source_register_notes order by 1, 2, 3",
      )
    ).rows.map((r) => [r.source_id, r.note_kind, r.lang, r.body]);

  it("toll_collect_sid carries the terms' purpose clause under de and en, byte for byte, beside its condition notes", async () => {
    const sid = (await notes()).filter((n) => n[0] === "toll_collect_sid");
    expect(sid.map((n) => n.slice(1, 3))).toEqual([
      ["condition", "de"],
      ["condition", "en"],
      ["purpose", "de"],
      ["purpose", "en"],
    ]);
    expect(sid.filter((n) => n[1] === "purpose").map((n) => Buffer.from(n[3] ?? "", "utf8").toString("hex"))).toEqual([
      Buffer.from(SENTENCE, "utf8").toString("hex"),
      Buffer.from(SENTENCE, "utf8").toString("hex"),
    ]);
  });

  /** Every source_id with a purpose note whose de and en rows are not both there with the same bytes, over the whole table. */
  const purposeMismatches = async (): Promise<{ checked: number; bad: string[] }> => {
    const r = await t.pool.query<{ source_id: string; same: boolean }>(
      `select source_id,
              count(*) filter (where lang = 'de') = 1 and count(*) filter (where lang = 'en') = 1
                and min(body collate "C") filter (where lang = 'de') = min(body collate "C") filter (where lang = 'en') as same
         from public.source_register_notes
        where note_kind = 'purpose'
        group by source_id
        order by source_id`,
    );
    return { checked: r.rows.length, bad: r.rows.filter((x) => !x.same).map((x) => x.source_id) };
  };

  it("every purpose note of the register holds the same bytes under en as under de, and a planted difference is caught", async () => {
    const now = await purposeMismatches();
    expect(now.checked).toBeGreaterThanOrEqual(2);
    expect(now.bad).toEqual([]);
    const en = "where source_id = 'toll_collect_sid' and note_kind = 'purpose' and lang = 'en'";
    await t.pool.query(`update public.source_register_notes set body = body || ' ' ${en}`);
    try {
      expect((await purposeMismatches()).bad).toEqual(["toll_collect_sid"]);
    } finally {
      await t.pool.query(`update public.source_register_notes set body = rtrim(body, ' ') ${en}`);
    }
    await t.pool.query(`delete from public.source_register_notes ${en}`);
    try {
      expect((await purposeMismatches()).bad).toEqual(["toll_collect_sid"]);
    } finally {
      await t.pool.query("insert into public.source_register_notes (source_id, note_kind, lang, body) values ('toll_collect_sid', 'purpose', 'en', $1)", [SENTENCE]);
    }
    expect(await purposeMismatches()).toEqual(now);
  });

  it("api_reader reads the purpose note where it reads the condition note", async () => {
    const r = await t.pool.query<{ ok: boolean }>("select has_table_privilege('api_reader', 'public.source_register_notes', 'select') as ok");
    expect(r.rows[0]?.ok).toBe(true);
  });

  it("the file applied again is a no-op, a deleted note comes back, and no other note moves", async () => {
    const was = await notes();
    await t.pool.query("delete from schema_migrations where version = 411");
    const run = await service().migrate("cli");
    expect(run.ok, run.lines.join("\n")).toBe(true);
    expect(run.lines.filter((l) => l.startsWith("applying")).map((l) => l.split(" ")[1])).toEqual([FILE]);
    expect(await notes()).toEqual(was);
    await t.pool.query("delete from public.source_register_notes where source_id = 'toll_collect_sid' and note_kind = 'purpose'");
    expect((await notes()).length).toBe(was.length - 2);
    await t.pool.query("delete from schema_migrations where version = 411");
    expect((await service().migrate("cli")).ok).toBe(true);
    expect(await notes()).toEqual(was);
  });
});
