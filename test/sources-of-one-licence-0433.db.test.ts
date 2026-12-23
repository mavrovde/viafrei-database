/**
 * 0433: fourteen more tables take a source no migration names, the tables of one licence a source of that licence alone.
 *
 *  - the check of the sources' names is gone from each, and <table>_licence stands in its place with the names the check had;
 *  - the ingestor holds the rights ingestor.target_tables says, and writes its own transaction's source alone;
 *  - a new source is taken when its licence is of the family of a source of today and its facts allow no less;
 *    another licence, stricter facts, another ruling, no facts and another credit are refused, in every table;
 *  - the sources of today are written as before without facts, and with facts by the same rule;
 *  - facts that stop fitting close the source's open rows and no other source's; closing always passes;
 *  - a run of the file again changes nothing.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { requireDatabase } from "./charging-status-fixture.js";
import { migratedSuite, reapply } from "./no-transaction-index.js";
import { changed, factsOf, registeredSource, type Facts, type Json } from "./source-facts-fixture.js";

const url = process.env["TEST_DATABASE_URL"];
requireDatabase(url, "0433 sources of one licence", "0433");

const ID = "vf0433_mine";
const OTHER = "vf0433_other";
const CREDIT = "vf0433_credit";
const ALL = ["consumer", "non_commercial", "commercial"];

type Changes = Readonly<Record<string, Json>>;
type Cases = readonly (readonly [what: string, changes: Changes])[];
/** What the readers of a table go by: the register row and the ruling of a source of today. */
type Terms = { readonly label: string; readonly results: boolean; readonly database: boolean; readonly uses: string[]; readonly consumerAnswers: boolean; readonly ruling: string | null };

const ODBL: Terms = { label: "ODbL 1.0", results: true, database: true, uses: ALL, consumerAnswers: false, ruling: null };
const BYSA: Terms = { label: "CC BY-SA 4.0", results: true, database: false, uses: ["consumer", "non_commercial"], consumerAnswers: false, ruling: null };
const SID: Terms = { label: "Nutzungsbedingungen Muster 1.0", results: false, database: false, uses: ["consumer"], consumerAnswers: false, ruling: "'gated', 'terms-1'" };
const CONSUMER: Terms = { label: "dl-de/by-2-0", results: false, database: false, uses: ["consumer"], consumerAnswers: true, ruling: null };

type Table = {
  readonly name: string;
  readonly columns: string;
  readonly values: string;
  /** the column that credits a row, where it is not the feed */
  readonly credit?: "attribution_id" | "source_id";
  readonly today: readonly string[];
  /** null: open to everybody; "ruled": read by the rule of each source */
  readonly terms: Terms | null | "ruled";
  /** no closed_at: a source that stops fitting keeps its rows */
  readonly kept?: true;
};

const POINT = "ST_SetSRID(ST_MakePoint(9.17, 47.66), 4326)::geography";
const FEATURE = "feature_key, layer, geom, first_seen_at, source_publisher";
const PLACE = { columns: "external_id, kind, geom", values: `'p1', 'car_park', ${POINT}`, credit: "attribution_id" } as const;
const READING = { columns: "facility_id, observed_at, raw", values: "433, now(), '{}'", kept: true } as const;

const TABLES: readonly Table[] = [
  { name: "delfi_service_alerts", columns: "alert_id, header, dedupe_key, content_hash", values: "'a1', 'h', 'd', 'x'", credit: "source_id", today: ["delfi_rt_sa", "delfi_siri_sx"], terms: BYSA },
  { name: "hydrogen_stations", columns: "external_id, geom, refill", values: `'h1', ${POINT}, '[{"pressure": 700}]'`, credit: "attribution_id", today: ["mobilithek_h2_stations"], terms: "ruled" },
  { name: "lorry_hb", columns: `${FEATURE}, published_text, publisher_id`, values: `'k1', 'restriction', ${POINT}, now(), 'test', '4,00 m', 'b1'`, today: ["lorry_hb_durchfahrtshoehen", "lorry_hb_fuehrungshoehen"], terms: CONSUMER },
  { name: "lorry_ivm", columns: FEATURE, values: `'k1', 'priority_route', ${POINT}, now(), 'test'`, today: ["lorry_ivm_beschilderung", "lorry_ivm_vorrangnetz"], terms: ODBL },
  { name: "lorry_sevas", columns: FEATURE, values: `'k1', 'restriction', ${POINT}, now(), 'test'`, today: ["lorry_sevas_nrw"], terms: ODBL },
  { name: "parking_facilities_bysa", ...PLACE, today: ["mobilithek_park_nrw_pr"], terms: BYSA },
  { name: "parking_facilities_odbl", ...PLACE, today: ["mobilithek_park_trucklounge"], terms: ODBL },
  { name: "parking_facilities_sid", ...PLACE, today: ["toll_collect_sid"], terms: SID },
  { name: "parking_occupancy_odbl", ...READING, credit: "attribution_id", today: ["mobilithek_park_trucklounge_occ"], terms: ODBL },
  { name: "parking_occupancy_sid", ...READING, today: ["truckpark_sid_dyn"], terms: SID },
  { name: "road_weather_stations", columns: "station_id, name, geom, position_source, raw", values: `'vf-1', 'Brücke', ${POINT}, 'registerOne', '{}'`, credit: "source_id", today: ["dwd_road"], terms: null },
  {
    name: "station_equipment_state",
    columns: "equipment_id, status, state, status_since, last_seen_at, known_equipment, source_publisher",
    values: "'vf-1', 's', 'active', now(), now(), true, 'test'",
    today: ["kvb_aufzugsstoerung", "kvb_fahrtreppenstoerung", "openstation_siri_fm"],
    terms: null,
    kept: true,
  },
  { name: "stop_access_odbl", columns: "dhid, source_stop_ids, name, source_publisher, first_seen_at, last_seen_at", values: "'de:1:1', '{1}', 'Halt', 'test', now(), now()", today: ["tuc_vdv462"], terms: ODBL },
  { name: "street_bay_state", columns: "bay_id, state, message_at, last_seen_at, source_publisher", values: "'dortmund:b1', 'free', now(), now(), 'test'", today: ["dortmund_parksensoren"], terms: null, kept: true },
];
const APPENDED = ["parking_occupancy_odbl", "parking_occupancy_sid"];

const insert = (x: Table, feed: string, credit: string): string => {
  const [column, value] = x.credit === undefined ? ["", ""] : [`${x.credit}, `, `'${credit}', `];
  return `insert into public.${x.name} (source_feed, ${column}${x.columns}) values ('${feed}', ${value}${x.values})`;
};

/** Facts that say exactly what the readers of the table go by; the label without its version. */
const alike = (x: Table, id = ID, credit = CREDIT): Facts => {
  const w = x.terms;
  if (w === null || w === "ruled") return changed(factsOf(id), { "licence.id": credit });
  return changed(factsOf(id), {
    "licence.id": credit,
    "licence.label": w.label.replace(/ [0-9.]+$/, ""),
    "licence.share_alike": w.results,
    "licence.share_alike_database": w.database,
    "licence.use_classes": w.uses,
    "licence.consumer_answers_only": w.consumerAnswers,
    "display.class": w.ruling === null ? null : "gated",
    "display.terms_gate": w.ruling === null ? null : "terms-1",
  });
};

/** Changes that make facts unfit for every table but one read by each source's rule. */
const UNFIT: Cases = [
  ["held", { "display.shown": false, "display.hold_reason": "held" }],
  ["own keys only", { "display.audience": "own" }],
  ["withheld", { "display.class": "withhold", "display.terms_gate": null }],
  ["terms of its own", { "display.terms_gate": "terms-9" }],
  ["a rule on where it goes", { "display.origin_restriction": "rule" }],
  ["not passed on", { "licence.no_redistribution": true }],
  ["no use reviewed", { "licence.use_classes": [] }],
];

/** Changes to the facts that make a source unfit for a table. */
const unfit = (w: Table["terms"]): Cases => {
  if (w === "ruled") return [];
  if (w === null) return [...UNFIT, ["share-alike", { "licence.share_alike": true, "licence.share_alike_database": true }]];
  const cases: (readonly [string, Changes])[] = [
    ...UNFIT,
    ["another licence", { "licence.label": "CC BY 4.0" }],
    ["another word on the results", { "licence.share_alike": !w.results, "licence.share_alike_database": false }],
  ];
  // share-alike on the results alone does not go with every use: such facts are refused at their registration (0422)
  if (!w.database) cases.push(["another word on the database", { "licence.share_alike": true, "licence.share_alike_database": true }]);
  if (w.uses.length > 1) cases.push(["a use less", { "licence.use_classes": w.uses.slice(1) }]);
  if (!w.consumerAnswers) cases.push(["answers to a person only", { "licence.consumer_answers_only": true }]);
  return cases;
};

describe.skipIf(url === undefined)("0433 sources of one licence", () => {
  const { t, service } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "licence0433");
  const names = TABLES.map((x) => x.name);
  const q = async <T>(c: pg.PoolClient | pg.Pool, sql: string, p: unknown[] = []): Promise<T[]> => (await c.query(sql, p)).rows as T[];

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
  const register = (c: pg.PoolClient, facts: Facts): Promise<void> => as(c, "viafrei_ingestor", facts["id"] as string, "select ingestor.register_source($1::jsonb)", [JSON.stringify(facts)]);
  const refusedBy = (guard: string): object => ({ code: "42501", message: expect.stringContaining(`ingestor.${guard}`) as string });
  const licence = refusedBy("guard_licence");

  /** The register row and the ruling of the table's sources of today as its terms say them, and no other ruling on them or on the test's sources. */
  const known = async (c: pg.PoolClient, x: Table): Promise<void> => {
    await c.query("delete from public.feed_source_links where feed_key = any ($1)", [x.today]);
    await c.query("delete from public.source_rules k using unnest($1::text[]) s where s ~ k.pattern", [[...x.today, ID, OTHER]]);
    if (x.name === "parking_occupancy_odbl") {
      await c.query(
        `insert into public.parking_facilities_odbl (id, source_feed, external_id, kind, geom, attribution_id) values (433, 'vf', 'p433', 'car_park', ${POINT}, 'mobilithek_park_trucklounge')`,
      );
    }
    const w = x.terms;
    if (w === null || w === "ruled") return;
    await c.query(
      `insert into public.source_register (source_id, attribution_text, source_url, licence_label, share_alike, share_alike_database, use_classes, consumer_answers_only, no_redistribution, register_version)
       select s, 'test', 'https://example.org', $2, $3, $4, $5, $6, false, '2026-12-23' from unnest($1::text[]) s
       on conflict (source_id) do update set licence_label = excluded.licence_label, share_alike = excluded.share_alike, share_alike_database = excluded.share_alike_database,
         use_classes = excluded.use_classes, consumer_answers_only = excluded.consumer_answers_only, no_redistribution = false`,
      [x.today, w.label, w.results, w.database, w.uses, w.consumerAnswers],
    );
    if (w.ruling !== null) {
      await c.query(`insert into public.source_rules (priority, pattern, excluded, display_class, terms_gate) values (433000, $1, false, ${w.ruling})`, [`^(${x.today.join("|")})$`]);
    }
  };

  /** Each table in turn, with its terms known and the test's two sources registered; everything rolled back after. */
  const eachTable = (fn: (c: pg.PoolClient, x: Table) => Promise<void>): Promise<void> =>
    t.planted(async (c) => {
      for (const x of TABLES) {
        await c.query("savepoint one_table");
        for (const id of [ID, OTHER]) await registeredSource(c, id);
        await known(c, x);
        await fn(c, x);
        await c.query("rollback to savepoint one_table");
      }
    });
  const open = async (c: pg.PoolClient, x: Table, feed: string): Promise<number> =>
    (await q(c, `select 1 from public.${x.name} where source_feed = $1 ${x.kept === true ? "" : "and closed_at is null"}`, [feed])).length;

  it("no check of the fourteen names a source any more, and each trigger holds the names its check had", async () => {
    const checks = await q(
      t.pool,
      `select conname from pg_constraint where contype = 'c' and conrelid = any (select ('public.' || x)::regclass from unnest($1::text[]) x)
          and pg_get_constraintdef(oid) ~ '(source_feed|source_id|attribution_id|position_source) = '`,
      [names],
    );
    expect(checks).toEqual([]);
    const triggers = await q<{ n: string; d: string }>(
      t.pool,
      "select c.relname n, pg_get_triggerdef(g.oid) d from pg_trigger g join pg_class c on c.oid = g.tgrelid where c.relname = any($1) and g.tgname = c.relname || '_licence' order by 1",
      [names],
    );
    const held = triggers.map((x) => {
      const [column, mode, ...today] = [...x.d.matchAll(/'([^']+)'/g)].map((m) => m[1]);
      return { name: x.n, column, mode, today: today.sort() };
    });
    expect(held).toEqual(TABLES.map((x) => ({ name: x.name, column: x.credit ?? "source_feed", mode: x.terms === null ? "open" : x.terms === "ruled" ? "ruled" : "alike", today: [...x.today] })));
  });

  it("grants the ingestor SELECT, INSERT and UPDATE, on the two tables of readings no UPDATE, on none DELETE, and USAGE on the id sequences", async () => {
    const held = await q(
      t.pool,
      `select x n, (select string_agg(p, ' ' order by p) from unnest(array['delete', 'insert', 'select', 'truncate', 'update']) p where has_table_privilege('viafrei_ingestor', 'public.' || x, p)) p
         from unnest($1::text[]) x order by 1`,
      [names],
    );
    expect(held).toEqual(names.map((n) => ({ n, p: APPENDED.includes(n) ? "insert select" : "insert select update" })));
    const missing = await q(
      t.pool,
      "select x from unnest(array['parking_facilities_bysa_id_seq', 'parking_facilities_id_seq', 'parking_facilities_odbl_id_seq']) x where not has_sequence_privilege('viafrei_ingestor', 'public.' || x, 'usage')",
    );
    expect(missing).toEqual([]);
  });

  it("a new source is written under facts like those of a source of today, under its own transaction's name alone, and the platform's sources are not the ingestor's", async () => {
    await eachTable(async (c, x) => {
      const owner = refusedBy("guard_owner");
      for (const id of [ID, OTHER]) await register(c, alike(x, id));
      await expect(as(c, "viafrei_ingestor", OTHER, insert(x, ID, CREDIT)), x.name).rejects.toMatchObject(owner);
      await as(c, "viafrei_ingestor", ID, insert(x, ID, CREDIT));
      expect(await open(c, x, ID), x.name).toBe(1);
      if (!APPENDED.includes(x.name)) {
        await as(c, "viafrei_ingestor", ID, `update public.${x.name} set updated_at = now() where source_feed = '${ID}'`);
        await expect(as(c, "viafrei_ingestor", OTHER, `update public.${x.name} set source_feed = '${OTHER}' where source_feed = '${ID}'`), x.name).rejects.toMatchObject(owner);
      }
      const feed = x.today[0] ?? "";
      await c.query("delete from public.feed_catalog where feed_key = $1", [feed]);
      await expect(as(c, "viafrei_ingestor", feed, insert(x, feed, feed)), x.name).rejects.toMatchObject(owner);
    });
  });

  it("a source is refused without facts, under facts that allow less, under another licence and under another credit, whoever writes", async () => {
    await eachTable(async (c, x) => {
      await expect(as(c, "none", ID, insert(x, ID, CREDIT)), `${x.name}, no facts`).rejects.toMatchObject(licence);
      for (const [what, changes] of unfit(x.terms)) {
        await register(c, changed(alike(x), changes));
        for (const role of ["none", "viafrei_ingestor"]) await expect(as(c, role, ID, insert(x, ID, CREDIT)), `${x.name}, ${what}, ${role}`).rejects.toMatchObject(licence);
      }
      await register(c, alike(x));
      if (x.credit !== undefined) {
        for (const credit of ["vf0433_unknown", x.today[0] ?? ""]) await expect(as(c, "none", ID, insert(x, ID, credit)), `${x.name}, credit ${credit}`).rejects.toMatchObject(licence);
      }
      await as(c, "none", ID, insert(x, ID, CREDIT));
    });
  });

  it("another ruling on a new source keeps it out of a table of one licence, and the same ruling does not", async () => {
    await eachTable(async (c, x) => {
      if (x.terms === null || x.terms === "ruled") return;
      await register(c, alike(x));
      const same = x.terms.ruling ?? "null, null";
      const rulings: readonly [columns: string, values: string, ok: boolean][] = [
        ["", same, true],
        ["", "'withhold', null", false],
        [", audience", `${same}, 'own'`, false],
        [", origin_restriction", `${same}, 'x'`, false],
      ];
      for (const [columns, values, ok] of rulings) {
        await c.query("savepoint ruling");
        await c.query(`insert into public.source_rules (priority, pattern, excluded, display_class, terms_gate${columns}) values (433001, '^${ID}$', false, ${values})`);
        const write = as(c, "none", ID, insert(x, ID, CREDIT));
        if (ok) await write;
        else await expect(write, `${x.name}, ${columns} ${values}`).rejects.toMatchObject(licence);
        await c.query("rollback to savepoint ruling");
      }
    });
  });

  it("the sources of today are written as before without facts, and with facts as long as these fit", async () => {
    await eachTable(async (c, x) => {
      for (const feed of x.today) {
        const what = `${x.name}, ${feed}`;
        await c.query("savepoint feed");
        await c.query("delete from public.feed_catalog where feed_key = $1", [feed]);
        await c.query("delete from public.source_facts where source_id = $1", [feed]);
        await as(c, "none", "", insert(x, feed, feed));
        await c.query(`delete from public.${x.name}`);
        await registeredSource(c, feed);
        await register(c, alike(x, feed, feed));
        await as(c, "viafrei_ingestor", feed, insert(x, feed, feed));
        // a table open to everybody keeps today's source under share-alike (0423), a table of one licence does not take another one
        await register(c, changed(alike(x, feed, feed), { "licence.label": "CC BY-NC 4.0", "licence.share_alike": true, "licence.share_alike_database": true }));
        expect(await open(c, x, feed), what).toBe(x.terms === null || x.terms === "ruled" || x.kept === true ? 1 : 0);
        await register(c, changed(alike(x, feed, feed), { "display.shown": false, "display.hold_reason": "held" }));
        expect(await open(c, x, feed), what).toBe(x.terms === "ruled" || x.kept === true ? 1 : 0);
        await c.query("rollback to savepoint feed");
      }
    });
  });

  it("facts that stop fitting close the source's open rows and no other source's, and a row may always be closed", async () => {
    await eachTable(async (c, x) => {
      if (x.kept === true || x.terms === "ruled") return;
      const set = (closed: string): string => `update public.${x.name} set closed_at = ${closed} where source_feed = '${ID}'`;
      for (const id of [ID, OTHER]) {
        await register(c, alike(x, id));
        await as(c, "none", id, insert(x, id, CREDIT).replace("'vf-1'", `'${id}'`));
      }
      await register(c, changed(alike(x), { cadence_s: 60 }));
      expect(await open(c, x, ID), x.name).toBe(1);
      await register(c, changed(alike(x), { "licence.no_redistribution": true }));
      expect([await open(c, x, ID), await open(c, x, OTHER)], x.name).toEqual([0, 1]);
      await expect(as(c, "none", ID, set("null")), x.name).rejects.toMatchObject(licence);
      await as(c, "none", ID, set("now()"));
      await register(c, alike(x));
      await as(c, "none", ID, set("null"));
      expect(await open(c, x, ID), x.name).toBe(1);
    });
  });

  /** The place of each state: its table, its id's column and a row of `feed`. */
  const PLACES: Readonly<Record<string, { readonly table: string; readonly id: string; readonly insert: (feed: string) => string }>> = {
    station_equipment_state: {
      table: "station_equipment",
      id: "equipment_id",
      insert: (f) => `insert into public.station_equipment (equipment_id, kind, first_seen_at, last_seen_at, source_feed, source_publisher) values ('vf-1', 'elevator', now(), now(), '${f}', 'test')`,
    },
    street_bay_state: {
      table: "street_bays",
      id: "bay_id",
      insert: (f) =>
        `insert into public.street_bays (source_feed, source_publisher, bay_id, external_id, kind, geom, first_seen_at, last_seen_at) values ('${f}', 'test', 'dortmund:b1', 'b1', 'disabled', 'SRID=4326;POINT(9 50)', now(), now())`,
    },
  };
  const eachState = async (body: (c: pg.PoolClient, x: Table, place: { table: string; id: string; insert: (feed: string) => string }, states: () => Promise<string[]>) => Promise<void>): Promise<void> => {
    const seen: string[] = [];
    await eachTable(async (c, x) => {
      const place = PLACES[x.name];
      if (place === undefined) return;
      seen.push(x.name);
      // the places stand under feeds of the test's own: the check that spells a bay's id by its feed is not asked here
      await c.query("alter table public.street_bays drop constraint street_bays_id_shape");
      await register(c, alike(x));
      await body(c, x, place, async () => (await q<{ f: string }>(c, `select source_feed f from public.${x.name} order by 1`)).map((r) => r.f));
    });
    expect(seen.sort()).toEqual(Object.keys(PLACES).sort());
  };
  const [MINE, THEIRS] = ["vf0433_place", "vf0433_their_place"];
  const open_ = (id: string, provider: string): Facts => changed(factsOf(id), { "licence.id": CREDIT, provider });

  it("a state is of the place's own provider, whichever comes first and whoever takes the place over", async () => {
    await eachState(async (c, x, place, states) => {
      const mine = (await q<{ p: string }>(c, "select provider p from public.feed_catalog where feed_key = $1", [ID]))[0]?.p ?? "";
      await registeredSource(c, MINE);
      await register(c, open_(MINE, mine));
      await registeredSource(c, THEIRS);
      await register(c, open_(THEIRS, "somebody"));
      const write = (): Promise<void> => as(c, "viafrei_ingestor", ID, insert(x, ID, CREDIT));
      const empty = async (): Promise<void> => {
        await c.query(`delete from public.${x.name}`);
        await c.query(`delete from public.${place.table}`);
      };
      const NONE = "vf0433_in_no_catalogue";
      await c.query(`alter table public.${place.table} disable trigger ${place.table}_shown`);
      // the place first
      for (const feed of [THEIRS, NONE]) {
        await empty();
        await c.query(place.insert(feed));
        await expect(write(), `${x.name} ${feed}`).rejects.toMatchObject(refusedBy("guard_place"));
      }
      for (const feed of [MINE, ID]) {
        await empty();
        await c.query(place.insert(feed));
        await write();
        expect(await states(), `${x.name} ${feed}`).toEqual([ID]);
      }
      // the state first, and the platform or the owner writes the place
      for (const [feed, left] of [
        [THEIRS, []],
        [NONE, []],
        [MINE, [ID]],
        [ID, [ID]],
      ] as const) {
        await empty();
        await write();
        await c.query(place.insert(feed));
        expect(await states(), `${x.name} ${feed}`).toEqual(left);
      }
      // the state first, and the ingestor writes the place: refused, and the state stays
      await empty();
      await write();
      await expect(as(c, "viafrei_ingestor", THEIRS, place.insert(THEIRS)), x.name).rejects.toMatchObject(refusedBy("settle_state"));
      expect(await states(), x.name).toEqual([ID]);
      expect(await q(c, `select 1 from public.${place.table}`), x.name).toEqual([]);
      await as(c, "viafrei_ingestor", MINE, place.insert(MINE));
      expect(await states(), x.name).toEqual([ID]);
      // the place changes hands: within the provider the state stays, and it stays when nothing of it changes
      await c.query(`update public.${place.table} set source_feed = $1`, [ID]);
      await c.query(`update public.${place.table} set last_seen_at = now(), source_feed = source_feed`);
      expect(await states(), x.name).toEqual([ID]);
      await c.query(`update public.${place.table} set source_feed = $1`, [THEIRS]);
      expect(await states(), x.name).toEqual([]);
      // a place of another provider takes the id of one with a state
      const move = (to: string): string => `update public.${place.table} set ${place.id} = '${to}'`;
      const [was] = await q<{ id: string }>(c, `select ${place.id} id from public.${place.table}`);
      await c.query(move("vf-elsewhere"));
      await write();
      await expect(as(c, "viafrei_ingestor", THEIRS, move(was!.id)), x.name).rejects.toMatchObject(refusedBy("settle_state"));
      expect(await states(), x.name).toEqual([ID]);
      await c.query(move(was!.id));
      expect(await states(), x.name).toEqual([]);
    });
  });

  it("a place passes from the platform to the ingestor and back with its state", async () => {
    await eachState(async (c, x, place, states) => {
      // a pair of today's feeds, which the platform writes as the owner
      const PLACE_FEED = x.name === "street_bay_state" ? "dortmund_parksensoren_bays" : "kvb_aufzuege";
      const STATE_FEED = x.today[0] ?? "";
      for (const feed of [PLACE_FEED, STATE_FEED]) {
        await registeredSource(c, feed);
        await c.query(
          `insert into public.feed_catalog (feed_key, provider, display_name, licence_id, published_by) values ($1, 'vf0433_city', 'T', 'x', 'platform')
           on conflict (feed_key) do update set provider = excluded.provider, published_by = excluded.published_by`,
          [feed],
        );
      }
      const again = (statement: string): string => `${statement} on conflict (${place.id}) do update set last_seen_at = clock_timestamp(), source_feed = excluded.source_feed`;
      const both: Readonly<Record<string, string>> = { [PLACE_FEED]: again(place.insert(PLACE_FEED)), [STATE_FEED]: again(insert(x, STATE_FEED, CREDIT)) };
      const cycle = async (when: string): Promise<void> => {
        for (const [feed, statement] of Object.entries(both)) {
          const [owner] = await q<{ w: string }>(c, "select published_by w from public.feed_catalog where feed_key = $1", [feed]);
          await as(c, owner!.w === "ingestor" ? "viafrei_ingestor" : "none", feed, statement);
        }
        expect(await states(), `${x.name}, ${when}`).toEqual([STATE_FEED]);
      };
      await cycle("both the platform's");
      for (const feed of [PLACE_FEED, STATE_FEED]) {
        await c.query("select ingestor.take_feed($1, $2)", [feed, feed]);
        await cycle(`${feed} taken`);
      }
      for (const feed of [PLACE_FEED, STATE_FEED]) {
        await c.query("select ingestor.give_feed($1, 'platform')", [feed]);
        await cycle(`${feed} given back`);
      }
    });
  });

  it("a state and its place that arrive at once wait for each other", async () => {
    const lock = (table: string): string => `select 1 from pg_locks where locktype = 'advisory' and pid = pg_backend_pid() and classid = (hashtext('ingestor.guard_place')::bigint & 4294967295)::oid and objid = (hashtext('${table}')::bigint & 4294967295)::oid and mode = $1`;
    await eachTable(async (c, x) => {
      if (x.name !== "station_equipment_state") return;
      await register(c, alike(x));
      await as(c, "viafrei_ingestor", ID, insert(x, ID, CREDIT));
      expect(await q(c, lock(x.name), ["ShareLock"])).toHaveLength(1);
      await c.query("insert into public.station_equipment (equipment_id, kind, first_seen_at, last_seen_at, source_feed, source_publisher) values ('vf-2', 'elevator', now(), now(), 'kvb_aufzuege', 'test')");
      expect(await q(c, lock(x.name), ["ExclusiveLock"])).toHaveLength(1);
    });
  });

  it("sources of today without a register row let no new source in", async () => {
    await eachTable(async (c, x) => {
      if (x.terms === null || x.terms === "ruled") return;
      await register(c, alike(x));
      await c.query("update public.feed_catalog set licence_id = 'vf0433_nowhere' where feed_key = any ($1)", [x.today]);
      // the notes and terms that name the row stay behind
      await c.query("set local session_replication_role = replica");
      await c.query("delete from public.source_register where source_id = any ($1)", [x.today]);
      await c.query("set local session_replication_role = origin");
      await expect(as(c, "none", ID, insert(x, ID, CREDIT)), x.name).rejects.toMatchObject(licence);
    });
  });

  it("a layer is a restriction or a priority route whichever source it is, and the source of a position is one word", async () => {
    const [ivm, weather] = ["lorry_ivm", "road_weather_stations"].map((n) => TABLES.find((x) => x.name === n));
    if (ivm === undefined || weather === undefined) throw new Error("no such table");
    await t.planted(async (c) => {
      const layer = (word: string): string => insert(ivm, "lorry_ivm_vorrangnetz", "").replace("'priority_route'", `'${word}'`);
      await as(c, "none", "", layer("restriction"));
      await expect(as(c, "none", "", layer("long_lorry"))).rejects.toMatchObject({ constraint: "lorry_ivm_layer" });
      await expect(as(c, "none", "", insert(weather, "dwd_road_catalogue", "dwd_road").replace("'registerOne'", "'no word'"))).rejects.toMatchObject({ constraint: "road_weather_stations_position_source" });
    });
  });

  it("run again, the file changes nothing", async () => {
    const state = (): Promise<unknown[]> =>
      q(
        t.pool,
        `select c.relname n, (select array_agg(g.oid order by g.oid) from pg_trigger g where g.tgrelid = c.oid) g,
                (select array_agg(k.oid order by k.oid) from pg_constraint k where k.conrelid = c.oid) k, c.relacl::text a
           from pg_class c where c.oid = any (select ('public.' || x)::regclass from unnest($1::text[]) x)
          union all select 'row', null, null, to_jsonb(x)::text from ingestor.target_tables x order by 1, 4`,
        [[...names, "source_facts"]],
      );
    const before = await state();
    await reapply(t, service(), "0433_sources_of_one_licence.sql");
    expect(await state()).toEqual(before);
  });
});
