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
    .replace(/^-+|-+$/g, "");
  if (s.length <= max) return s;
  const cut = s.slice(0, max + 1);
  const at = cut.lastIndexOf("-");
  return (at > 0 ? cut.slice(0, at) : s.slice(0, max)).replace(/-+$/g, "");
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

/** A description with a key after it, or the key alone when nothing describes the row; null when that is no slug. */
function withKey(description: string, key: string): string | null {
  const slug = description === "" ? key : `${description}-${key}`;
  // every part was cleaned of digit runs, so this holds by construction; it is asserted, never assumed
  return isSlug(slug) && !hasInternalId(slug) ? slug : null;
}

const usable = (s: string): boolean => isSlug(s) && !hasInternalId(s);

/** One row the canonical slugs are assigned over: its identity and its description. */
export type PageSlugRow = { readonly identity: string; readonly description: string };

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
  const groups = new Map<string, string[]>();
  for (const r of rows) {
    const g = groups.get(r.description);
    if (g === undefined) groups.set(r.description, [r.identity]);
    else g.push(r.identity);
  }
  const keys = new Map<string, string>();
  const keyOf = (identity: string): string => {
    let k = keys.get(identity);
    if (k === undefined) {
      k = pageKeyOf(identity, PAGE_KEY_MAX);
      keys.set(identity, k);
    }
    return k;
  };
  const common = (x: string, y: string): number => {
    let i = 0;
    while (i < x.length && i < y.length && x[i] === y[i]) i += 1;
    return i;
  };
  /** A length past the key's letters: the row cannot be told apart. */
  const fits = (len: number): number | null => (len > PAGE_KEY_MAX ? null : len);
  // the key length of each keyed row; a group of one non-empty description is bare and absent here
  const lens = new Map<string, number | null>();
  for (const [d, members] of groups) {
    if (d !== "" && members.length === 1) continue;
    const sorted = [...members].sort((x, y) => (keyOf(x) < keyOf(y) ? -1 : keyOf(x) > keyOf(y) ? 1 : 0));
    for (let i = 0; i < sorted.length; i += 1) {
      const m = sorted[i] as string;
      const before = i > 0 ? common(keyOf(m), keyOf(sorted[i - 1] as string)) + 1 : 0;
      const after = i + 1 < sorted.length ? common(keyOf(m), keyOf(sorted[i + 1] as string)) + 1 : 0;
      lens.set(m, fits(Math.max(PAGE_KEY_MIN, before, after)));
    }
  }
  const descriptionOf = new Map<string, string>();
  for (const [d, members] of groups) for (const m of members) descriptionOf.set(m, d);
  for (;;) {
    const out = new Map<string, string>();
    const owners = new Map<string, string[]>();
    for (const [m, d] of descriptionOf) {
      const len = lens.get(m);
      const slug = len === undefined ? (usable(d) ? d : null) : len === null ? null : withKey(d, keyOf(m).slice(0, len));
      if (slug === null) continue;
      out.set(m, slug);
      const o = owners.get(slug);
      if (o === undefined) owners.set(slug, [m]);
      else o.push(m);
    }
    // a slug two rows reach (of two groups, never of one): lengthen every keyed row among them (two bare slugs never meet)
    let grew = false;
    for (const [m, slug] of out) {
      if (!taken(slug, m)) continue;
      const len = lens.get(m);
      lens.set(m, len === undefined || len === null ? PAGE_KEY_MIN : fits(len + 1));
      grew = true;
    }
    for (const ms of owners.values()) {
      if (ms.length < 2) continue;
      for (const m of ms) {
        const len = lens.get(m);
        if (len === undefined || len === null) continue;
        lens.set(m, fits(len + 1));
        grew = true;
      }
    }
    if (!grew) return out;
  }
}
