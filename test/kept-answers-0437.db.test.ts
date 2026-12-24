/**
 * 0437: live.kept_answers, an answer one process of the API has read, kept for its other processes. The statements
 * are the API's own, each run as the role that runs it there.
 *
 *  - the writer stores an answer under its advisory lock, the reader takes it when it is newer than the one it has;
 *  - an older read, or one of the same instant, never takes the place of the stored one;
 *  - the writer deletes by the time of storing, not by the time of reading;
 *  - a new key is refused when the table is full, by rows or by bytes; a key that is there is still updated, but an
 *    answer that grows past the bytes is not stored: no row changed, no error, and the transaction goes on;
 *  - the reader writes nothing, the writer reads and writes nothing but this table, no other role reads it;
 *  - the table is unlogged, its answers are stored as they come, and vacuum follows fixed numbers of dead rows;
 *  - a run of the file again keeps the rows and changes nothing.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { requireDatabase } from "./charging-status-fixture.js";
import { READERS, refusal, rerunIsNoop } from "./domain-db.js";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];
requireDatabase(url, "0437 kept answers", "0437");

const TAKE = "select k.read_at, k.answer from live.kept_answers k where k.key = $1::text and k.read_at > $2::timestamptz";
const LOCK = "select pg_try_advisory_xact_lock(hashtextextended($1::text, 7302)) as got";
const STORE = `insert into live.kept_answers as k (key, read_name, read_at, answer) values ($1::text, $2::text, $3::timestamptz, $4::bytea)
  on conflict (key) do update set read_name = excluded.read_name, read_at = excluded.read_at, stored_at = clock_timestamp(), answer = excluded.answer
  where excluded.read_at > k.read_at`;
const CLEAN = "delete from live.kept_answers where stored_at < clock_timestamp() - make_interval(secs => $1::float8)";

const key = (n: number): string => n.toString(16).padStart(64, "0");
const at = (minute: number): string => `2026-12-23T12:${String(minute).padStart(2, "0")}:00Z`;
const answer = (text: string): Buffer => Buffer.from(text);

describe.skipIf(url === undefined)("0437 kept answers", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "kept0437");

  /** Runs one statement as `role` inside a savepoint, and gives the rows it read or the number it changed. */
  const as = async (c: pg.PoolClient, role: string, sql: string, p: unknown[] = []): Promise<pg.QueryResult> => {
    await c.query("savepoint s");
    try {
      await c.query(`set local role ${role}`);
      const r = await c.query(sql, p);
      await c.query("reset role");
      return r;
    } catch (e) {
      await c.query("rollback to savepoint s");
      throw e;
    }
  };
  const store = async (c: pg.PoolClient, n: number, minute: number, text: string): Promise<number | null> => (await as(c, "viafrei_kept", STORE, [key(n), "a read", at(minute), answer(text)])).rowCount;
  const take = async (c: pg.PoolClient, n: number, newerThan: number, role = "api_reader"): Promise<string[]> =>
    ((await as(c, role, TAKE, [key(n), at(newerThan)])).rows as { answer: Buffer }[]).map((r) => r.answer.toString());
  /** Fills the table as its owner, past the trigger; the filling is compressed, so that it takes no space on the disk. */
  const fill = async (c: pg.PoolClient, rows: number, bytes: number): Promise<void> => {
    await c.query("alter table live.kept_answers disable trigger kept_answers_limit, alter column answer set storage extended");
    await c.query("insert into live.kept_answers (key, read_name, read_at, answer) select lpad(to_hex(i), 64, '0'), 'a read', now(), convert_to(repeat('x', $2), 'UTF8') from generate_series(1, $1::int) i", [rows, bytes]);
    await c.query("alter table live.kept_answers enable trigger kept_answers_limit");
  };

  it("the writer stores an answer, and the reader and the writer take it only when it is newer than what they have", () =>
    t.planted(async (c) => {
      expect(await take(c, 1, 0)).toEqual([]);
      expect(await store(c, 1, 10, "first")).toBe(1);
      expect(await take(c, 1, 9)).toEqual(["first"]);
      expect(await take(c, 1, 9, "viafrei_kept")).toEqual(["first"]);
      expect(await take(c, 1, 10)).toEqual([]);
      expect(await take(c, 2, 0)).toEqual([]);
    }));

  it("a newer read takes the place of the stored one, an older one and one of the same instant do not", () =>
    t.planted(async (c) => {
      await store(c, 1, 10, "first");
      const stored = async (): Promise<unknown> => (await c.query("select stored_at::text s from live.kept_answers")).rows[0];
      const before = await stored();
      expect(await store(c, 1, 9, "older")).toBe(0);
      expect(await store(c, 1, 10, "same")).toBe(0);
      expect(await take(c, 1, 0)).toEqual(["first"]);
      expect(await stored()).toEqual(before);
      expect(await store(c, 1, 11, "newer")).toBe(1);
      expect(await take(c, 1, 0)).toEqual(["newer"]);
      expect(await stored()).not.toEqual(before);
    }));

  it("one transaction of the writer holds a key's lock, and it is free when that transaction ends", async () => {
    const lock = async (c: pg.PoolClient): Promise<boolean | undefined> => (await as(c, "viafrei_kept", LOCK, [key(1)])).rows.map((r: { got: boolean }) => r.got)[0];
    const a = await t.pool.connect();
    const b = await t.pool.connect();
    try {
      await a.query("begin");
      await b.query("begin");
      expect([await lock(a), await lock(b)]).toEqual([true, false]);
      await a.query("rollback");
      expect(await lock(b)).toBe(true);
    } finally {
      for (const c of [a, b]) {
        await c.query("rollback");
        c.release();
      }
    }
  });

  it("the writer deletes what was stored too long ago, whatever the time it was read", () =>
    t.planted(async (c) => {
      for (const n of [1, 2]) await store(c, n, 10, `answer ${String(n)}`);
      await c.query("update live.kept_answers set stored_at = clock_timestamp() - interval '61 minutes' where key = $1", [key(1)]);
      await c.query("update live.kept_answers set read_at = now() - interval '1 day' where key = $1", [key(2)]);
      expect((await as(c, "viafrei_kept", CLEAN, [3600])).rowCount).toBe(1);
      expect((await c.query("select key from live.kept_answers")).rows).toEqual([{ key: key(2) }]);
    }));

  it("refuses a new key at 2,000 rows, and updates one that is there", () =>
    t.planted(async (c) => {
      await fill(c, 1999, 1);
      expect(await store(c, 2000, 10, "the last")).toBe(1);
      await expect(store(c, 2001, 10, "one more")).rejects.toMatchObject({ code: "54000", message: "live.kept_answers is full: 2000 rows, 2007 bytes" });
      expect(await store(c, 2000, 11, "newer")).toBe(1);
      expect(await take(c, 2000, 10)).toEqual(["newer"]);
      await as(c, "viafrei_kept", "delete from live.kept_answers where key = $1", [key(1)]);
      expect(await store(c, 2001, 10, "one more")).toBe(1);
    }));

  it("refuses a new key when the answers would hold more than 512 MiB, and updates one that is there with an answer no larger", () =>
    t.planted(async (c) => {
      await fill(c, 127, 4_194_304);
      // 4 MiB are left: an answer of one byte fits, and after it one of 4 MiB no longer does.
      expect(await store(c, 200, 10, "x")).toBe(1);
      await expect(store(c, 201, 10, "x".repeat(4_194_304))).rejects.toMatchObject({ code: "54000" });
      expect(await store(c, 201, 10, "x".repeat(4_194_303))).toBe(1);
      expect(await store(c, 200, 11, "y")).toBe(1);
      expect(await take(c, 200, 10)).toEqual(["y"]);
    }), 120_000);

  it("leaves the old row, without an error, when a larger answer would take the answers over 512 MiB", () =>
    t.planted(async (c) => {
      await fill(c, 127, 4_194_304);
      await store(c, 200, 10, "old");
      await store(c, 201, 10, "x".repeat(4_194_300));
      // One byte is left. An answer that grows by two is not stored, one that grows by one is.
      expect(await store(c, 200, 11, "newer")).toBe(0);
      expect(await take(c, 200, 9)).toEqual(["old"]);
      expect(await take(c, 200, 10)).toEqual([]);
      expect(await store(c, 200, 11, "four")).toBe(1);
      // At the limit an answer of the same size or a smaller one still takes the place of the old one.
      expect(await store(c, 200, 12, "same")).toBe(1);
      expect(await store(c, 201, 12, "small")).toBe(1);
      expect(await store(c, 200, 13, "larger again")).toBe(1);
    }), 120_000);

  it("refuses a key that is no SHA-256, a read without a name, and an answer that is empty or over 4 MiB, each by its check", () =>
    t.planted(async (c) => {
      const row = (over: { key?: string; name?: string; size?: number }): Promise<unknown> =>
        as(c, "viafrei_kept", STORE, [over.key ?? key(1), over.name ?? "a read", at(1), Buffer.alloc(over.size ?? 1, 1)]);
      for (const k of ["", "a".repeat(63), "A".repeat(64), "g".repeat(64)]) await expect(row({ key: k })).rejects.toMatchObject({ code: "23514", constraint: "kept_answers_key_check" });
      for (const name of ["", "x".repeat(61)]) await expect(row({ name })).rejects.toMatchObject({ code: "23514", constraint: "kept_answers_read_name_check" });
      for (const size of [0, 4_194_305]) await expect(row({ size })).rejects.toMatchObject({ code: "23514", constraint: "kept_answers_answer_check" });
      await row({ name: "x".repeat(60), size: 4_194_304 });
    }));

  it("api_reader reads the table and writes nothing in it, and reads no other table of the schema", () =>
    t.planted(async (c) => {
      await store(c, 1, 10, "first");
      expect(await take(c, 1, 0)).toEqual(["first"]);
      for (const sql of [
        "insert into live.kept_answers (key, read_name, read_at, answer) values (repeat('a', 64), 'a read', now(), 'x')",
        "update live.kept_answers set read_at = now()",
        "delete from live.kept_answers",
        "truncate live.kept_answers",
        "select 1 from live.refresh_requests",
        "select 1 from live.refresh_askers",
      ]) {
        expect(await refusal(as(c, "api_reader", sql)), sql).toMatchObject({ code: "42501" });
      }
    }));

  it("viafrei_kept holds a right on this table alone, cannot empty it with TRUNCATE, and no other service role reads it", async () => {
    const r = await t.pool.query<{ r: string; n: string; p: string }>(
      `select g.rolname r, n.nspname || '.' || c.relname n, p from pg_roles g cross join pg_class c join pg_namespace n on n.oid = c.relnamespace
        cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p
        where c.relkind in ('r', 'p', 'v', 'm', 'f') and n.nspname not like 'pg\\_%' and n.nspname <> 'information_schema'
          and c.oid not in (select objid from pg_depend where deptype = 'e') and has_table_privilege(g.oid, c.oid, p)
          and (g.rolname = 'viafrei_kept' or (g.rolname = any($1::text[]) and n.nspname || '.' || c.relname = 'live.kept_answers')) order by 1, 3`,
      [["api_reader", "api_access", "viafrei_ingestor", "viafrei_live_ingestor", ...READERS]],
    );
    expect(r.rows.map((x) => `${x.r} ${x.n} ${x.p}`)).toEqual([
      "api_reader live.kept_answers SELECT",
      ...["DELETE", "INSERT", "SELECT", "UPDATE"].map((p) => `viafrei_kept live.kept_answers ${p}`),
    ]);
  });

  it("is unlogged with its index and its TOAST table, keeps an answer as it comes, and is vacuumed after 200 dead rows", async () => {
    const r = await t.pool.query(
      `select c.relpersistence::text as heap, x.relpersistence::text as toast, i.relpersistence::text as key, a.attstorage::text as storage, c.reloptions as options, x.reloptions as toast_options
         from pg_class c join pg_class x on x.oid = c.reltoastrelid join pg_attribute a on a.attrelid = c.oid and a.attname = 'answer'
         join pg_index k on k.indrelid = c.oid join pg_class i on i.oid = k.indexrelid
        where c.oid = 'live.kept_answers'::regclass`,
    );
    const options = ["autovacuum_vacuum_scale_factor=0", "autovacuum_vacuum_threshold=200"];
    // One row: the primary key is the only index.
    expect(r.rows).toEqual([{ heap: "u", toast: "u", key: "u", storage: "e", options, toast_options: options }]);
  });

  it("run again, the file keeps the stored rows, the rights and the trigger as they are", async () => {
    await t.pool.query(STORE, [key(1), "a read", at(10), answer("kept")]);
    try {
      await rerunIsNoop(
        t,
        "0437_kept_answers.sql",
        `select c.oid::text, c.relacl::text, c.reloptions::text, (select nspacl::text from pg_namespace where nspname = 'live') ns,
                (select string_agg(t.tgname || ' ' || t.tgenabled::text || ' ' || pg_get_triggerdef(t.oid), ',' order by t.tgname) from pg_trigger t where t.tgrelid = c.oid) triggers,
                (select jsonb_agg(to_jsonb(k)) from live.kept_answers k) as rows
           from pg_class c where c.oid = 'live.kept_answers'::regclass`,
      );
    } finally {
      await t.pool.query("delete from live.kept_answers");
    }
  }, 300_000);
});
