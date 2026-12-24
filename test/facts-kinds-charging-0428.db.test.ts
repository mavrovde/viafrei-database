/**
 * 0428: a source with a new kind of place and a new charging feed are registered, written and read without a migration.
 *
 *  - facts.kinds and facts.charging are checked by their form and stored; a source that sends neither is registered as before;
 *  - the charging row is the source's own; a row of the platform, or of the other role, is refused;
 *  - what the facts leave out stays as it is; a status feed finds its site feed at the next registration;
 *  - a source is stored whatever its facts say, and a reader that goes by the rules shows it to nobody its facts leave out: the stricter of both wins;
 *  - the old function is called by the new one alone; the file applied again changes nothing.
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
import { changed, factsOf, HELD, type Facts, type Json } from "./source-facts-fixture.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0428 kinds and charging in the facts", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0428 test did not run");
    });
  });
}

const FILE = readFileSync(join(REPO, "db", "migrations", "0428_facts_kinds_and_charging.sql"), "utf8");
const PLACES = "vf0428_places";
const SITES = "vf0428_new_stat";
const STATUS = "vf0428_new_dyn";
const KIND: Json = { kind: "bike_pump", names: { de: "Luftpumpe", en: "Air pump" } };
const but = (id: string, changes: Readonly<Record<string, Json | undefined>> = {}): Facts => changed(factsOf(id), changes);

/** Facts that are refused, each with the word that names its fault. */
const REFUSED: readonly [word: string, changes: Record<string, Json>][] = [
  ["kinds is no list", { kinds: null }],
  ["kinds is no list", { kinds: { bike_pump: "x" } }],
  ["without a kind or without names", { kinds: ["bike_pump"] }],
  ["without a kind or without names", { kinds: [{ kind: "Bike pump", names: { de: "x" } }] }],
  ["without a kind or without names", { kinds: [{ kind: "bike_pump" }] }],
  ["without a kind or without names", { kinds: [{ kind: "bike_pump", names: {} }] }],
  ["without a two-letter language", { kinds: [{ kind: "bike_pump", names: { deu: "x" } }] }],
  ["without a two-letter language", { kinds: [{ kind: "bike_pump", names: { de: " " } }] }],
  ["without a two-letter language", { kinds: [{ kind: "bike_pump", names: { de: "x", en: null } }] }],
  ["one kind twice", { kinds: [KIND, KIND] }],
  ["charging is no object", { charging: "site" }],
  ["charging is no object", { charging: null }],
  ["neither site nor status", { charging: {} }],
  ["neither site nor status", { charging: { role: "both" } }],
  ["a key its role does not have", { charging: { role: "site", points_from: null } }],
  ["a key its role does not have", { charging: { role: "status", site_rank: 80 } }],
  ["points_from is no feed key", { charging: { role: "status", points_from: "A feed" } }],
  ["points_from is no feed key", { charging: { role: "status", points_from: 1 } }],
  ["a number out of its range", { charging: { role: "site", site_rank: 90 } }],
  ["a number out of its range", { charging: { role: "site", site_rank: 0 } }],
  ["a number out of its range", { charging: { role: "site", site_rank: "80" } }],
  ["a number out of its range", { charging: { role: "status", stale_after_s: null } }],
  ["a number out of its range", { charging: { role: "status", statement_max_age_s: 1.5 } }],
];

describe.skipIf(url === undefined)("0428 kinds and charging in the facts", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "kinds0428");
  const q = async <T = unknown>(c: pg.PoolClient, sql: string, p: unknown[] = []): Promise<T[]> => (await c.query(sql, p)).rows as T[];

  /** Runs one statement as `role` under `source`, inside a savepoint kept only when it succeeds. */
  const as = async <T = unknown>(c: pg.PoolClient, role: string, source: string, sql: string, p: unknown[] = []): Promise<T[]> => {
    await c.query("savepoint s");
    try {
      await c.query("select set_config('viafrei.source_id', $1, true)", [source]);
      await c.query(`set local role ${role}`);
      const r = await c.query(sql, p);
      await c.query("reset role");
      return r.rows as T[];
    } catch (e) {
      await c.query("rollback to savepoint s");
      throw e;
    }
  };

  /** What the ingestor does before a source's first run, in its own role. */
  const register = async (c: pg.PoolClient, facts: Facts): Promise<void> => {
    const id = facts["id"] as string;
    await as(
      c,
      "viafrei_ingestor",
      id,
      `insert into ingestor.sources (id, name, domain, provider, config_sha256, status, publisher, country, added_in, licence_id, attribution, schedule, registered_by)
       values ($1, $1, 'test', 'test', repeat('0', 64), 'enabled', 'test', 'DE', '0.1.0', 'x', 'x', '{}', 'test') on conflict (id) do nothing`,
      [id],
    );
    await as(c, "viafrei_ingestor", id, "select ingestor.register_source($1::jsonb)", [JSON.stringify(facts)]);
  };
  const row = async (c: pg.PoolClient, id: string): Promise<unknown> =>
    (
      await q(
        c,
        "select source_id, role, site_rank rank, twin_radius_m twin, stale_after_s stale, statement_max_age_s statement, frozen_after_s frozen, points_from, writer from public.charging_feed_register where feed_key = $1",
        [id],
      )
    )[0];

  it("a source with a kind no migration names is registered, written and read by its name in the reader's language", async () => {
    await t.planted(async (c) => {
      await register(c, but(PLACES, { kinds: [KIND] }));
      await as(
        c,
        "viafrei_ingestor",
        PLACES,
        `insert into public.road_context_features (source_feed, source_publisher, feature_id, kind, variant, name, props, geom, anchor, content_hash, first_seen_at, last_seen_at)
         values ('${PLACES}', 'Stadt Teststadt', 'p1', 'bike_pump', 'plain', 'Rathaus', '{}', 'SRID=4326;POINT(9 50)', 'SRID=4326;POINT(9 50)', 'h', now(), now())`,
      );
      const read = (lang: string): Promise<unknown[]> =>
        as(
          c,
          "api_reader",
          "",
          `select w.name, k.value -> 'names' ->> $1 as kind_name
             from public.road_context_features w
             join public.source_facts f on f.source_id = w.source_feed
             cross join lateral jsonb_array_elements(f.facts -> 'kinds') k
            where w.closed_at is null and w.answerable and k.value ->> 'kind' = w.kind and k.value -> 'names' ? $1`,
          [lang],
        );
      expect(await read("de")).toEqual([{ name: "Rathaus", kind_name: "Luftpumpe" }]);
      expect(await read("en")).toEqual([{ name: "Rathaus", kind_name: "Air pump" }]);
      expect(await read("tr")).toEqual([]);
    });
  });

  it("a new charging feed and its status feed are registered, written and read, in an order that rank and key give", async () => {
    await t.planted(async (c) => {
      await register(c, but(SITES, { charging: { role: "site" } }));
      await register(c, but("vf0428_a_stat", { charging: { role: "site" } }));
      await register(c, but(STATUS, { charging: { role: "status", points_from: SITES } }));
      expect(await row(c, SITES)).toEqual({ source_id: SITES, role: "site", rank: 89, twin: null, stale: null, statement: null, frozen: null, points_from: null, writer: "ingestor" });
      expect(await row(c, STATUS)).toEqual({ source_id: STATUS, role: "status", rank: null, twin: null, stale: 2700, statement: 1800, frozen: 86400, points_from: SITES, writer: "ingestor" });

      const at = "st_setsrid(st_makepoint(9, 49), 4326)::geography";
      await as(c, "viafrei_ingestor", SITES, `insert into public.charging_sites (source_feed, site_id, name, geom) values ('${SITES}', 's1', 'Ladepark', ${at})`);
      await as(c, "viafrei_ingestor", SITES, `insert into public.charging_points (source_feed, point_key, site_id, evse_id, geom) values ('${SITES}', 'p1', 's1', 'DE*VFT*E1', ${at})`);
      await as(
        c,
        "viafrei_ingestor",
        STATUS,
        `insert into public.charging_point_status (evse_id, observed_at, source_feed, status, exchange_protocol, raw) values ('DE*VFT*E1', now(), '${STATUS}', 'AVAILABLE', 'snapshotPull', '{}')`,
      );
      await as(c, "viafrei_ingestor", SITES, "insert into public.feed_runs (feed_key, status, items_seen, started_at, finished_at) values ($1, 'ok', 1, now(), now())", [SITES]);
      expect(
        await as(
          c,
          "api_reader",
          "",
          `select s.name, n.status from public.charging_feed_register r
             join public.charging_points p on p.source_feed = r.points_from
             join public.charging_sites s on s.source_feed = p.source_feed and s.site_id = p.site_id
             join public.charging_point_status_newest n on n.source_feed = r.feed_key and n.evse_id = p.evse_id
            where r.role = 'status' and r.feed_key = '${STATUS}'`,
        ),
      ).toEqual([{ name: "Ladepark", status: "AVAILABLE" }]);
      const order = await as<{ k: string }>(c, "api_reader", "", "select feed_key k from public.charging_feed_register where role = 'site' and site_rank >= 89 order by site_rank, feed_key");
      expect(order.map((x) => x.k)).toEqual(["vf0428_a_stat", SITES, "bnetza_lsr"]);
    });
  });

  it("refuses each fault by its name and writes nothing", async () => {
    await t.planted(async (c) => {
      for (const [word, changes] of REFUSED) {
        await expect(register(c, but(PLACES, changes)), JSON.stringify(changes)).rejects.toMatchObject({ code: "22023", message: expect.stringContaining(word) as string });
      }
      expect([await q(c, "select 1 from public.source_facts"), await q(c, "select 1 from public.feed_catalog where feed_key = $1", [PLACES]), await row(c, PLACES)]).toEqual([[], [], undefined]);
      await register(c, but(PLACES, { kinds: [] }));
      await expect(register(c, but(PLACES, { version: 2 }))).rejects.toMatchObject({ code: "22023", message: expect.stringContaining("no valid version") as string });
    });
  });

  it("what the facts leave out stays as it is, and what they name is written; without charging the row is left alone", async () => {
    await t.planted(async (c) => {
      await c.query("insert into public.charging_feed_register (feed_key, source_id, role, site_rank, twin_radius_m, writer) values ($1, 'theirs', 'site', 55, 40, 'ingestor')", [SITES]);
      const site = { source_id: "theirs", role: "site", rank: 55, twin: 40, stale: null, statement: null, frozen: null, points_from: null, writer: "ingestor" };
      await register(c, but(SITES));
      expect(await row(c, SITES)).toEqual(site);
      await register(c, but(SITES, { charging: { role: "site" } }));
      expect(await row(c, SITES)).toEqual(site);
      await register(c, but(SITES, { charging: { role: "site", site_rank: 80 } }));
      expect(await row(c, SITES)).toEqual({ ...site, rank: 80 });
      const place = (): Promise<unknown[]> => q(c, "select ctid from public.charging_feed_register where feed_key = $1", [SITES]);
      const before = await place();
      await register(c, but(SITES, { charging: { role: "site", site_rank: 80 } }));
      expect(await place()).toEqual(before);

      const status = (charging: Record<string, Json>): Promise<void> => register(c, but(STATUS, { charging: { role: "status", ...charging } }));
      await status({ points_from: "vf0428_later_stat", stale_after_s: 600, statement_max_age_s: 300, frozen_after_s: null });
      const held = { source_id: STATUS, role: "status", rank: null, twin: null, stale: 600, statement: 300, frozen: null, points_from: null, writer: "ingestor" };
      expect(await row(c, STATUS)).toEqual(held);
      await register(c, but("vf0428_later_stat", { charging: { role: "site" } }));
      await status({ points_from: "vf0428_later_stat" });
      expect(await row(c, STATUS)).toEqual({ ...held, points_from: "vf0428_later_stat" });
      await status({ frozen_after_s: 60 });
      expect(await row(c, STATUS)).toEqual({ ...held, frozen: 60, points_from: "vf0428_later_stat" });
      await status({ points_from: null });
      expect(await row(c, STATUS)).toEqual({ ...held, frozen: 60 });
      // a status feed speaks for a site feed, never for another status feed
      await status({ points_from: STATUS });
      expect(await row(c, STATUS)).toEqual({ ...held, frozen: 60 });
    });
  });

  it("refuses a feed the platform writes and a feed of the other role", async () => {
    await t.planted(async (c) => {
      const before = await row(c, "bnetza_lsr");
      await expect(register(c, but("bnetza_lsr", { charging: { role: "site", site_rank: 1 } }))).rejects.toMatchObject({ code: "42501", message: expect.stringContaining("is written by app") as string });
      expect(await row(c, "bnetza_lsr")).toEqual(before);
      await register(c, but(SITES, { charging: { role: "site" } }));
      await expect(register(c, but(SITES, { charging: { role: "status" } }))).rejects.toMatchObject({ code: "22023", message: expect.stringContaining("is a site feed") as string });
    });
  });

  /** Who sees a feed by the rules, as viafrei-api 2.22.0 asks them (sourceRuled and sourceCTE): the use classes, or why nobody does. */
  const seenBy = async (c: pg.PoolClient, feed: string): Promise<string> => {
    const [r] = await as<{ ruled: boolean; own: boolean; classes: string[] }>(
      c,
      "api_reader",
      "",
      `select coalesce(not coalesce(k.excluded, false) and coalesce(k.display_class, 'open') <> 'withhold', true) ruled, coalesce(k.audience, 'public') <> 'public' own,
              case when coalesce(k.display_class, 'open') = 'open' then coalesce(g.use_classes, '{}')
                   else array(select u.u from unnest(coalesce(g.use_classes, '{}')) u(u) where u.u = 'consumer') end classes
         from public.contract_sources s
         left join public.source_register g on g.source_id = s.register_id
         left join lateral (select * from public.contract_source_rules k where s.source_ref ~ k.pattern order by k.priority limit 1) k on true
        where s.source_ref = $1`,
      [feed],
    );
    if (r === undefined || !r.ruled) return "nobody";
    return `${r.own ? "own keys: " : ""}${r.classes.join()}`;
  };
  const rules = (c: pg.PoolClient): Promise<unknown[]> => q(c, "select pattern from public.source_rules where priority < 0 order by priority");
  /** A register row every use class may have, that a config names as its credit. */
  const OPEN_ROW = "insert into public.source_register (source_id, attribution_text, source_url, licence_label, share_alike, share_alike_database, use_classes, consumer_answers_only, no_redistribution, register_version) values ('test_register_row', 't', 'https://example.org', 'CC BY 4.0', false, false, '{consumer,non_commercial,commercial}', false, false, '2026-12-23')";
  const ALL = "consumer,non_commercial,commercial";

  /** A row of `feed` for each family of tables whose readers go by the rules; the others the ingestor writes have the trigger <table>_shown. */
  const FAMILIES: Readonly<Record<string, (feed: string) => string>> = {
    charging_sites: (f) => `(source_feed, site_id, name, geom) values ('${f}', 's1', 'x', 'SRID=4326;POINT(9 50)')`,
    parking_facilities: (f) => `(source_feed, external_id, kind, geom, attribution_id) values ('${f}', 's1', 'car_park', 'SRID=4326;POINT(9 50)', 'x')`,
    speed_enforcement: (f) => `(source_feed, source_publisher, external_id, attribution_id, kind, ags) values ('${f}', 'x', 's1', 'x', 'fixed', '06413000')`,
    hydrogen_stations: (f) => `(source_feed, external_id, geom, refill, attribution_id) values ('${f}', 's1', 'SRID=4326;POINT(9 50)', '[{}]', 'test_register_row')`,
    opendata_roadworks: (f) =>
      `(source_feed, source_publisher, site_id, kind, title, props, geom, anchor, content_hash, first_seen_at, last_seen_at)
       values ('${f}', 'x', 's1', 'roadworks', 'x', '{}', 'SRID=4326;POINT(9 50)', 'SRID=4326;POINT(9 50)', 'h', now(), now())`,
  };
  /** Facts that allow less than an open register row, and who sees the source then. */
  const LESS: readonly [seen: string, changes: Record<string, Json>][] = [
    ...HELD.map(([what, changes]): [string, Record<string, Json>] => [what === "own keys only" ? `own keys: ${ALL}` : "nobody", changes]),
    ["nobody", { "licence.use_classes": [] }],
    ["nobody", { "licence.use_classes": ["non_commercial"] }],
    ["nobody", { "display.origin_restriction": "a_code_no_reader_knows" }],
    ["consumer", { "licence.use_classes": ["consumer"] }],
    ["consumer", { "licence.consumer_answers_only": true }],
    ["consumer", { "licence.no_redistribution": true }],
    ["consumer", { "display.class": "consumer_only" }],
  ];

  it("a source no ruling names is stored and shown to nobody its facts leave out, from its first registration on, whichever table it writes", async () => {
    for (const [seen, changes] of [...LESS, [ALL, {}] as const]) {
      await t.planted(async (c) => {
        await c.query(OPEN_ROW);
        await register(c, but("vf0428_source", changes));
        expect(await seenBy(c, "vf0428_source"), JSON.stringify(changes)).toBe(seen);
        expect(await rules(c), JSON.stringify(changes)).toHaveLength(seen === ALL ? 0 : 1);
      });
    }
    for (const [table, row] of Object.entries(FAMILIES)) {
      await t.planted(async (c) => {
        const facts = (changes: Record<string, Json> = {}): Facts => but("vf0428_source", { ...(table === "charging_sites" ? { charging: { role: "site" } } : {}), ...changes });
        // a table's rows as viafrei-api 2.22.0 takes them (ruledFamilies)
        const read = (): Promise<{ n: number }[]> =>
          as(
            c,
            "api_reader",
            "",
            `select count(*)::int n from public.${table} x where x.source_feed = 'vf0428_source'
                and coalesce((select not coalesce(k.excluded, false) and coalesce(k.display_class, 'open') <> 'withhold' and coalesce(k.audience, 'public') = 'public'
                                from public.contract_source_rules k where x.source_feed ~ k.pattern order by k.priority limit 1), true)`,
          );
        await register(c, facts({ "display.shown": false, "display.hold_reason": "held" }));
        await as(c, "viafrei_ingestor", "vf0428_source", `insert into public.${table} ${row("vf0428_source")}`);
        expect(await read(), table).toEqual([{ n: 0 }]);
        await register(c, facts());
        expect(await read(), table).toEqual([{ n: 1 }]);
        // open to no use class: its rule hides it, also where no register row says so
        await register(c, facts({ "licence.use_classes": [] }));
        expect(await read(), table).toEqual([{ n: 0 }]);
      });
    }
  });

  it("a source a ruling opens is hidden once its facts hold it back, and shown again when they do not or it is given back", async () => {
    await t.planted(async (c) => {
      const feed = "afir_ahbet_stat";
      const facts = (changes: Record<string, Json> = {}): Facts => but(feed, { "licence.id": feed, "licence.use_classes": ["consumer"], ...changes });
      const held = { "display.shown": false, "display.hold_reason": "held" };
      await register(c, facts());
      expect([await seenBy(c, feed), await rules(c)]).toEqual(["consumer", []]);
      // facts lost while the feed is the ingestor's change nothing: an open source stays open, a held one held
      const lost = async (): Promise<string> => {
        await c.query("savepoint lost");
        await c.query("delete from public.source_facts");
        const seen = await seenBy(c, feed);
        await c.query("rollback to savepoint lost");
        return seen;
      };
      expect(await lost()).toBe("consumer");
      await register(c, facts(held));
      expect([await seenBy(c, feed), await rules(c)]).toEqual(["nobody", [{ pattern: `^${feed}$` }]]);
      const same = (): Promise<unknown[]> => q(c, "select ctid, * from public.source_rules where priority < 0");
      const before = await same();
      await register(c, { ...facts(held), config_sha256: "f".repeat(64) });
      expect(await same()).toEqual(before);
      expect(await lost()).toBe("nobody");
      await register(c, facts());
      expect([await seenBy(c, feed), await rules(c)]).toEqual(["consumer", []]);
      await register(c, facts(held));
      await c.query("select ingestor.give_feed($1, 'platform')", [feed]);
      expect([await seenBy(c, feed), await rules(c)]).toEqual(["consumer", []]);
    });
  });

  it("the stricter of ruling and facts wins, also when a ruling or a register row changes later", async () => {
    await t.planted(async (c) => {
      await c.query(OPEN_ROW);
      await register(c, but("vf0428_source", { "licence.use_classes": ["consumer"] }));
      await register(c, but("vf0428_open"));
      const seen = async (): Promise<string[]> => [await seenBy(c, "vf0428_source"), await seenBy(c, "vf0428_open")];
      expect(await seen()).toEqual(["consumer", ALL]);
      const ruling = (values: string): Promise<unknown> => c.query(`insert into public.source_rules (priority, pattern, excluded, audience, display_class) values (0, '^vf0428_', ${values})`);
      const unruled = (): Promise<unknown> => c.query("delete from public.source_rules where priority = 0");
      await ruling("true, 'public', 'withhold'");
      expect([await seen(), await rules(c)]).toEqual([["nobody", "nobody"], []]);
      await unruled();
      expect(await seen()).toEqual(["consumer", ALL]);
      await ruling("false, 'own', null");
      expect(await seen()).toEqual(["own keys: consumer", `own keys: ${ALL}`]);
      await unruled();
      // the register row gives consumer alone: no rule is needed; then it gives every class again
      await c.query("update public.source_register set use_classes = '{consumer}' where source_id = 'test_register_row'");
      expect([await seen(), await rules(c)]).toEqual([["consumer", "consumer"], []]);
      await c.query("update public.source_register set use_classes = '{consumer,non_commercial,commercial}' where source_id = 'test_register_row'");
      expect(await seen()).toEqual(["consumer", ALL]);
      // a link to another register row
      await c.query("insert into public.feed_source_links (feed_key, source_id) values ('vf0428_source', 'afir_ahbet_stat')");
      expect([await seen(), await rules(c)]).toEqual([["consumer", ALL], []]);
    });
  });

  it("a feed of the platform gets no rule, whatever facts lie beside it", async () => {
    await t.planted(async (c) => {
      await c.query(OPEN_ROW);
      await register(c, but("vf0428_source", { charging: { role: "site" } }));
      await c.query("update public.feed_catalog set published_by = 'platform' where feed_key = 'vf0428_source'");
      await c.query("update public.source_facts set facts = jsonb_set(facts, '{display,shown}', 'false')");
      expect([await seenBy(c, "vf0428_source"), await rules(c)]).toEqual([ALL, []]);
    });
  });

  it("a feed the rulings hide already gets no rule of its own, and its facts do not open it", async () => {
    await t.planted(async (c) => {
      await c.query(OPEN_ROW);
      for (const changes of [{}, { "display.shown": false, "display.hold_reason": "held" }]) {
        await register(c, but("afir_vf0428_stat", { charging: { role: "site" }, ...changes }));
        expect([await seenBy(c, "afir_vf0428_stat"), await rules(c)]).toEqual(["nobody", []]);
      }
    });
  });

  it("registrations that start together run one after the other, and each held source is hidden", async () => {
    const ids = ["vf0428_first", "vf0428_second"] as const;
    const clients = [await t.pool.connect(), await t.pool.connect()] as const;
    const source = (id: string): string =>
      `insert into ingestor.sources (id, name, domain, provider, config_sha256, status, publisher, country, added_in, licence_id, attribution, schedule, registered_by)
       values ('${id}', '${id}', 'test', 'test', repeat('0', 64), 'enabled', 'test', 'DE', '0.1.0', 'x', 'x', '{}', 'test')`;
    try {
      for (const c of clients) await c.query("begin; set local lock_timeout = '10s'");
      await clients[0].query(source(ids[0]));
      let second = "waits";
      const started = clients[1].query(source(ids[1])).then(() => {
        second = "went on";
      });
      await new Promise((r) => setTimeout(r, 500));
      expect(second).toBe("waits");
      for (const i of [0, 1] as const) {
        if (i === 1) await started;
        await register(clients[i], but(ids[i], { "display.shown": false, "display.hold_reason": "held" }));
        await clients[i].query("commit");
      }
      const held = await clients[0].query("select pattern, excluded from public.source_rules where priority < 0 order by priority desc");
      expect(held.rows).toEqual(ids.map((id) => ({ pattern: `^${id}$`, excluded: true })));
    } finally {
      for (const c of clients) await c.query("rollback");
      await clients[0].query("delete from public.source_facts where source_id = any ($1)", [ids]);
      await clients[0].query("delete from public.source_rules where priority < 0");
      await clients[0].query("delete from public.feed_catalog where feed_key = any ($1)", [ids]);
      await clients[0].query("delete from ingestor.sources where id = any ($1)", [ids]);
      for (const c of clients) c.release();
    }
  });

  it("a ruling that changes the rules of two hundred sources writes them all, one level deep", async () => {
    await t.planted(async (c) => {
      const n = 200;
      await c.query(OPEN_ROW);
      await register(c, but("vf0428_many", { "licence.use_classes": ["consumer"] }));
      // planted beside the trigger that would write each one's rule, for the ruling below to write them all
      await c.query("alter table public.source_facts disable trigger source_facts_rule");
      for (const [table, key] of [["ingestor.sources", "id"], ["public.feed_catalog", "feed_key"], ["public.source_facts", "source_id"]] as const) {
        await c.query(
          `insert into ${table} select r.* from ${table} f cross join generate_series(2, $1::int) i cross join lateral jsonb_populate_record(f, jsonb_build_object('${key}', 'vf0428_many_' || i)) r where f.${key} = 'vf0428_many'`,
          [n],
        );
      }
      await c.query("alter table public.source_facts enable trigger source_facts_rule");
      expect(await rules(c)).toHaveLength(1);
      const hide = "insert into public.source_rules (priority, pattern, excluded, audience, display_class) values (0, '^vf0428_', true, 'public', 'withhold')";
      const show = "delete from public.source_rules where priority = 0";
      for (const [sql, left] of [[hide, 0], [show, n], [hide, 0]] as const) {
        await c.query(sql);
        expect(await rules(c)).toHaveLength(left);
      }
    });
  });

  it("the ingestor calls the new function alone, and no role calls the helpers", async () => {
    const run = await t.pool.query(
      `select r.rolname r, f from pg_roles r cross join unnest(array['register_source(jsonb)', 'register_source_facts(jsonb)', 'facts_fault(jsonb)', 'rule_of(text)', 'rule_sources(text[])', 'rule_changed_source()', 'rule_all_sources()', 'lock_source_rules()']) f
        where not r.rolsuper and r.rolname !~ '^pg_' and has_function_privilege(r.oid, 'ingestor.' || f, 'execute') order by 1, 2`,
    );
    expect(run.rows).toEqual([{ r: "viafrei_ingestor", f: "register_source(jsonb)" }]);
  });

  it("applied again, changes nothing", async () => {
    await t.planted(async (c) => {
      const state = (): Promise<unknown[]> => q(c, "select proname, prosrc, proacl::text, prosecdef, obj_description(oid, 'pg_proc') d from pg_proc where pronamespace = 'ingestor'::regnamespace order by 1, 2");
      // 0440 wrote ingestor.facts_fault again since: this file's own state is the one after its first run here
      await c.query(FILE);
      const before = await state();
      await c.query(FILE);
      expect(await state()).toEqual(before);
    });
  });
});
