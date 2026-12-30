/**
 * No view is a star a later column passed by. PostgreSQL expands `select *` once, when the view is created, so a
 * column added to the relation later is not in the view: stops_live kept stops' eleven columns after 0359 gave
 * stops a twelfth, search_fold (fixed by 0364). Such a view's columns are exactly the first columns of the relation
 * it reads, in their order, and fewer than all of them. Every view of the migrated database is held to that,
 * except the deliberate projections named below, each with its reason.
 *
 *  - no view's columns are a strict leading part of a relation it reads, beyond the named projections;
 *  - each named projection still is one (a name that no longer applies is a stale entry);
 *  - stops_live is stops' columns, names and order.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DomainDb } from "./domain-db.js";
import { rows, requireDb, url } from "./schema-db.js";

requireDb("the views' columns");

/** The views whose leading-columns shape is chosen, not frozen: view -> the relation, and why. */
const PROJECTIONS: Record<string, { readonly of: string; readonly why: string }> = {
  "public.charging_sites_live": { of: "public.charging_sites", why: "every column but the facts of a site (0463), which a reader takes from the table" },
  "public.city_traffic_pulls_live": { of: "public.city_traffic_pulls", why: "the newest pull of each feed without its bookkeeping (source_run_id, updated_at)" },
  "public.motorway_register_live": { of: "public.autobahn_roads", why: "the road names alone" },
  "public.parking_facilities_live": { of: "public.parking_facilities", why: "every column but managed (0439) and the facts of a car park (0463), which a reader takes from the table" },
  "public.station_metro_osm_decided": { of: "public.station_metro_osm", why: "the decided station keys alone" },
};

/** Each (view, relation it reads) whose columns are the relation's first ones, in order, and fewer than all. */
const FROZEN = `
with cols as (
  select n.nspname || '.' || v.relname as view, tn.nspname || '.' || t.relname as rel,
         array(select a.attname::text from pg_attribute a where a.attrelid = v.oid and a.attnum > 0 and not a.attisdropped order by a.attnum) as vc,
         array(select a.attname::text from pg_attribute a where a.attrelid = t.oid and a.attnum > 0 and not a.attisdropped order by a.attnum) as tc
    from pg_depend d
    join pg_rewrite r on r.oid = d.objid
    join pg_class v on v.oid = r.ev_class
    join pg_class t on t.oid = d.refobjid
    join pg_namespace n on n.oid = v.relnamespace
    join pg_namespace tn on tn.oid = t.relnamespace
   where d.classid = 'pg_rewrite'::regclass and d.refclassid = 'pg_class'::regclass and d.deptype = 'n'
     and v.relkind in ('v', 'm') and t.relkind in ('r', 'p', 'v', 'm', 'f') and v.oid <> t.oid
     and n.nspname not in ('pg_catalog', 'information_schema')
   group by v.oid, t.oid, n.nspname, v.relname, tn.nspname, t.relname)
select view, rel from cols where cardinality(vc) < cardinality(tc) and vc = tc[1:cardinality(vc)] order by 1, 2`;

const COLUMNS = "select a.attname::text as name from pg_attribute a where a.attrelid = $1::regclass and a.attnum > 0 and not a.attisdropped order by a.attnum";

describe.skipIf(url === undefined)("the views' columns", () => {
  const t = new DomainDb(url ?? "postgresql://x@127.0.0.1/x", "viewcols");

  beforeAll(async () => {
    await t.make([]);
  }, 900_000);

  afterAll(async () => {
    await t.drop();
  });

  it("no view's columns are a strict leading part of a relation it reads, beyond the named projections, each still one", async () => {
    const c = await t.pool.connect();
    try {
      const frozen = await rows<{ view: string; rel: string }>(c, FROZEN);
      expect(frozen.length).toBeGreaterThan(0);
      expect(frozen.filter((f) => PROJECTIONS[f.view]?.of !== f.rel)).toEqual([]);
      expect(Object.entries(PROJECTIONS).map(([view, p]) => ({ view, rel: p.of })).sort((a, b) => (a.view < b.view ? -1 : 1))).toEqual(frozen);
    } finally {
      c.release();
    }
  });

  it("stops_live is stops' columns, names and order, search_fold included", async () => {
    const c = await t.pool.connect();
    try {
      const table = await rows<{ name: string }>(c, COLUMNS, ["public.stops"]);
      expect(table.map((r) => r.name)).toContain("search_fold");
      expect(await rows(c, COLUMNS, ["public.stops_live"])).toEqual(table);
    } finally {
      c.release();
    }
  });
});
