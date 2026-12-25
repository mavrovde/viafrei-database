/**
 * 0427: the tables the ingestor may write, described as data, and the road events among them.
 *
 *  - every row of ingestor.target_tables is true of the catalogue: table, columns, unique key, rights held, guard (but the OpenStreetMap tables of 0447, whose owner is a Land), history;
 *  - every table of schema public the ingestor may write has a row, but the histories and what a trigger derives;
 *  - the ingestor writes road events, stretches, ticks and record types of its own source once the feed is its own, and nobody else's;
 *  - it deletes stretches through ingestor.clear_event_locations alone, those of its own events;
 *  - a new source needs facts that let everybody see it; the platform's writers run no new trigger;
 *  - the file applied again changes nothing.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { REPO } from "./helpers.js";
import { migratedSuite } from "./no-transaction-index.js";
import { changed, factsOf, HELD, registeredSource, type Facts, type Json } from "./source-facts-fixture.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0427 ingestor target tables", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0427 test did not run");
    });
  });
}

const FILE = readFileSync(join(REPO, "db", "migrations", "0427_ingestor_target_tables.sql"), "utf8");
const ID = "vf0427_new";
const OTHER = "vf0427_other";
const but = (changes: Readonly<Record<string, Json | undefined>>): Facts => changed(factsOf(ID), changes);

/** Tables of schema public the ingestor may write and no source may name: the histories, and the zones' pairs, which a trigger draws (0449). */
const NOT_TARGETS = [
  "public.hh_roadwork_versions",
  "public.lez_zone_overlaps",
  "public.lez_zone_versions",
  "public.opendata_roadwork_versions",
  "public.road_context_feature_versions",
];

/**
 * Targets without a guard of their owner (0447). It is the Land whose extract carries the row, not a feed, and every guard compares
 * the owner with the transaction's source; the rows are the ingestor's alone, and its config says which Land a source writes.
 */
const OWNED_BY_LAND = ["public.osm_addresses", "public.osm_pois", "public.osm_replication_state", "public.osm_speed_cameras", "public.osm_streets"];

/**
 * Tables of schema public whose rows name a feed and that no source may write, each with its reason. A new one is described in
 * ingestor.target_tables with its rights, or named here: so no feed waits for a release because of a table nobody thought of.
 */
const NOT_WRITTEN: Readonly<Record<string, string>> = {
  alarm_episodes: "the platform's alarms",
  charging_point_status_newest: "drawn by a trigger",
  charging_point_status_newest_delta: "drawn by a trigger",
  charging_status_runs: "drawn by a trigger",
  city_traffic_ticks: "the platform's history of city_traffic_state",
  db_facilities: "of a writer of its own (viafrei-ingestor #244)",
  db_station_boards: "read on request",
  energy_page_keys: "the pages of the site",
  energy_page_slug_history: "the pages of the site",
  energy_page_slugs: "the pages of the site",
  feed_catalog: "about the feeds themselves",
  feed_run_extents: "about the feeds themselves",
  feed_runs: "about the feeds themselves; ingestor.project_run writes it",
  feed_source_links: "about the feeds themselves",
  feeds: "about the feeds themselves",
  fuel_price_latest: "of a writer of its own (viafrei-ingestor #245)",
  fuel_stations: "of a writer of its own (viafrei-ingestor #245)",
  lez_feed_places: "written by migrations alone",
  parkapi_stray_latch: "the platform's own notes",
  parking_facility_refusals: "the platform's own notes",
  parking_sites: "drawn from the car parks",
  weather_warnings: "the ingestor keeps warnings in domains",
  weather_warnings_en: "the ingestor keeps warnings in domains",
};

type History = { table: string; owned: boolean; copied: string[]; hashed: Record<string, string> };
type Target = {
  table_name: string;
  written_with: string | null;
  owner_column: string | null;
  key_columns: string[] | null;
  unique_columns: string[] | null;
  reader_columns: string[];
  not_mapped: string[];
  withdrawn_column: string | null;
  rights: Record<string, string[]>;
  writer: string;
  licence_id: string | null;
  history: History | null;
};

/** Facts that allow less than the feed a delay table holds, one at a time. */
const STRICTER: readonly Record<string, Json>[] = [
  { "licence.id": "test_register_row" },
  { "display.shown": false, "display.hold_reason": "held" },
  { "display.audience": "own" },
  { "display.class": "withhold" },
  { "display.class": "consumer_only" },
  { "display.terms_gate": "terms-1" },
  { "display.origin_restriction": "x" },
  { "licence.no_redistribution": true },
  { "licence.consumer_answers_only": true },
];

/** Rulings on a source that say more than nothing: columns after excluded, and the values with it. */
const RULINGS: readonly [columns: string, values: string][] = [
  ["audience, display_class", "true, 'public', 'withhold'"],
  ["audience", "false, 'own'"],
  ["display_class", "false, 'consumer_only'"],
  ["terms_gate", "false, 'terms-1'"],
  ["origin_restriction", "false, 'x'"],
];

const EVENT = (feed: string, publication: string, id = 1): string =>
  `insert into public.road_events (id, feed_key, source_feed, source_id, publication_id, version, payload, geom) overriding system value
     values (${String(id)}, '${feed}', '${feed}', 'vf0427_register', '${publication}', 1, '{}', 'SRID=4326;POINT(9 50)')`;
const STRETCH = (feed: string, event = 1): string => `insert into public.road_event_locations (road_event_id, seq, source_feed) values (${String(event)}, 0, '${feed}')`;
const TICK = (feed: string): string =>
  `insert into public.road_event_ticks (observed_at, feed_key, source_id, publication_id, version, payload) values (now(), '${feed}', 'vf0427_register', 'p1', 1, '{}')`;
const TYPE = (feed: string): string =>
  `insert into public.road_event_record_types (feed_key, record_type, known, first_seen_at, last_seen_at, seen_count) values ('${feed}', 'Accident', true, now(), now(), 1)`;

describe.skipIf(url === undefined)("0427 ingestor target tables", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "targets0427");
  const q = async <T>(c: pg.PoolClient | pg.Pool, sql: string, p: unknown[] = []): Promise<T[]> => (await c.query(sql, p)).rows as T[];
  const targets = (): Promise<Target[]> => q<Target>(t.pool, "select * from ingestor.target_tables order by 1");

  /** Runs one statement as `role` under `source`, inside a savepoint kept only when it succeeds. */
  const as = async (c: pg.PoolClient, role: string, source: string, sql: string, p: unknown[] = []): Promise<unknown[]> => {
    await c.query("savepoint s");
    try {
      await c.query("select set_config('viafrei.source_id', $1, true)", [source]);
      await c.query(`set local role ${role}`);
      const r = await c.query<Record<string, unknown>>(sql, p);
      await c.query("reset role");
      return r.rows;
    } catch (e) {
      await c.query("rollback to savepoint s");
      throw e;
    }
  };
  const mine = (c: pg.PoolClient, sql: string, p: unknown[] = []): Promise<unknown[]> => as(c, "viafrei_ingestor", ID, sql, p);
  const register = (c: pg.PoolClient, facts: Facts): Promise<unknown[]> => as(c, "viafrei_ingestor", facts["id"] as string, "select ingestor.register_source($1::jsonb)", [JSON.stringify(facts)]);
  const refused = (word: string): object => ({ code: "42501", message: expect.stringContaining(word) as string });

  /** Two sources of the ingestor with open facts, in a transaction rolled back after. */
  const planted = (fn: (c: pg.PoolClient) => Promise<void>): Promise<void> =>
    t.planted(async (c) => {
      for (const id of [ID, OTHER]) {
        await registeredSource(c, id);
        await register(c, { ...factsOf(id) });
      }
      await fn(c);
    });

  it("each row names a table, columns and a unique key the catalogue has, and the history it copies into", async () => {
    const columns = new Map(
      (
        await q<{ r: string; c: string[] }>(
          t.pool,
          "select a.attrelid::regclass::text r, array_agg(a.attname::text) c from pg_attribute a join pg_class k on k.oid = a.attrelid where k.relnamespace = 'public'::regnamespace and a.attnum > 0 and not a.attisdropped group by 1",
        )
      ).map((x) => [`public.${x.r.replace(/^public\./, "")}`, new Set(x.c)]),
    );
    const unique = new Set(
      (
        await q<{ k: string }>(
          t.pool,
          `select i.indrelid::regclass::text || ' ' || (select string_agg(a.attname, ',' order by a.attname) from pg_attribute a where a.attrelid = i.indrelid and a.attnum = any (i.indkey)) k
             from pg_index i where i.indisunique and i.indpred is null and i.indexprs is null`,
        )
      ).map((x) => `public.${x.k.replace(/^public\./, "")}`),
    );
    const wrong: string[] = [];
    for (const x of await targets()) {
      const has = (table: string, named: readonly string[]): void => {
        for (const col of named) if (!(columns.get(table)?.has(col) ?? false)) wrong.push(`${table} has no column ${col}`);
      };
      if (!columns.has(x.table_name)) wrong.push(`${x.table_name} is no table`);
      const own = [x.owner_column, x.withdrawn_column].filter((c) => c !== null);
      has(x.table_name, [...own, ...(x.key_columns ?? []), ...(x.unique_columns ?? []), ...x.reader_columns, ...x.not_mapped]);
      if (x.unique_columns !== null && !unique.has(`${x.table_name} ${[...x.unique_columns].sort().join(",")}`)) wrong.push(`${x.table_name}: no unique index on ${x.unique_columns.join(", ")}`);
      const both = x.not_mapped.filter((c) => [...(x.key_columns ?? []), x.owner_column].includes(c));
      if (both.length > 0) wrong.push(`${x.table_name}: ${both.join(", ")} is a key and not mapped`);
      if (x.history !== null) {
        has(x.table_name, [...Object.values(x.history.hashed), ...x.history.copied]);
        has(x.history.table, [...x.history.copied, "content_hash", ...(x.history.owned ? [x.owner_column ?? ""] : [])]);
      }
    }
    expect(wrong).toEqual([]);
  });

  it("each row's rights are held, the table's own exactly, and the guard of its owner stands", async () => {
    const wrong: string[] = [];
    const unguarded: Target[] = [];
    for (const x of await targets()) {
      for (const [table, rights] of Object.entries(x.rights)) {
        const held = (await q<{ p: string }>(t.pool, "select lower(p) p from unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE']) with ordinality u(p, o) where has_table_privilege('viafrei_ingestor', $1, p) order by o", [table])).map((r) => r.p);
        const ok = table === x.table_name ? held.join() === rights.join() : rights.every((r) => held.includes(r));
        if (!ok) wrong.push(`${x.table_name}: ${table} is held ${held.join()}, not ${rights.join()}`);
      }
      if (x.rights[x.table_name]?.join() === "select") continue;
      const guarded = await q(
        t.pool,
        `select 1 from pg_class c where c.oid = $1::regclass and (c.relrowsecurity
            or exists (select from pg_trigger g where g.tgrelid = c.oid and g.tgenabled = 'O' and g.tgname in (c.relname || '_ingestor_owner', c.relname || '_ingestor_feed')))`,
        [x.table_name],
      );
      if (guarded.length === 0) unguarded.push(x);
    }
    expect(wrong).toEqual([]);
    expect(unguarded.map((x) => [x.table_name, x.owner_column])).toEqual(OWNED_BY_LAND.map((table) => [table, "land"]));
  });

  it("every table of schema public the ingestor may write is described", async () => {
    const writes = await q<{ r: string }>(
      t.pool,
      `select 'public.' || c.relname r from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and not c.relispartition
          and has_table_privilege('viafrei_ingestor', c.oid, 'insert') order by 1`,
    );
    const described = (await targets()).map((x) => x.table_name).filter((n) => n !== "public.charging_feed_register");
    expect(writes.map((x) => x.r)).toEqual([...described, ...NOT_TARGETS].sort());
  });

  it("every table whose rows name a feed is described, written beside a target, or named with the reason why no source writes it", async () => {
    const named = await q<{ r: string }>(
      t.pool,
      `select distinct c.relname r from pg_class c join pg_attribute a on a.attrelid = c.oid where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
          and not c.relispartition and a.attname in ('source_feed', 'feed_key') and not a.attisdropped order by 1`,
    );
    const known = new Set([...(await targets()).map((x) => x.table_name), ...NOT_TARGETS].map((x) => x.replace("public.", "")));
    expect(named.map((x) => x.r).filter((r) => !known.has(r))).toEqual(Object.keys(NOT_WRITTEN).sort());
  });

  it("the ingestor reads the rows and writes none", async () => {
    expect(await q(t.pool, "select p from unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p where has_table_privilege('viafrei_ingestor', 'ingestor.target_tables', p)")).toEqual([{ p: "SELECT" }]);
  });

  it("the ingestor writes a road event with its stretches, tick and record type under its own source, and an event of another feed not at all", async () => {
    await planted(async (c) => {
      for (const sql of [EVENT(ID, "p1"), STRETCH(ID), TICK(ID), TYPE(ID)]) {
        await expect(as(c, "viafrei_ingestor", OTHER, sql), sql).rejects.toMatchObject({ code: "42501" });
        await mine(c, sql);
      }
      await c.query(EVENT("vf_platform", "p2", 2));
      await expect(mine(c, STRETCH(ID, 2))).rejects.toMatchObject(refused("guard_event_location"));
      await expect(mine(c, STRETCH(OTHER).replace(", 0,", ", 1,"))).rejects.toMatchObject(refused("guard_event_location"));
      await expect(mine(c, "update public.road_events set version = 2 where id = 2")).rejects.toMatchObject({ code: "42501" });
      await expect(mine(c, EVENT(ID, "p3", 3).replace(`'${ID}', '${ID}'`, `'${ID}', '${OTHER}'`))).rejects.toMatchObject(refused("guard_owner"));
      // the tick is read by its event: another feed's event, or none, takes no tick, whatever the row names
      for (const p of ["p2", "p-unknown"]) await expect(mine(c, TICK(ID).replace("'p1'", `'${p}'`)), p).rejects.toMatchObject(refused("guard_event_tick"));
      await expect(mine(c, TICK(OTHER).replace("now()", "now() + interval '1 s'"))).rejects.toMatchObject(refused("guard_event_tick"));
      await expect(mine(c, "update public.road_event_ticks set version = 2")).rejects.toMatchObject({ code: "42501" });
      // an event two feeds carry: the upsert leaves the other feed's row alone
      const upsert = (p: string, id: number): string => `${EVENT(ID, p, id)} on conflict (source_id, publication_id) do update set version = 2 where road_events.feed_key = excluded.feed_key returning version`;
      expect(await mine(c, upsert("p2", 4))).toEqual([]);
      expect(await mine(c, upsert("p1", 5))).toEqual([{ version: 2 }]);
      // the platform's feed again: nothing of it is the ingestor's
      await c.query("select ingestor.give_feed($1, 'platform')", [ID]);
      for (const sql of [EVENT(ID, "p6", 6), STRETCH(ID).replace(", 0,", ", 2,"), TICK(ID).replace("now()", "now() + interval '2 s'"), TYPE(ID).replace("Accident", "Roadworks")]) {
        await expect(mine(c, sql), sql).rejects.toMatchObject({ code: "42501" });
      }
    });
  });

  it("a feed of the platform is written by the ingestor once it is taken, its old event too", async () => {
    await planted(async (c) => {
      await registeredSource(c, "vf0427_taken");
      await c.query("insert into public.feed_catalog (feed_key, provider, display_name, licence_id, published_by) values ('vf0427_taken', 't', 'T', 'x', 'platform')");
      await c.query(EVENT("vf0427_taken", "p1"));
      const write = (): Promise<unknown[]> => as(c, "viafrei_ingestor", "vf0427_taken", "update public.road_events set version = 2, last_seen_at = now() where id = 1 returning version");
      await expect(write()).rejects.toMatchObject(refused("guard_owner"));
      await c.query("select ingestor.take_feed('vf0427_taken', 'vf0427_taken')");
      await register(c, changed(factsOf("vf0427_taken"), {}));
      expect(await write()).toEqual([{ version: 2 }]);
    });
  });

  it("stretches are deleted through the function alone, of the source's own events alone", async () => {
    await planted(async (c) => {
      await mine(c, EVENT(ID, "p1"));
      await mine(c, STRETCH(ID));
      await c.query(EVENT("vf_platform", "p2", 2));
      await c.query(STRETCH("vf_platform", 2));
      await expect(mine(c, "delete from public.road_event_locations")).rejects.toMatchObject({ code: "42501" });
      const clear = "select ingestor.clear_event_locations($1::bigint[])::int n";
      await expect(mine(c, clear, [[1, 2]])).rejects.toMatchObject(refused("event 2 is not of this transaction's source"));
      await expect(as(c, "viafrei_ingestor", "vf_platform", clear, [[2]])).rejects.toMatchObject(refused("is not the ingestor's"));
      await expect(as(c, "viafrei_ingestor", "", clear, [[1]])).rejects.toMatchObject(refused("is not the ingestor's"));
      expect(await mine(c, clear, [[1]])).toEqual([{ n: 1 }]);
      expect(await q(c, "select road_event_id::int e from public.road_event_locations")).toEqual([{ e: 2 }]);
      const run = await q<{ r: string }>(c, "select rolname r from pg_roles where not rolsuper and rolname !~ '^pg_' and has_function_privilege(oid, 'ingestor.clear_event_locations(bigint[])', 'execute') order by 1");
      expect(run).toEqual([{ r: "viafrei_ingestor" }]);
    });
  });

  it("a new source shows a road event or a place only with facts that allow it, and loses its open rows when held back", async () => {
    await planted(async (c) => {
      const place = `insert into public.road_context_features (source_feed, source_publisher, feature_id, kind, variant, name, props, geom, anchor, content_hash, first_seen_at, last_seen_at)
        values ('${ID}', 'test', 'f1', 'bike_pump', 'plain', 'x', '{}', 'SRID=4326;POINT(9 50)', 'SRID=4326;POINT(9 50)', 'h', now(), now())`;
      const rows: readonly [string, string][] = [["road_events", EVENT(ID, "p1")], ["road_context_features", place]];
      for (const [table, sql] of rows) {
        for (const changes of [HELD[0]?.[1] ?? {}, { "licence.share_alike": true, "licence.share_alike_database": true }, { "licence.use_classes": [] }]) {
          await register(c, but(changes));
          await expect(mine(c, sql), `${table} ${JSON.stringify(changes)}`).rejects.toMatchObject(refused("ingestor.guard_shown"));
        }
        await register(c, but({}));
        await mine(c, sql);
        for (const [what, changes] of HELD) {
          await register(c, but(changes));
          expect(await q(c, `select 1 from public.${table} where source_feed = $1 and closed_at is null`, [ID]), `${table} ${what}`).toEqual([]);
          await register(c, but({}));
          await mine(c, `update public.${table} set closed_at = null where source_feed = '${ID}'`);
        }
      }
      // the platform writes a feed without facts as before
      await c.query(place.replace(ID, "vf_platform"));
      await c.query(EVENT("vf_platform", "p2", 2));
    });
  });

  it("the platform's writers run none of the new triggers", async () => {
    const all = await q<{ g: string; w: string | null }>(
      t.pool,
      `select g.tgname g, pg_get_expr(g.tgqual, g.tgrelid) w from pg_trigger g where g.tgparentid = 0
          and (g.tgname ~ '^(road_event\\w*|(\\w+_)?transit_delays)_ingestor_(owner|feed)$' or g.tgname in ('road_events_shown', 'road_context_features_shown')) order by 1`,
    );
    expect(all.map((x) => x.g)).toEqual([
      "connect_transit_delays_ingestor_feed",
      "road_context_features_shown",
      "road_event_locations_ingestor_owner",
      "road_event_record_types_ingestor_owner",
      "road_event_ticks_ingestor_owner",
      "road_events_ingestor_feed",
      "road_events_ingestor_owner",
      "road_events_shown",
      "transit_delays_ingestor_feed",
      "vbb_transit_delays_ingestor_feed",
      "vrn_transit_delays_ingestor_feed",
    ]);
    for (const x of all) expect(x.w, x.g).toMatch(/CURRENT_USER = 'viafrei_ingestor'/);
  });

  it("a delay table takes its one feed once it is handed over, or a source of its licence whose facts allow no less than readers give, and none without facts", async () => {
    const held = (await targets()).filter((x) => x.writer === "delays").map((x) => [x.table_name, x.licence_id ?? ""] as const);
    expect(held.map(([table]) => table)).toEqual(["public.connect_transit_delays", "public.transit_delays", "public.vbb_transit_delays", "public.vrn_transit_delays"]);
    await planted(async (c) => {
      for (const [table, feed] of held) {
        const row = `insert into ${table} (observed_at, feed_ts, trip_id, schedule_relationship, source) values (now(), now(), 't', 'SCHEDULED', '${feed}')`;
        const classes = (await q<{ u: string[] }>(c, "select use_classes u from public.source_register where source_id = $1", [feed]))[0]!.u;
        const with_ = (changes: Record<string, Json>): Facts => changed(factsOf(OTHER), { "licence.id": feed, "licence.use_classes": classes, ...changes });
        const write = async (changes: Record<string, Json>): Promise<unknown> => {
          await register(c, with_(changes));
          return as(c, "viafrei_ingestor", OTHER, row);
        };
        // share-alike is the licence's own, and the table credits it: DELFI's gives no commercial use either
        await write({ "licence.share_alike": !classes.includes("commercial") });
        for (const changes of STRICTER) await expect(write(changes), `${table} ${JSON.stringify(changes)}`).rejects.toMatchObject(refused("guard_delay_feed"));
        for (const u of classes) await expect(write({ "licence.use_classes": classes.filter((x) => x !== u) }), `${table} without ${u}`).rejects.toMatchObject(refused("guard_delay_feed"));
        await write({});
        await c.query("delete from public.source_facts where source_id = $1", [OTHER]);
        await expect(as(c, "viafrei_ingestor", OTHER, row), table).rejects.toMatchObject(refused("guard_delay_feed"));

        // open facts, and a ruling on the source that the feed does not have
        for (const [columns, values] of RULINGS) {
          await write({});
          await c.query(`insert into public.source_rules (priority, pattern, excluded, ${columns}) values (0, '^${OTHER}$', ${values})`);
          await expect(as(c, "viafrei_ingestor", OTHER, row), `${table} ruled ${values}`).rejects.toMatchObject(refused("guard_delay_feed"));
          await c.query("delete from public.source_rules where priority = 0");
        }

        // what the feed's own ruling and row say, the source may say too, and be ruled the same
        await c.query("update public.source_register set no_redistribution = true, consumer_answers_only = true where source_id = $1", [feed]);
        await c.query("insert into public.source_rules (priority, pattern, excluded, audience, display_class, terms_gate, origin_restriction) values (0, '^(' || $1 || '|' || $2 || ')$', false, 'own', 'gated', 'terms-1', 'x')", [feed, OTHER]);
        await write({ "licence.no_redistribution": true, "licence.consumer_answers_only": true, "display.audience": "own", "display.class": "gated", "display.terms_gate": "terms-1", "display.origin_restriction": "x" });
        await c.query("delete from public.source_rules where priority = 0");

        // the feed itself, first the platform's, then handed over: its readers ask its own rule
        await expect(as(c, "viafrei_ingestor", feed, row), table).rejects.toMatchObject(refused("is not the ingestor's"));
        await registeredSource(c, feed);
        await c.query("insert into public.feed_catalog (feed_key, provider, display_name, licence_id, published_by) values ($1, 't', 'T', 'x', 'ingestor')", [feed]);
        await as(c, "viafrei_ingestor", feed, row);
        await register(c, changed(factsOf(feed), { "display.shown": false, "display.hold_reason": "held" }));
        await expect(as(c, "viafrei_ingestor", feed, row), table).rejects.toMatchObject(refused("is held back"));
      }
    });
  });

  it("run first over a table with rows, the feeds in it pass without facts until these hold them back; run again, the file changes nothing", async () => {
    await planted(async (c) => {
      await c.query("drop trigger road_events_shown on public.road_events");
      await c.query(EVENT("vf0427_old", "p1"));
      await c.query(FILE);
      await registeredSource(c, "vf0427_old");
      await c.query("insert into public.feed_catalog (feed_key, provider, display_name, licence_id, published_by) values ('vf0427_old', 't', 'T', 'x', 'ingestor')");
      const write = (): Promise<unknown[]> => as(c, "viafrei_ingestor", "vf0427_old", "update public.road_events set last_seen_at = now(), closed_at = null where id = 1");
      await write();
      await register(c, changed(factsOf("vf0427_old"), { "display.shown": false, "display.hold_reason": "held" }));
      await expect(write()).rejects.toMatchObject(refused("ingestor.guard_shown"));

      const state = (): Promise<unknown[]> =>
        q(
          c,
          `select 'trigger' k, pg_get_triggerdef(oid) v from pg_trigger where not tgisinternal and tgparentid = 0
           union all select 'right', oid::regclass || ' ' || coalesce(relacl::text, '') from pg_class where relnamespace in ('public'::regnamespace, 'ingestor'::regnamespace)
           union all select 'row', to_jsonb(x)::text from ingestor.target_tables x order by 1, 2`,
        );
      const before = await state();
      // a feed whose rows came since is not let pass by the second run
      await c.query(EVENT("vf0427_since", "p2", 2));
      await c.query(FILE);
      expect(await state()).toEqual(before);
    });
  });
});
