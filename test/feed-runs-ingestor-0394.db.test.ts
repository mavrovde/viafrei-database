/**
 * 0394: viafrei-ingestor inserts the runs of its own charging feeds into public.feed_runs, and the API's readers of
 * feed_runs stay as they were.
 *
 *  - the ingestor inserts a run of a feed the register gives it (writer = 'ingestor') under its viafrei.source_id,
 *    and nothing else: no run of a platform feed, of another source's feed, without a source; no update, delete or
 *    read;
 *  - the API's liveness statement (api_charging_status_liveness, verbatim from viafrei-api) finds the ingestor's
 *    cycle, and its last-body read (api_charging_last_bodies) dates it;
 *  - every reader reads every row (a constant-true read policy), and api_reader's plans of both statements are the
 *    plans without row-level security;
 *  - the AFIR display ruling in contract_source_rules: a held feed is withheld and a shown one open, ahead of the older
 *    platform rules that also match AFIR keys; a held feed is in no contract view; the platform's own AFIR feeds
 *    keep what they had; any other AFIR key is excluded and withheld (fail-closed);
 *  - the register's attribution URL: the ingestor states it for its own feed only, never a platform feed's or another
 *    source's, never a writer or a rank; api_reader reads the register as before. The URL is a placeholder: the real
 *    one names the provider's offer.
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
requireDatabase(url, "0394 feed_runs ingestor insert", "0394");

const REG = "insert into public.charging_feed_register (feed_key, source_id, role, site_rank, stale_after_s, statement_max_age_s, writer) values ";
/** A finished, conclusive snapshot cycle of `feed`, started 10 minutes before the transaction's now(). */
const RUN = (feed: string): string =>
  `insert into public.feed_runs (feed_key, started_at, finished_at, status, items_seen, exchange_protocol, etag)
   values ('${feed}', now() - interval '10 minutes', now() - interval '9 minutes', 'ok', 100, 'snapshotPull', 'W/"1"')`;

/** viafrei-api's api_charging_status_liveness, verbatim (internal/adapters/store/charging_places_sql.go). */
const LIVENESS = `
with extent as materialized (
  select f.feed_key,
         greatest(
           (select case when kept.feed_key is not null then kept.max_items
                        else (select max(x.items_seen)
                                from feed_runs x
                               where x.feed_key = f.feed_key
                                 and x.status = any($2::text[])
                                 and x.started_at > $3::timestamptz - make_interval(hours => 48)
                                 and x.started_at >= $3::timestamptz - make_interval(days => $4::int)
                                 and x.started_at <= $3::timestamptz) end
              from (select 1) one
              left join feed_run_extents kept
                on kept.feed_key = f.feed_key
               and kept.computed_at <= $3::timestamptz
               and (kept.max_started_at > $3::timestamptz - make_interval(hours => 48)
                    or kept.max_items is null)
               and $4::int >= 2
               and $2::text[] = array['ok', 'unchanged', 'degraded']::text[]
               and kept.version = coalesce((select v.version from feed_versions v where v.ledger = 'feed' and v.key = f.feed_key), 0)),
           (select m.items_seen
              from feed_runs m
             where m.feed_key = f.points_from
               and m.status = 'ok'
               and m.items_seen is not null
               and m.started_at >= $3::timestamptz - make_interval(days => $4::int)
               and m.started_at <= $3::timestamptz
             order by m.started_at desc limit 1)) as points
    from unnest($1::text[], $6::text[]) as f(feed_key, points_from)),
ledger as materialized (
  select e.feed_key,
         landed.last_conclusive_at,
         case when jump.started_at > coalesce(closed.closed_at, '-infinity'::timestamptz) then jump.started_at end as gap_at
    from extent e
    left join lateral (
      select x.finished_at as last_conclusive_at
        from feed_runs x
       where x.feed_key = e.feed_key
         and x.finished_at is not null
         and x.status = any($2::text[])
         and (x.status <> 'degraded' or x.items_seen is not null)
         and tstzrange($3::timestamptz - make_interval(days => $4::int), $3::timestamptz, '[]') @> x.started_at
       order by x.finished_at desc limit 1) landed on true
    left join lateral (
      select c.started_at as closed_at
        from feed_runs c
       where c.feed_key = e.feed_key
         and coalesce(lower(btrim(c.exchange_protocol)) like 'snapshot%', false)
         and c.status = any($2::text[])
         and c.items_seen is not null
         and e.points > 0
         and c.items_seen >= e.points * 0.95
         and c.started_at >= $3::timestamptz - make_interval(days => $4::int)
         and c.started_at <= $3::timestamptz
       order by c.started_at desc limit 1) closed on true
    left join lateral (
      select j.started_at
        from feed_runs j
       where j.feed_key = e.feed_key
         and j.jumped
         and j.started_at >= $3::timestamptz - make_interval(days => $4::int)
         and j.started_at <= $3::timestamptz
       order by j.started_at desc limit 1) jump on true),
restating as materialized (
  select array_agg(c.id) as ids
    from extent e
    join feed_runs c on c.feed_key = e.feed_key
   where c.started_at > $3::timestamptz - make_interval(secs => $5::int)
     and c.started_at >= $3::timestamptz - make_interval(days => $4::int)
     and c.started_at <= $3::timestamptz
     and c.status = any($2::text[])
     and c.items_seen is not null
     and e.points > 0
     and c.items_seen >= e.points * 0.95),
moved as materialized (
  select t.source_feed,
         max(t.stated_at) filter (where t.is_delta) as moved_at,
         max(t.observed_at) filter (where t.is_delta) as received_at,
         max(t.stated_at) filter (where not t.is_delta and t.source_run_id = any((select rs.ids from restating rs)::bigint[])) as restated_at,
         max(t.observed_at) filter (where not t.is_delta and t.source_run_id = any((select rs.ids from restating rs)::bigint[])) as restated_received_at
    from charging_status_runs t
   where t.observed_at > $3::timestamptz - make_interval(secs => $5::int)
     and t.observed_at <= $3::timestamptz
   group by t.source_feed)
select f.feed_key,
       moved.moved_at,
       moved.received_at,
       moved.restated_at,
       moved.restated_received_at,
       ledger.gap_at,
       ledger.last_conclusive_at,
       cur.validator,
       since.validator_since
  from unnest($1::text[]) as f(feed_key)
  left join moved on moved.source_feed = f.feed_key
  left join ledger on ledger.feed_key = f.feed_key
  left join lateral (
    select coalesce(r.etag, r.last_modified) as validator
      from feed_runs r
     where r.feed_key = f.feed_key
       and coalesce(r.etag, r.last_modified) is not null
       and r.started_at >= $3::timestamptz - make_interval(days => $4::int)
     order by r.started_at desc limit 1) cur on true
  left join lateral (
    select min(h.started_at) as validator_since
      from feed_runs h
     where h.feed_key = f.feed_key
       and coalesce(h.etag, h.last_modified) is not null
       and h.started_at >= $3::timestamptz - make_interval(days => $4::int)
       and h.started_at > coalesce((
             select max(m.started_at) from feed_runs m
              where m.feed_key = f.feed_key
                and coalesce(m.etag, m.last_modified) is not null
                and m.started_at >= $3::timestamptz - make_interval(days => $4::int)
                and coalesce(m.etag, m.last_modified) is distinct from cur.validator),
           '-infinity'::timestamptz)) since on true`;
/** viafrei-api's api_charging_last_bodies, verbatim (internal/adapters/store/charging_places.go). */
const LAST_BODIES = `
select k.key, (select max(r.started_at) from feed_runs r where r.feed_key = k.key and r.status = 'ok')
from unnest((select $1::text[])) k(key)
order by k.key`;

describe.skipIf(url === undefined)("0394 feed_runs ingestor insert", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "frun0394");

  /** Runs fn as viafrei_ingestor with viafrei.source_id = source, in a transaction rolled back; the register rows planted first. */
  const asIngestor = async <R>(source: string | null, fn: (c: pg.PoolClient) => Promise<R>): Promise<R> =>
    t.planted(async (c) => {
      await c.query(REG + "('ing1', 'ing1', 'site', 90, null, null, 'ingestor'), ('app1', 'app1', 'site', 91, null, null, 'app')");
      await c.query("set local role viafrei_ingestor");
      if (source !== null) await c.query("select set_config('viafrei.source_id', $1, true)", [source]);
      return fn(c);
    });
  const refused = async (source: string | null, sql: string): Promise<void> => {
    await expect(asIngestor(source, (c) => c.query(sql)), sql).rejects.toMatchObject({ code: "42501" });
  };

  it("0394: the liveness statement finds the ingestor's cycle, and the last-body read dates it", async () => {
    const got = await asIngestor("ing1", async (c) => {
      await c.query(RUN("ing1"));
      await c.query("reset role");
      await c.query("set local role api_reader");
      const live = await c.query<{ feed_key: string; conclusive: boolean; validator: string | null }>(
        `select l.feed_key, l.last_conclusive_at = now() - interval '9 minutes' as conclusive, l.validator from (${LIVENESS}) l`,
        [["ing1"], ["ok", "unchanged", "degraded"], new Date().toISOString(), 2, 3600, ["ing1"]],
      );
      const bodies = await c.query<{ key: string; recent: boolean }>(`select b.key, b.max = now() - interval '10 minutes' as recent from (${LAST_BODIES}) b`, [["ing1"]]);
      await c.query("reset role");
      const state = await c.query<{ n: number }>("select count(*)::int n from feed_versions where ledger = 'feed' and key = 'ing1'");
      return { live: live.rows, bodies: bodies.rows, versions: state.rows[0]?.n };
    });
    expect(got.live).toEqual([{ feed_key: "ing1", conclusive: true, validator: 'W/"1"' }]);
    expect(got.bodies).toEqual([{ key: "ing1", recent: true }]);
    expect(got.versions).toBe(1);
  });

  it("0394: the ingestor inserts no run of a platform feed, of another source's feed, or without its source set", async () => {
    await refused("app1", RUN("app1"));
    await refused("other", RUN("ing1"));
    await refused(null, RUN("ing1"));
    await refused("ing1", RUN("app1"));
  });

  it("0394: the ingestor names no run's id: the identity numbers every run, so no chosen id collides with the platform's next", async () => {
    await refused("ing1", RUN("ing1").replace("(feed_key, ", "(id, feed_key, ").replace("values ('ing1', ", "values (9000000000000000000, 'ing1', "));
    await refused("ing1", RUN("ing1").replace("(feed_key, ", "(id, feed_key, ").replace("values ('ing1', ", "values (default, 'ing1', "));
    const ids = await asIngestor("ing1", async (c) => {
      await c.query(RUN("ing1"));
      await c.query("reset role");
      return (await c.query<{ ok: boolean }>("select max(id) <= (select last_value from feed_runs_id_seq) as ok from feed_runs")).rows;
    });
    expect(ids).toEqual([{ ok: true }]);
  });

  it("0394: the ingestor reads back its run's id, sees no other feed's run, and its snapshot ticks count as the liveness's restatement", async () => {
    const got = await asIngestor("ing1", async (c) => {
      await c.query("reset role");
      await c.query(REG + "('ing2', 'ing2', 'site', 92, null, null, 'ingestor')");
      await c.query(RUN("app1"));
      await c.query(RUN("ing2"));
      await c.query("set local role viafrei_ingestor");
      const run = await c.query<{ id: string }>(`${RUN("ing1")} returning id`);
      const id = run.rows[0]?.id;
      const seen = (await c.query<{ feed_key: string }>("select feed_key from feed_runs order by feed_key")).rows.map((x) => x.feed_key);
      await c.query(
        `insert into public.charging_point_status (evse_id, observed_at, source_feed, status, exchange_protocol, feed_ts, raw, source_run_id)
         values ('DE*ABC*E1', now(), 'ing1', 'AVAILABLE', 'snapshotPull', now() - interval '9 minutes', '{}', $1)`,
        [id],
      );
      await c.query("reset role");
      await c.query("set local role api_reader");
      const live = await c.query<{ restated: boolean }>(
        `select l.restated_at = now() - interval '9 minutes' as restated from (${LIVENESS}) l`,
        [["ing1"], ["ok", "unchanged", "degraded"], new Date().toISOString(), 2, 3600, ["ing1"]],
      );
      return { id: id !== undefined && Number(id) > 0, seen, live: live.rows };
    });
    expect(got).toEqual({ id: true, seen: ["ing1"], live: [{ restated: true }] });
    // a column other than id and feed_key stays unreadable
    await refused("ing1", "select status from feed_runs limit 1");
  });

  it("0394: the ingestor neither updates nor deletes a run", async () => {
    await refused("ing1", "update feed_runs set status = 'error' where feed_key = 'ing1'");
    await refused("ing1", "delete from feed_runs where feed_key = 'ing1'");
  });

  it("0394: every reader still reads every row: the read policy filters nothing", async () => {
    const counts = await t.planted(async (c) => {
      await c.query(RUN("app1"));
      await c.query(RUN("ing1"));
      const n = async (): Promise<number> => (await c.query<{ n: number }>("select count(feed_key)::int n from feed_runs")).rows[0]?.n ?? -1;
      const owner = await n();
      await c.query("set local role api_reader");
      const reader = await n();
      await c.query("reset role");
      return { owner, reader };
    });
    expect(counts).toEqual({ owner: 2, reader: 2 });
  });

  it("0394: api_reader's plans of the liveness and last-body statements are the plans without row-level security", async () => {
    const plans = await t.planted(async (c) => {
      const explain = async (): Promise<string[]> => {
        await c.query("set local role api_reader");
        const out: string[] = [];
        for (const [sql, params] of [
          [LIVENESS, "'{ing1}', '{ok,unchanged,degraded}', '2026-12-20T12:00:00Z', 2, 3600, '{ing1}'"],
          [LAST_BODIES, "'{ing1}'"],
        ] as const) {
          await c.query("prepare s as " + sql);
          out.push((await c.query<{ "QUERY PLAN": string }>(`explain (costs off) execute s(${params})`)).rows.map((x) => x["QUERY PLAN"]).join("\n"));
          await c.query("deallocate s");
        }
        await c.query("reset role");
        return out;
      };
      const withRls = await explain();
      await c.query("alter table public.feed_runs disable row level security");
      return { withRls, without: await explain() };
    });
    expect(plans.withRls).toEqual(plans.without);
    expect(plans.withRls.join("\n")).not.toMatch(/Filter: true/);
  });

  it("0394: row-level security is on and not forced on feed_runs, with the read, the ingestor insert and the ingestor's own-feed read policy; the ingestor inserts every column but id and reads id and feed_key", async () => {
    const r = await t.pool.query<{ rls: boolean; forced: boolean }>("select relrowsecurity rls, relforcerowsecurity forced from pg_class where oid = 'public.feed_runs'::regclass");
    expect(r.rows).toEqual([{ rls: true, forced: false }]);
    const p = await t.pool.query<{ p: string }>(
      "select policyname || ':' || cmd || ':' || array_to_string(roles, ',') p from pg_policies where schemaname = 'public' and tablename = 'feed_runs' order by 1",
    );
    expect(p.rows.map((x) => x.p)).toEqual(["feed_runs_ingestor_insert:INSERT:viafrei_ingestor", "feed_runs_ingestor_own:SELECT:viafrei_ingestor", "feed_runs_read:SELECT:public"]);
    const restrictive = await t.pool.query<{ permissive: string }>("select permissive from pg_policies where policyname = 'feed_runs_ingestor_own'");
    expect(restrictive.rows).toEqual([{ permissive: "RESTRICTIVE" }]);
    const g = await t.pool.query<{ g: string | null }>(
      "select string_agg(privilege_type, ',' order by privilege_type) g from information_schema.role_table_grants where table_schema = 'public' and table_name = 'feed_runs' and grantee = 'viafrei_ingestor'",
    );
    expect(g.rows).toEqual([{ g: null }]);
    const cols = await t.pool.query<{ c: string; p: string | null }>(
      `select a.attname c, string_agg(x.privilege_type, ',' order by x.privilege_type) p
         from pg_attribute a
         left join information_schema.column_privileges x
           on x.table_schema = 'public' and x.table_name = 'feed_runs' and x.column_name = a.attname and x.grantee = 'viafrei_ingestor'
        where a.attrelid = 'public.feed_runs'::regclass and a.attnum > 0 and not a.attisdropped
        group by a.attname, a.attnum order by a.attnum`,
    );
    expect(cols.rows.slice(0, 2)).toEqual([{ c: "id", p: "SELECT" }, { c: "feed_key", p: "INSERT,SELECT" }]);
    expect(cols.rows.slice(2).filter((x) => x.p !== "INSERT")).toEqual([]);
    expect(cols.rows.length).toBe(26);
  });

  /** A placeholder attribution URL: the real one names the provider's offer and is never written into the repository. */
  const PLACEHOLDER_URL = "https://example.invalid/attribution";
  const REGISTER_READ = `select r.feed_key, r.role, r.site_rank, r.twin_radius_m, r.stale_after_s, r.statement_max_age_s, r.frozen_after_s,
       r.points_from, r.answers_until
from charging_feed_register r
where r.feed_key = any($1::text[])
order by r.role, r.feed_key`;

  /** The rule the API applies to a key (its sourceRuled, for a public key): the first rule by priority whose pattern matches. */
  const RULED = `select x.f key, k.priority, k.display_class, k.hold_reason, k.excluded,
       coalesce((not coalesce(k.excluded, false) and coalesce(k.display_class, 'open') <> 'withhold'
                 and coalesce(k.audience, 'public') = 'public'), true) shown
  from unnest($1::text[]) x(f)
  left join lateral (select r.* from contract_source_rules r where x.f ~ r.pattern order by r.priority limit 1) k on true
 order by x.f`;
  type Ruled = { key: string; priority: number | null; display_class: string | null; hold_reason: string | null; excluded: boolean | null; shown: boolean };

  it("0394: a held AFIR feed is withheld by its ruling, even where an older platform rule (enerando_stat excluded, chargepool consumer_only) also matches", async () => {
    const r = await t.pool.query<Ruled>(RULED, [["afir_smartops_dyn", "afir_enerando_stat", "afir_chargepool_gmbh_stat"]]);
    expect(r.rows).toEqual([
      { key: "afir_chargepool_gmbh_stat", priority: 1, display_class: "withhold", hold_reason: "afir_held", excluded: true, shown: false },
      { key: "afir_enerando_stat", priority: 1, display_class: "withhold", hold_reason: "afir_held", excluded: true, shown: false },
      { key: "afir_smartops_dyn", priority: 1, display_class: "withhold", hold_reason: "afir_held", excluded: true, shown: false },
    ]);
  });

  it("0394: a shown AFIR feed is open, before the chargepool rule; a platform AFIR feed keeps what it had; an unruled AFIR key is withheld", async () => {
    const r = await t.pool.query<Ruled>(RULED, [["afir_enbw_stat", "afir_virta_dyn", "afir_enerando_chargepool_stat", "afir_chargepool_stat", "afir_not_yet_ruled_dyn", "afir_x_chargepool_dyn", "afir_x_eliso_enerando_stat"]]);
    expect(r.rows).toEqual([
      { key: "afir_chargepool_stat", priority: 3, display_class: "consumer_only", hold_reason: null, excluded: false, shown: true },
      { key: "afir_enbw_stat", priority: 4, display_class: null, hold_reason: null, excluded: false, shown: true },
      { key: "afir_enerando_chargepool_stat", priority: 2, display_class: null, hold_reason: null, excluded: false, shown: true },
      { key: "afir_not_yet_ruled_dyn", priority: 5, display_class: "withhold", hold_reason: "afir_unruled", excluded: true, shown: false },
      { key: "afir_virta_dyn", priority: 2, display_class: null, hold_reason: null, excluded: false, shown: true },
      { key: "afir_x_chargepool_dyn", priority: 5, display_class: "withhold", hold_reason: "afir_unruled", excluded: true, shown: false },
      { key: "afir_x_eliso_enerando_stat", priority: 5, display_class: "withhold", hold_reason: "afir_unruled", excluded: true, shown: false },
    ]);
  });

  it("0394: the ruling covers 15 held and 37 shown feeds, and the platform's six rules are as 0312 set them", async () => {
    const r = await t.pool.query<{ priority: number; n: number; pattern: string }>(
      "select priority, case when priority < 5 then array_length(string_to_array(trim(both '^()$' from pattern), '|'), 1) else 0 end n, pattern from contract_source_rules order by priority",
    );
    expect(r.rows.map((x) => [x.priority, x.n])).toEqual([[1, 15], [2, 37], [3, 6], [4, 55], [5, 0], [10, 0], [20, 0], [30, 0], [40, 0], [50, 0], [70, 0]]);
    expect(r.rows[4]?.pattern).toBe("^afir_");
    // a key outside AFIR keeps its old rule
    const old = await t.pool.query<Ruled>(RULED, [["eliso_dyn", "enerando_stat"]]);
    expect(old.rows.map((x) => [x.key, x.priority])).toEqual([["eliso_dyn", 70], ["enerando_stat", 10]]);
  });

  it("0394: a held AFIR feed is in none of contract.publisher, source, source_note and source_freshness; a shown one is in all four", async () => {
    const got = await t.planted(async (c) => {
      const reg = await c.query<{ source_id: string }>(
        "select n.source_id from public.source_register_notes n join public.source_register g using (source_id) order by 1 limit 1",
      );
      const licence = reg.rows[0]?.source_id ?? "";
      await c.query(
        "insert into public.feed_catalog (feed_key, provider, display_name, licence_id, cadence_s) select k, 'Test', k, $1, 3600 from unnest($2::text[]) k",
        [licence, ["afir_smartops_dyn", "afir_virta_dyn", "afir_not_yet_ruled_dyn"]],
      );
      await c.query(
        "insert into public.feed_runs (feed_key, started_at, finished_at, status, items_seen) select k, now() - interval '2 minutes', now() - interval '1 minute', 'ok', 5 from unnest($1::text[]) k",
        [["afir_smartops_dyn", "afir_virta_dyn", "afir_not_yet_ruled_dyn"]],
      );
      // A note under the register row each feed resolves to: a family 0404 links to its own row reads that row's notes
      // (none on production, 2026-12-21), not its catalogue licence id's.
      await c.query(
        `insert into public.source_register_notes (source_id, note_kind, lang, body)
         select distinct s.register_id, 'condition', 'de', 'Hinweis' from public.contract_sources s
          where s.source_ref = any($1::text[]) and s.register_id is not null
         on conflict do nothing`,
        [["afir_smartops_dyn", "afir_virta_dyn", "afir_not_yet_ruled_dyn"]],
      );
      const seen = async (sql: string): Promise<string[]> => (await c.query<{ k: string }>(sql)).rows.map((x) => x.k);
      return {
        publisher: await seen("select distinct publisher_id k from contract.publisher where publisher_id ~ '^afir_' order by 1"),
        source: await seen("select distinct source_ref k from contract.source where source_ref ~ '^afir_' order by 1"),
        note: await seen("select distinct source_ref k from contract.source_note where source_ref ~ '^afir_' order by 1"),
        freshness: await seen("select distinct source_ref k from contract.source_freshness where source_ref ~ '^afir_' order by 1"),
      };
    });
    expect(got).toEqual({ publisher: ["afir_virta_dyn"], source: ["afir_virta_dyn"], note: ["afir_virta_dyn"], freshness: ["afir_virta_dyn"] });
  });

  it("0394: the attribution URL is null or an https URL", async () => {
    const got = await t.planted(async (c) => {
      await c.query(REG + "('nc1', 'nc1', 'site', 93, null, null, 'app')");
      return (await c.query<{ attribution_url: string | null }>("select attribution_url from public.charging_feed_register where feed_key = 'nc1'")).rows;
    });
    expect(got).toEqual([{ attribution_url: null }]);
    await expect(t.planted(async (c) => { await c.query(REG + "('nc1', 'nc1', 'site', 93, null, null, 'app')"); return c.query("update public.charging_feed_register set attribution_url = 'http://example.invalid/x'"); })).rejects.toMatchObject({ code: "23514" });
  });

  it("0394: the ingestor states its own feed's attribution URL", async () => {
    const got = await asIngestor("ing1", async (c) => {
      const n = await c.query("update public.charging_feed_register set attribution_url = $1 where feed_key = 'ing1'", [PLACEHOLDER_URL]);
      await c.query("reset role");
      const row = await c.query<{ attribution_url: string | null }>(
        "select attribution_url from public.charging_feed_register where feed_key = 'ing1'",
      );
      return { n: n.rowCount, row: row.rows };
    });
    expect(got).toEqual({ n: 1, row: [{ attribution_url: PLACEHOLDER_URL }] });
  });

  it("0394: the ingestor writes no other writer's or other source's register row, and no writer, rank or new row", async () => {
    const got = await asIngestor("ing1", async (c) => {
      await c.query("reset role");
      await c.query(REG + "('ing2', 'ing2', 'site', 92, null, null, 'ingestor')");
      await c.query("set local role viafrei_ingestor");
      const app = await c.query("update public.charging_feed_register set attribution_url = $1 where feed_key = 'app1'", [PLACEHOLDER_URL]);
      const other = await c.query("update public.charging_feed_register set attribution_url = 'https://example.invalid/other' where feed_key = 'ing2'");
      await c.query("reset role");
      const rows = await c.query<{ feed_key: string; attribution_url: string | null }>(
        "select feed_key, attribution_url from public.charging_feed_register where feed_key in ('app1', 'ing2') order by feed_key",
      );
      return { app: app.rowCount, other: other.rowCount, rows: rows.rows };
    });
    expect(got).toEqual({
      app: 0,
      other: 0,
      rows: [
        { feed_key: "app1", attribution_url: null },
        { feed_key: "ing2", attribution_url: null },
      ],
    });
    // no source set: no row is the ingestor's
    expect(await asIngestor(null, async (c) => (await c.query("update public.charging_feed_register set attribution_url = 'https://example.invalid/x' where feed_key = 'ing1'")).rowCount)).toBe(0);
    await refused("ing1", "update public.charging_feed_register set writer = 'app' where feed_key = 'ing1'");
    await refused("ing1", "update public.charging_feed_register set site_rank = 1 where feed_key = 'ing1'");
    await refused("ing1", REG + "('ing3', 'ing1', 'site', 94, null, null, 'ingestor')");
    await refused("ing1", "delete from public.charging_feed_register where feed_key = 'ing1'");
  });

  it("0394: api_reader reads every register row, by the plan it had without row-level security", async () => {
    const got = await t.planted(async (c) => {
      await c.query(REG + "('ing1', 'ing1', 'site', 90, null, null, 'ingestor'), ('app1', 'app1', 'site', 91, null, null, 'app')");
      await c.query("set local role api_reader");
      await c.query(`prepare reg_read(text[]) as ${REGISTER_READ}`);
      const rows = (await c.query<{ feed_key: string }>("execute reg_read('{ing1,app1}')")).rows.map((r) => r.feed_key);
      const plan = async (): Promise<string> =>
        (await c.query<{ "QUERY PLAN": string }>("explain (costs off) execute reg_read('{ing1,app1}')")).rows.map((r) => r["QUERY PLAN"]).join("\n");
      const withRls = await plan();
      await c.query("reset role");
      await c.query("alter table public.charging_feed_register disable row level security");
      await c.query("set local role api_reader");
      await c.query("deallocate reg_read");
      await c.query(`prepare reg_read(text[]) as ${REGISTER_READ}`);
      return { rows, same: withRls === (await plan()) };
    });
    expect(got).toEqual({ rows: ["app1", "ing1"], same: true });
  });

  it("0394: the register has row-level security on, not forced, with the read and the ingestor update policy, and the ingestor may update the attribution URL only", async () => {
    const r = await t.pool.query<{ rls: boolean; forced: boolean }>("select relrowsecurity rls, relforcerowsecurity forced from pg_class where oid = 'public.charging_feed_register'::regclass");
    expect(r.rows).toEqual([{ rls: true, forced: false }]);
    const p = await t.pool.query<{ p: string }>(
      "select policyname || ':' || cmd || ':' || array_to_string(roles, ',') p from pg_policies where schemaname = 'public' and tablename = 'charging_feed_register' order by 1",
    );
    expect(p.rows.map((x) => x.p)).toEqual(["charging_feed_register_ingestor_update:UPDATE:viafrei_ingestor", "charging_feed_register_read:SELECT:public"]);
    const cols = await t.pool.query<{ c: string }>(
      "select column_name c from information_schema.column_privileges where table_schema = 'public' and table_name = 'charging_feed_register' and grantee = 'viafrei_ingestor' and privilege_type = 'UPDATE' order by 1",
    );
    expect(cols.rows.map((x) => x.c)).toEqual(["attribution_url"]);
  });
});
