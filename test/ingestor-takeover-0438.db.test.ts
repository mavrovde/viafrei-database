/**
 * 0438 to 0441: what the ingestor needs to take over a publisher's messages, parks and charging sites.
 *
 *  0438  a table switched on takes a source for readers alone while a rule says so to every reader; none is on, and none
 *        can be while a view hands its rows on without the restriction; the feeds known before 0427 stand in
 *        ingestor.target_tables, not in the triggers; in a table switched on, rows the guard would refuse now are closed;
 *  0439  the ingestor writes the mark on a reading of its own source, and nothing else of it, and nothing it makes itself
 *        runs with the owner's rights by that; it reads the motorway of a point, and may say that a rest area is managed;
 *  0440  a source says how long the changes of its messages are kept, and `partitions retain` keeps them so long; the
 *        ingestor clears the changes of its own events alone;
 *  0441  the places of one key move to another, their ids kept, and to no key that is not ready for them;
 *  0442  the translation's role reads the names near a point, removes its own old rows, and gets nothing else.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { addDays, retain, utcDay } from "../src/retain.js";
import { requireDatabase } from "./charging-status-fixture.js";
import { REPO } from "./helpers.js";
import { migratedSuite } from "./no-transaction-index.js";
import { changed, factsOf, HELD, registeredSource, type Facts, type Json } from "./source-facts-fixture.js";

const url = process.env["TEST_DATABASE_URL"];
requireDatabase(url, "0438 to 0441 ingestor takeover", "0438");

const FILE = readFileSync(join(REPO, "db", "migrations", "0438_road_events_for_readers.sql"), "utf8");
const ID = "vf0438_new";
const OTHER = "vf0438_other";
/** A register row that gives the consumer class alone, and one that does not exist. */
const CONSUMER_ROW = "vf0438_licence";
const but = (changes: Readonly<Record<string, Json | undefined>> = {}, id = ID): Facts => changed(factsOf(id), changes);
const READERS: Readonly<Record<string, Json>> = { "licence.id": CONSUMER_ROW, "licence.use_classes": ["consumer"], "display.class": "consumer_only" };
const AT = "'SRID=4326;POINT(9 50)'";

const EVENT = (feed: string, publication: string, id: number): string =>
  `insert into public.road_events (id, feed_key, source_feed, source_id, publication_id, version, payload, geom) overriding system value
     values (${String(id)}, '${feed}', '${feed}', 'vf0438_list', '${publication}', 1, '{}', ${AT})`;
const PLACE = `insert into public.road_context_features (source_feed, source_publisher, feature_id, kind, variant, name, props, geom, anchor, content_hash, first_seen_at, last_seen_at)
  values ('${ID}', 'test', 'f1', 'bike_pump', 'plain', 'x', '{}', ${AT}, ${AT}, 'h', now(), now())`;

describe.skipIf(url === undefined)("0438 to 0441 ingestor takeover", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "takeover0438");
  const q = async <T>(c: pg.PoolClient | pg.Pool, sql: string, p: unknown[] = []): Promise<T[]> => (await c.query(sql, p)).rows as T[];
  const refused = (word: string, code = "42501"): object => ({ code, message: expect.stringContaining(word) as string });

  /** Runs one statement as the ingestor under `source`, inside a savepoint kept only when it succeeds. */
  const as = async <T = unknown>(c: pg.PoolClient, source: string, sql: string, p: unknown[] = []): Promise<T[]> => {
    await c.query("savepoint s");
    try {
      await c.query("select set_config('viafrei.source_id', $1, true)", [source]);
      await c.query("set local role viafrei_ingestor");
      const r = await c.query(sql, p);
      await c.query("reset role");
      return r.rows as T[];
    } catch (e) {
      await c.query("rollback to savepoint s");
      throw e;
    }
  };
  const register = (c: pg.PoolClient, facts: Facts): Promise<unknown[]> => as(c, facts["id"] as string, "select ingestor.register_source($1::jsonb)", [JSON.stringify(facts)]);
  /** Two sources of the ingestor with open facts, in a transaction rolled back after. */
  const planted = (fn: (c: pg.PoolClient) => Promise<void>): Promise<void> =>
    t.planted(async (c) => {
      await c.query(
        `insert into public.source_register (source_id, attribution_text, source_url, licence_label, share_alike, share_alike_database, use_classes, no_redistribution, consumer_answers_only, register_version)
         values ('${CONSUMER_ROW}', 'Test', 'https://example.org', 'test', false, false, '{consumer}', false, false, '2026-12-24')`,
      );
      for (const id of [ID, OTHER]) {
        await registeredSource(c, id);
        await register(c, but({}, id));
      }
      await fn(c);
    });

  describe("0438 road events for readers alone", () => {
    const ruled = async (c: pg.PoolClient): Promise<string | null> => (await q<{ k: string }>(c, "select display_class k from public.source_rules where $1 ~ pattern order by priority limit 1", [ID]))[0]?.k ?? null;

    const ON = "update ingestor.target_tables set readers_ask_rule = true where table_name = $1";
    /** The switch, after the views that hand the rows on without the restriction are gone. */
    const switched = async (c: pg.PoolClient): Promise<void> => {
      await c.query("drop view public.road_event_locations_live, public.road_events_current, public.road_events_live");
      await c.query(ON, ["public.road_events"]);
    };

    it("no table takes one as it stands, and the switch is refused while a view hands the rows on without the restriction", async () => {
      expect(await q(t.pool, "select count(*)::int n from ingestor.target_tables where readers_ask_rule")).toEqual([{ n: 0 }]);
      await planted(async (c) => {
        await register(c, but(READERS));
        await expect(as(c, ID, EVENT(ID, "p1", 1))).rejects.toMatchObject(refused("ingestor.guard_shown"));
        const no = async (table: string, views: string): Promise<void> => {
          await c.query("savepoint v");
          await expect(c.query(ON, [table]), table).rejects.toMatchObject({ code: "55000", message: `ingestor.guard_readers_ask: ${table} cannot hold a source for readers alone while these views hand its rows on without the restriction: ${views}` });
          await c.query("rollback to savepoint v");
        };
        await no("public.road_events", "public.road_event_locations_live, public.road_events_current, public.road_events_live");
        await c.query("drop view public.road_event_locations_live, public.road_events_current, public.road_events_live");
        // contract.traffic_event names the restriction; a view over it that leaves half of it out does not
        await c.query("create view public.vf0438_half as select event_id, display_class from contract.traffic_event");
        await no("public.road_events", "public.vf0438_half");
        await c.query("create or replace view public.vf0438_half as select event_id, display_class, audience from contract.traffic_event");
        await c.query(ON, ["public.road_events"]);
        // no other row of the list is asked for its views, and off is always possible
        await c.query("update ingestor.target_tables set licence_id = licence_id");
        await c.query("update ingestor.target_tables set readers_ask_rule = false");
      });
    });

    it("switched on, takes a source for readers alone, and what hands its rows on names the restriction", async () => {
      await planted(async (c) => {
        await switched(c);
        let n = 0;
        for (const [changes, rule] of [
          [{ "licence.consumer_answers_only": true }, "consumer_only"],
          [{ "licence.no_redistribution": true }, "no_redistribution"],
          [{ "display.class": "consumer_only" }, "consumer_only"],
          [{ "display.class": "no_redistribution" }, "no_redistribution"],
        ] as const) {
          n += 1;
          await register(c, but({ "licence.use_classes": ["consumer"], ...changes }));
          await as(c, ID, EVENT(ID, `p${String(n)}`, n));
          expect(await ruled(c)).toBe(rule);
          expect(await q(c, "select distinct display_class d, audience a from contract.traffic_event where source_ref = $1", [ID])).toEqual([{ d: rule, a: "public" }]);
        }
        // and only from its own transaction
        await expect(as(c, OTHER, EVENT(ID, "p9", 9))).rejects.toMatchObject({ code: "42501" });
      });
    });

    it("refuses a source no rule tells of, its register row for consumers alone or not, and one its facts restrict in any other way", async () => {
      await planted(async (c) => {
        await switched(c);
        const cases: readonly [string, Record<string, Json>][] = [
          ["a register row and no rule", { "display.class": null }],
          ["another use", { "licence.use_classes": ["consumer", "non_commercial"] }],
          ["no use", { "licence.use_classes": [] }],
          ["no readers", { "licence.use_classes": ["non_commercial"] }],
          ["share-alike on the results", { "licence.share_alike": true }],
          ["share-alike on the database", { "licence.share_alike": true, "licence.share_alike_database": true }],
          ["a rule on where it goes", { "display.origin_restriction": "x" }],
          ...HELD.map(([what, changes]): [string, Record<string, Json>] => [what, changes]),
        ];
        for (const [what, changes] of cases) {
          await register(c, but({ ...READERS, ...changes }));
          await expect(as(c, ID, EVENT(ID, "p1", 1)), what).rejects.toMatchObject(refused("ingestor.guard_shown"));
        }
        // the facts are asked for themselves, whatever rule they have led to: here consumer_only stands
        await register(c, but(READERS));
        const judged = async (changes: Record<string, Json>): Promise<unknown> => (await q<{ ok: boolean }>(c, "select ingestor.shown_to_readers($1::jsonb, $2) ok", [JSON.stringify(but({ ...READERS, ...changes })), ID]))[0]?.ok;
        expect(await judged({})).toBe(true);
        expect(await judged({ "display.class": null })).toBe(true);
        for (const [what, changes] of cases.slice(1)) expect(await judged(changes), what).toBe(false);
        expect(await q(c, "select ingestor.shown_to_readers(null, $1) ok", [ID])).toEqual([{ ok: false }]);
        // the rule is asked for itself: one that hides the source, one that says nothing, none
        await c.query("set local session_replication_role = replica");
        for (const says of ["withhold", "open"]) {
          await c.query("update public.source_rules set display_class = $2 where priority < 0 and $1 ~ pattern", [ID, says]);
          expect(await judged({}), says).toBe(false);
        }
        await c.query("delete from public.source_rules where priority < 0");
        expect(await judged({}), "no rule").toBe(false);
      });
    });

    it("closes its open rows when it is held back, and a closed row may always be written", async () => {
      await planted(async (c) => {
        await switched(c);
        await register(c, but(READERS));
        await as(c, ID, EVENT(ID, "p1", 1));
        await register(c, but({ ...READERS, "display.shown": false, "display.hold_reason": "held" }));
        expect(await q(c, "select closed_at is not null closed from public.road_events where id = 1")).toEqual([{ closed: true }]);
        await as(c, ID, "update public.road_events set last_seen_at = now() where id = 1");
        await expect(as(c, ID, "update public.road_events set closed_at = null where id = 1")).rejects.toMatchObject(refused("ingestor.guard_shown"));
      });
    });

    it("switched on, closes the open rows the guard would refuse now, whatever took the rule away, and no other row", async () => {
      await planted(async (c) => {
        await switched(c);
        const TOLD = { ...READERS, "display.class": null };
        await as(c, OTHER, EVENT(OTHER, "o", 100));
        await register(c, but());
        await as(c, ID, PLACE);
        // a feed of the platform is none of the ingestor's
        await c.query("insert into public.feed_catalog (feed_key, provider, display_name, licence_id, published_by) values ('vf0438_platform', 't', 'T', 'x', 'platform')");
        await c.query(EVENT("vf0438_platform", "p", 101));
        const ruling = `insert into public.source_rules (priority, pattern, excluded, audience, display_class) values ((select max(priority) + 1 from public.source_rules), '^${ID}$', false, 'public', 'consumer_only')`;
        const classes = (list: string): string => `update public.source_register set use_classes = '${list}' where source_id = '${CONSUMER_ROW}'`;
        const link = `insert into public.feed_source_links (feed_key, source_id) values ('${ID}', 'vf0438_wide')`;
        await c.query(
          `insert into public.source_register (source_id, attribution_text, source_url, licence_label, share_alike, share_alike_database, use_classes, no_redistribution, consumer_answers_only, register_version)
           values ('vf0438_wide', 'Test', 'https://example.org', 'test', false, false, '{consumer,commercial}', false, false, '2026-12-24')`,
        );
        const run = (sql: string): Promise<unknown> => c.query(sql);
        const paths: readonly [string, () => Promise<unknown>, () => Promise<unknown>][] = [
          ["the facts name a class, then none", () => register(c, but(READERS)), () => register(c, but(TOLD))],
          ["the facts give another use", () => register(c, but(READERS)), () => register(c, but({ ...READERS, "licence.use_classes": ["consumer", "non_commercial"] }))],
          ["a ruling goes", () => run(ruling), () => run(`delete from public.source_rules where priority >= 0 and pattern = '^${ID}$'`)],
          ["the register row gives no more than the facts", () => run(classes("{consumer,commercial}")), () => run(classes("{consumer}"))],
          ["a link to a wider row goes", () => run(link), () => run(`delete from public.feed_source_links where feed_key = '${ID}'`)],
        ];
        const shown = async (n: number): Promise<unknown> => (await q(c, "select e.closed_at is null open, (select v.display_class from contract.traffic_event v where v.source_ref = $2 and v.withdrawn_at is null) k from public.road_events e where e.id = $1", [n, ID]))[0];
        for (const [n, [what, tell, untell]] of paths.entries()) {
          await register(c, but(TOLD));
          await tell();
          await as(c, ID, EVENT(ID, `p${String(n)}`, n + 1));
          expect(await shown(n + 1), what).toEqual({ open: true, k: "consumer_only" });
          await untell();
          expect(await shown(n + 1), what).toEqual({ open: false, k: null });
          await expect(as(c, ID, `update public.road_events set closed_at = null where id = ${String(n + 1)}`), what).rejects.toMatchObject(refused("ingestor.guard_shown"));
        }
        expect(await q(c, "select source_feed s from public.road_events where closed_at is null order by 1")).toEqual([{ s: OTHER }, { s: "vf0438_platform" }]);
        // in a table that is not switched on, a limit on use closes nothing, as before
        expect(await q(c, "select closed_at from public.road_context_features where source_feed = $1", [ID])).toEqual([{ closed_at: null }]);
      });
    });

    it("the switch of one table opens no other", async () => {
      await planted(async (c) => {
        await switched(c);
        await register(c, but(READERS));
        await expect(as(c, ID, PLACE)).rejects.toMatchObject(refused("ingestor.guard_shown: public.road_context_features"));
        await register(c, but());
        await as(c, ID, PLACE);
      });
    });

    it("moves the feeds of a trigger's arguments to the table, where they pass until their facts hold them back; run again, it changes nothing", async () => {
      await planted(async (c) => {
        await c.query("create or replace trigger road_events_shown before insert or update on public.road_events for each row when (current_user = 'viafrei_ingestor') execute function ingestor.guard_shown('vf0438_new', 'vf0438_a')");
        const state = (): Promise<unknown[]> =>
          q(
            c,
            `select x.table_name, x.known_feeds, x.readers_ask_rule, g.tgnargs, pg_get_triggerdef(g.oid) def from ingestor.target_tables x
               join pg_trigger g on 'public.' || g.tgrelid::regclass = x.table_name and g.tgname = split_part(x.table_name, '.', 2) || '_shown'
              where x.table_name in ('public.road_events', 'public.road_context_features') order by 1`,
          );
        const def = (table: string): string => `CREATE TRIGGER ${table}_shown BEFORE INSERT OR UPDATE ON public.${table} FOR EACH ROW WHEN ((CURRENT_USER = 'viafrei_ingestor'::name)) EXECUTE FUNCTION ingestor.guard_shown()`;
        await c.query(FILE);
        const after = [
          { table_name: "public.road_context_features", known_feeds: [], readers_ask_rule: false, tgnargs: 0, def: def("road_context_features") },
          { table_name: "public.road_events", known_feeds: ["vf0438_a", "vf0438_new"], readers_ask_rule: false, tgnargs: 0, def: def("road_events") },
        ];
        expect(await state()).toEqual(after);
        await c.query(FILE);
        expect(await state()).toEqual(after);

        await c.query("delete from public.source_facts where source_id = any ($1)", [[ID, OTHER]]);
        await as(c, ID, EVENT(ID, "p1", 1));
        await expect(as(c, OTHER, EVENT(OTHER, "p2", 2))).rejects.toMatchObject(refused("ingestor.guard_shown"));
        for (const [what, changes] of HELD) {
          await register(c, but(changes));
          await expect(as(c, ID, EVENT(ID, "p3", 3)), what).rejects.toMatchObject(refused("ingestor.guard_shown"));
        }
      });
    });
  });

  describe("0439 marks on readings", () => {
    const MARK = (table: string): string => `update public.${table} set confidentiality = 'internalUse' returning source_feed s`;
    const STATUS = (feed: string): string =>
      `insert into public.charging_point_status (evse_id, observed_at, source_feed, status, exchange_protocol, raw) values ('DE*VFT*${feed}', now(), '${feed}', 'AVAILABLE', 'snapshotPull', '{}')`;

    it("the ingestor marks the charging states of its own source alone, and nothing else of them", async () => {
      await planted(async (c) => {
        for (const id of [ID, OTHER]) {
          await register(c, but({ charging: { role: "status" } }, id));
          await as(c, id, STATUS(id));
        }
        expect(await as(c, ID, MARK("charging_point_status"))).toEqual([{ s: ID }]);
        const marks = "select source_feed s, confidentiality m from public.charging_point_status order by 1";
        expect(await q(c, marks)).toEqual([{ s: ID, m: "internalUse" }, { s: OTHER, m: null }]);
        // what readers answer from follows
        expect(await q(c, marks.replace("charging_point_status", "charging_point_status_newest"))).toEqual([{ s: ID, m: "internalUse" }, { s: OTHER, m: null }]);
        for (const sql of ["update public.charging_point_status set status = 'x'", "update public.charging_point_status set source_feed = 'x', confidentiality = null", "delete from public.charging_point_status"]) {
          await expect(as(c, ID, sql), sql).rejects.toMatchObject({ code: "42501" });
        }
        // the platform's again: none of it is the ingestor's
        await c.query("select ingestor.give_feed($1, 'platform')", [ID]);
        expect(await as(c, ID, MARK("charging_point_status"))).toEqual([]);
      });
    });

    it("nothing the ingestor makes itself runs with the owner's rights when it marks a state", async () => {
      await planted(async (c) => {
        await register(c, but({ charging: { role: "status" } }));
        await as(c, ID, STATUS(ID));
        const runs = "select source_feed s, ticks n from public.charging_status_runs";
        expect(await q(c, runs)).toEqual([{ s: ID, n: 1 }]);
        // a table of the name the function once made its own under, with a trigger that says as whom it runs
        await as(c, ID, "create temp table vf_seen (who text)");
        await as(c, ID, "create temp table charging_status_runs_keys (observed_at timestamptz, source_feed text, source_run_id bigint)");
        await as(c, ID, "create function pg_temp.vf_who() returns trigger language plpgsql as $f$ begin insert into pg_temp.vf_seen values (current_user); return new; end $f$");
        await as(c, ID, "create trigger vf_who before insert on pg_temp.charging_status_runs_keys for each row execute function pg_temp.vf_who()");
        expect(await as(c, ID, MARK("charging_point_status"))).toEqual([{ s: ID }]);
        expect(await q(c, "select who from pg_temp.vf_seen")).toEqual([]);
        // a state nobody may see is in no run
        expect(await q(c, runs)).toEqual([]);

        // nor can it hang one of the table's functions on a table of its own, and have it write what it made up
        const definer = await q<{ f: string }>(c, "select distinct p.proname f from pg_trigger g join pg_proc p on p.oid = g.tgfoid where g.tgrelid = 'public.charging_point_status'::regclass and p.prosecdef order by 1");
        expect(definer.map((x) => x.f)).toEqual(["charging_point_status_newest_delta_note", "charging_point_status_newest_delta_restate", "charging_point_status_newest_note", "charging_point_status_newest_restate", "charging_status_runs_note", "charging_status_runs_recompute"]);
        await as(c, ID, "create temp table vf_mine (like public.charging_point_status)");
        for (const { f: name } of definer) {
          await expect(as(c, ID, `create trigger x after insert on pg_temp.vf_mine for each row execute function public.${name}()`), name).rejects.toMatchObject(refused("permission denied for function"));
        }
      });
    });

    it("PUBLIC may execute no SECURITY DEFINER function of ours, but for two that only read what is public", async () => {
      // 0312's two look a place or a motorway's line up for the views, which every reader runs; both are stable, so they write nothing
      const READ_ONLY = ["contract_junction_land(geography)", "contract_road_shape(text)"];
      const open = await q(
        t.pool,
        `select p.oid::regprocedure::text f, p.provolatile::text v from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where p.prosecdef and n.nspname !~ '^(pg_|information_schema$)' and has_function_privilege('public', p.oid, 'execute')
            and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e') order by 1`,
      );
      expect(open).toEqual(READ_ONLY.map((f) => ({ f, v: "s" })));
    });

    it("the ingestor marks the car park readings of its own source alone, and nothing else of them", async () => {
      await planted(async (c) => {
        await c.query(`insert into public.parking_facilities (id, source_feed, external_id, kind, geom, attribution_id) values (1, '${ID}', 'a', 'car_park', ${AT}, 'x'), (2, '${OTHER}', 'b', 'car_park', ${AT}, 'x')`);
        for (const [n, id] of [ID, OTHER].entries()) await as(c, id, `insert into public.parking_occupancy (observed_at, facility_id, source_feed, raw, spaces_free) values (now(), ${String(n + 1)}, '${id}', '{}', 10)`);
        expect(await as(c, ID, MARK("parking_occupancy").replace(" returning", ` where source_feed = '${ID}' returning`))).toEqual([{ s: ID }]);
        await expect(as(c, ID, MARK("parking_occupancy"))).rejects.toMatchObject(refused("guard_owner"));
        await expect(as(c, ID, "update public.parking_occupancy set spaces_free = 0")).rejects.toMatchObject({ code: "42501" });
        expect(await q(c, "select source_feed s, confidentiality m from public.parking_occupancy order by 1")).toEqual([{ s: ID, m: "internalUse" }, { s: OTHER, m: null }]);
      });
    });

    it("the ingestor reads which motorway a point is on, and says of a rest area whether it is managed", async () => {
      await planted(async (c) => {
        expect(await as(c, ID, "select cid, tabcd, lcd, road_number, pos_off_lcd, geom from public.tmc_locations limit 0")).toEqual([]);
        // every column since 0451
        expect(await as(c, ID, "select name from public.tmc_locations limit 0")).toEqual([]);
        await as(c, ID, `insert into public.parking_facilities (source_feed, external_id, kind, geom, attribution_id, managed) values ('${ID}', 'a', 'rest_area', ${AT}, 'x', true), ('${ID}', 'b', 'rest_area', ${AT}, 'x', default)`);
        expect(await q(c, "select external_id e, managed m from public.parking_facilities order by 1")).toEqual([{ e: "a", m: true }, { e: "b", m: null }]);
      });
    });
  });

  describe("0440 kept changes", () => {
    it("facts name whole hours from 24 to 336 and nothing else, and are stored; without them nothing is asked", async () => {
      await planted(async (c) => {
        for (const keep of [24, 29, 30, 72, 99, 100, 299, 300, 329, 330, 336]) {
          await register(c, but({ changes: { keep_h: keep } }));
          expect(await q(c, "select facts #> '{changes,keep_h}' k from public.source_facts where source_id = $1", [ID])).toEqual([{ k: keep }]);
        }
        for (const changes of [null, 72, [72], "72h"]) await expect(register(c, but({ changes })), JSON.stringify(changes)).rejects.toMatchObject(refused("changes is no object", "22023"));
        for (const changes of [{}, { keep: 72 }, { keep_h: 72, more: 1 }]) await expect(register(c, but({ changes })), JSON.stringify(changes)).rejects.toMatchObject(refused("not keep_h alone", "22023"));
        for (const keep of [0, 7, 23, 337, 340, 400, 1000, 72.5, -72, "72", null, true]) {
          await expect(register(c, but({ changes: { keep_h: keep } })), String(keep)).rejects.toMatchObject(refused("no whole number from 24 to 336", "22023"));
        }
        await register(c, but());
      });
    });

    it("the ingestor clears the changes of its own events, of every day, and of nobody else's", async () => {
      await planted(async (c) => {
        const tick = (p: string, back: string): string => `insert into public.road_event_ticks (observed_at, feed_key, source_id, publication_id, version, payload) values (now() - interval '${back}', '${ID}', 'vf0438_list', '${p}', 1, '{}')`;
        for (const [n, p] of ["p1", "p2"].entries()) {
          await as(c, ID, EVENT(ID, p, n + 1));
          for (const back of ["0 s", "1 day", "2 days"]) await as(c, ID, tick(p, back));
        }
        await c.query(EVENT("vf_platform", "p3", 3));
        await c.query(tick("p3", "0 s").replace(ID, "vf_platform"));
        const clear = "select ingestor.clear_event_changes($1::bigint[])::int n";
        await expect(as(c, ID, "delete from public.road_event_ticks")).rejects.toMatchObject({ code: "42501" });
        await expect(as(c, ID, clear, [[1, 3]])).rejects.toMatchObject(refused("event 3 is not of this transaction's source"));
        await expect(as(c, "vf_platform", clear, [[3]])).rejects.toMatchObject(refused("is not the ingestor's"));
        await expect(as(c, "", clear, [[1]])).rejects.toMatchObject(refused("is not the ingestor's"));
        expect(await as(c, ID, clear, [[1, 999]])).toEqual([{ n: 3 }]);
        expect(await q(c, "select publication_id p, count(*)::int n from public.road_event_ticks group by 1 order by 1")).toEqual([{ p: "p2", n: 3 }, { p: "p3", n: 1 }]);
        const run = "select rolname r from pg_roles where not rolsuper and rolname !~ '^pg_' and has_function_privilege(oid, $1, 'execute') order by 1";
        expect(await q(c, run, ["ingestor.clear_event_changes(bigint[])"])).toEqual([{ r: "viafrei_ingestor" }]);
        expect(await q(c, run, ["ingestor.rekey_places(text, text, text, text)"])).toEqual([]);
      });
    });

    it("retain keeps the days the longest value of the enabled sources asks for, of this table alone, and never fewer than the policy", async () => {
      const today = utcDay(new Date());
      const now = new Date(`${today}T12:00:00Z`);
      const d = (n: number): string => addDays(today, -n);
      const rel = (table: string, n: number): string => `${table}_${d(n).replaceAll("-", "")}`;
      const c = await t.pool.connect();
      try {
        for (const table of ["road_event_ticks", "transit_delays"]) {
          for (const n of [2, 3, 4, 5]) await c.query(`create table if not exists public.${rel(table, n)} partition of public.${table} for values from ('${d(n)}') to ('${d(n - 1)}')`);
        }
        for (const n of [2, 3, 4, 5]) {
          await c.query(`insert into public.road_event_ticks (observed_at, feed_key, source_id, publication_id, version, payload) values ('${d(n)} 12:00+00', 'vf_platform', 'x', 'p', 1, '{}')`);
          await c.query(`insert into public.transit_delays (observed_at, feed_ts, trip_id) values ('${d(n)} 12:00+00', '${d(n)} 12:00+00', 'x')`);
        }
        await c.query(`create table public.${rel("road_event_ticks", 6)} (like public.road_event_ticks)`);
        const facts = async (id: string, changes: Record<string, Json>): Promise<void> => {
          await c.query("begin");
          await registeredSource(c, id);
          await register(c, but(changes, id));
          await c.query("commit");
        };
        /** How many days back each day is that would go. */
        const goes = async (table: string): Promise<number[]> => {
          const { lines } = await retain(t.pool, { apply: false, now });
          return [2, 3, 4, 5, 6].filter((n) => lines.some((l) => l.startsWith(`· would drop ${rel(table, n)} `)));
        };
        const all = [2, 3, 4, 5, 6];
        expect(await goes("road_event_ticks")).toEqual(all);
        await facts(ID, {});
        expect(await goes("road_event_ticks")).toEqual(all);
        await facts(ID, { changes: { keep_h: 72 } });
        expect(await goes("road_event_ticks")).toEqual([4, 5, 6]);
        expect(await goes("transit_delays")).toEqual([2, 3, 4, 5]);
        await facts(OTHER, { changes: { keep_h: 73 } });
        expect(await goes("road_event_ticks")).toEqual([5, 6]);
        await facts(OTHER, { changes: { keep_h: 144 } });
        expect(await goes("road_event_ticks")).toEqual([]);
        await facts(OTHER, { changes: { keep_h: 144 }, enabled: false });
        expect(await goes("road_event_ticks")).toEqual([4, 5, 6]);
        await facts(ID, { changes: { keep_h: 24 } });
        expect(await goes("road_event_ticks")).toEqual(all);
        await c.query("update public.partition_retention set keep_days = 4 where table_name = 'road_event_ticks'");
        expect(await goes("road_event_ticks")).toEqual([5, 6]);
      } finally {
        await c.query("rollback");
        await c.query("delete from ingestor.sources where id = any ($1)", [[ID, OTHER]]);
        await c.query("delete from public.feed_catalog where feed_key = any ($1)", [[ID, OTHER]]);
        await c.query("delete from public.road_event_ticks");
        await c.query("update public.partition_retention set keep_days = 1 where table_name = 'road_event_ticks'");
        c.release();
      }
    });
  });

  describe("0441 a key of their own", () => {
    const OLD = "vf0438_old";
    const move = (c: pg.PoolClient, from: string | null, to: string | null, table: string | null, runs: string | null = from): Promise<unknown[]> => q(c, "select ingestor.rekey_places($1, $2, $3, $4)::int n", [from, to, table, runs]);
    /** A failure leaves the transaction usable. */
    const no = async (c: pg.PoolClient, args: readonly [string | null, string | null, string | null, (string | null)?], word: string, code: string): Promise<void> => {
      await c.query("savepoint m");
      await expect(move(c, ...args), word).rejects.toMatchObject(refused(word, code));
      await c.query("rollback to savepoint m");
    };
    const PARKS = "public.parking_facilities";
    const SITES = "public.charging_sites";
    const places = (fn: (c: pg.PoolClient) => Promise<void>): Promise<void> =>
      planted(async (c) => {
        await c.query("insert into public.feed_catalog (feed_key, provider, display_name, licence_id, published_by) values ($1, 't', 'T', 'x', 'platform')", [OLD]);
        await c.query(
          `insert into public.parking_facilities (id, source_feed, external_id, kind, geom, attribution_id, facilities, facilities_source, first_seen_at, updated_at, closed_at, source_run_id) values
             (11, '${OLD}', 'a', 'truck', ${AT}, 'vf_credit', '{toilet}', '${OLD}', '2026-01-01', '2026-01-02', null, 5),
             (12, '${OLD}', 'b', 'truck', ${AT}, 'vf_credit', '{toilet}', 'vf_third', '2026-01-01', '2026-01-02', '2026-01-03', 5),
             (13, 'vf_third', 'a', 'truck', ${AT}, 'x', '{toilet}', '${OLD}', '2026-01-01', '2026-01-02', null, 5)`,
        );
        await c.query(
          `insert into public.charging_sites (source_feed, site_id, name, geom, first_seen_at, updated_at, source_run_id) values
             ('${OLD}', 's1', 'Ladepark', ${AT}, '2026-01-01', '2026-01-02', 5), ('vf_third', 's1', 'Ladepark', ${AT}, '2026-01-01', '2026-01-02', 5)`,
        );
        await fn(c);
      });

    it("the places have the new key, and their ids, credit and times stay; the same call turned round is the way back", async () => {
      await places(async (c) => {
        const parks = (): Promise<unknown[]> =>
          q(c, "select id::int, source_feed, external_id x, attribution_id a, facilities_source fs, first_seen_at::date::text f, updated_at::date::text u, closed_at is null o, source_run_id::int r from public.parking_facilities order by id");
        const park = (id: number, source_feed: string, x: string, a: string, fs: string, o: boolean, r: number | null): unknown => ({ id, source_feed, x, a, fs, f: "2026-01-01", u: "2026-01-02", o, r });
        expect(await move(c, OLD, ID, PARKS)).toEqual([{ n: 2 }]);
        expect(await parks()).toEqual([park(11, ID, "a", "vf_credit", ID, true, null), park(12, ID, "b", "vf_credit", "vf_third", false, null), park(13, "vf_third", "a", "x", OLD, true, 5)]);
        expect(await move(c, OLD, OTHER, SITES)).toEqual([{ n: 1 }]);
        expect(await q(c, "select source_feed, site_id s, first_seen_at::date::text f, updated_at::date::text u, source_run_id::int r from public.charging_sites order by 1")).toEqual([
          { source_feed: OTHER, s: "s1", f: "2026-01-01", u: "2026-01-02", r: null },
          { source_feed: "vf_third", s: "s1", f: "2026-01-01", u: "2026-01-02", r: 5 },
        ]);
        // the source writes them now: the same row, by the same id
        await as(c, ID, "update public.parking_facilities set name = 'x' where id = 11");
        await no(c, [OLD, ID, PARKS], "has rows of vf0438_new already", "23505");

        await no(c, [ID, OLD, PARKS], "is not registered as the ingestor's", "P0002");
        await c.query("select ingestor.take_feed($1, $1)", [OLD]);
        // the platform runs nothing for a key of the ingestor's, so none has to be named
        expect(await move(c, ID, OLD, PARKS, null)).toEqual([{ n: 2 }]);
        await no(c, [ID, OTHER, PARKS], "public.parking_facilities has no row of vf0438_new", "P0002");
        expect(await q(c, "select count(*)::int n from public.parking_facilities where source_feed = $1 and facilities_source = any ($2)", [OLD, [OLD, "vf_third"]])).toEqual([{ n: 2 }]);
      });
    });

    it("refuses what is no move, a key that is not ready, points left behind, and an open run", async () => {
      await places(async (c) => {
        for (const args of [[null, ID, PARKS], [OLD, null, PARKS], [ID, ID, PARKS], [OLD, ID, null], [OLD, ID, "public.charging_points"], [OLD, ID, "parking_facilities"]] as const) await no(c, args, "name two keys", "22023");
        await no(c, [OLD, "vf0438_nobody", SITES], "is not registered as the ingestor's", "P0002");
        await no(c, ["vf0438_nobody", ID, SITES], "no feed_key vf0438_nobody", "P0002");
        // where the platform runs the old key has to be known, or an open run is not seen
        await no(c, [OLD, ID, PARKS, null], "the platform schedules no source vf0438_old", "22023");
        await no(c, [OLD, ID, PARKS, "vf0438_typo"], "the platform schedules no source vf0438_typo", "22023");
        await c.query("savepoint r");
        await c.query("insert into public.source_schedule (source_key, host, state, declared_cadence_s, granted_cadence_s, floor_s) values ('vf0438_worker', 'ingest-dwd', 'active', 60, 60, 60)");
        expect(await move(c, OLD, ID, PARKS, "vf0438_worker")).toEqual([{ n: 2 }]);
        await c.query("update public.source_schedule set source_key = $1 where source_key = 'vf0438_worker'", [OLD]);
        expect(await move(c, OLD, ID, SITES, null)).toEqual([{ n: 1 }]);
        await c.query("rollback to savepoint r");
        await c.query(`insert into public.charging_points (source_feed, point_key, site_id, evse_id, geom) values ('${OLD}', 'p1', 's1', 'DE*VFT*E1', ${AT})`);
        await no(c, [OLD, ID, SITES], "has points of vf0438_old", "23503");
        await c.query("delete from public.charging_points where source_feed = $1", [OLD]);

        for (const key of [OLD, ID, "vf0438_worker"]) {
          for (const sql of [
            `insert into public.ingest_runs (provider, status, started_at) values ('${key}', 'running', now() - interval '5 hours')`,
            `insert into public.source_schedule (source_key, host, state, declared_cadence_s, granted_cadence_s, floor_s, running_since, heartbeat_at) values ('${key}', 'ingest-dwd', 'running', 60, 60, 60, now() - interval '1 hour', now())`,
          ]) {
            await c.query("savepoint r");
            await c.query(sql);
            await c.query("insert into public.source_schedule (source_key, host, state, declared_cadence_s, granted_cadence_s, floor_s) values ('vf0438_worker', 'ingest-dwd', 'active', 60, 60, 60) on conflict do nothing");
            await no(c, [OLD, ID, PARKS, key === "vf0438_worker" ? key : OLD], "has an open run", "55006");
            await c.query("rollback to savepoint r");
          }
        }
        await c.query("savepoint r");
        await c.query("insert into ingestor.runs (source_id, status, started_at) values ($1, 'running', now())", [ID]);
        await c.query("insert into ingestor.source_state (source_id, next_due_at) values ($1, now() + interval '1 hour') on conflict (source_id) do update set next_due_at = excluded.next_due_at", [ID]);
        await no(c, [OLD, ID, PARKS], "has an open run", "55006");
        await c.query("rollback to savepoint r");
        // runs that ended, or were left open long ago, stop nothing
        await c.query(`insert into public.ingest_runs (provider, status, started_at) values ('${OLD}', 'running', now() - interval '7 hours'), ('${OLD}', 'ok', now())`);
        expect(await move(c, OLD, ID, PARKS)).toEqual([{ n: 2 }]);
      });
    });

    it("the new keys are read by the rules the old one had: consumer answers alone", async () => {
      await places(async (c) => {
        await register(c, but({ ...READERS, "display.class": null, charging: { role: "site" } }));
        expect(await q(c, "select role, writer from public.charging_feed_register where feed_key = $1", [ID])).toEqual([{ role: "site", writer: "ingestor" }]);
        expect(await q(c, "select (ingestor.register_row_of($1)).use_classes::text u, (select count(*)::int from public.source_rules where $1 ~ pattern) rules", [ID])).toEqual([{ u: "{consumer}", rules: 0 }]);
        await move(c, OLD, ID, SITES);
        await as(c, ID, "update public.charging_sites set name = 'Ladepark 2'");
        expect(await q(c, "select source_feed s, name from public.charging_sites order by 1")).toEqual([{ s: ID, name: "Ladepark 2" }, { s: "vf_third", name: "Ladepark" }]);
      });
    });
  });

  describe("0442 the translation's role", () => {
    const KEY = "a".repeat(64);
    const translator = async <T>(c: pg.PoolClient, sql: string): Promise<T[]> => {
      await c.query("savepoint x");
      try {
        await c.query("set local role viafrei_translate");
        const r = await c.query(sql);
        await c.query("reset role");
        return r.rows as T[];
      } catch (e) {
        await c.query("rollback to savepoint x");
        throw e;
      }
    };

    it("reads the streets and places near a point, and no more of them", async () => {
      await planted(async (c) => {
        await c.query(
          `insert into public.osm_addresses (osm_type, osm_id, street, house_number, postcode, street_norm, house_number_norm, geom, extract_date)
             values ('node', 1, 'Lange Gasse', '1', '99999', 'lange gasse', '1', ${AT}, '2026-12-24')`,
        );
        await c.query(`insert into public.gazetteer_places (kind, name, name_norm, geom, source_id, external_id) values ('city', 'Teststadt', 'teststadt', ${AT}, 'geonames', 'vf0442')`);
        const near = `st_dwithin(geom, ${AT}::geography, 200)`;
        expect(await translator(c, `select street from public.osm_addresses where closed_at is null and street is not null and ${near} order by geom <-> ${AT}::geography limit 1`)).toEqual([{ street: "Lange Gasse" }]);
        expect(await translator(c, `select name from public.gazetteer_places where closed_at is null and kind = 'city' and name_norm = 'teststadt' and ${near}`)).toEqual([{ name: "Teststadt" }]);
        for (const sql of ["select house_number from public.osm_addresses", "select population from public.gazetteer_places", "delete from public.osm_addresses", "update public.gazetteer_places set name = 'x'", "select 1 from public.road_events"]) {
          await expect(translator(c, sql), sql).rejects.toMatchObject({ code: "42501" });
        }
      });
    });

    it("removes the translations nobody has read for a time, and changes no text", async () => {
      await planted(async (c) => {
        await c.query("delete from public.translation_cache");
        await c.query(`insert into public.translation_cache (key, lang, model, text, created_at, last_used_at) values ('${KEY}', 'en', 'vf-test', 'old', now() - interval '100 days', now() - interval '91 days'), ('${KEY}', 'tr', 'vf-test', 'new', now() - interval '100 days', now())`);
        expect(await translator(c, "delete from public.translation_cache where last_used_at < now() - interval '90 days' returning lang")).toEqual([{ lang: "en" }]);
        await expect(translator(c, "update public.translation_cache set text = 'x'")).rejects.toMatchObject({ code: "42501" });
        expect(await q(c, "select lang from public.translation_cache")).toEqual([{ lang: "tr" }]);
      });
    });
  });
});
