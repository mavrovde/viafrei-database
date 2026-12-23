/**
 * 0432: public.source_register says how a source without answers in its facts is answered.
 *
 *  - no row states anything: answers is null, may_translate false, whoever adds the row;
 *  - answers is an object or null; api_reader reads both columns and writes neither;
 *  - run again, the file keeps the values.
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
requireDatabase(url, "0432 source answers", "0432");
const FILE = readFileSync(join(REPO, "db", "migrations", "0432_source_answers_structure.sql"), "utf8");

describe.skipIf(url === undefined)("0432 source answers", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "answers0432");
  const add = (c: pg.PoolClient): Promise<unknown> =>
    c.query(
      `insert into public.source_register (source_id, attribution_text, source_url, licence_label, share_alike, share_alike_database, use_classes, consumer_answers_only, no_redistribution, register_version)
       values ('vf0432', 'test', 'https://example.org', 'CC BY 4.0', false, false, '{consumer}', false, false, '2026-12-23')`,
    );
  const read = async (c: pg.PoolClient): Promise<unknown> => (await c.query("select answers, may_translate from public.source_register where source_id = 'vf0432'")).rows[0];

  it("no row states an answer or a translation, a new one neither, and api_reader reads that", async () => {
    await t.planted(async (c) => {
      expect((await c.query("select source_id from public.source_register where answers is not null or may_translate")).rows).toEqual([]);
      await add(c);
      await c.query("set local role api_reader");
      expect(await read(c)).toEqual({ answers: null, may_translate: false });
      await expect(c.query("update public.source_register set may_translate = true")).rejects.toMatchObject({ code: "42501" });
    });
  });

  it("takes an object and nothing else, and the file run again keeps it", async () => {
    await t.planted(async (c) => {
      await add(c);
      for (const [column, value, code] of [["answers", "'[1]'", "23514"], ["answers", "'\"x\"'", "23514"], ["answers", "'null'", "23514"], ["may_translate", "null", "23502"]] as const) {
        await c.query("savepoint s");
        await expect(c.query(`update public.source_register set ${column} = ${value} where source_id = 'vf0432'`), value).rejects.toMatchObject({ code });
        await c.query("rollback to savepoint s");
      }
      await c.query(`update public.source_register set answers = '{"rank": 1}', may_translate = true where source_id = 'vf0432'`);
      await c.query(FILE);
      expect(await read(c)).toEqual({ answers: { rank: 1 }, may_translate: true });
    });
  });
});
