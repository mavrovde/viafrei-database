/**
 * 0425 and 0426: a new kind of place needs no migration.
 *
 *  - both tables of places take a kind no check names, with a variant of its own; a kind or a variant without the form is refused;
 *  - the ten kinds keep their lists of variants, letter for letter what the checks before them took;
 *  - the checks are validated, and the files applied again change nothing.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { refusal } from "./domain-db.js";
import { REPO } from "./helpers.js";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];

if (url === undefined && process.env["VF_REQUIRE_DB"] === "1") {
  describe("0425 open kinds", () => {
    it("has a database to run against", () => {
      expect.fail("VF_REQUIRE_DB=1 but TEST_DATABASE_URL is not set — the 0425 test did not run");
    });
  });
}

/** Each table of places: a row of a kind and a variant, and the names of its two checks. */
const TABLES = [
  {
    table: "public.road_context_features",
    insert: `insert into public.road_context_features (source_feed, source_publisher, feature_id, kind, variant, name, props, geom, anchor, content_hash, first_seen_at, last_seen_at)
      values ('vf0425', 'test', md5(random()::text), $1, $2, 'x', '{}', 'SRID=4326;POINT(9 50)', 'SRID=4326;POINT(9 50)', 'h', now(), now())`,
    kind: "road_context_kind_known",
    variant: "road_context_variant_known",
  },
  {
    table: "domains.road_context_features",
    insert: "insert into domains.road_context_features (source_id, external_id, kind, variant, name, content_hash) values ('vf0425', md5(random()::text), $1, $2, 'x', 'h')",
    kind: "road_context_features_kind",
    variant: "road_context_features_variant",
  },
] as const;

/** The variants each kind had before 0425, read from 0301's check. */
const LISTED: readonly [kind: string, variants: readonly string[]][] = [
  ...(/constraint road_context_features_variant check \(([^]*?)\)\),\n/.exec(readFileSync(join(REPO, "db", "migrations", "0301_domain_road_context_webcams.sql"), "utf8"))?.[1] ?? "").matchAll(
    /kind = '(\w+)' and variant in \(([^)]*)\)?/g,
  ),
].map((m) => [m[1] ?? "", [...(m[2] ?? "").matchAll(/'(\w+)'/g)].map((v) => v[1] ?? "")]);

describe.skipIf(url === undefined)("0425 open kinds", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "kinds0425");

  it("takes a kind no check names, with a variant of its own, and refuses a word without the form", async () => {
    await t.planted(async (c) => {
      for (const x of TABLES) {
        await c.query(x.insert, ["bike_pump", "with_gauge"]);
        for (const [kind, variant, constraint] of [
          ["Bike pump", "with_gauge", x.kind],
          ["b", "with_gauge", x.kind],
          ["bike_pump", "With gauge", x.variant],
          ["bike_pump", "", x.variant],
        ] as const) {
          await c.query("savepoint s");
          expect(await refusal(c.query(x.insert, [kind, variant])), `${x.table} ${kind} ${variant}`).toMatchObject({ code: "23514", constraint });
          await c.query("rollback to savepoint s");
        }
      }
    });
  });

  it("keeps the variants of the ten kinds it knows: each is taken, and a new one is not", async () => {
    expect(LISTED).toHaveLength(10);
    await t.planted(async (c) => {
      for (const x of TABLES) {
        for (const [kind, variants] of LISTED) {
          for (const v of variants) await c.query(x.insert, [kind, v]);
          await c.query("savepoint s");
          expect(await refusal(c.query(x.insert, [kind, "with_gauge"])), `${x.table} ${kind}`).toMatchObject({ code: "23514", constraint: x.variant });
          await c.query("rollback to savepoint s");
        }
      }
    });
  });

  it("the four checks are validated, and both files applied again change nothing", async () => {
    const names = TABLES.flatMap((x) => [x.kind, x.variant]);
    const probe = `select conname, pg_get_constraintdef(oid) d, convalidated v from pg_constraint where conname in (${names.map((n) => `'${n}'`).join(", ")}) order by 1`;
    await t.planted(async (c) => {
      const before = (await c.query<{ v: boolean }>(probe)).rows;
      expect(before.map((r) => r.v)).toEqual([true, true, true, true]);
      for (const file of ["0425_open_kinds_of_places.sql", "0426_open_kinds_validated.sql"]) await c.query(readFileSync(join(REPO, "db", "migrations", file), "utf8"));
      expect((await c.query(probe)).rows).toEqual(before);
    });
  });
});
