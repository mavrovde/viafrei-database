/**
 * 0396: viafrei-api reads the DWD warnings from domains.weather_warnings and domains.weather_warnings_en.
 *
 *  - api_reader selects both tables as itself (their read policy is every role's), and writes neither;
 *  - the four indexes exist VALID with their definitions, each the twin of one on public.weather_warnings;
 *  - each of the API's reads they serve, as the API switches it to the domain (the warnings at a point, the map's
 *    next change, a Land's lamp, a warn cell by its name), takes its index under the custom and the generic plan,
 *    with no sequential read and not the whole-table gist, and answers the same rows without it;
 *  - the file run again keeps the indexes and the grant, outside a transaction; an INVALID index is built again.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { describe, expect, it } from "vitest";
import { READERS, refusal } from "./domain-db.js";
import { indexRowsOf, migratedSuite, reapply, takesItsIndex } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0396 weather domains API read", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0396 test did not run");
    });
  });
}

const FILE = "0396_weather_domains_api_read.sql";
const TABLES = ["domains.weather_warnings", "domains.weather_warnings_en"];
const OPEN = "WHERE (closed_at IS NULL)";
const INDEXES = [
  { n: "domains.weather_warnings_area_desc", d: "CREATE INDEX weather_warnings_area_desc ON domains.weather_warnings USING btree (area_desc)", v: true },
  { n: "domains.weather_warnings_live_from", d: `CREATE INDEX weather_warnings_live_from ON domains.weather_warnings USING btree (valid_from) ${OPEN}`, v: true },
  { n: "domains.weather_warnings_live_geom", d: `CREATE INDEX weather_warnings_live_geom ON domains.weather_warnings USING gist (geom) ${OPEN}`, v: true },
  {
    n: "domains.weather_warnings_live_land",
    d: `CREATE INDEX weather_warnings_live_land ON domains.weather_warnings USING btree (substr(warncell_id, 2, 2)) ${OPEN}`,
    v: true,
  },
];
const SOURCE = "dwd-warnungen-gemeinden";

/** The open warnings of the sources $1 not ended at $2, as the API's statements read them on the domain. */
const LIVE = `w.closed_at is null and w.source_id = any((select $1::text[])::text[])
  and (w.valid_to is null or w.valid_to > (select $2::timestamptz))`;
/** api_weather_warnings_here on the domain: the warnings at the point $3, $4. */
const HERE = `select w.id from domains.weather_warnings w
where ${LIVE}
  and w.geom && (select st_setsrid(st_makepoint($4::float8, $3::float8), 4326))
  and st_intersects(w.geom::geography, (select st_setsrid(st_makepoint($4::float8, $3::float8), 4326)::geography))
order by w.id`;
/** The map's open warnings (warningsOpenOf) on the domain. */
const MAP = `from domains.weather_warnings w where ${LIVE} and w.geom is not null and left(w.warncell_id, 1) in ('7', '8') and w.level >= 1`;
/** api_map_weather_next on the domain: the earliest start to come and the earliest end of those in force. */
const NEXT = `select least(
  (select min(w.valid_from) ${MAP} and w.valid_from > (select $2::timestamptz)),
  (select min(w.valid_to) ${MAP} and w.valid_from <= (select $2::timestamptz)))`;
/** api_lamp_warnings_state on the domain: Germany's warnings or a Land's ($3), each a branch guarded by the scope. */
const STATE = `select w.level, w.valid_from <= (select $2::timestamptz)
from (select w.id, w.level, w.valid_from from domains.weather_warnings w where ${LIVE} and (select $3::text) = 'de'
      union all
      select w.id, w.level, w.valid_from from domains.weather_warnings w
       where ${LIVE} and (select $3::text) <> 'de'
         and left(w.warncell_id, 1) in ('7', '8') and substr(w.warncell_id, 2, 2) = (select $3::text)) w
order by w.level desc, w.id`;
/** api_weather_cell_named on the domain: whether a cell of the sources $1 is held under the name $2, any version. */
const NAMED = `select exists (select from domains.weather_warnings w
  where w.area_desc = (select $2::text) and w.source_id = any((select $1::text[])::text[]))`;

describe.skipIf(url === undefined)("0396 weather domains API read", () => {
  const { t, service } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "ww0396");
  const indexRows = (): Promise<unknown[]> => indexRowsOf(t, INDEXES.map((w) => w.n));
  const may = async (role: string, rel: string, privilege: string): Promise<boolean> =>
    (await t.pool.query<{ ok: boolean }>("select has_table_privilege($1, $2, $3) ok", [role, rel, privilege])).rows[0]?.ok ?? false;

  it("api_reader selects both tables as itself and writes neither; no other reader gains them", async () => {
    for (const rel of TABLES) {
      expect(await may("api_reader", rel, "SELECT"), rel).toBe(true);
      for (const p of ["INSERT", "UPDATE", "DELETE", "TRUNCATE"]) expect(await may("api_reader", rel, p), `${rel} ${p}`).toBe(false);
      for (const role of READERS) expect(await may(role, rel, "SELECT"), `${role} ${rel}`).toBe(false);
    }
    const read = await t.planted(async (c) => {
      await c.query(`insert into domains.weather_warnings (source_id, external_id, identifier, warncell_id, version, level, official_sha256, valid_from, area_sha256)
        values ($1, 'a:801000001:1', 'a', '801000001', 1, 2, repeat('a', 64), now(), repeat('b', 64))`, [SOURCE]);
      await c.query(`insert into domains.weather_warnings_en (source_id, external_id, identifier, base_identifier, language, content_sha256)
        values ('dwd-cap-en', 'e:' || repeat('c', 64), 'e', 'e', 'en-GB', repeat('c', 64))`);
      await c.query("set local role api_reader");
      const de = (await c.query<{ n: string }>("select count(*)::text n from domains.weather_warnings")).rows[0]!.n;
      const en = (await c.query<{ n: string }>("select count(*)::text n from domains.weather_warnings_en")).rows[0]!.n;
      const insert = await refusal(
        c.query(`insert into domains.weather_warnings_en (source_id, external_id, identifier, base_identifier, language, content_sha256)
          values ('dwd-cap-en', 'f:' || repeat('d', 64), 'f', 'f', 'en-GB', repeat('d', 64))`),
      );
      return { de, en, insert: insert?.code };
    });
    expect(read).toEqual({ de: "1", en: "1", insert: "42501" });
  });

  it("holds the four indexes VALID with their definitions", async () => {
    expect(await indexRows()).toEqual(INDEXES);
  });

  const clean = "delete from domains.weather_warnings where identifier like 'id%'";
  // 60 000 closed versions and 4 000 open warnings over 16 Länder, a tenth of them not begun, each over a cell's area
  const seed = async (): Promise<void> => {
    await t.pool.query(clean);
    await t.pool.query(`insert into domains.weather_warnings (source_id, external_id, identifier, warncell_id, version, level, official_sha256,
                          valid_from, valid_to, area_sha256, area_desc, geom, closed_at, closed_reason)
      select $1, 'id' || g || ':' || c || ':1', 'id' || g, c, 1, 1 + g % 4, repeat('a', 64),
             case when g > 60000 and g % 10 = 0 then now() + (g % 50) * interval '1 hour' else now() - (g % 50) * interval '1 hour' end,
             now() + (51 + g % 70) * interval '1 hour', repeat('b', 64), 'Kreis ' || (g % 997),
             st_multi(st_buffer(st_point(9 + (g % 100) * 0.01, 50)::geography, 1000)::geometry),
             case when g <= 60000 then now() - interval '1 day' end, case when g <= 60000 then 'superseded' end
        from generate_series(1, 64000) g,
             lateral (select (7 + g % 2)::text || lpad((1 + g % 16)::text, 2, '0') || lpad((g % 997)::text, 6, '0') c) x`, [SOURCE]);
    await t.pool.query("analyze domains.weather_warnings");
  };

  const reads = [
    {
      what: "the warnings at a point",
      prepare: `prepare r(text[], timestamptz, float8, float8) as ${HERE}`,
      exec: `execute r(array['${SOURCE}'], now(), 50.0, 9.5)`,
      rows: 120,
      index: /(using|on) weather_warnings_live_geom/,
      seq: /Seq Scan on weather_warnings|(using|on) weather_warnings_geom /,
      drop: "drop index domains.weather_warnings_live_geom",
    },
    {
      what: "the map's next weather change",
      prepare: `prepare r(text[], timestamptz) as ${NEXT}`,
      exec: `execute r(array['${SOURCE}'], now())`,
      rows: 1,
      index: /(using|Index Scan on) weather_warnings_live_from/,
      seq: /Seq Scan on weather_warnings|(using|Index Scan on) weather_warnings_live_cell/,
      drop: "drop index domains.weather_warnings_live_from",
    },
    {
      what: "a Land's lamp warnings",
      prepare: `prepare r(text[], timestamptz, text) as ${STATE}`,
      exec: `execute r(array['${SOURCE}'], now(), '14')`,
      rows: 250,
      index: /"\*SELECT\* 2"[\s\S]*(using|Index Scan on) weather_warnings_live_land/,
      seq: /Seq Scan on weather_warnings|"\*SELECT\* 2"[\s\S]*(using|Index Scan on) weather_warnings_(live_cell|owner_open)/,
      drop: "drop index domains.weather_warnings_live_land",
    },
    {
      what: "a warn cell by its name, closed versions too",
      prepare: `prepare r(text[], text) as ${NAMED}`,
      exec: `execute r(array['${SOURCE}'], 'Kreis 5')`,
      rows: 1,
      index: /(using|on) weather_warnings_area_desc/,
      seq: /Seq Scan on weather_warnings/,
      drop: "drop index domains.weather_warnings_area_desc",
    },
  ];

  for (const r of reads) {
    it(`${r.what} takes its index under the custom and the generic plan, no sequential read, and the rows without it`, async () => {
      await takesItsIndex(t, { ...r, seed, clean });
    }, 300_000);
  }

  it("a cell's name is found among closed versions alone, as api_weather_cell_named reads it on the public table", async () => {
    await seed();
    const named = async (name: string): Promise<boolean> =>
      (await t.pool.query<{ exists: boolean }>(NAMED.replaceAll("(select $1::text[])::text[]", `array['${SOURCE}']`).replace("(select $2::text)", "$1"), [name])).rows[0]!
        .exists;
    await t.pool.query("update domains.weather_warnings set area_desc = 'Nur geschlossen' where identifier = 'id7'");
    expect(await named("Nur geschlossen")).toBe(true);
    expect(await named("Nirgends")).toBe(false);
    await t.pool.query(clean);
  }, 300_000);

  it(`${FILE} run again keeps the indexes and the grant, outside a transaction; an INVALID index of a name is built again`, async () => {
    const oids = async (): Promise<number[]> =>
      (await t.pool.query<{ o: number }>(`select to_regclass(n)::oid o from unnest($1::text[]) n order by n`, [INDEXES.map((w) => w.n)])).rows.map((r) => r.o);
    const first = await oids();
    expect(first).toHaveLength(4);
    expect(first).not.toContain(null);
    await reapply(t, service(), FILE);
    expect(await oids()).toEqual(first);
    for (const rel of TABLES) expect(await may("api_reader", rel, "SELECT"), rel).toBe(true);
    await t.pool.query("update pg_index set indisvalid = false where indexrelid = 'domains.weather_warnings_live_geom'::regclass");
    await reapply(t, service(), FILE);
    expect(await indexRows()).toEqual(INDEXES);
  }, 300_000);
});
