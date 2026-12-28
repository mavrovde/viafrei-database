/**
 * `addresses [--recover] [--apply]`: the page addresses of the fuel stations and charging
 * sites (energy_page_slugs), the earlier ones (energy_page_slug_history), and
 * the lists the sitemaps are made of (energy_page_keys, its head). One
 * transaction a kind; without --apply it is rolled back and the counts printed.
 *
 * THE ADDRESS follows the name (src/page-slug.ts), computed over every row with
 * a page, of every source, shown or not: a page keeps its address when another
 * source goes dark. A changed address leaves the earlier one in the history,
 * naming the row, so the reader leads there in one step.
 *
 * AN ADDRESS HAS ONE OWNER, now or earlier: nobody else gets it while its owner
 * has a page, or has been gone for less than `waitDays`; the other row keeps or
 * gets its key. A successor (HANDED OVER, below) becomes the owner before any
 * address is given in a run, so no stranger is ahead of it.
 *
 * AN ADDRESS IS NEVER DROPPED. A row that leaves the list (closed, vanished, no
 * open charge point left, or its source ended by charging_feed_register's
 * answers_until) puts its address into the history: with the day it was closed
 * where its record says so, else the time of this run.
 *
 * --recover, once, on the day this job takes over: a closed site no table names
 * an address of (it left while addresses were still dropped) gets the one it
 * would have, if nobody has it. It is worked out, not remembered, so it is no
 * part of a usual run; and a site whose addresses were handed over has none
 * of its own either, so a second --recover would give it another. An address
 * begins with the site's name (its operator, else its own name), which may be a
 * natural person's. So it is given only where that name is on an open site we
 * show today, or on more than `recoverNameSites` sites, closed ones included, or
 * where the record has no name. The others are counted, never printed. What no
 * table names an address of, the reader answers with 404, not 410.
 *
 * HANDED OVER. The earlier addresses of a charging site that is gone are given
 * to an open site; the history row names that one from then on, so the reader
 * leads there. At once to the record its source cut it anew into: the same
 * source, coordinate and town, the same operator (or the old record has no
 * charge point left), first written no more than `anewH` before the closing.
 * Else, once the site is gone for `waitDays` (its newest address counts) or its
 * source has ended, to a site that holds the same official id (the EVSE id,
 * separators ignored) within `sameSiteM`, or to such a record that was there all
 * along. Before that they stay its own, because sources drop entries by
 * mistake, and a site that comes and goes keeps its address. One that comes
 * back after its addresses were handed over gets a new one.
 *
 * WHAT RETIRES NOTHING. The addresses of a source stay as they are when it has
 * no complete read within `sourceMaxAgeH`; none after the row was closed, or,
 * for a row without such a day, when its latest read was not complete; and when
 * what it lost within `waitDays`, in this run and earlier ones, is more than
 * `sharePct` of its addresses, or it would keep fewer than `minRemain`: such a
 * read was not whole. `freeRows` may always go, of a small source no more than
 * `freeSharePct` of its addresses, but one. A source without recorded reads
 * (the fuel prices') loses no address. A kind whose list would shrink by more
 * than `sharePct` is left alone altogether.
 *
 * LOCKS, in a dry run too. One run of a kind at a time (the main application's
 * own lock, so its job and this one exclude each other). The rows are read
 * first; then, for the second or two of the writes, the migrate lock is shared
 * and the two address tables are locked against writers, the history first.
 * Readers never wait.
 *
 * Exit: 0 done, 1 failed, 4 a source or a list was held back and wants a look,
 * 75 another run, a migration or a lock was in the way (the next run goes on).
 */
import type pg from "pg";
import { MIGRATE_LOCK_KEY } from "./locks.js";
import { canonicalPageSlugs, grouped, pageDescription, type PageSlugRow } from "./page-slug.js";

export type AddressSettings = {
  /** The largest share of a source's addresses one run retires, and of a list it may shrink by. */
  readonly sharePct: number;
  /** So many rows of a source may always go, whatever their share ... */
  readonly freeRows: number;
  /** ... but of a small source no more than this share of its addresses, and one. */
  readonly freeSharePct: number;
  /** The fewest addresses a source keeps, unless it has ended. */
  readonly minRemain: number;
  /** How old a source's last complete read may be. */
  readonly sourceMaxAgeH: number;
  /** How long a missing site is waited for. */
  readonly waitDays: number;
  /** How far apart two sites with one official id may be. */
  readonly sameSiteM: number;
  /** How long before a site's closing the record it was cut anew into may have been written. */
  readonly anewH: number;
  /** --recover gives an address with a name no open site has only when more than so many sites carry it. */
  readonly recoverNameSites: number;
  /** How far a better-ranked source's copy of a point is looked for: the site page's own read. */
  readonly copyRadiusM: number;
  readonly lockTimeoutMs: number;
  readonly statementTimeoutS: number;
};

export type Kind = "fuel" | "charging";
export const KINDS: readonly Kind[] = ["fuel", "charging"];

/** A row as its address is made from it. */
export type Row = { readonly feed: string; readonly item: string; readonly operator: string | null; readonly name: string | null; readonly city: string | null; readonly street: string | null };
/** A row of the table that has no page any more, with what its own record says; `record` false: it is not there. */
export type Lost = Row & { readonly record: boolean; readonly closed: Date | null };
/** `read`: its last complete read; `whole`: no broken or held one came after it. `lately`: how many of its rows went within the wait. */
export type Source = { readonly read: Date | null; readonly whole: boolean; readonly ended: boolean; readonly lately: number };

const DAY_MS = 86_400_000;
export const idOf = (r: { readonly feed: string; readonly item: string }): string => `${r.feed}\t${r.item}`;
const split = (id: string): { feed: string; item: string } => ({ feed: id.slice(0, id.indexOf("\t")), item: id.slice(id.indexOf("\t") + 1) });

/** The text a row's key is taken from. */
export const identityOf = (kind: Kind, r: { readonly feed: string; readonly item: string }): string => (kind === "fuel" ? `fuel:${r.item}` : `charging:${r.feed}:${r.item}`);

export function descriptionOf(r: Row): string {
  return pageDescription([r.operator !== null && r.operator.trim() !== "" ? r.operator : r.name, r.city, r.street]);
}

/** Whether an address belongs to somebody else than the row `feed \t item`. */
export type Taken = (slug: string, id: string) => boolean;

/**
 * Every row's address, by `feed \t item`. `kept` are rows held back, with the address each has: one whose record
 * still gives it counts as a neighbour like an open row, and each keeps its address to the letter.
 */
export function addressesOf(kind: Kind, rows: readonly Row[], kept: readonly { readonly row: Lost; readonly slug: string }[] = [], taken: Taken = () => false): Map<string, string> {
  const theirs = new Map(kept.map((k) => [k.slug, idOf(k.row)]));
  const all = [...rows, ...kept.filter((k) => k.row.record && `${k.slug}-`.startsWith(`${descriptionOf(k.row)}-`)).map((k) => k.row)];
  const ids = new Map(all.map((r) => [identityOf(kind, r), idOf(r)]));
  const input: PageSlugRow[] = all.map((r) => ({ identity: identityOf(kind, r), description: descriptionOf(r) }));
  const slugs = canonicalPageSlugs(input, (slug, identity) => {
    const id = ids.get(identity) as string;
    return (theirs.get(slug) ?? id) !== id || taken(slug, id);
  });
  const out = new Map([...slugs].map(([identity, slug]) => [ids.get(identity) as string, slug]));
  for (const k of kept) out.set(idOf(k.row), k.slug);
  return out;
}

/** An address and whose it is: held now (`retired` null), or earlier, until that day. */
export type Owned = { readonly feed: string; readonly item: string; readonly slug: string; readonly retired: Date | null };

/**
 * Who owns which address: pure. It is free once the owner, gone (not `present`), has been so since `before`; the newest
 * day of any of its addresses counts.
 */
export function takenBy(owned: readonly Owned[], present: (id: string) => boolean, before: Date): Taken {
  const owner = new Map<string, string>();
  const newest = new Map<string, number>();
  for (const o of owned) {
    const id = idOf(o);
    owner.set(o.slug, id);
    newest.set(id, Math.max(newest.get(id) ?? 0, o.retired === null ? Infinity : o.retired.getTime()));
  }
  return (slug, id) => {
    const whose = owner.get(slug);
    if (whose === undefined || whose === id) return false;
    return present(whose) || (newest.get(whose) as number) > before.getTime();
  };
}

export type Judged = {
  /** The lost rows whose address goes to the history, each with its day. */
  readonly retire: readonly { readonly row: Lost; readonly at: Date }[];
  /** The lost rows that keep their address for now. */
  readonly keep: readonly Lost[];
  readonly lines: readonly string[];
  /** Sources held back because of how much they lost. */
  readonly held: number;
};

type Loss = { readonly kind: Kind; readonly lost: readonly Lost[]; readonly open: ReadonlyMap<string, number>; readonly had: ReadonlyMap<string, number>; readonly sources: ReadonlyMap<string, Source>; readonly at: Date };
type Guards = Pick<AddressSettings, "sharePct" | "freeRows" | "freeSharePct" | "minRemain" | "sourceMaxAgeH" | "waitDays">;

/** Which of the lost rows of one source may go. */
function judgeSource(feed: string, rows: readonly Lost[], o: Loss, s: Guards): { readonly go: readonly Lost[]; readonly keep: readonly Lost[]; readonly lines: readonly string[]; readonly held: boolean } {
  const name = feed === "" ? o.kind : `${o.kind} ${feed}`;
  const src = o.sources.get(feed);
  if (src?.ended === true) {
    return { go: rows, keep: [], lines: [], held: false };
  }
  const read = src?.read ?? null;
  if (read === null || o.at.getTime() - read.getTime() > s.sourceMaxAgeH * 3_600_000) {
    return { go: [], keep: rows, lines: [`– ${name}: ${String(rows.length)} row(s) without a page keep their address: no complete read of the source within ${String(s.sourceMaxAgeH)} h`], held: false };
  }
  const isUnread = (r: Lost): boolean => (r.closed === null ? src?.whole !== true : r.closed > read);
  const unread = rows.filter(isUnread);
  const lines = unread.length > 0 ? [`– ${name}: ${String(unread.length)} row(s) keep their address: no complete read of the source since they went`] : [];
  const known = rows.filter((r) => !isUnread(r));
  // What has been gone for longer than the wait has been confirmed by the reads since: it is not this read's doing.
  const isFresh = (r: Lost): boolean => r.closed === null || o.at.getTime() - r.closed.getTime() <= s.waitDays * DAY_MS;
  const fresh = known.filter(isFresh);
  const lately = src?.lately ?? 0;
  const had = (o.had.get(feed) ?? 0) + lately;
  const went = fresh.length + lately;
  const mayGo = Math.min(s.freeRows, Math.max(1, Math.floor((had * s.freeSharePct) / 100)));
  const tooFew = (o.open.get(feed) ?? 0) < s.minRemain;
  const tooMany = fresh.length > 0 && went > mayGo && went * 100 > s.sharePct * had;
  if (!tooFew && !tooMany) return { go: known, keep: unread, lines, held: false };
  const why = tooFew ? `it would keep fewer than ${String(s.minRemain)}` : `${String(went)} within ${String(s.waitDays)} days are more than ${String(s.sharePct)} %`;
  const stays = tooFew ? known : fresh;
  return {
    go: tooFew ? [] : known.filter((r) => !isFresh(r)),
    keep: [...unread, ...stays],
    lines: [...lines, `⚠ ${name}: HELD — ${String(stays.length)} of its ${String(had)} addresses would retire, ${why}; they stay until a whole read or somebody has looked`],
    held: true,
  };
}

/** Which of the lost rows may go: pure, so every guard is a unit test. `open` and `had`: addresses a source has now, and had. */
export function judgeLost(o: Loss, s: Guards): Judged {
  const all = [...grouped(o.lost, (l) => l.feed)].sort(([a], [b]) => (a < b ? -1 : 1)).map(([feed, rows]) => judgeSource(feed, rows, o, s));
  return {
    retire: all.flatMap((j) => j.go).map((row) => ({ row, at: row.closed !== null && row.closed < o.at ? row.closed : o.at })),
    keep: all.flatMap((j) => j.keep),
    lines: all.flatMap((j) => j.lines),
    held: all.filter((j) => j.held).length,
  };
}

/** Whether a list of `total` in place of one of `before` is too short to be believed. */
export const listTooShort = (total: number, before: number, sharePct: number): boolean => total * 100 < before * (100 - sharePct);

const free = (a: string): string => `coalesce(${a}.confidentiality, 'noRestriction') = 'noRestriction'`;
/** charging_sites and charging_points, the rows that may be shown and are open. */
const openSite = (a: string): string => `${a}.deleted_at is null and not ${a}.access_private and ${a}.closed_at is null and ${free(a)}`;
const openPoint = (a: string): string => `${a}.deleted_at is null and ${a}.closed_at is null and ${free(a)}`;
const pointOf = (p: string, s: string): string => `${p}.source_feed = ${s}.source_feed and ${p}.site_id = ${s}.site_id and ${openPoint(p)}`;
/** The two keys that name one physical point across sources: the EVSE id without separators, and a UUID as the point's id. */
const EVSE = (p: string): string => `upper(translate(${p}.evse_id, '*-', ''))`;
const UUID = (p: string): string => `case when ${p}.provider_point_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then lower(${p}.provider_point_id) end`;
/** The plug whose points stand for themselves unless the twin has it too. */
const MCS = "'{mcs}'::text[]";

const CREATE = `create temporary table address_build (
  ord integer primary key, source_feed text, item_id text not null, brand_operator text, name text, street text, city text, day text, slug text,
  listed boolean not null, place text, x double precision, y double precision, made timestamptz) on commit drop`;

const DAY = `to_char(coalesce(s.updated_at, s.created_at) at time zone 'Europe/Berlin', 'YYYY-MM-DD')`;

/**
 * Every row with a page, in the order of its key. A charging site has one when it is open, may be shown and has such
 * a point. It is LISTED when it stands for its place (one source, one coordinate: the smallest id not hidden), is no
 * register site the operator's own site stands for (charging_site_twin_claims, 0331), and is no copy: a site every
 * point of which a better-ranked source holds within $1 metres. The others keep their address and are in no list. A
 * source that has ended by $2 is in no list and hides nobody; its sites are here because other rows read the same.
 */
export const BUILD: Readonly<Record<Kind, string>> = {
  fuel: `insert into address_build
  select row_number() over (order by vf_page_key('fuel:' || s.id), s.id)::int, null, s.id, s.brand, s.name, s.street, s.city, ${DAY}, null, true, null, null, null, null
    from public.fuel_stations s where s.deleted_at is null`,
  charging: `insert into address_build
  with reg as materialized (
    select r.feed_key, r.site_rank, r.twin_radius_m is not null as is_register, coalesce(r.answers_until <= $2::timestamptz, false) as ended
      from public.charging_feed_register r where r.role = 'site'
  ), page as materialized (
    select s.source_feed, s.site_id, s.operator, s.name, s.street, s.city, s.geom, s.created_at as made, ${DAY} as day
      from public.charging_sites s
     where ${openSite("s")} and exists (select 1 from public.charging_points p where ${pointOf("p", "s")})
  ), twin as (
    select c.register_feed, c.register_site_id, bool_or(exists (select 1 from public.charging_points p where ${pointOf("p", "t")} and p.connector_types && ${MCS})) as mcs
      from public.charging_site_twin_claims c
      join reg r on r.feed_key = c.register_feed and r.is_register
      join page t on t.source_feed = c.twin_feed and t.site_id = c.twin_site_id
     where not exists (select 1 from reg o where o.feed_key = c.twin_feed and (o.is_register or o.ended))
     group by 1, 2
  ), pt as materialized (
    select p.source_feed, p.site_id, p.point_key, r.site_rank, s.geom, ${EVSE("p")} as evse, ${UUID("p")} as uuid
      from public.charging_points p
      join reg r on r.feed_key = p.source_feed and not r.ended
      join public.charging_sites s on s.source_feed = p.source_feed and s.site_id = p.site_id
     where ${openPoint("p")} and ${openSite("s")} and (p.evse_id is not null or p.provider_point_id is not null)
  ), copied as materialized (
    select a.source_feed, a.site_id, a.point_key from pt a join pt b on b.evse = a.evse and b.site_rank < a.site_rank where ST_DWithin(a.geom, b.geom, $1::float8)
    union
    select a.source_feed, a.site_id, a.point_key from pt a join pt b on b.uuid = a.uuid and b.site_rank < a.site_rank where ST_DWithin(a.geom, b.geom, $1::float8)
  ), copy as (
    select c.source_feed, c.site_id from (select distinct source_feed, site_id from copied) c
     where not exists (select 1 from public.charging_points p
                        where ${pointOf("p", "c")} and not exists (select 1 from copied k where k.source_feed = p.source_feed and k.point_key = p.point_key))
  ), marked as (
    select s.*, c.site_id is not null
             or (t.register_site_id is not null and (t.mcs or not exists (select 1 from public.charging_points p where ${pointOf("p", "s")} and p.connector_types && ${MCS}))) as hidden
      from page s
      left join copy c on c.source_feed = s.source_feed and c.site_id = s.site_id
      left join twin t on t.register_feed = s.source_feed and t.register_site_id = s.site_id
  ), placed as (
    select m.*, coalesce(min(m.site_id) filter (where not m.hidden) over w, min(m.site_id) over w) as place
      from (select k.*, ST_X(k.geom::geometry) as x, ST_Y(k.geom::geometry) as y from marked k) m window w as (partition by m.source_feed, m.x, m.y)
  )
  select row_number() over (order by vf_page_key('charging:' || s.source_feed || ':' || s.site_id), s.source_feed, s.site_id)::int,
         s.source_feed, s.site_id, s.operator, s.name, s.street, s.city, s.day, null,
         s.site_id = s.place and not s.hidden and not exists (select 1 from reg o where o.feed_key = s.source_feed and o.ended), s.place, s.x, s.y, s.made
    from placed s`,
};

const ROWS = `select ord, coalesce(source_feed, '') as feed, item_id as item, brand_operator as operator, name, city, street from address_build order by ord`;
const SLUGS = `update address_build b set slug = u.slug from unnest($1::int[], $2::text[]) as u(ord, slug) where b.ord = u.ord`;
const OWNED = `select source_feed as feed, item_id as item, slug, null::timestamptz as retired from public.energy_page_slugs where kind = $1::text
  union all select source_feed, item_id, slug, retired_at from public.energy_page_slug_history where kind = $1::text`;
/** An open record `b` that is the closed site `s`: the same source, coordinate and town, and the same operator, or the old one has no point left. */
const SAME_STATION = `coalesce(s.closed_at, s.deleted_at) is not null
      join address_build b on b.source_feed = s.source_feed and b.x = ST_X(s.geom::geometry) and b.y = ST_Y(s.geom::geometry)
       and b.city is not distinct from s.city
       and (b.brand_operator is not distinct from s.operator or not exists (select 1 from public.charging_points p where p.source_feed = s.source_feed and p.site_id = s.site_id))`;
/** ... which its source cut it anew into: written no more than `hours` before the closing. An older one is a neighbour. */
const CUT_ANEW = (hours: string): string => `b.made >= coalesce(s.closed_at, s.deleted_at) - make_interval(hours => ${hours}::int)`;
/** The closed sites among $1 (sources), $2 (ids), each with the open records that are the same station. */
const STATION = `select u.feed, u.item, b.item_id as by, ${CUT_ANEW("$3")} as anew from unnest($1::text[], $2::text[]) as u(feed, item)
  join public.charging_sites s on s.source_feed = u.feed and s.site_id = u.item and ${SAME_STATION}`;

/** What the records of rows without a page say ($1 sources, $2 ids). */
const RECORDS: Readonly<Record<Kind, string>> = {
  fuel: `select u.feed, u.item, s.brand as operator, s.name, s.city, s.street, s.id is not null as record, s.deleted_at as closed
    from unnest($1::text[], $2::text[]) as u(feed, item) left join public.fuel_stations s on s.id = u.item`,
  charging: `select u.feed, u.item, s.operator, s.name, s.city, s.street, s.site_id is not null as record, coalesce(s.closed_at, s.deleted_at) as closed
    from unnest($1::text[], $2::text[]) as u(feed, item) left join public.charging_sites s on s.source_feed = u.feed and s.site_id = u.item`,
};

/**
 * The charging sources with their end, and every source's last complete read that is no older than $2 hours at $1, and
 * whether a broken, partly or held one came after it. A run that was skipped read nothing.
 */
const SOURCES = `select coalesce(r.feed_key, f.feed_key) as feed, f.read, coalesce(f.read = f.latest, false) as whole, coalesce(r.answers_until <= $1::timestamptz, false) as ended
  from (select feed_key, answers_until from public.charging_feed_register where role = 'site') r
  full join (select feed_key, max(finished_at) filter (where status in ('ok', 'unchanged')) as read, max(finished_at) as latest from public.feed_runs
              where status <> 'skipped' and started_at > $1::timestamptz - make_interval(hours => $2::int) group by feed_key) f on f.feed_key = r.feed_key`;

/** The name an address begins with, as it is compared: the operator, else the site's own. */
const NAME = (a: string): string => `lower(btrim(coalesce(nullif(btrim(${a}.operator), ''), nullif(btrim(${a}.name), ''))))`;
/**
 * Closed sites that may be shown and no table names an address of, closed since this table gives addresses. `known`: its
 * name is on an open site we show, or on more than $1 sites, or it has none.
 */
const NAMELESS = `with names as materialized (
    select ${NAME("n")} as name, count(*) > $1::int or bool_or(${openSite("n")}) as known from public.charging_sites n group by 1
  )
  select s.source_feed as feed, s.site_id as item, s.operator, s.name, s.city, s.street, true as record, coalesce(s.closed_at, s.deleted_at) as closed,
       exists (select 1 from public.charging_points p where p.source_feed = s.source_feed and p.site_id = s.site_id and ${free("p")}) as points,
       n.name is null or n.known as known
  from public.charging_sites s left join names n on n.name = ${NAME("s")}
 where coalesce(s.closed_at, s.deleted_at) >= (select least((select min(assigned_at) from public.energy_page_slugs where kind = 'charging'),
                                                            (select min(retired_at) from public.energy_page_slug_history where kind = 'charging')))
   and not s.access_private and ${free("s")}
   and not exists (select 1 from public.energy_page_slugs c where c.kind = 'charging' and c.source_feed = s.source_feed and c.item_id = s.site_id)
   and not exists (select 1 from public.energy_page_slug_history h where h.kind = 'charging' and h.source_feed = s.source_feed and h.item_id = s.site_id)`;

const DROP = `delete from public.energy_page_slugs t using unnest($2::text[], $3::text[]) as d(feed, item) where t.kind = $1::text and t.source_feed = d.feed and t.item_id = d.item`;
const PUT = `insert into public.energy_page_slugs (kind, source_feed, item_id, slug, assigned_at)
  select $1::text, p.feed, p.item, p.slug, $5::timestamptz from unnest($2::text[], $3::text[], $4::text[]) as p(feed, item, slug)`;
const UNRETIRE = `delete from public.energy_page_slug_history where kind = $1::text and slug = any($2::text[])`;
const RETIRE = `insert into public.energy_page_slug_history (kind, source_feed, item_id, slug, retired_at)
  select $1::text, r.feed, r.item, r.slug, r.at from unnest($2::text[], $3::text[], $4::text[], $5::timestamptz[]) as r(feed, item, slug, at)
  on conflict (kind, slug) do update set source_feed = excluded.source_feed, item_id = excluded.item_id, retired_at = excluded.retired_at`;
const RECOVER = `insert into public.energy_page_slug_history (kind, source_feed, item_id, slug, retired_at)
  select $1::text, r.feed, r.item, r.slug, r.at from unnest($2::text[], $3::text[], $4::text[], $5::timestamptz[]) as r(feed, item, slug, at)
  on conflict (kind, slug) do nothing`;

/**
 * The earlier addresses of sites that are gone, given to an open one: to the record its source cut it anew into (no more
 * than $4 hours before the closing) at once and first; else, when its newest address ended $2 days before $1 or its source
 * has ended, to one with the same official id within $3 metres, then to an older record of the same station. Of these a
 * listed one first, or the one that stands for its place, then the one with most of the ids, then the best-ranked source's.
 * A site is gone when it holds no address and gets none in this run.
 */
const HAND_OVER = `with ended as materialized (
    select r.feed_key from public.charging_feed_register r where r.role = 'site' and r.answers_until <= $1::timestamptz
  ), gone as materialized (
    select h.source_feed, h.item_id, max(h.retired_at) <= $1::timestamptz - make_interval(days => $2::int) or exists (select 1 from ended e where e.feed_key = h.source_feed) as free
      from public.energy_page_slug_history h
     where h.kind = 'charging' and not exists (select 1 from public.energy_page_slugs c where c.kind = 'charging' and c.source_feed = h.source_feed and c.item_id = h.item_id)
       and not exists (select 1 from address_build c where c.source_feed = h.source_feed and c.item_id = h.item_id and not exists (select 1 from ended e where e.feed_key = c.source_feed))
     group by 1, 2
  ), ids as materialized (
    select l.source_feed, l.item_id, ${EVSE("p")} as evse, p.geom from gone l
      join public.charging_points p on p.source_feed = l.source_feed and p.site_id = l.item_id where l.free and p.evse_id is not null
  ), found as (
    select l.source_feed, l.item_id, b.source_feed as by_feed, b.item_id as by_item, case when ${CUT_ANEW("$4")} then 2 else 0 end as rank, 0 as n from gone l
      join public.charging_sites s on s.source_feed = l.source_feed and s.site_id = l.item_id and ${SAME_STATION}
     where l.free or ${CUT_ANEW("$4")}
    union all
    select i.source_feed, i.item_id, q.source_feed, q.site_id, 1, count(distinct i.evse) from ids i
      join public.charging_points q on q.evse_id is not null and ${EVSE("q")} = i.evse and ${openPoint("q")} and ST_DWithin(q.geom, i.geom, $3::float8)
     group by 1, 2, 3, 4
  ), heir as (
    select distinct on (f.source_feed, f.item_id) f.source_feed, f.item_id, b.source_feed as to_feed, coalesce(rep.item_id, b.item_id) as to_item
      from found f
      join address_build b on b.source_feed = f.by_feed and b.item_id = f.by_item and not exists (select 1 from ended e where e.feed_key = b.source_feed)
      left join address_build rep on rep.source_feed = b.source_feed and rep.item_id = b.place and rep.listed
      left join public.charging_feed_register r on r.feed_key = b.source_feed and r.role = 'site'
     order by f.source_feed, f.item_id, f.rank desc, b.listed or rep.item_id is not null desc, f.n desc, r.site_rank nulls last, to_feed, to_item
  )
  update public.energy_page_slug_history h set source_feed = x.to_feed, item_id = x.to_item
    from heir x where h.kind = 'charging' and h.source_feed = x.source_feed and h.item_id = x.item_id`;

const LISTED = `create temporary table address_listed on commit drop as
  select row_number() over (order by b.ord)::int as ord, b.source_feed, b.item_id, b.brand_operator, b.name, b.street, b.city, b.day, b.slug from address_build b where b.listed`;
/** The list's size, its counts per source, and the hash of its rows in order. */
const SUMMARY = `select count(*)::int as total, md5(coalesce(string_agg(b::text, chr(10) order by b.ord), '')) as md5,
       coalesce((select jsonb_object_agg(f.source_feed, f.n) from (select source_feed, count(*)::int as n from address_listed where source_feed is not null group by source_feed) f), '{}'::jsonb) as feeds
  from address_listed b`;
const HEAD = `select generation::text as generation, content_md5 as md5, total from public.energy_page_key_heads where kind = $1 for update`;
const TOUCH = `update public.energy_page_key_heads set checked_at = $2 where kind = $1`;
const COPY = `insert into public.energy_page_keys (kind, generation, ord, source_feed, item_id, brand_operator, name, street, city, day, slug)
  select $1, $2::bigint, ord, source_feed, item_id, brand_operator, name, street, city, day, slug from address_listed order by ord`;
const FLIP = `insert into public.energy_page_key_heads (kind, generation, total, feed_counts, content_md5, built_at, checked_at, build_ms)
  values ($1, $2::bigint, $3, $4::jsonb, $5, $6, $6, $7)
  on conflict (kind) do update set generation = excluded.generation, total = excluded.total, feed_counts = excluded.feed_counts,
    content_md5 = excluded.content_md5, built_at = excluded.built_at, checked_at = excluded.checked_at, build_ms = excluded.build_ms`;
/** A reader that took the head just before the flip still finds its generation. */
const PRUNE = `delete from public.energy_page_keys where kind = $1 and generation <> all($2::bigint[])`;

export type AddressResult = { readonly ok: boolean; readonly lines: readonly string[]; readonly exitCode: number };
/** Why a kind was left as it is, with the exit code that says so. */
class LeftAlone extends Error {
  constructor(message: string, readonly exitCode: 4 | 75) {
    super(message);
  }
}

const count = (rows: Iterable<{ readonly feed: string }>): Map<string, number> => {
  const n = new Map<string, number>();
  for (const r of rows) n.set(r.feed, (n.get(r.feed) ?? 0) + 1);
  return n;
};
const columns = <T>(rs: readonly T[], ...get: ((r: T) => unknown)[]): unknown[][] => get.map((g) => rs.map(g));

async function shared(c: pg.ClientBase, lock: string): Promise<void> {
  if ((await c.query<{ ok: boolean }>(`select ${lock} as ok`, [MIGRATE_LOCK_KEY])).rows[0]?.ok !== true) throw new LeftAlone("a migration is running", 75);
}

type Nameless = Lost & { readonly closed: Date; readonly points: boolean; readonly known: boolean };

/** The closed sites no table names an address of, each with the one it had, where nobody has it. */
async function recoverable(c: pg.ClientBase, o: { readonly nameless: readonly Nameless[]; readonly rows: readonly Row[]; readonly kept: readonly { readonly row: Lost; readonly slug: string }[]; readonly next: ReadonlyMap<string, string>; readonly anewH: number }): Promise<(Nameless & { readonly slug: string })[]> {
  const station = new Map<string, Set<string>>();
  for (const r of (await c.query<{ feed: string; item: string; by: string; anew: boolean }>(STATION, [...columns(o.nameless, (r) => r.feed, (r) => r.item), o.anewH])).rows) {
    const by = station.get(idOf(r)) ?? new Set();
    station.set(idOf(r), r.anew ? by.add(idOf({ feed: r.feed, item: r.by })) : by);
  }
  const ownerOf = new Map([...o.next].map(([id, slug]) => [slug, id]));
  const theirs = addressesOf("charging", [...o.rows, ...o.nameless], o.kept);
  return o.nameless.flatMap((r) => {
    const slug = theirs.get(idOf(r));
    const by = station.get(idOf(r));
    // Without a point it had a page only if they moved to the same station's other record; and one cut anew has the address already where nobody else reads so.
    if (slug === undefined || ownerOf.has(slug) || (by === undefined ? !r.points : by.has(ownerOf.get(descriptionOf(r)) ?? ""))) return [];
    return [{ ...r, slug }];
  });
}

/** Writes the kind's list as a new generation, unless it is the one that stands or a dry run. */
async function publish(c: pg.ClientBase, o: { readonly kind: Kind; readonly at: Date; readonly sharePct: number; readonly apply: boolean; readonly t0: number }): Promise<{ readonly total: number; readonly now: string }> {
  await c.query(LISTED);
  const sum = (await c.query<{ total: number; md5: string; feeds: Record<string, number> }>(SUMMARY)).rows[0] as { total: number; md5: string; feeds: Record<string, number> };
  const head = (await c.query<{ generation: string; md5: string; total: number }>(HEAD, [o.kind])).rows[0];
  if (head !== undefined && listTooShort(sum.total, head.total, o.sharePct)) throw new LeftAlone(`the list would shrink from ${String(head.total)} to ${String(sum.total)} pages, more than ${String(o.sharePct)} %: nothing of the kind was changed`, 4);
  if (head?.md5 === sum.md5) {
    await c.query(TOUCH, [o.kind, o.at]);
    return { total: sum.total, now: "unchanged" };
  }
  // A sequence is not rolled back: a dry run takes no number.
  if (!o.apply) return { total: sum.total, now: "to write" };
  const generation = (await c.query<{ g: string }>("select nextval('public.energy_page_key_generation')::text as g")).rows[0]?.g as string;
  await c.query(COPY, [o.kind, generation]);
  await c.query(FLIP, [o.kind, generation, sum.total, JSON.stringify(sum.feeds), sum.md5, o.at, Math.round(performance.now() - o.t0)]);
  await c.query(PRUNE, [o.kind, [generation, ...(head === undefined ? [] : [head.generation])]]);
  return { total: sum.total, now: "written" };
}

async function refresh(c: pg.ClientBase, kind: Kind, at: Date, s: AddressSettings, apply: boolean, recover: boolean): Promise<{ lines: string[]; held: number }> {
  const t0 = performance.now();
  // Asked, not held, while the rows are read: a migration need not wait for that.
  await shared(c, "pg_try_advisory_lock_shared($1::bigint)");
  await c.query("select pg_advisory_unlock_shared($1::bigint)", [MIGRATE_LOCK_KEY]);
  if ((await c.query<{ ok: boolean }>(`select pg_try_advisory_xact_lock(hashtext('energy_page_keys:' || $1::text)) as ok`, [kind])).rows[0]?.ok !== true) throw new LeftAlone("another run holds it", 75);
  await c.query(CREATE);
  await c.query(BUILD[kind], kind === "charging" ? [s.copyRadiusM, at] : []);
  const rows = (await c.query<Row & { ord: number }>(ROWS)).rows;

  // A dry run writes and rolls back, so it takes them too. This order everywhere: the history first (0457 takes them so).
  await shared(c, "pg_try_advisory_xact_lock_shared($1::bigint)");
  for (const t of ["energy_page_slug_history", "energy_page_slugs"]) await c.query(`lock table public.${t} in share row exclusive mode`);
  const owners = async (): Promise<Owned[]> => (await c.query<Owned>(OWNED, [kind])).rows;
  const had = await owners();
  const held = new Map(had.filter((o) => o.retired === null).map((o) => [idOf(o), o.slug]));
  const before = new Date(at.getTime() - s.waitDays * DAY_MS);
  const lately = new Set(had.filter((o) => o.retired !== null && o.retired > before).map(idOf).filter((id) => !held.has(id)));
  const went = count([...lately].map(split));
  const sources = new Map((await c.query<Source & { feed: string }>(SOURCES, [at, s.sourceMaxAgeH])).rows.map((r) => [r.feed, { ...r, lately: went.get(r.feed) ?? 0 }]));
  const ended = (feed: string): boolean => sources.get(feed)?.ended === true;

  const paged = new Set(rows.filter((r) => !ended(r.feed)).map(idOf));
  const gone = [...held.keys()].filter((id) => !paged.has(id)).map(split);
  const lost = gone.length === 0 ? [] : (await c.query<Lost>(RECORDS[kind], columns(gone, (g) => g.feed, (g) => g.item))).rows;
  const verdict = judgeLost({ kind, lost, open: count([...paged].map(split)), had: count([...held.keys()].map(split)), sources, at }, s);

  const kept = verdict.keep.map((row) => ({ row, slug: held.get(idOf(row)) as string }));
  const stays = new Set(kept.map((k) => idOf(k.row)));
  const left = verdict.retire.map(({ row, at: day }) => ({ feed: row.feed, item: row.item, slug: held.get(idOf(row)) as string, at: day }));
  const retire = async (rs: typeof left, slugs: typeof left): Promise<void> => {
    await c.query(DROP, [kind, ...columns(rs, (r) => r.feed, (r) => r.item)]);
    await c.query(RETIRE, [kind, ...columns(slugs, (r) => r.feed, (r) => r.item, (r) => r.slug, (r) => r.at)]);
  };
  await retire(left, left);
  const handOver = async (): Promise<number> => (kind === "charging" ? ((await c.query(HAND_OVER, [at, s.waitDays, s.sameSiteM, s.anewH])).rowCount ?? 0) : 0);

  // Asked before the hand-over: a site whose addresses are given away has none either, and must not get another.
  const nameless = kind === "charging" && recover ? (await c.query<Nameless>(NAMELESS, [s.recoverNameSites])).rows : [];
  // A successor owns the address before any is given: a stranger that reads the same would take it on the day it is free.
  let handed = await handOver();
  const owned = await owners();
  const all = addressesOf(kind, rows, kept, takenBy(owned, (id) => paged.has(id) || stays.has(id), before));
  await c.query(SLUGS, columns(rows.filter((r) => all.has(idOf(r))), (r) => r.ord, (r) => all.get(idOf(r))));
  // An ended source's rows count as neighbours, so no other address moves with its end; their own addresses go.
  const next = new Map([...all].filter(([id]) => !ended(split(id).feed)));
  const current = new Set(next.values());

  const put = [...next].filter(([id, slug]) => held.get(id) !== slug).map(([id, slug]) => ({ ...split(id), slug }));
  const renamed = put.filter((p) => held.has(idOf(p))).map((p) => ({ ...p, slug: held.get(idOf(p)) as string, at }));
  // Before the new ones are put: two pages may change places.
  await retire(renamed, renamed.filter((r) => !current.has(r.slug)));
  await c.query(PUT, [kind, ...columns(put, (r) => r.feed, (r) => r.item, (r) => r.slug), at]);
  await c.query(UNRETIRE, [kind, put.map((p) => p.slug)]);

  let recovered = 0;
  let unnamed = 0;
  if (nameless.length > 0) {
    const back = await recoverable(c, { nameless, rows, kept, next, anewH: s.anewH });
    const named = back.filter((r) => r.known);
    unnamed = back.length - named.length;
    recovered = (await c.query(RECOVER, [kind, ...columns(named, (r) => r.feed, (r) => r.item, (r) => r.slug, (r) => r.closed)])).rowCount ?? 0;
    handed += await handOver();
  }

  const list = await publish(c, { kind, at, sharePct: s.sharePct, apply, t0 });
  const n = String;
  return {
    held: verdict.held,
    lines: [
      ...verdict.lines,
      `✓ ${kind}: ${n(next.size)} addresses; ${n(put.length - renamed.length)} new, ${n(renamed.length)} changed, ${n(left.length)} retired, ${n(kept.length)} kept without a page, ${recover ? `${n(recovered)} of closed sites found again, ${n(unnamed)} left out for their name, ` : ""}${n(handed)} handed to another site; list of ${n(list.total)} ${list.now} (${n(Math.round(performance.now() - t0))} ms)`,
    ],
  };
}

/** 75 where another one was in the way (a lock not given in time too), 4 where somebody should look, else 1. */
function exitCodeOf(e: unknown): number {
  if (e instanceof LeftAlone) return e.exitCode;
  return (e as { code?: string }).code === "55P03" ? 75 : 1;
}

export async function addresses(pool: pg.Pool, o: AddressSettings & { readonly apply: boolean; readonly recover?: boolean; readonly now?: Date }): Promise<AddressResult> {
  const at = o.now ?? new Date();
  const lines: string[] = [];
  const codes = new Set<number>();
  for (const kind of KINDS) {
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query(`set local lock_timeout = ${String(o.lockTimeoutMs)}`);
      await c.query(`set local statement_timeout = ${String(o.statementTimeoutS * 1000)}`);
      const r = await refresh(c, kind, at, o, o.apply, o.recover === true);
      await c.query(o.apply ? "commit" : "rollback");
      lines.push(...r.lines);
      if (r.held > 0) codes.add(4);
    } catch (e) {
      await c.query("rollback").catch(() => undefined);
      const code = exitCodeOf(e);
      codes.add(code);
      lines.push(`${code === 1 ? "✗" : "⚠"} ${kind}: left as it was: ${(e as Error).message.slice(0, 300)}`);
    } finally {
      c.release();
    }
  }
  if (!o.apply) lines.push("dry run: nothing changed; --apply to act");
  const exitCode = [1, 4, 75].find((x) => codes.has(x)) ?? 0;
  return { ok: exitCode === 0, lines, exitCode };
}
