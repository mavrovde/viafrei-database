/**
 * 0435: api_reader reads the four lorry tables it read through views.
 *
 *  - it reads each table as itself; a closed row is in the table and not in the view;
 *  - it writes none of them, and no other reader role gains one;
 *  - what the API reads beside them stays: the facts without the ruling, the answers of the register;
 *  - the file applied again, its ledger row deleted, is a no-op.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { describe, expect, it } from "vitest";
import { API_READER_0435 } from "./api-reader-base.js";
import { requireDatabase } from "./charging-status-fixture.js";
import { READERS, refusal, rerunIsNoop } from "./domain-db.js";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];
requireDatabase(url, "0435 api_reader lorry tables", "0435");

/** One feed of each table, and the values of the columns only that table asks for. */
const ROWS: Readonly<Record<string, readonly [feed: string, layer: string, columns: string, values: string]>> = {
  "public.lorry_city": ["lorry_hh_gst_netz", "restriction", ", kind", ", 'weight'"],
  "public.lorry_hb": ["lorry_hb_fuehrungshoehen", "restriction", ", published_text, publisher_id", ", '4,00 m', 'b1'"],
  "public.lorry_ivm": ["lorry_ivm_beschilderung", "restriction", "", ""],
  "public.lorry_long_network": ["lorry_bast_langlkw", "long_lorry", "", ""],
};

describe.skipIf(url === undefined)("0435 api_reader lorry tables", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "lorry0435");

  it("api_reader reads each table as itself, the closed rows its view leaves out too", async () => {
    expect(Object.keys(ROWS)).toEqual(API_READER_0435);
    await t.planted(async (c) => {
      for (const [table, [feed, layer, columns, values]] of Object.entries(ROWS)) {
        await c.query(
          `insert into ${table} (source_feed, feature_key, layer, geom, first_seen_at, source_publisher, closed_at${columns})
           select '${feed}', k, '${layer}', 'SRID=4326;POINT(9 50)'::geography, now(), 'test', case k when 'closed' then now() end${values} from unnest(array['closed', 'open']) k`,
        );
      }
      await c.query("set local role api_reader");
      for (const table of API_READER_0435) {
        expect((await c.query(`select feature_key k from ${table} where closed_at is null`)).rows, table).toEqual([{ k: "open" }]);
        expect((await c.query(`select feature_key k from ${table} order by 1`)).rows, table).toEqual([{ k: "closed" }, { k: "open" }]);
        expect((await c.query(`select 1 from ${table}_live`)).rowCount, table).toBe(1);
      }
    });
  });

  it("api_reader selects and does nothing else to them; no other reader gains one", async () => {
    const held = await t.pool.query<{ g: string }>(
      `select r || ' ' || rel || ' ' || p as g from unnest($1::text[]) r cross join unnest($2::text[]) rel
        cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p where has_table_privilege(r, rel, p) order by 1`,
      [["api_reader", ...READERS], API_READER_0435],
    );
    expect(held.rows.map((x) => x.g)).toEqual(API_READER_0435.map((rel) => `api_reader ${rel} SELECT`));
  });

  it("api_reader reads the facts of a source and the answers of the register, not where the licence decision is written", async () => {
    await t.planted(async (c) => {
      await c.query("set local role api_reader");
      await c.query("select source_id, facts, config_sha256, config_commit, updated_at from public.source_facts");
      await c.query("select answers, may_translate from public.source_register");
      expect((await refusal(c.query("select ruling from public.source_facts")))?.code).toBe("42501");
    });
  });

  it("applied again, changes nothing", async () => {
    await rerunIsNoop(t, "0435_api_reader_lorry_tables.sql", `select c.oid::regclass::text r, c.relacl::text from pg_class c where c.oid in (${API_READER_0435.map((r) => `'${r}'::regclass`).join(", ")}) order by 1`);
  });
});
