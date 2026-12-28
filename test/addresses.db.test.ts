/**
 * `addresses` (src/addresses.ts) against a database at head: what each run writes into the two address tables and the
 * page list, what a source that was not read whole keeps, and who gets the earlier address of a site that is gone.
 */
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { addresses, type AddressResult, type AddressSettings } from "../src/addresses.js";
import { loadConfig } from "../src/config.js";
import { MIGRATE_LOCK_KEY } from "../src/locks.js";
import { DatabaseService } from "../src/service.js";
import { DomainDb, endPool } from "./domain-db.js";
import { requireDb, rows, url } from "./schema-db.js";

requireDb("addresses");

const S: AddressSettings = { sharePct: 50, freeRows: 5, minRemain: 1, sourceMaxAgeH: 48, waitDays: 14, sameSiteM: 500, copyRadiusM: 60, lockTimeoutMs: 300, statementTimeoutS: 60 };
const T0 = new Date("2026-12-01T12:00:00Z");
const day = (n: number, h = 0): Date => new Date(T0.getTime() + n * 86_400_000 + h * 3_600_000);

describe.skipIf(url === undefined)("addresses", () => {
  const t = new DomainDb(url ?? "postgresql://x@127.0.0.1/x", "addresses");
  let pool: pg.Pool;

  const run = (now: Date, o: Partial<AddressSettings & { apply: boolean; recover: boolean }> = {}): Promise<AddressResult> => addresses(pool, { ...S, apply: true, now, ...o });
  const good = async (now: Date, o: Partial<AddressSettings & { recover: boolean }> = {}): Promise<readonly string[]> => {
    const r = await run(now, o);
    expect(r.exitCode, r.lines.join("\n")).toBe(0);
    return r.lines;
  };
  /** A complete read of the sources at `at`. */
  const read = (at: Date, ...feeds: string[]): Promise<unknown> => pool.query("insert into feed_runs (feed_key, started_at, finished_at, status) select f, $1::timestamptz - interval '1 minute', $1, 'ok' from unnest($2::text[]) f", [at, feeds]);
  type Site = { operator?: string; street?: string; evse?: string | null; lon?: number; closed?: Date | null; plug?: string; uuid?: string | null };
  const site = async (feed: string, id: string, o: Site = {}): Promise<void> => {
    const geom = `ST_SetSRID(ST_MakePoint(${String(o.lon ?? 10)}, 48.4), 4326)::geography`;
    await pool.query(`insert into charging_sites (source_feed, site_id, operator, street, city, geom, closed_at, updated_at) values ($1, $2, $3, $4, 'Ulm', ${geom}, $5, '2026-11-30T10:00:00Z')`, [feed, id, o.operator ?? "Lade", o.street ?? id, o.closed ?? null]);
    await pool.query(`insert into charging_points (source_feed, point_key, site_id, evse_id, provider_point_id, connector_types, geom) values ($1, $2, $2, $3, $4, array[$5::text], ${geom})`, [feed, id, o.evse ?? null, o.uuid ?? null, o.plug ?? "iec62196T2"]);
  };
  const close = (feed: string, id: string, at: Date): Promise<unknown> => pool.query("update charging_sites set closed_at = $3 where source_feed = $1 and site_id = $2", [feed, id, at]);
  const now = async (kind = "charging"): Promise<Record<string, string>> => Object.fromEntries((await rows<{ i: string; slug: string }>(pool, `select source_feed || '/' || item_id as i, slug from energy_page_slugs where kind = '${kind}' order by 1`)).map((r) => [r.i, r.slug]));
  const before = async (kind = "charging"): Promise<Record<string, [string, string]>> => Object.fromEntries((await rows<{ i: string; slug: string; at: Date }>(pool, `select source_feed || '/' || item_id as i, slug, retired_at as at from energy_page_slug_history where kind = '${kind}' order by 2`)).map((r) => [r.slug, [r.i, r.at.toISOString()]]));
  const list = async (): Promise<string[]> => (await rows<{ i: string }>(pool, "select k.source_feed || '/' || k.item_id as i from energy_page_keys k join energy_page_key_heads h on h.kind = k.kind and h.generation = k.generation where k.kind = 'charging' order by 1")).map((r) => r.i);

  beforeAll(async () => {
    await t.make([]);
    pool = new pg.Pool({ connectionString: t.url, max: 4 });
  }, 900_000);
  afterAll(async () => {
    await endPool(pool);
    await t.drop();
  });
  beforeEach(async () => {
    await pool.query("truncate charging_points, charging_sites, fuel_stations, energy_page_slugs, energy_page_slug_history, energy_page_keys, energy_page_key_heads, feed_runs cascade");
    await pool.query("delete from charging_feed_register");
    await pool.query("insert into charging_feed_register (feed_key, source_id, role, site_rank, twin_radius_m) values ('op', 'op', 'site', 1, null), ('hub', 'hub', 'site', 2, null), ('reg', 'reg', 'site', 9, 50)");
    await read(day(0, -1), "op", "hub", "reg");
  });

  it("gives every page its address, lists it, and writes nothing twice", async () => {
    await site("op", "1", { street: "Ring" });
    await site("op", "2", { street: "Weg", lon: 10.1 });
    await pool.query("insert into fuel_stations (id, brand, street, city, geom) values ('f1', 'ARAL', 'Ring', 'Ulm', ST_SetSRID(ST_MakePoint(10, 48.4), 4326)::geography)");
    const lines = await good(day(0));
    expect(await now()).toEqual({ "op/1": "lade-ulm-ring", "op/2": "lade-ulm-weg" });
    expect(await now("fuel")).toEqual({ "/f1": "aral-ulm-ring" });
    expect(await list()).toEqual(["op/1", "op/2"]);
    expect(lines.map((l) => l.replace(/\d+ ms/, "ms"))).toEqual([
      "✓ fuel: 1 addresses; 1 new, 0 changed, 0 retired, 0 kept without a page, 0 handed to another site; list of 1 written (ms)",
      "✓ charging: 2 addresses; 2 new, 0 changed, 0 retired, 0 kept without a page, 0 handed to another site; list of 2 written (ms)",
    ]);
    const head = "select kind, generation::text, total, feed_counts, checked_at from energy_page_key_heads order by kind";
    const was = (await rows<{ checked_at: Date }>(pool, head)).map((r) => ({ ...r, checked_at: day(0, 1) }));
    expect((await good(day(0, 1)))[1]).toContain("0 new, 0 changed, 0 retired");
    expect(await rows(pool, head)).toEqual(was);
  });

  it("changes nothing without --apply, and says what it would do", async () => {
    await site("op", "1");
    const r = await run(day(0), { apply: false });
    expect([r.exitCode, r.lines.at(-1)]).toEqual([0, "dry run: nothing changed; --apply to act"]);
    expect(r.lines[1]).toMatch(/^✓ charging: 1 addresses; 1 new, .*; list of 1 to write/);
    expect([await now(), await list()]).toEqual([{}, []]);
  });

  it("follows the name: the earlier address stays the site's, and comes back with the name", async () => {
    await site("op", "1", { street: "Ring" });
    await good(day(0));
    await pool.query("update charging_sites set operator = 'Neu'");
    await good(day(1));
    expect([await now(), await before()]).toEqual([{ "op/1": "neu-ulm-ring" }, { "lade-ulm-ring": ["op/1", day(1).toISOString()] }]);
    await pool.query("update charging_sites set operator = 'Lade'");
    await good(day(2 - 0.5));
    expect([await now(), await before()]).toEqual([{ "op/1": "lade-ulm-ring" }, { "neu-ulm-ring": ["op/1", day(1.5).toISOString()] }]);
  });

  it("puts the address of a closed site into the history with its day, and leaves it out of the list", async () => {
    await site("op", "1", { street: "Ring" });
    await site("op", "2", { street: "Weg" });
    await good(day(0));
    await close("op", "1", day(0, 1));
    await read(day(0, 2), "op");
    await good(day(0, 3));
    expect([await now(), await before(), await list()]).toEqual([{ "op/2": "lade-ulm-weg" }, { "lade-ulm-ring": ["op/1", day(0, 1).toISOString()] }, ["op/2"]]);
    await pool.query("update charging_sites set closed_at = null");
    await good(day(0, 4));
    expect([await now(), await before()]).toEqual([{ "op/1": "lade-ulm-ring", "op/2": "lade-ulm-weg" }, {}]);
  });

  it("dates a vanished row by the run, and one whose points are closed too", async () => {
    for (const i of ["1", "2", "3"]) await site("op", i);
    await good(day(0));
    await pool.query("delete from charging_points where site_id = '1'; delete from charging_sites where site_id = '1'; update charging_points set closed_at = now() where site_id = '2'");
    await good(day(0, 3));
    expect(await before()).toEqual({ "lade-ulm-1": ["op/1", day(0, 3).toISOString()], "lade-ulm-2": ["op/2", day(0, 3).toISOString()] });
  });

  it("retires nothing before the source was read again, and keeps the neighbours' addresses meanwhile", async () => {
    await site("op", "1", { street: "Ring" });
    await site("op", "2", { street: "Ring" });
    await good(day(0));
    const was = await now();
    await close("op", "1", day(0, 1));
    expect((await good(day(0, 2)))[1]).toBe("– charging op: 1 row(s) keep their address: the source was not read since they were closed");
    expect([await now(), await before(), await list()]).toEqual([was, {}, ["op/2"]]);
    expect((await good(day(9)))[1]).toContain("no complete read of the source within 48 h");
    expect(await now()).toEqual(was);
    await read(day(9, 1), "op");
    await good(day(9, 2));
    expect(await now()).toEqual({ "op/2": "lade-ulm-ring" });
    expect(Object.keys(await before()).sort()).toEqual(Object.values(was).sort());
  });

  it("does not take a held or broken read for a complete one", async () => {
    await site("op", "1");
    await site("op", "2");
    await good(day(0));
    await pool.query("delete from charging_points where site_id = '1'; delete from charging_sites where site_id = '1'; delete from feed_runs");
    for (const s of ["held", "degraded", "error"]) await pool.query("insert into feed_runs (feed_key, started_at, finished_at, status) values ('op', $1, $1, $2)", [day(0, 1), s]);
    expect((await good(day(0, 2)))[1]).toContain("no complete read of the source");
    expect(Object.keys(await now())).toHaveLength(2);
  });

  it("holds a source that lost too much at once: its addresses stay to the letter, and the run says so", async () => {
    for (let i = 0; i < 12; i += 1) await site("op", String(i));
    for (let i = 0; i < 12; i += 1) await site("hub", `h${String(i)}`);
    await good(day(0));
    const was = await now();
    await pool.query("delete from charging_points where source_feed = 'op' and site_id::int < 7; delete from charging_sites where source_feed = 'op' and site_id::int < 7");
    const r = await run(day(0, 1));
    expect(r.exitCode).toBe(4);
    expect(r.lines[1]).toContain("⚠ charging op: HELD — 7 of its 12 addresses would retire, more than 50 % at once");
    expect([await now(), await before()]).toEqual([was, {}]);
  });

  it("leaves a kind alone whose list would shrink by more than the share", async () => {
    for (let i = 0; i < 4; i += 1) await site("op", String(i), { lon: 10 + i / 10 });
    await good(day(0));
    const was = [await now(), await list()];
    await pool.query("delete from charging_points where site_id <> '0'; delete from charging_sites where site_id <> '0'");
    const r = await run(day(0, 1));
    expect([r.exitCode, r.lines[1]]).toEqual([4, "⚠ charging: left as it was: the list would shrink from 4 to 1 pages, more than 50 %: nothing of the kind was changed"]);
    expect([await now(), await list(), await before()]).toEqual([...was, {}]);
  });

  it("with --recover alone gives a closed site no table names an address of the one it had, unless somebody has it", async () => {
    await site("op", "1", { street: "Ring" });
    await good(day(0));
    await site("op", "2", { street: "Weg", closed: day(1) });
    await site("op", "3", { street: "Ring", closed: day(1, 1) });
    await site("op", "4", { street: "Alt", closed: day(1) });
    await pool.query("update charging_sites set name = 'privat' where site_id = '4'");
    await site("op", "5", { street: "Frueher", closed: day(-1) });
    await good(day(1, 1.5));
    expect(await before()).toEqual({});
    expect((await good(day(1, 2), { recover: true }))[1]).toContain("2 of closed sites found again");
    const b = await before();
    expect(b["lade-ulm-weg"]).toEqual(["op/2", day(1).toISOString()]);
    expect(Object.entries(b).filter(([, v]) => v[0] === "op/3")[0]?.[0]).toMatch(/^lade-ulm-ring-[a-z]{4}$/);
    expect(Object.keys(b)).toHaveLength(2);
    expect(await now()).toEqual({ "op/1": "lade-ulm-ring" });
  });

  describe("the hand-over", () => {
    /** op/1 leaves; what `hub` holds is planted by the test. */
    const gone = async (at = day(0, 1)): Promise<void> => {
      await site("op", "0");
      await site("op", "1", { street: "Ring", evse: "DE*ABC*E1" });
      await good(day(0));
      await close("op", "1", at);
      await read(day(0, 2), "op");
    };
    const owner = async (): Promise<string | undefined> => (await before())["lade-ulm-ring"]?.[0];

    it("waits, then gives the address to the open site with the same official id, the day unchanged", async () => {
      await gone();
      await site("hub", "h1", { evse: "DEABCE1", street: "Platz" });
      await good(day(0, 3));
      expect(await owner()).toBe("op/1");
      await read(day(14), "op", "hub");
      await good(day(14));
      expect(await owner()).toBe("op/1");
      expect((await good(day(14, 1)))[1]).toContain("1 handed to another site");
      expect(await before()).toEqual({ "lade-ulm-ring": ["hub/h1", day(0, 1).toISOString()] });
      expect((await good(day(14, 2)))[1]).toContain("0 handed to another site");
    });
    it("does not wait where the source has ended, whose addresses all go while no neighbour's moves", async () => {
      await site("op", "1", { street: "Ring", evse: "DE*ABC*E1" });
      await site("op", "2", { street: "Weg" });
      await site("hub", "h1", { evse: "DE*ABC*E1", street: "Ring" });
      await good(day(0));
      const was = await now();
      await pool.query("update charging_feed_register set answers_until = $1 where feed_key = 'op'", [day(1)]);
      await good(day(1));
      expect(await now()).toEqual({ "hub/h1": was["hub/h1"] });
      expect(await before()).toEqual({ [was["op/1"] as string]: ["hub/h1", day(1).toISOString()], [was["op/2"] as string]: ["op/2", day(1).toISOString()] });
    });
    it.each<[string, Site]>([
      ["another official id", { evse: "DE*ABC*E2" }],
      ["the same one too far away", { evse: "DE*ABC*E1", lon: 10.01 }],
      ["a site that is closed itself", { evse: "DE*ABC*E1", closed: day(0, 1) }],
    ])("gives it to nobody: %s", async (_, o) => {
      await gone();
      await site("hub", "h1", { street: "Platz", ...o });
      await read(day(15), "op", "hub");
      await good(day(15, 1));
      expect(await owner()).toBe("op/1");
    });
    it("names the listed site of the place, so that one step is enough", async () => {
      await gone();
      await site("hub", "h1", { street: "Platz" });
      await site("hub", "h2", { evse: "DE*ABC*E1", street: "Platz" });
      await read(day(15), "op", "hub");
      await good(day(15, 1));
      expect([await owner(), await list()]).toEqual(["hub/h1", ["hub/h1", "op/0"]]);
    });
    it("comes back to the site that opens again", async () => {
      await gone();
      await site("hub", "h1", { evse: "DE*ABC*E1", street: "Platz" });
      await read(day(15), "op", "hub");
      await good(day(15, 1));
      await pool.query("update charging_sites set closed_at = null");
      await good(day(15, 2));
      expect([(await now())["op/1"], await before()]).toEqual(["lade-ulm-ring", {}]);
    });
  });

  describe("the list", () => {
    it("leaves out a copy of a better-ranked source, and a site with a point of its own stays", async () => {
      await site("op", "1", { evse: "DE*ABC*E1" });
      await site("hub", "copy", { evse: "DEABCE1" });
      await site("hub", "far", { evse: "DE*ABC*E1", lon: 10.01 });
      await site("op", "u", { lon: 10.2, uuid: "0B8E5F3A-0000-4000-8000-000000000001" });
      await site("hub", "ucopy", { lon: 10.2, uuid: "0b8e5f3a-0000-4000-8000-000000000001" });
      await site("hub", "own", { evse: "DE*ABC*E1", lon: 10.0001 });
      await pool.query("insert into charging_points (source_feed, point_key, site_id, geom) select 'hub', 'own2', 'own', geom from charging_sites where site_id = 'own'");
      await good(day(0));
      expect(await list()).toEqual(["hub/far", "hub/own", "op/1", "op/u"]);
      expect(Object.keys(await now())).toHaveLength(6);
    });
    it("leaves out a register site the operator's own stands for, unless it alone has the lorry plug", async () => {
      for (const [i, lon] of [["1", 10], ["2", 10.1], ["3", 10.2]] as const) {
        await site("op", i, { lon, ...(i === "3" ? { plug: "mcs" } : {}) });
        await site("reg", `r${i}`, { lon: lon + 0.0001, ...(i === "1" ? {} : { plug: "mcs" }) });
        await pool.query("insert into charging_site_twin_claims (register_feed, register_site_id, twin_feed, twin_site_id) values ('reg', $1, 'op', $2)", [`r${i}`, i]);
      }
      await good(day(0));
      expect(await list()).toEqual(["op/1", "op/2", "op/3", "reg/r2"]);
    });
    it("holds one entry a place, the smallest id that is not hidden", async () => {
      await site("op", "z", { evse: "DE*ABC*E1" });
      for (const i of ["b", "c"]) await site("hub", i);
      await site("hub", "a", { evse: "DE*ABC*E1" });
      await good(day(0));
      expect(await list()).toEqual(["hub/b", "op/z"]);
    });
  });

  describe("beside others", () => {
    const beside = async (sql: string, values: unknown[] = []): Promise<AddressResult> => {
      await site("op", "1");
      const c = await pool.connect();
      try {
        await c.query("begin");
        await c.query(sql, values);
        return await run(day(0));
      } finally {
        await c.query("rollback");
        c.release();
      }
    };
    it("gives way to a migration", async () => {
      const r = await beside("select pg_advisory_xact_lock($1::bigint)", [MIGRATE_LOCK_KEY]);
      expect([r.exitCode, r.lines]).toEqual([75, ["⚠ fuel: left as it was: a migration is running", "⚠ charging: left as it was: a migration is running"]]);
    });
    it("gives way to the main application's own job", async () => {
      const r = await beside("select pg_advisory_xact_lock(hashtext('energy_page_keys:charging'))");
      expect([r.exitCode, r.lines[1]]).toEqual([75, "⚠ charging: left as it was: another run holds it"]);
      expect(r.lines[0]).toMatch(/^✓ fuel/);
    });
    it("waits for a writer of the two tables no longer than its limit, the history first", async () => {
      const r = await beside("lock table energy_page_slugs in row exclusive mode");
      expect([r.exitCode, r.lines[1]]).toEqual([75, "⚠ charging: left as it was: canceling statement due to lock timeout"]);
      expect(await now()).toEqual({});
    });
    it("fails with the reason when a statement does", async () => {
      await pool.query("alter table energy_page_key_heads rename to zz_heads");
      try {
        const r = await run(day(0));
        expect([r.exitCode, r.ok]).toEqual([1, false]);
        expect(r.lines[0]).toMatch(/^✗ fuel: left as it was: relation "public.energy_page_key_heads" does not exist/);
      } finally {
        await pool.query("alter table zz_heads rename to energy_page_key_heads");
      }
    });
    it("is asked for by the service under its own name", async () => {
      const log = { info: () => undefined, warn: () => undefined, error: () => undefined };
      const svc = new DatabaseService({ config: loadConfig({ DATABASE_URL: t.url }), log });
      try {
        expect(await svc.addresses("cli", false)).toMatchObject({ action: "addresses", subject: "dry-run", ok: true });
        expect(await svc.addresses("cli", true)).toMatchObject({ subject: "apply", ok: true });
        expect(await svc.addresses("cli", true, true)).toMatchObject({ subject: "recover apply", ok: true });
      } finally {
        await endPool(svc.pool, () => svc.close());
      }
    });
  });
});
