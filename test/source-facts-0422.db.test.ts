/**
 * 0422: the facts of an ingestor source come from its config (#240).
 *
 *  - the migration alone shows nobody anything new: the table is empty and no view reads it;
 *  - register_source writes the feed_catalog row register_feed writes, the page address besides, and the facts whole, a key
 *    it does not know too; the same facts again leave the row as it is;
 *  - facts that lack a key or hold a wrong value are refused (22023), each fault by its key; so is commercial use where the
 *    results must carry the same licence;
 *  - only the transaction's own source, registered and not another publisher's, is taken (42501);
 *  - register_feed and give_feed delete the facts row, so an ingestor that sends none is read by the register;
 *  - the ingestor executes and reads, the API's role reads, nobody writes the table;
 *  - ingestor.runs takes the config's commit; the four tables the owner trigger guards take a feed nobody named in a migration.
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
requireDatabase(url, "0422 source facts", "0422");

const ID = "vf0422_mine";
const OTHER = "vf0422_other";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Facts = { [key: string]: Json };

const FACTS: Facts = {
  version: 1,
  id: ID,
  name: "Test source",
  publisher: "Stadt Teststadt",
  country: "DE",
  topic: "roads",
  provider: "stadt_teststadt",
  unit: "test-unit",
  enabled: true,
  cadence_s: 604800,
  min_interval_s: 30,
  page: "https://example.org/dataset",
  licence: {
    id: "test_register_row",
    label: "CC BY 4.0",
    url: "https://creativecommons.org/licenses/by/4.0/",
    credit: "Stadt Teststadt, CC BY 4.0, {Jahr}, bearbeitet",
    changes: "bearbeitet",
    share_alike: false,
    share_alike_database: false,
    use_classes: ["consumer", "non_commercial", "commercial"],
    consumer_answers_only: false,
    no_redistribution: false,
    may_translate: true,
  },
  display: { shown: true, hold_reason: null, audience: "public", class: null, terms_gate: null, origin_restriction: null },
  notes: [{ kind: "condition", lang: "de", body: "Ein Satz." }],
  ruling: { date: "2026-11-12", ref: "test ruling" },
  config_sha256: "0123456789ab".padEnd(64, "0"),
  config_commit: "a".repeat(40),
};

/** FACTS with the value at a dotted path replaced; undefined takes the key away. */
function but(changes: Readonly<Record<string, Json | undefined>>): Facts {
  const out = structuredClone(FACTS);
  for (const [path, value] of Object.entries(changes)) {
    const keys = path.split(".");
    const last = keys.pop() ?? "";
    let at = out;
    for (const k of keys) at = at[k] as Facts;
    if (value === undefined) Reflect.deleteProperty(at, last);
    else at[last] = value;
  }
  return out;
}

const NOTE = { kind: "purpose", lang: "en", body: "A sentence." };

/** Facts that are refused, by what the message names. */
const REFUSED: readonly [named: string, facts: Json][] = [
  ...["version", "id", "name", "publisher", "country", "topic", "provider", "unit", "enabled", "cadence_s", "min_interval_s", "page", "notes", "config_sha256", "config_commit"].map((k): [string, Json] => [k, but({ [k]: undefined })]),
  ...["id", "label", "url", "credit", "changes", "share_alike", "share_alike_database", "use_classes", "consumer_answers_only", "no_redistribution", "may_translate"].map((k): [string, Json] => [`licence.${k}`, but({ [`licence.${k}`]: undefined })]),
  ...["shown", "hold_reason", "audience", "class", "terms_gate", "origin_restriction"].map((k): [string, Json] => [`display.${k}`, but({ [`display.${k}`]: undefined })]),
  ...["date", "ref"].map((k): [string, Json] => [`ruling.${k}`, but({ [`ruling.${k}`]: undefined })]),
  ["licence.id", but({ licence: undefined })],
  ["display.shown", but({ display: "shown" })],
  ["version", []],
  ["version", but({ version: 2 })],
  ["id", but({ id: "Vf" })],
  ["name", but({ name: " " })],
  ["name", but({ name: null })],
  ["country", but({ country: "de" })],
  ["topic", but({ topic: "road" })],
  ["enabled", but({ enabled: "true" })],
  ["cadence_s", but({ cadence_s: 0 })],
  ["cadence_s", but({ cadence_s: 1.5 })],
  ["min_interval_s", but({ min_interval_s: -1 })],
  ["page", but({ page: "http://example.org/dataset" })],
  ["licence.url", but({ "licence.url": "example.org" })],
  ["licence.credit", but({ "licence.credit": "" })],
  ["licence.use_classes", but({ "licence.use_classes": "consumer" })],
  ["licence.use_classes holds", but({ "licence.use_classes": ["consumer", "press"] })],
  ["licence.use_classes holds", but({ "licence.use_classes": ["consumer", null] })],
  ["licence.use_classes holds", but({ "licence.use_classes": ["consumer", "consumer"] })],
  ["display.audience", but({ "display.audience": "nobody" })],
  ["display.class", but({ "display.class": "open" })],
  ["notes holds one", but({ notes: ["A sentence."] })],
  ["notes holds one", but({ notes: [{ ...NOTE, kind: "hint" }] })],
  ["notes holds one", but({ notes: [{ ...NOTE, lang: "fr" }] })],
  ["notes holds one", but({ notes: [{ ...NOTE, body: " " }] })],
  ["notes holds one", but({ notes: [{ kind: "purpose", lang: "en" }] })],
  ["notes holds two", but({ notes: [NOTE, { ...NOTE, body: "Another." }] })],
  ["ruling.date", but({ "ruling.date": "12.11.2026" })],
  ["ruling.date is no day", but({ "ruling.date": "2026-02-30" })],
  ["config_sha256", but({ config_sha256: "0" })],
  ["config_commit", but({ config_commit: "main" })],
  ["share_alike_database without share_alike", but({ "licence.share_alike_database": true })],
  ["allows commercial use", but({ "licence.share_alike": true })],
  ["without a hold_reason", but({ "display.shown": false })],
  ["without a terms_gate", but({ "display.class": "gated" })],
];

/** Facts that are taken. */
const TAKEN: readonly [what: string, facts: Facts][] = [
  ["every value that may be null is", but({ min_interval_s: null, page: null, "licence.url": null, "licence.changes": null, config_commit: null, notes: [] })],
  ["the same licence on the results, nothing commercial", but({ "licence.share_alike": true, "licence.use_classes": ["consumer", "non_commercial"] })],
  ["the same licence on the database, commercial use", but({ "licence.share_alike": true, "licence.share_alike_database": true })],
  ["nobody may be shown it yet", but({ "licence.use_classes": [] })],
  ["held", but({ "display.shown": false, "display.hold_reason": "held", "display.class": "withhold" })],
  ["behind terms, for own keys, with a rule on where it goes", but({ "display.class": "gated", "display.terms_gate": "terms-1", "display.audience": "own", "display.origin_restriction": "rule" })],
  ["one note of each kind and language", but({ notes: [NOTE, { ...NOTE, lang: "de" }, { ...NOTE, kind: "condition" }] })],
];

describe.skipIf(url === undefined)("0422 source facts", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "facts0422");
  type Query = <T>(sql: string, p?: unknown[]) => Promise<T[]>;

  /** Runs `fn` in a transaction rolled back after, the two sources registered. */
  const planted = async (fn: (q: Query, c: pg.PoolClient) => Promise<void>): Promise<void> => {
    const c = await t.pool.connect();
    try {
      await c.query("begin");
      for (const id of [ID, OTHER]) {
        await c.query(
          `insert into ingestor.sources (id, name, domain, provider, config_sha256, status, publisher, country, added_in, licence_id, attribution, schedule, registered_by)
           values ($1, $1, 'test', 'test', repeat('0', 64), 'enabled', 'test', 'DE', '0.1.0', 'x', 'x', '{}', 'test')`,
          [id],
        );
      }
      await fn(async <T>(sql: string, p: unknown[] = []) => (await c.query(sql, p)).rows as T[], c);
    } finally {
      await c.query("rollback");
      c.release();
    }
  };

  /** Runs one statement as `role` under `source`, inside a savepoint kept only when it succeeds. */
  const as = async (c: pg.PoolClient, role: string, source: string, sql: string, p: unknown[] = []): Promise<void> => {
    await c.query("savepoint s");
    try {
      await c.query("select set_config('viafrei.source_id', $1, true)", [source]);
      await c.query(`set local role ${role}`);
      await c.query(sql, p);
      await c.query("reset role");
    } catch (e) {
      await c.query("rollback to savepoint s");
      throw e;
    }
  };
  const register = (c: pg.PoolClient, facts: Json, source = ID): Promise<void> => as(c, "viafrei_ingestor", source, "select ingestor.register_source($1::jsonb)", [JSON.stringify(facts)]);
  const registerFeed = (c: pg.PoolClient): Promise<void> =>
    as(c, "viafrei_ingestor", "", "select ingestor.register_feed($1, 'Test source', 'stadt_teststadt', 'test_register_row', 'CC BY 4.0', 'Stadt Teststadt, CC BY 4.0, {Jahr}, bearbeitet', 604800, 30, true, '0123456789ab')", [ID]);
  const catalogue = (q: Query): Promise<Facts[]> => q<Facts>("select to_jsonb(c) - 'updated_at' - 'listed_at' as r from public.feed_catalog c where feed_key = $1", [ID]).then((x) => x.map((y) => y["r"] as Facts));
  const held = (q: Query): Promise<{ facts: Facts; config_sha256: string; config_commit: string | null; at: string }[]> =>
    q("select facts, config_sha256, config_commit, updated_at::text as at from public.source_facts where source_id = $1", [ID]);

  it("alone, shows nobody anything new: the table is empty and no view reads it", async () => {
    await planted(async (q) => {
      expect(await q("select count(*)::int n from public.source_facts")).toEqual([{ n: 0 }]);
      expect(await q("select r.ev_class::regclass::text v from pg_depend d join pg_rewrite r on r.oid = d.objid where d.classid = 'pg_rewrite'::regclass and d.refobjid = 'public.source_facts'::regclass")).toEqual([]);
    });
  });

  it("writes the catalogue row and the facts of the transaction's source, unknown keys too", async () => {
    await planted(async (q, c) => {
      await registerFeed(c);
      const [before] = await catalogue(q);
      expect(before).toMatchObject({ offer_url: null, published_by: "ingestor", registry_version: "0123456789ab" });
      await c.query("update public.feed_catalog set closed_at = now() where feed_key = $1", [ID]);
      const facts = but({ later: { any: ["thing"] }, "licence.later": 1 });
      await register(c, facts);
      expect(await catalogue(q)).toEqual([{ ...before, offer_url: "https://example.org/dataset" }]);
      expect(await held(q)).toEqual([{ facts, config_sha256: FACTS["config_sha256"], config_commit: FACTS["config_commit"], at: expect.any(String) as string }]);
      // a first registration, with no catalogue row before it, writes the same
      await c.query("delete from public.feed_catalog where feed_key = $1", [ID]);
      await register(c, facts);
      expect(await catalogue(q)).toEqual([{ ...before, offer_url: "https://example.org/dataset" }]);
    });
  });

  it("follows the config: a moved page, a page taken away, no spacing, a source switched off; the same facts again move nothing", async () => {
    await planted(async (q, c) => {
      await register(c, FACTS);
      const [first] = await held(q);
      await register(c, FACTS);
      expect(await held(q)).toEqual([first]);
      await register(c, but({ page: "https://example.org/moved", config_commit: "b".repeat(40) }));
      expect(await catalogue(q)).toMatchObject([{ offer_url: "https://example.org/moved" }]);
      const [second] = await held(q);
      expect(second).toMatchObject({ config_commit: "b".repeat(40), facts: { page: "https://example.org/moved" } });
      expect(second!.at > first!.at).toBe(true);
      await register(c, but({ page: null, min_interval_s: 0, enabled: false }));
      expect(await catalogue(q)).toMatchObject([{ offer_url: null, min_interval_s: null, enabled: false, closed_at: null }]);
    });
  });

  it("refuses facts that lack a key or hold a wrong value, by the key, and writes nothing", async () => {
    await planted(async (q, c) => {
      for (const [named, facts] of REFUSED) {
        await expect(register(c, facts), named).rejects.toMatchObject({ code: "22023", message: expect.stringContaining(named) as string });
      }
      await expect(as(c, "viafrei_ingestor", ID, "select ingestor.register_source(null)")).rejects.toMatchObject({ code: "22023" });
      expect([await catalogue(q), await held(q)]).toEqual([[], []]);
    });
  });

  it("takes each way a source may be licensed and shown", async () => {
    await planted(async (q, c) => {
      for (const [what, facts] of TAKEN) {
        await register(c, facts);
        expect(await held(q), what).toMatchObject([{ facts }]);
      }
    });
  });

  it("takes the transaction's own source alone, registered, and not another publisher's feed", async () => {
    await planted(async (q, c) => {
      const notMine = { code: "42501", message: expect.stringContaining("is not this transaction's source") as string };
      await expect(register(c, FACTS, OTHER)).rejects.toMatchObject(notMine);
      await expect(register(c, FACTS, "")).rejects.toMatchObject(notMine);
      await expect(register(c, but({ id: "vf0422_none" }), "vf0422_none")).rejects.toThrow(/is not a registered ingestor source/);
      for (const publisher of ["platform", null]) {
        await c.query(
          `insert into public.feed_catalog (feed_key, provider, display_name, licence_id, published_by) values ($1, 'theirs', 'Theirs', 'x', $2)
           on conflict (feed_key) do update set published_by = excluded.published_by`,
          [ID, publisher],
        );
        await expect(register(c, FACTS)).rejects.toMatchObject({ code: "42501", message: expect.stringContaining("belongs to another publisher") as string });
      }
      expect(await catalogue(q)).toMatchObject([{ display_name: "Theirs", offer_url: null }]);
      expect(await held(q)).toEqual([]);
    });
  });

  it("register_feed deletes the facts and leaves the page, so an ingestor that sends none is read by the register; give_feed deletes them too, and another source's stay", async () => {
    await planted(async (q, c) => {
      await register(c, { ...FACTS, id: OTHER }, OTHER);
      await register(c, FACTS);
      await registerFeed(c);
      expect(await held(q)).toEqual([]);
      expect(await catalogue(q)).toMatchObject([{ offer_url: "https://example.org/dataset", published_by: "ingestor" }]);
      await register(c, FACTS);
      await c.query("select ingestor.give_feed($1, 'platform')", [ID]);
      expect(await held(q)).toEqual([]);
      expect(await q("select source_id from public.source_facts")).toEqual([{ source_id: OTHER }]);
    });
  });

  it("the ingestor registers and reads, api_reader reads, and no other role does either; no role writes the table itself", async () => {
    await planted(async (q) => {
      expect(
        await q(
          `select r.rolname role, has_function_privilege(r.oid, 'ingestor.register_source(jsonb)', 'execute') run, has_table_privilege(r.oid, 'public.source_facts', 'select') read,
                  has_table_privilege(r.oid, 'public.source_facts', 'insert, update, delete, truncate') write
             from pg_roles r where (r.rolname like 'viafrei\\_%' or r.rolname in ('api_reader', 'api_access')) and not r.rolsuper
              and (has_function_privilege(r.oid, 'ingestor.register_source(jsonb)', 'execute')
                   or has_table_privilege(r.oid, 'public.source_facts', 'select, insert, update, delete, truncate')) order by 1`,
        ),
      ).toEqual([
        { role: "api_reader", run: false, read: true, write: false },
        { role: "viafrei_ingestor", run: true, read: true, write: false },
      ]);
    });
  });

  it("a run records the commit of its config when it starts, and does not change it", async () => {
    await planted(async (q, c) => {
      await as(c, "viafrei_ingestor", ID, "insert into ingestor.runs (source_id, status, config_commit) values ($1, 'running', $2)", [ID, "c".repeat(40)]);
      await as(c, "viafrei_ingestor", ID, "insert into ingestor.runs (source_id, status) values ($1, 'running')", [ID]);
      expect(await q("select config_commit from ingestor.runs where source_id = $1 order by id", [ID])).toEqual([{ config_commit: "c".repeat(40) }, { config_commit: null }]);
      await expect(as(c, "viafrei_ingestor", ID, "update ingestor.runs set config_commit = null")).rejects.toMatchObject({ code: "42501" });
    });
  });

  it("the tables the owner trigger guards take a feed no migration names, from its own source alone, and none of them has a check of the names left", async () => {
    await planted(async (q, c) => {
      await register(c, FACTS);
      const point = "ST_SetSRID(ST_MakePoint(9.17, 47.66), 4326)";
      const rows = [
        `insert into public.street_bays (source_feed, source_publisher, bay_id, external_id, kind, geom, first_seen_at, last_seen_at)
         values ('${ID}', 'test', 'vf0422:b1', 'b1', 'disabled', ${point}::geography, now(), now())`,
        `insert into public.street_bay_state (bay_id, state, message_at, last_seen_at, source_feed, source_publisher) values ('vf0422:b1', 'free', now(), now(), '${ID}', 'test')`,
        `insert into public.hh_roadworks (site_id, title, released, props, geom, content_hash, first_seen_at, last_seen_at, source_feed, source_publisher)
         values ('vf0422-site', 'Baustelle', true, '{}', ${point}, 'h1', now(), now(), '${ID}', 'test')`,
        `insert into public.hh_cameras (camera_id, location_label, geom, first_seen_at, last_seen_at, source_feed, source_publisher) values ('vf0422-cam', 'Kamera', ${point}, now(), now(), '${ID}', 'test')`,
      ];
      for (const row of rows) {
        await expect(as(c, "viafrei_ingestor", OTHER, row), row).rejects.toMatchObject({ code: "42501" });
        await as(c, "viafrei_ingestor", ID, row);
      }
      // every table with the trigger, not the four alone: a check that names feeds would need a migration for the next one
      expect(
        await q(
          `select k.conrelid::regclass::text t, k.conname from pg_constraint k where k.contype = 'c' and pg_get_constraintdef(k.oid) ~ 'source_feed = (ANY|'''')'
            and k.conrelid in (select tgrelid from pg_trigger where tgfoid = 'ingestor.guard_owner()'::regprocedure and tgparentid = 0)`,
        ),
      ).toEqual([]);
    });
  });
});
