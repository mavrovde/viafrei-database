/**
 * 0373: api_reader reads the translation cache, and its statements' bind
 * parameters never reach the server log.
 *
 *  - api_reader reads translation_cache as itself, by (lang, model, key =
 *    any(keys)), the digest's one read;
 *  - it writes nothing of it (no INSERT, UPDATE, DELETE or TRUNCATE, and an
 *    insert as itself is refused with 42501); viafrei_translate keeps its
 *    insert-only writes, viafrei_digest its read, and no other reader gains
 *    one;
 *  - a session of api_reader in this database runs with
 *    log_parameter_max_length = 0 and log_parameter_max_length_on_error = 0,
 *    and cannot set the first back (superuser-settable);
 *  - the file applied again, its ledger row deleted, is a no-op.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { describe, expect, it } from "vitest";
import { READERS, refusal, rerunIsNoop } from "./domain-db.js";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0373 api_reader translations and spot", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0373 test did not run");
    });
  });
}

const FILE = "0373_api_reader_translations_and_spot.sql";
const REL = "public.translation_cache";
const KEY = "a".repeat(64);
const MODEL = "opus-mt-de-en@1a922f3b32a8";

describe.skipIf(url === undefined)("0373 api_reader translations and spot", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "transl0373");

  /** Whether role holds privilege on the cache. */
  const may = async (role: string, privilege: string): Promise<boolean> =>
    (await t.pool.query<{ ok: boolean }>("select has_table_privilege($1, $2, $3) ok", [role, REL, privilege])).rows[0]?.ok ?? false;

  it("api_reader reads the cache as itself, by language, model and keys", async () => {
    const rows = await t.planted(async (c) => {
      await c.query("insert into public.translation_cache (key, lang, model, text) values ($1, 'en', $2, '[1] closed')", [KEY, MODEL]);
      await c.query("set local role api_reader");
      return (await c.query<{ key: string; text: string }>("select key, text from translation_cache where lang = $1 and model = $2 and key = any($3::text[])", ["en", MODEL, [KEY, "b".repeat(64)]])).rows;
    });
    expect(rows).toEqual([{ key: KEY, text: "[1] closed" }]);
  });

  it("api_reader writes nothing of it; the writer and the digest keep theirs; no other reader gains one", async () => {
    for (const privilege of ["INSERT", "UPDATE", "DELETE", "TRUNCATE"]) expect(await may("api_reader", privilege), privilege).toBe(false);
    const insert = await t.planted(async (c) => {
      await c.query("set local role api_reader");
      return refusal(c.query("insert into public.translation_cache (key, lang, model, text) values ($1, 'en', $2, 'x')", [KEY, MODEL]));
    });
    // default_transaction_read_only refuses first on a session of the role; as a role switched to, the grant does.
    expect(insert?.code).toBe("42501");
    expect(await may("api_reader", "SELECT")).toBe(true);
    for (const role of READERS) expect(await may(role, "SELECT"), role).toBe(role === "viafrei_digest" || role === "viafrei_translate");
    expect(await may("viafrei_translate", "INSERT")).toBe(false); // column grants only (0225)
  });

  it("api_reader's sessions in this database log no bind parameter, and it cannot set that back", async () => {
    const held = await t.pool.query<{ s: string[] }>(
      `select s.setconfig s from pg_db_role_setting s
        where s.setrole = 'api_reader'::regrole and s.setdatabase = (select oid from pg_database where datname = current_database())`,
    );
    const settings = held.rows[0]?.s ?? [];
    expect(settings).toContain("log_parameter_max_length=0");
    expect(settings).toContain("log_parameter_max_length_on_error=0");
    const r = await t.planted(async (c) => {
      await c.query("set local role api_reader");
      return refusal(c.query("set local log_parameter_max_length = -1"));
    });
    expect(r?.code).toBe("42501");
  });

  it("a charging site's place on the newest page list is one probe of energy_page_keys_item", async () => {
    const plan = await t.planted(async (c) => {
      await c.query("set local enable_seqscan = off");
      return (await c.query<{ "QUERY PLAN": string }>(
        `explain select 1 from public.energy_page_keys k
          where k.kind = 'charging' and k.generation = 7 and k.source_feed = 'f' and k.item_id = 's'`,
      )).rows.map((r) => r["QUERY PLAN"]).join("\n");
    });
    expect(plan).toMatch(/energy_page_keys_item/);
    expect(plan).toMatch(/Index Cond: .*item_id/);
  });

  it("applied again, its ledger row deleted, applies that file alone and changes nothing", async () => {
    const probe = `select c.relacl::text acl,
                          (select s.setconfig::text from pg_db_role_setting s
                            where s.setrole = 'api_reader'::regrole and s.setdatabase = (select oid from pg_database where datname = current_database())) settings
                     from pg_class c where c.oid = '${REL}'::regclass
                    union all select indexdef, null from pg_indexes where indexname = 'energy_page_keys_item'`;
    await rerunIsNoop(t, FILE, probe);
  });
});
