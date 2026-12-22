/**
 * 0416: the ingestor writes into seven existing platform tables for the feeds handed to it.
 *
 *  - grants: SELECT, INSERT, UPDATE on each of the seven, no DELETE; USAGE on the two id sequences;
 *  - the trigger <table>_ingestor_owner on each of the seven, and it never acts for the platform's or the API's role;
 *  - as viafrei_ingestor: a row of its owned feed under its source passes; another source's row, a row of a feed it
 *    does not own, and an update of another feed's row are refused (42501);
 *  - take_feed refuses while the platform has an open run (source_schedule or ingest_runs), give_feed while the
 *    ingestor has one; a run closed as the boot or the lease closes it no longer blocks; both set the charging writer;
 *  - a run a killed process left open blocks no more: ingest_runs after 6 hours, source_schedule 10 minutes after its
 *    last mark, the ingestor's once its lease (source_state.next_due_at) is over;
 *  - a feed the platform schedules under another key is taken only with that key named, and an open run under it refuses;
 *  - a second takeover starts the source afresh: last_success_at, the validators, the cursor and the failure count are
 *    cleared, the provider's limits, the next due time and the last run's record are kept, another source's row is not touched;
 *  - only the functions' owner runs take_feed and give_feed: no other role has EXECUTE;
 *  - street_bays_source_registered takes the four new bay sources;
 *  - the trigger takes under a quarter of the platform's write of 20 000 rows, as EXPLAIN ANALYZE times it (measured: 13.5 %).
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { REPO } from "./helpers.js";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0416 ingestor existing tables", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0416 test did not run");
    });
  });
}

const TABLES = ["hh_roadworks", "hh_cameras", "speed_enforcement", "road_context_features", "opendata_roadworks", "hydrogen_stations", "street_bays"];
const FEED = "vf0416_bays";
const OTHER = "vf0416_other";

describe.skipIf(url === undefined)("0416 ingestor existing tables", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "ing0416");
  const q = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []): Promise<T[]> => (await t.pool.query(sql, p)).rows as T[];

  /** Runs `fn` as `role` with viafrei.source_id = `source`, in a transaction rolled back after. */
  const as = async <T>(role: string, source: string | null, fn: (run: (sql: string, p?: unknown[]) => Promise<unknown>) => Promise<T>): Promise<T> => {
    const c = await t.pool.connect();
    try {
      await c.query("begin");
      await c.query(`set local role ${role}`);
      if (source !== null) await c.query("select set_config('viafrei.source_id', $1, true)", [source]);
      return await fn(async (sql, p) => (await c.query<Record<string, unknown>>(sql, p)).rows);
    } finally {
      await c.query("rollback");
      c.release();
    }
  };

  const catalogue = async (key: string, publisher: string): Promise<void> => {
    await t.pool.query(
      `insert into public.feed_catalog (feed_key, display_name, provider, licence_id, licence_label, attribution, cadence_s, min_interval_s, enabled, registry_version, published_by)
       values ($1, $1, 'test', 'CC-BY-4.0', 'x', 'x', 3600, 60, true, 'test', $2)
       on conflict (feed_key) do update set published_by = excluded.published_by`,
      [key, publisher],
    );
  };

  /** Registers `id` as a source of the ingestor: its runs and its state name it. */
  const source = async (id: string): Promise<void> => {
    await t.pool.query(
      `insert into ingestor.sources (id, name, domain, provider, config_sha256, status, publisher, country, added_in, licence_id, attribution, trust, schedule, registered_by)
       values ($1, $1, 'street_bays', 'test', repeat('0', 64), 'enabled', 'Test', 'DE', '0.0.1', 'CC-BY-4.0', 'Test', 50, '{}'::jsonb, 'test') on conflict (id) do nothing`,
      [id],
    );
  };

  it("grants SELECT, INSERT and UPDATE on the seven tables and no DELETE, and USAGE on the two id sequences", async () => {
    for (const table of TABLES) {
      const [r] = await q<Record<string, boolean>>(
        `select has_table_privilege('viafrei_ingestor', $1, 'select') s, has_table_privilege('viafrei_ingestor', $1, 'insert') i,
                has_table_privilege('viafrei_ingestor', $1, 'update') u, has_table_privilege('viafrei_ingestor', $1, 'delete') d`,
        [`public.${table}`],
      );
      expect(r, table).toEqual({ s: true, i: true, u: true, d: false });
    }
    for (const s of ["public.speed_enforcement_id_seq", "public.hydrogen_stations_id_seq"]) {
      expect((await q("select has_sequence_privilege('viafrei_ingestor', $1, 'usage') ok", [s]))[0], s).toEqual({ ok: true });
    }
  });

  it("has the trigger <table>_ingestor_owner on each of the seven tables, and no row-level security on them", async () => {
    expect(
      await q(
        `select c.relname t, tg.tgname g, c.relrowsecurity rls from pg_trigger tg join pg_class c on c.oid = tg.tgrelid
          where tg.tgfoid = 'ingestor.guard_owner()'::regprocedure and c.relname = any($1) order by 1`,
        [TABLES],
      ),
    ).toEqual([...TABLES].sort().map((x) => ({ t: x, g: `${x}_ingestor_owner`, rls: false })));
  });

  it("as the ingestor: its own feed under its source passes; another source, a feed not its own and another feed's row are refused", async () => {
    await catalogue(FEED, "ingestor");
    await catalogue(OTHER, "platform");
    const bay = (feed: string, key: string): string =>
      `insert into public.street_bays (source_feed, source_publisher, bay_id, external_id, kind, geom, first_seen_at, last_seen_at)
       values ('${feed}', 'test', split_part('${feed}', '_', 1) || ':${key}', '${key}', 'disabled', ST_SetSRID(ST_MakePoint(7.46, 51.51), 4326)::geography, now(), now())`;
    // the check names the bay feeds: it is away while the test's two feeds are in the table, and comes back after
    await t.pool.query("alter table public.street_bays drop constraint street_bays_source_registered");
    try {
      await t.pool.query(bay(OTHER, "o1"));
      await as("viafrei_ingestor", FEED, async (run) => {
        await run(bay(FEED, "b1"));
      });
      await expect(as("viafrei_ingestor", OTHER, async (run) => run(bay(FEED, "b2")))).rejects.toMatchObject({ code: "42501" });
      await expect(as("viafrei_ingestor", OTHER, async (run) => run(bay(OTHER, "b3")))).rejects.toMatchObject({ code: "42501" });
      await expect(
        as("viafrei_ingestor", FEED, async (run) => run(`update public.street_bays set source_feed = '${FEED}' where source_feed = '${OTHER}'`)),
      ).rejects.toMatchObject({ code: "42501" });
      // the platform's role (the owner) and the API's are not touched: a row of a feed the ingestor owns, under no source
      await t.pool.query(bay(FEED, "p1"));
      await as("api_reader", null, async (run) => run("select count(*) from public.street_bays"));
    } finally {
      await t.pool.query(`delete from public.street_bays where source_feed in ('${FEED}', '${OTHER}')`);
      await t.pool.query(
        "alter table public.street_bays add constraint street_bays_source_registered check (source_feed in ('dortmund_parksensoren_bays', 'frankfurt_behindertenparkplaetze', 'hh-behindertenstellplaetze', 'koeln-behindertenparkplaetze', 'neuss-behindertenparkplaetze', 'ulm-behindertenparkplaetze'))",
      );
    }
  });

  it("take_feed refuses while the platform has an open run, give_feed while the ingestor has one; a closed crash no longer blocks; both set the charging writer", async () => {
    await catalogue(OTHER, "platform");
    await source(OTHER);
    await t.pool.query("insert into public.charging_feed_register (feed_key, source_id, role, site_rank, writer) values ($1, $1, 'site', 9, 'app') on conflict (feed_key) do update set writer = 'app'", [OTHER]);
    const [run] = await q<{ id: string }>("insert into public.ingest_runs (provider, status) values ($1, 'running') returning id", [OTHER]);
    await expect(t.pool.query("select ingestor.take_feed($1, $1)", [OTHER])).rejects.toMatchObject({ code: "55006" });
    // the platform's boot closes a crashed run as interrupted: it blocks no more
    await t.pool.query("update public.ingest_runs set status = 'interrupted', finished_at = now() where id = $1", [run!.id]);
    expect(await q("select ingestor.take_feed($1, $1) was", [OTHER])).toEqual([{ was: "platform" }]);
    expect(await q("select c.published_by p, r.writer w from public.feed_catalog c join public.charging_feed_register r using (feed_key) where feed_key = $1", [OTHER])).toEqual([
      { p: "ingestor", w: "ingestor" },
    ]);
    const [own] = await q<{ id: string }>("insert into ingestor.runs (source_id, status) values ($1, 'running') returning id", [OTHER]);
    await t.pool.query("insert into ingestor.source_state (source_id, next_due_at) values ($1, clock_timestamp() + interval '11 minutes')", [OTHER]);
    await expect(t.pool.query("select ingestor.give_feed($1, 'platform')", [OTHER])).rejects.toMatchObject({ code: "55006" });
    // the ingestor's lease reaps a crashed run as an error (RunAbandoned): it blocks no more
    await t.pool.query("update ingestor.runs set status = 'error', finished_at = clock_timestamp(), error_class = 'RunAbandoned' where id = $1", [own!.id]);
    await t.pool.query("select ingestor.give_feed($1, 'platform')", [OTHER]);
    expect(await q("select c.published_by p, r.writer w from public.feed_catalog c join public.charging_feed_register r using (feed_key) where feed_key = $1", [OTHER])).toEqual([
      { p: "platform", w: "app" },
    ]);
  });

  it("a run a killed process left open blocks no more: ingest_runs after 6 hours, the schedule 10 minutes after its last mark, the ingestor's after its lease", async () => {
    const TAKEN = "vf0416_dead";
    await catalogue(TAKEN, "platform");
    await source(TAKEN);
    const take = (): Promise<unknown> => t.pool.query("select ingestor.take_feed($1, $1)", [TAKEN]);
    const give = (): Promise<unknown> => t.pool.query("select ingestor.give_feed($1, 'platform')", [TAKEN]);

    const [run] = await q<{ id: string }>("insert into public.ingest_runs (provider, status, started_at) values ($1, 'running', now() - interval '5 hours') returning id", [TAKEN]);
    await expect(take(), "ingest_runs open for 5 hours").rejects.toMatchObject({ code: "55006" });
    await t.pool.query("update public.ingest_runs set started_at = now() - interval '7 hours' where id = $1", [run!.id]);
    await take();
    await give();

    // running for a day: the last mark decides, and without one the start does
    await t.pool.query(
      `insert into public.source_schedule (source_key, host, state, declared_cadence_s, granted_cadence_s, floor_s, running_since, heartbeat_at)
       values ($1, 'ingest-dwd', 'running', 60, 60, 60, now() - interval '1 day', now() - interval '1 minute')`,
      [TAKEN],
    );
    await expect(take(), "marked a minute ago").rejects.toMatchObject({ code: "55006" });
    await t.pool.query("update public.source_schedule set heartbeat_at = now() - interval '11 minutes' where source_key = $1", [TAKEN]);
    await take();
    await give();
    await t.pool.query("update public.source_schedule set running_since = now() - interval '1 minute', heartbeat_at = null where source_key = $1", [TAKEN]);
    await expect(take(), "started a minute ago, not marked yet").rejects.toMatchObject({ code: "55006" });
    await t.pool.query("update public.source_schedule set state = 'active', running_since = null where source_key = $1", [TAKEN]);
    await take();

    await t.pool.query("insert into ingestor.runs (source_id, status) values ($1, 'running')", [TAKEN]);
    await t.pool.query("insert into ingestor.source_state (source_id, next_due_at) values ($1, now() + interval '1 minute')", [TAKEN]);
    await expect(give(), "the lease runs").rejects.toMatchObject({ code: "55006" });
    await t.pool.query("update ingestor.source_state set next_due_at = now() - interval '1 second' where source_id = $1", [TAKEN]);
    await give();
    expect(await q("select published_by p from public.feed_catalog where feed_key = $1", [TAKEN])).toEqual([{ p: "platform" }]);
  });

  it("a feed the platform runs under another key is refused until the caller names it, and an open run under that key refuses too", async () => {
    const TAKEN = "vf0416_member";
    const SWEEP = "vf0416_sweep";
    await catalogue(TAKEN, "platform");
    await source(TAKEN);
    const take = (under?: string): Promise<unknown> =>
      under === undefined ? t.pool.query("select ingestor.take_feed($1)", [TAKEN]) : t.pool.query("select ingestor.take_feed($1, $2)", [TAKEN, under]);
    const give = (): Promise<unknown> => t.pool.query("select ingestor.give_feed($1, 'platform')", [TAKEN]);
    const schedule = (key: string): Promise<unknown> =>
      t.pool.query(
        `insert into public.source_schedule (source_key, host, state, declared_cadence_s, granted_cadence_s, floor_s, running_since, heartbeat_at)
         values ($1, 'ingest-mobilithek', 'running', 60, 60, 60, now() - interval '1 minute', now())`,
        [key],
      );
    const idle = (key: string): Promise<unknown> => t.pool.query("update public.source_schedule set state = 'active', running_since = null where source_key = $1", [key]);

    await expect(take(), "no row of its own, no key named").rejects.toMatchObject({ code: "22023" });
    await expect(take(SWEEP), "a key the platform does not schedule").rejects.toMatchObject({ code: "22023" });
    await schedule(SWEEP);
    await expect(take(), "the sweep runs, but nobody said so").rejects.toMatchObject({ code: "22023" });
    await expect(take(SWEEP), "the sweep's open run, by its mark").rejects.toMatchObject({ code: "55006" });
    await idle(SWEEP);
    const [run] = await q<{ id: string }>("insert into public.ingest_runs (provider, status) values ($1, 'running') returning id", [SWEEP]);
    await expect(take(SWEEP), "the sweep's open run, by its ledger row").rejects.toMatchObject({ code: "55006" });
    await t.pool.query("update public.ingest_runs set status = 'ok', finished_at = now() where id = $1", [run!.id]);
    await take(SWEEP);
    await give();

    // the feed's own open run counts when another key is named; with a row of its own the feed needs no name
    await schedule(TAKEN);
    await expect(take(SWEEP), "its own open run").rejects.toMatchObject({ code: "55006" });
    await idle(TAKEN);
    await take();
    expect(await q("select published_by p from public.feed_catalog where feed_key = $1", [TAKEN])).toEqual([{ p: "ingestor" }]);
  });

  it("the header's waiting call takes the feed in the gap between two cycles, and gives up on any other refusal at once", async () => {
    const TAKEN = "vf0416_wait";
    const SWEEP = "vf0416_busy";
    const head = readFileSync(join(REPO, "db", "migrations", "0416_ingestor_existing_tables.sql"), "utf8").split("\n");
    const from = head.indexOf("--   do $$");
    const block = head.slice(from, head.indexOf("--   end $$;", from) + 1).map((l) => l.slice(5)).join("\n");
    const wait = (under: string): Promise<unknown> => t.pool.query(block.replace("<feed_key>", TAKEN).replace("<runs_under>", under));
    await catalogue(TAKEN, "platform");
    await t.pool.query(
      `insert into public.source_schedule (source_key, host, state, declared_cadence_s, granted_cadence_s, floor_s, running_since, heartbeat_at)
       values ($1, 'ingest-mobilithek', 'running', 60, 60, 60, now(), now())`,
      [SWEEP],
    );
    await expect(wait("vf0416_nobody")).rejects.toMatchObject({ code: "22023" });
    const publisher = async (): Promise<unknown> => (await q<{ p: string }>("select published_by p from public.feed_catalog where feed_key = $1", [TAKEN]))[0]?.p;
    const waiting = wait(SWEEP);
    await new Promise((r) => setTimeout(r, 1_200));
    expect(await publisher(), "the cycle still runs").toBe("platform");
    await t.pool.query("update public.source_schedule set state = 'active', running_since = null where source_key = $1", [SWEEP]);
    await waiting;
    expect(await publisher()).toBe("ingestor");
  });

  it("a second takeover starts the source afresh: no success, validator, cursor or failure count of the first one; the provider's limits and the last run stay", async () => {
    const TAKEN = "vf0416_twice";
    const BESIDE = "vf0416_beside";
    const state = async (id: string): Promise<Record<string, unknown> | undefined> =>
      (
        await q(
          `select last_run_id::text run, last_status, last_success_at::text success, last_error_at::text error_at, last_error_class, consecutive_failures failures,
                  next_due_at::text due, etag, last_modified, cursor, limit_usage from ingestor.source_state where source_id = $1`,
          [id],
        )
      )[0];
    for (const id of [TAKEN, BESIDE]) {
      await catalogue(id, "platform");
      await source(id);
    }
    expect(await q("select ingestor.take_feed($1, $1) was", [TAKEN])).toEqual([{ was: "platform" }]);
    // every column filled, as the ingestor's runs of the first ownership leave it
    for (const id of [TAKEN, BESIDE]) {
      const [run] = await q<{ id: string }>("insert into ingestor.runs (source_id, status, finished_at) values ($1, 'error', clock_timestamp()) returning id", [id]);
      await t.pool.query(
        `insert into ingestor.source_state (source_id, last_run_id, last_status, last_success_at, last_error_at, last_error_class, consecutive_failures, next_due_at, etag, last_modified, cursor, limit_usage, updated_at)
         values ($1, $2, 'error', '2026-12-20 10:00+00', '2026-12-21 10:00+00', 'HttpStatus', 3, '2026-12-21 12:00+00', '"v1"', 'Sun, 20 Dec 2026 10:00:00 GMT', 'page-7', '{"day": 41}', '2026-12-21 10:00+00')`,
        [id, run!.id],
      );
    }
    const filled = (await state(TAKEN))!;
    expect(Object.values(filled)).not.toContain(null);
    const beside = await state(BESIDE);

    await t.pool.query("select ingestor.give_feed($1, 'platform')", [TAKEN]);
    expect(await state(TAKEN), "the way back leaves the state").toEqual(filled);
    expect(await q("select ingestor.take_feed($1, $1) was", [TAKEN])).toEqual([{ was: "platform" }]);

    expect(await state(TAKEN)).toEqual({ ...filled, success: null, etag: null, last_modified: null, cursor: null, failures: 0 });
    expect(await q("select updated_at > '2026-12-21 10:00+00' moved from ingestor.source_state where source_id = $1", [TAKEN])).toEqual([{ moved: true }]);
    expect(await state(BESIDE), "another source's state").toEqual(beside);
  });

  it("only the functions' owner runs take_feed and give_feed; the ingestor runs owns_feed alone", async () => {
    const roles = (await q<{ r: string }>("select rolname r from pg_roles where rolname like 'viafrei\\_%' or rolname like 'api\\_%'")).map((x) => x.r);
    expect(roles.length).toBeGreaterThan(3);
    for (const r of roles) {
      for (const f of ["ingestor.take_feed(text, text)", "ingestor.give_feed(text, text)", "ingestor.guard_owner()"]) {
        expect((await q("select has_function_privilege($1, $2, 'execute') ok", [r, f]))[0], `${r} ${f}`).toEqual({ ok: false });
      }
      expect((await q("select has_function_privilege($1, 'ingestor.owns_feed(text)', 'execute') ok", [r]))[0], r).toEqual({ ok: r === "viafrei_ingestor" });
    }
  });

  it("street_bays_source_registered takes the six bay sources and refuses another", async () => {
    expect(await q("select pg_get_constraintdef(oid) d from pg_constraint where conname = 'street_bays_source_registered'")).toEqual([
      {
        d: "CHECK ((source_feed = ANY (ARRAY['dortmund_parksensoren_bays'::text, 'frankfurt_behindertenparkplaetze'::text, 'hh-behindertenstellplaetze'::text, 'koeln-behindertenparkplaetze'::text, 'neuss-behindertenparkplaetze'::text, 'ulm-behindertenparkplaetze'::text])))",
      },
    ]);
  });

  it("the trigger takes under a quarter of the platform's write of a big table", async () => {
    // Timed inside one statement, so a busy machine slows the write and the trigger alike; the best of three.
    const write = `explain (analyze, format json) insert into public.street_bays (source_feed, source_publisher, bay_id, external_id, kind, geom, first_seen_at, last_seen_at)
      select 'dortmund_parksensoren_bays', 'test', 'dortmund:vf' || g, 'vf' || g, 'regular', ST_SetSRID(ST_MakePoint(7 + g * 1e-5, 51), 4326)::geography, now(), now()
        from generate_series(1, 20000) g`;
    type Explained = { "QUERY PLAN": { "Execution Time": number; Triggers: { "Trigger Name": string; Time: number; Calls: number }[] }[] };
    const shares: number[] = [];
    for (let i = 0; i < 3; i++) {
      const c = await t.pool.connect();
      try {
        await c.query("begin");
        const plan = (await c.query<Explained>(write)).rows[0]!["QUERY PLAN"][0]!;
        const trigger = plan.Triggers.find((x) => x["Trigger Name"] === "street_bays_ingestor_owner");
        expect(trigger?.Calls).toBe(20_000);
        shares.push(trigger!.Time / plan["Execution Time"]);
      } finally {
        await c.query("rollback");
        c.release();
      }
    }
    expect(Math.min(...shares), shares.join(" ")).toBeLessThan(0.25);
  }, 300_000);
});
