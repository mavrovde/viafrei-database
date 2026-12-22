/**
 * 0370: api_reader reads place_slugs, and of energy_page_keys and
 * energy_page_key_heads the charging rows only, by row-level security.
 *
 *  - api_reader reads place_slugs, as itself;
 *  - as itself it reads every charging row of both tables and no fuel row:
 *    not by `kind = 'fuel'`, not in count(*), not by key; it writes none;
 *  - the catalogue read of one charging part (kind, generation, ord range)
 *    is the primary key's range scan for it, with the policy applied;
 *  - viafrei_digest, while it stood, read both kinds, and its sitemap
 *    statements planned exactly as the owner's, which RLS does not touch (no
 *    added predicate): proved with the role back as the baseline made it and
 *    the file applied again, then 0413 dropping it once more;
 *  - the owner, the writer job's role, writes a generation, flips its head
 *    and prunes the old one as before, also when it is not a superuser;
 *  - no other reader role gains a privilege, and the policies name only
 *    api_reader (0413 dropped viafrei_digest and its two);
 *  - the guard stops the file before it changes anything while a role with
 *    no policy can read a table (a table grant, a column grant, membership
 *    in pg_read_all_data), or while api_reader is BYPASSRLS;
 *  - the file applied again, its ledger row deleted, with 0413 after it (the
 *    file names viafrei_digest, so the role comes back first), changes nothing.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { DatabaseService } from "../src/service.js";
import { DIGEST_ROLE_AS_BASELINE, endPool, READERS, refusal } from "./domain-db.js";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0370 api_reader place slugs and charging page keys", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0370 test did not run");
    });
  });
}

const FILE = "0370_api_reader_place_slugs_charging_keys.sql";
const DROP = "0413_drop_digest_role.sql";
const KEYS = "public.energy_page_keys";
const HEADS = "public.energy_page_key_heads";
const CHARGING_GEN = 8;
const FUEL_GEN = 7;
const CHARGING_ROWS = 3000;
const FUEL_ROWS = 1200;

/** The digest's statements over the two tables, as the digest states them (its energy-pages queries). */
const DIGEST_SQL = {
  head: "select h.generation::text as generation, h.total, h.feed_counts, h.checked_at from energy_page_key_heads h where h.kind = $1::text",
  range: `select k.source_feed, k.item_id, k.brand_operator, k.name, k.street, k.city, k.day, k.slug
            from energy_page_keys k
           where k.kind = $1::text and k.generation = $2::bigint and k.ord between $3::int and $4::int
           order by k.ord`,
  feeds: `with e as (
            select k.ord, row_number() over (order by k.ord) as i
              from energy_page_keys k
             where k.kind = 'charging' and k.generation = $1::bigint and k.source_feed = any($2::text[])
          ), b as (
            select $3::int + (count(*) filter (where e.ord - e.i < $3::int))::int as lo,
                   $4::int + (count(*) filter (where e.ord - e.i < $4::int))::int as hi
              from e
          )
          select k.source_feed, k.item_id, k.brand_operator, k.name, k.street, k.city, k.day, k.slug
            from b
            join energy_page_keys k on k.kind = 'charging' and k.generation = $1::bigint and k.ord between b.lo and b.hi
           where k.source_feed <> all($2::text[])
           order by k.ord`,
} as const;

/** The API's catalogue read of one charging part. */
const API_PART_SQL = `select k.ord, k.source_feed, k.item_id, k.name, k.city, k.day, k.slug
                        from public.energy_page_keys k
                       where k.kind = 'charging' and k.generation = $1::bigint and k.ord between $2::int and $3::int
                       order by k.ord`;

/** Plants a fuel and a charging generation with their heads, and a place slug, then analyzes; inside the caller's transaction. */
async function plant(c: pg.PoolClient): Promise<void> {
  await c.query(
    `insert into public.energy_page_keys (kind, generation, ord, source_feed, item_id, brand_operator, name, street, city, day, slug)
     select 'charging', $1, g, 'feed-' || (g % 3), 'c' || g, 'Operator', 'Site ' || g, 'Street ' || g, 'City', '2026-12-01', 'site-' || g
       from generate_series(1, $2::int) g`,
    [CHARGING_GEN, CHARGING_ROWS],
  );
  await c.query(
    `insert into public.energy_page_keys (kind, generation, ord, source_feed, item_id, brand_operator, name, street, city, day, slug)
     select 'fuel', $1, g, null, 'f' || g, 'Brand', 'Station ' || g, 'Road ' || g, 'Town', '2026-12-01', 'station-' || g
       from generate_series(1, $2::int) g`,
    [FUEL_GEN, FUEL_ROWS],
  );
  await c.query(
    `insert into public.energy_page_key_heads (kind, generation, total, feed_counts, content_md5, built_at, checked_at, build_ms)
     values ('charging', $1, $2, '{"feed-0": 1000}', repeat('a', 32), now(), now(), 1),
            ('fuel', $3, $4, '{}', repeat('b', 32), now(), now(), 1)`,
    [CHARGING_GEN, CHARGING_ROWS, FUEL_GEN, FUEL_ROWS],
  );
  await c.query("insert into public.place_slugs (ags, slug, name) values ('09162000', 'muenchen-0370', 'München')");
  await c.query(`analyze ${KEYS}, ${HEADS}`);
}

/** The text of a generic plan, costs off. */
async function plan(c: pg.PoolClient, sql: string): Promise<string> {
  const r = await c.query<{ "QUERY PLAN": string }>(`explain (generic_plan, costs off) ${sql}`);
  return r.rows.map((x) => x["QUERY PLAN"]).join("\n");
}

const count = async (c: pg.PoolClient, sql: string, values: unknown[] = []): Promise<number> => Number((await c.query<{ n: string }>(sql, values)).rows[0]?.n ?? -1);

describe.skipIf(url === undefined)("0370 api_reader place slugs and charging page keys", () => {
  const { t, service } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "keys0370");

  /** Deletes the ledger rows of `versions` and migrates: the run succeeds and applies exactly `files`. */
  const migrateOnly = async (versions: number[], files: string[]): Promise<void> => {
    await t.pool.query("delete from schema_migrations where version = any($1::int[])", [versions]);
    const run = await service().migrate("cli");
    expect(run.ok, run.lines.join("\n")).toBe(true);
    expect(run.lines.filter((l) => l.startsWith("applying")).map((l) => l.split(" ")[1])).toEqual(files);
  };
  /** viafrei_digest as production held it before 0413: the baseline's role and its read of both tables; 0370 applied again over it. */
  const digestBack = async (): Promise<void> => {
    await t.pool.query(DIGEST_ROLE_AS_BASELINE);
    await t.pool.query(`grant select on ${KEYS}, ${HEADS} to viafrei_digest`);
    await migrateOnly([370], [FILE]);
  };
  /** 0413 again: the role and everything of it gone. */
  const digestGone = async (): Promise<void> => {
    await migrateOnly([413], [DROP]);
    expect((await t.pool.query("select 1 from pg_roles where rolname = 'viafrei_digest'")).rowCount).toBe(0);
  };

  it("api_reader reads place_slugs, as itself", async () => {
    const r = await t.planted(async (c) => {
      await plant(c);
      await c.query("set local role api_reader");
      return (await c.query<{ slug: string }>("select slug from public.place_slugs where ags = '09162000'")).rows;
    });
    expect(r).toEqual([{ slug: "muenchen-0370" }]);
  });

  it("api_reader reads every charging row and head and no fuel row, by kind, by count, by key; it writes none", async () => {
    const r = await t.planted(async (c) => {
      await plant(c);
      await c.query("set local role api_reader");
      const out = {
        all: await count(c, `select count(*) n from ${KEYS}`),
        charging: await count(c, `select count(*) n from ${KEYS} where kind = 'charging'`),
        fuel: await count(c, `select count(*) n from ${KEYS} where kind = 'fuel'`),
        fuelKey: await count(c, `select count(*) n from ${KEYS} where kind = 'fuel' and generation = $1 and ord = 1`, [FUEL_GEN]),
        fuelNames: await count(c, `select count(*) n from ${KEYS} where name like 'Station %' or street like 'Road %'`),
        kinds: (await c.query<{ kind: string }>(`select distinct kind from ${KEYS} order by 1`)).rows.map((x) => x.kind),
        heads: (await c.query<{ kind: string }>(`select kind from ${HEADS} order by 1`)).rows.map((x) => x.kind),
        fuelHead: await count(c, `select count(*) n from ${HEADS} where kind = 'fuel'`),
        part: (await c.query<{ ord: number }>(API_PART_SQL, [CHARGING_GEN, 11, 20])).rows.map((x) => x.ord),
      };
      await c.query("savepoint w");
      const insert = await refusal(c.query(`insert into ${KEYS} (kind, generation, ord, source_feed, item_id) values ('charging', 99, 1, 'x', 'x')`));
      await c.query("rollback to savepoint w");
      const del = await refusal(c.query(`delete from ${KEYS} where kind = 'charging'`));
      return { ...out, insert: insert?.code, del: del?.code };
    });
    expect(r).toEqual({
      all: CHARGING_ROWS,
      charging: CHARGING_ROWS,
      fuel: 0,
      fuelKey: 0,
      fuelNames: 0,
      kinds: ["charging"],
      heads: ["charging"],
      fuelHead: 0,
      part: [11, 12, 13, 14, 15, 16, 17, 18, 19, 20],
      insert: "42501",
      del: "42501",
    });
  });

  it("the catalogue read of one charging part is the primary key's range scan for api_reader, the policy applied", async () => {
    const p = await t.planted(async (c) => {
      await plant(c);
      await c.query("set local role api_reader");
      return plan(c, API_PART_SQL);
    });
    expect(p).toMatch(/^Index Scan using energy_page_keys_pkey on energy_page_keys k\n/);
    expect(p).toContain("Index Cond: ((kind = 'charging'::text) AND (generation = $1) AND (ord >= $2) AND (ord <= $3))");
    expect(p).not.toMatch(/Seq Scan|Filter:/);
  });

  it("viafrei_digest, back as it stood before 0413, reads both kinds and both heads, and its statements plan exactly as the owner's", async () => {
    await digestBack();
    const r = await t.planted(async (c) => {
      await plant(c);
      const owner: string[] = [];
      for (const sql of Object.values(DIGEST_SQL)) owner.push(await plan(c, sql));
      await c.query("set local role viafrei_digest");
      const digest: string[] = [];
      for (const sql of Object.values(DIGEST_SQL)) digest.push(await plan(c, sql));
      return {
        owner,
        digest,
        fuel: await count(c, `select count(*) n from ${KEYS} where kind = 'fuel'`),
        charging: await count(c, `select count(*) n from ${KEYS} where kind = 'charging'`),
        heads: (await c.query<{ kind: string }>(`select kind from ${HEADS} order by 1`)).rows.map((x) => x.kind),
        range: (await c.query(DIGEST_SQL.range, ["fuel", FUEL_GEN, 1, 5])).rowCount,
      };
    });
    expect(r.fuel).toBe(FUEL_ROWS);
    expect(r.charging).toBe(CHARGING_ROWS);
    expect(r.heads).toEqual(["charging", "fuel"]);
    expect(r.range).toBe(5);
    expect(r.digest).toEqual(r.owner);
    expect(r.owner[1]).toMatch(/^Index Scan using energy_page_keys_pkey/);
    await digestGone();
  });

  it("the owner, the writer job's role, writes a generation, flips its head and prunes the old one as before, also when it is no superuser", async () => {
    const r = await t.planted(async (c) => {
      await plant(c);
      const rls = (await c.query<{ e: boolean; f: boolean }>(`select relrowsecurity e, relforcerowsecurity f from pg_class where oid in ('${KEYS}'::regclass, '${HEADS}'::regclass)`)).rows;
      // A writer that owns the tables but is no superuser: exempt from RLS because it owns them, FORCE being off.
      await c.query("create role vf_test_writer_0370 nosuperuser nobypassrls");
      for (const rel of [KEYS, HEADS]) await c.query(`alter table ${rel} owner to vf_test_writer_0370`);
      await c.query("set local role vf_test_writer_0370");
      const out: Record<string, number> = {};
      for (const kind of ["fuel", "charging"] as const) {
        const next = (kind === "fuel" ? FUEL_GEN : CHARGING_GEN) + 100;
        const locked = await c.query(`select generation::text from ${HEADS} where kind = $1 for update`, [kind]);
        out[`${kind}Locked`] = locked.rowCount ?? 0;
        const ins = await c.query(
          `insert into ${KEYS} (kind, generation, ord, source_feed, item_id, name)
           select $1, $2::bigint, g, case when $1 = 'fuel' then null else 'feed-0' end, 'n' || g, 'New ' || g from generate_series(1, 4) g`,
          [kind, next],
        );
        out[`${kind}Inserted`] = ins.rowCount ?? 0;
        const flip = await c.query(
          `insert into ${HEADS} (kind, generation, total, feed_counts, content_md5, built_at, checked_at, build_ms)
           values ($1, $2::bigint, 4, '{}', repeat('c', 32), now(), now(), 1)
           on conflict (kind) do update set generation = excluded.generation, total = excluded.total`,
          [kind, next],
        );
        out[`${kind}Flipped`] = flip.rowCount ?? 0;
        const prune = await c.query(`delete from ${KEYS} where kind = $1 and generation <> all($2::bigint[])`, [kind, [next]]);
        out[`${kind}Pruned`] = prune.rowCount ?? 0;
        await c.query(`update ${HEADS} set checked_at = now() where kind = $1`, [kind]);
      }
      const heads = (await c.query<{ kind: string; generation: string }>(`select kind, generation::text from ${HEADS} order by 1`)).rows;
      return { rls, out, heads };
    });
    expect(r.rls).toEqual([
      { e: true, f: false },
      { e: true, f: false },
    ]);
    expect(r.out).toEqual({
      fuelLocked: 1,
      fuelInserted: 4,
      fuelFlipped: 1,
      fuelPruned: FUEL_ROWS,
      chargingLocked: 1,
      chargingInserted: 4,
      chargingFlipped: 1,
      chargingPruned: CHARGING_ROWS,
    });
    expect(r.heads).toEqual([
      { kind: "charging", generation: String(CHARGING_GEN + 100) },
      { kind: "fuel", generation: String(FUEL_GEN + 100) },
    ]);
  });

  it("no other reader role gains a privilege; the policies name only api_reader", async () => {
    const may = async (role: string, rel: string): Promise<boolean> =>
      (await t.pool.query<{ ok: boolean }>("select has_table_privilege($1, $2, 'SELECT') ok", [role, rel])).rows[0]?.ok ?? false;
    for (const role of READERS) {
      expect(await may(role, KEYS), role).toBe(false);
      expect(await may(role, HEADS), role).toBe(false);
      expect(await may(role, "public.place_slugs"), role).toBe(role === "viafrei_mcp");
    }
    const pols = await t.pool.query<{ p: string }>(
      `select tablename || ' ' || policyname || ' ' || permissive || ' ' || cmd || ' ' || array_to_string(roles, ',') || ' ' || coalesce(qual, '-') p
         from pg_policies where schemaname = 'public' and tablename in ('energy_page_keys', 'energy_page_key_heads') order by 1`,
    );
    expect(pols.rows.map((x) => x.p)).toEqual([
      "energy_page_key_heads energy_page_key_heads_api_charging_only RESTRICTIVE ALL api_reader (kind = 'charging'::text)",
      "energy_page_key_heads energy_page_key_heads_api_read PERMISSIVE SELECT api_reader true",
      "energy_page_keys energy_page_keys_api_charging_only RESTRICTIVE ALL api_reader (kind = 'charging'::text)",
      "energy_page_keys energy_page_keys_api_read PERMISSIVE SELECT api_reader true",
    ]);
  });

  /**
   * Plants `plant` with RLS off on the keys, deletes the ledger row and migrates: the run fails naming `message`
   * and leaves RLS off; then `unplant` runs and the file applies again. ALTER ROLE and CREATE ROLE are
   * cluster-wide, so `unplant` always runs, and before the second migrate.
   */
  async function refused(plant: string[], unplant: string[], message: string): Promise<void> {
    const log = { info: () => undefined, warn: () => undefined, error: () => undefined };
    const svc = new DatabaseService({ config: loadConfig({ DATABASE_URL: t.url, DB_MIGRATE_LOCK_PAUSE_S: "1" }, "serve"), log });
    try {
      await t.pool.query(`alter table ${KEYS} disable row level security`);
      for (const q of plant) await t.pool.query(q);
      await t.pool.query("delete from schema_migrations where version = 370");
      const run = await svc.migrate("cli");
      expect(run.ok).toBe(false);
      expect(run.lines.join("\n")).toContain(message);
      const rls = await t.pool.query<{ e: boolean }>(`select relrowsecurity e from pg_class where oid = '${KEYS}'::regclass`);
      expect(rls.rows[0]?.e).toBe(false);
    } finally {
      for (const q of unplant) await t.pool.query(q);
      // The file names viafrei_digest: the role comes back for it, and 0413 takes it away again after it.
      await t.pool.query(DIGEST_ROLE_AS_BASELINE);
      await t.pool.query("delete from schema_migrations where version = 413");
      const again = await svc.migrate("cli");
      await endPool(svc.pool, () => svc.close());
      expect(again.ok, again.lines.join("\n")).toBe(true);
      expect(again.lines.filter((l) => l.startsWith("applying")).map((l) => l.split(" ")[1])).toEqual([FILE, DROP]);
    }
  }

  it("a role holding a grant and no policy stops the file before it changes anything", async () => {
    await refused([`grant select on ${KEYS} to viafrei_status`], [`revoke select on ${KEYS} from viafrei_status`], "would read no row once RLS is on: viafrei_status on energy_page_keys (table)");
  });

  it("a role holding a column grant and no policy stops the file before it changes anything", async () => {
    await refused([`grant select (kind, total) on ${HEADS} to viafrei_status`], [`revoke select (kind, total) on ${HEADS} from viafrei_status`], "would read no row once RLS is on: viafrei_status on energy_page_key_heads (column)");
  });

  it("a member of pg_read_all_data with no policy stops the file before it changes anything", async () => {
    const role = `vf_test_read_all_0370_${String(process.pid)}`;
    await refused([`create role ${role} nologin nosuperuser nobypassrls`, `grant pg_read_all_data to ${role}`], [`drop role if exists ${role}`], `would read no row once RLS is on: ${role} on energy_page_key_heads (pg_read_all_data)`);
  });

  it("api_reader made BYPASSRLS stops the file before it changes anything", async () => {
    const was = (await t.pool.query<{ b: boolean; s: boolean }>("select rolbypassrls b, rolsuper s from pg_roles where rolname = 'api_reader'")).rows[0];
    expect(was).toEqual({ b: false, s: false });
    await refused(["alter role api_reader bypassrls"], ["alter role api_reader nobypassrls"], "api_reader is a superuser or BYPASSRLS");
    const now = (await t.pool.query<{ b: boolean }>("select rolbypassrls b from pg_roles where rolname = 'api_reader'")).rows[0];
    expect(now?.b).toBe(false);
  });

  it("applied again, its ledger row deleted, with 0413 after it, changes nothing", async () => {
    const probe = `select c.relname, c.relrowsecurity, c.relforcerowsecurity, c.relacl::text,
                          (select string_agg(p.oid::text || ':' || p.polname || ':' || p.polpermissive || ':' || p.polcmd::text || ':' || p.polroles::text || ':' || coalesce(pg_get_expr(p.polqual, p.polrelid), '-'), ' ' order by p.polname)
                             from pg_policy p where p.polrelid = c.oid) pols
                     from pg_class c where c.oid in ('${KEYS}'::regclass, '${HEADS}'::regclass, 'public.place_slugs'::regclass) order by 1`;
    const before = (await t.pool.query(probe)).rows;
    await t.pool.query(DIGEST_ROLE_AS_BASELINE);
    await migrateOnly([370, 413], [FILE, DROP]);
    expect((await t.pool.query(probe)).rows).toEqual(before);
  });
});
