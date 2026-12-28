/**
 * The address of a fuel station's and a charging site's page (`/<lang>/fuel/<slug>`, `/<lang>/charging/<slug>`):
 * brand or operator (else the name), town, street, and a short key after them ONLY where another live page of the
 * kind reads the same. Which pages do is a fact about every row, so the addresses are computed over the whole kind
 * by the address job (src/addresses.ts) and read from energy_page_slugs by everybody else. A page whose name
 * changes takes the address of its new name; the earlier one goes to energy_page_slug_history.
 *
 * The rule moved here from the main application unchanged, letter for letter: a changed letter is a new address.
 */
import { createHash } from "node:crypto";

/** The longest address part. */
export const SLUG_MAX = 80;
/** The room a description leaves for a key: ten letters, the key's length before it became the shortest one. */
const KEY_ROOM = 10;
/** The fewest letters a key has. */
export const PAGE_KEY_MIN = 4;
/** The most: one per byte of the sha-256. */
export const PAGE_KEY_MAX = 32;

/** Letters NFKD does not take apart, or takes apart wrongly for German. */
const LETTERS: Readonly<Record<string, string>> = {
  ä: "ae", ö: "oe", ü: "ue", ß: "ss", ẞ: "ss",
  æ: "ae", œ: "oe", ø: "o", ł: "l", đ: "d", ð: "d", þ: "th", ı: "i", ŀ: "l", ħ: "h",
};

/** A text as an address part: ASCII, lower case, hyphens, cut at a word's end; empty when nothing of it is left. */
export function slugify(text: string, max: number = SLUG_MAX): string {
  let s = "";
  for (const ch of text.toLowerCase()) s += LETTERS[ch] ?? ch;
  s = s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  if (s.length <= max) return s;
  const cut = s.slice(0, max + 1);
  const at = cut.lastIndexOf("-");
  // Every hyphen stands alone by now and none is at the start, so neither cut ends in one.
  return at > 0 ? cut.slice(0, at) : s.slice(0, max);
}

/** The shape every slug has: ASCII lower case and digits, single hyphens, no edge hyphen, at most `SLUG_MAX`. */
export function isSlug(s: string): boolean {
  return s.length > 0 && s.length <= SLUG_MAX && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s);
}

/** A run of five digits would read as an internal id (a postcode, a key). */
export const hasInternalId = (path: string): boolean => /\d{5,}/.test(path);

/** The key of a row's identity: `len` letters from its sha-256. A shorter key is a prefix of a longer one. */
export function pageKeyOf(identity: string, len: number): string {
  const h = createHash("sha256").update(identity, "utf8").digest();
  let out = "";
  for (let i = 0; i < len; i += 1) out += String.fromCharCode(97 + ((h[i] as number) % 26));
  return out;
}

/**
 * The description parts as one slug part: each part slugged, empties and
 * repeats dropped, every run of five or more digits removed (a postcode or a
 * numeric id would make the path an internal id), cut at a word boundary so a
 * ten-letter key still fits within `SLUG_MAX`. One cut for both forms, so a
 * row's description is the same with a key and without.
 */
export function pageDescription(parts: readonly (string | null | undefined)[]): string {
  const room = SLUG_MAX - KEY_ROOM - 1;
  const seen: string[] = [];
  for (const p of parts) {
    if (p === null || p === undefined) continue;
    const s = slugify(p.replace(/\d{5,}/g, " "));
    if (s === "" || seen.includes(s)) continue;
    seen.push(s);
  }
  return slugify(seen.join("-"), room);
}

const usable = (s: string): boolean => isSlug(s) && !hasInternalId(s);

/** A description with a key after it, or the key alone when nothing describes the row; null when that is no slug. */
function withKey(description: string, key: string): string | null {
  const slug = description === "" ? key : `${description}-${key}`;
  // every part was cleaned of digit runs, so this holds by construction; it is asserted, never assumed
  return usable(slug) ? slug : null;
}

/** One row the canonical slugs are assigned over: its identity and its description. */
export type PageSlugRow = { readonly identity: string; readonly description: string };

/** The rows of each value of `of`, in their order. */
export function grouped<T>(rows: Iterable<T>, of: (row: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const r of rows) {
    const k = of(r);
    const g = out.get(k);
    if (g === undefined) out.set(k, [r]);
    else g.push(r);
  }
  return out;
}

/** The key of a row and how many of its letters are used; more than it has: the row cannot be told apart. */
type Keyed = { readonly key: string; readonly len: number };

/** The letters a key needs beside a neighbour in key order: one past what the two share. */
function beside(key: string, neighbour: string | undefined): number {
  if (neighbour === undefined) return PAGE_KEY_MIN;
  let i = 0;
  while (i < key.length && key[i] === neighbour[i]) i += 1;
  return Math.max(PAGE_KEY_MIN, i + 1);
}

/** What a row reads: its description where it has no key, null when that is no slug or its key has no letters left. */
function slugOf(description: string, k: Keyed | undefined): string | null {
  if (k === undefined) return usable(description) ? description : null;
  return k.len > PAGE_KEY_MAX ? null : withKey(description, k.key.slice(0, k.len));
}

/**
 * The canonical slug of every row of ONE kind, by identity. A description no other row has is the slug alone;
 * the rows sharing a description each carry the fewest letters of THEIR OWN key, at least `PAGE_KEY_MIN`, that no
 * other key of the group starts with (one past the longest common prefix with its neighbours in key order), and none
 * takes the bare description; an empty description is always keyed (the key alone). Two members of a group can never
 * reach one slug: at equal lengths their prefixes differ by construction, at different lengths the slugs differ in
 * length. The length is per ROW, not per group, so a new member re-slugs only the members whose key shares
 * `PAGE_KEY_MIN` letters or more with its own; the rest of the group keep their slugs. A keyed slug that would equal
 * another row's slug (a description that happens to end in those letters) lengthens that row's key until every slug
 * of the kind is distinct. A row no key length can separate (identical sha-256 letters, ~never) is left out: it keeps
 * its keyed slug, and the key's index refuses the collision as it always did.
 * An address `taken` for a row (somebody else's, see src/addresses.ts) is not given to it: it gets a key, or a longer one.
 */
export function canonicalPageSlugs(rows: readonly PageSlugRow[], taken: (slug: string, identity: string) => boolean = () => false): Map<string, string> {
  // the keyed rows; the row of a group of one non-empty description is bare and absent here
  const keyed = new Map<string, Keyed>();
  for (const [d, members] of grouped(rows, (r) => r.description)) {
    if (d !== "" && members.length === 1) continue;
    const keys = members.map((m) => ({ id: m.identity, key: pageKeyOf(m.identity, PAGE_KEY_MAX) })).sort((x, y) => Number(x.key > y.key) - Number(x.key < y.key));
    keys.forEach(({ id, key }, i) => keyed.set(id, { key, len: Math.max(beside(key, keys[i - 1]?.key), beside(key, keys[i + 1]?.key)) }));
  }
  const lengthen = (id: string): void => {
    const k = keyed.get(id);
    keyed.set(id, k === undefined ? { key: pageKeyOf(id, PAGE_KEY_MAX), len: PAGE_KEY_MIN } : { ...k, len: k.len + 1 });
  };
  for (;;) {
    const out = new Map<string, string>();
    for (const r of rows) {
      const slug = slugOf(r.description, keyed.get(r.identity));
      if (slug !== null) out.set(r.identity, slug);
    }
    const owned = [...out].filter(([id, slug]) => taken(slug, id)).map(([id]) => id);
    owned.forEach(lengthen);
    // a slug two rows reach (of two groups, never of one): lengthen every keyed row among them (two bare slugs never meet)
    const met = [...grouped(out.keys(), (id) => out.get(id) as string).values()].filter((ids) => ids.length > 1).flat().filter((id) => keyed.has(id));
    met.forEach(lengthen);
    if (owned.length + met.length === 0) return out;
  }
}
