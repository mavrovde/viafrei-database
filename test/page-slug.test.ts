/**
 * The address rule (src/page-slug.ts): the description alone unless another page of the kind reads the same, else
 * with the shortest key that tells them apart. The cases came with the rule from the main application.
 */
import { describe, expect, it } from "vitest";
import { PAGE_KEY_MIN, SLUG_MAX, canonicalPageSlugs, hasInternalId, isSlug, pageDescription, pageKeyOf, slugify } from "../src/page-slug.js";

describe("slugify and pageDescription", () => {
  it("writes German and other letters in ASCII", () => {
    expect(slugify("Straße Ä Ö Ü – Łódź / Ørsted")).toBe("strasse-ae-oe-ue-lodz-orsted");
    expect(slugify("  --  ")).toBe("");
  });
  it("cuts at the end of a word, and inside one only when there is no other", () => {
    expect(slugify("eins zwei drei", 9)).toBe("eins-zwei");
    expect(slugify("eins zwei drei", 8)).toBe("eins");
    expect(slugify("einszweidrei", 5)).toBe("einsz");
  });
  it("joins the parts, leaves out empty and repeated ones and every run of five digits", () => {
    expect(pageDescription(["Ulm", null, undefined, " ", "Ulm", "Ring 1234567 b"])).toBe("ulm-ring-b");
  });
  it("leaves room for a key of ten letters", () => {
    const d = pageDescription(["a".repeat(30), "b".repeat(30), "c".repeat(30)]);
    expect(d).toBe(`${"a".repeat(30)}-${"b".repeat(30)}`);
    expect(pageDescription(["x".repeat(100)])).toHaveLength(SLUG_MAX - 11);
  });
  it("knows an address part and an internal id", () => {
    for (const s of ["", "a--b", "-a", "a-", "A", "ä", "a".repeat(81)]) expect(isSlug(s), s).toBe(false);
    expect(isSlug("a".repeat(80))).toBe(true);
    expect([hasInternalId("a-1234"), hasInternalId("a-12345")]).toEqual([false, true]);
  });
  it("gives a key of lower-case letters whose shorter form begins it", () => {
    // Written out: a changed letter would move every address with a key.
    expect(pageKeyOf("fuel:abc", 32)).toMatch(/^[a-z]{32}$/);
    expect(pageKeyOf("fuel:abc", 32).startsWith(pageKeyOf("fuel:abc", 4))).toBe(true);
  });
});

describe("canonicalPageSlugs", () => {
  const ladenetz = (siteId: string): { identity: string; description: string } => ({ identity: `charging:afir_eclearing_stat:${siteId}`, description: pageDescription(["Ladenetz", "Alsdorf", "Hubertusstraße 17"]) });
  it("gives a description no other row has the description alone — no key", () => {
    const one = ladenetz("A");
    const m = canonicalPageSlugs([one, { identity: "charging:x:B", description: "ladenetz-aachen-ring" }]);
    expect(m.get(one.identity)).toBe("ladenetz-alsdorf-hubertusstrasse-17");
    expect(m.get("charging:x:B")).toBe("ladenetz-aachen-ring");
  });
  it("gives two rows with the same description short distinct keys, and neither the bare description", () => {
    const a = ladenetz("A");
    const b = ladenetz("B");
    const m = canonicalPageSlugs([a, b]);
    const sa = m.get(a.identity) ?? "";
    const sb = m.get(b.identity) ?? "";
    expect(sa).not.toBe(sb);
    for (const [s, r] of [[sa, a], [sb, b]] as const) {
      expect(s).not.toBe("ladenetz-alsdorf-hubertusstrasse-17");
      const key = s.slice("ladenetz-alsdorf-hubertusstrasse-17-".length);
      expect(s.startsWith("ladenetz-alsdorf-hubertusstrasse-17-")).toBe(true);
      expect(key.length).toBeGreaterThanOrEqual(PAGE_KEY_MIN);
      expect(key.length).toBeLessThan(10);
      expect(pageKeyOf(r.identity, 10).startsWith(key)).toBe(true);
    }
  });
  it("gives each row the fewest letters of its own key that no other key of the group starts with, never fewer than four", () => {
    const rows = Array.from({ length: 3000 }, (_, i) => ({ identity: `fuel:${String(i)}`, description: "aral-ulm" }));
    const m = canonicalPageSlugs(rows);
    expect(new Set(m.values()).size).toBe(3000);
    const keys = rows.map((r) => pageKeyOf(r.identity, 10));
    const lengths = new Set<number>();
    for (const [i, r] of rows.entries()) {
      const s = m.get(r.identity) ?? "";
      const key = s.slice("aral-ulm-".length);
      lengths.add(key.length);
      expect(key.length).toBeGreaterThanOrEqual(PAGE_KEY_MIN);
      expect(keys[i]?.startsWith(key)).toBe(true);
      // no other key of the group starts with it, and (above the floor) one letter fewer another key does
      const others = keys.filter((_, j) => j !== i);
      expect(others.some((k) => k.startsWith(key))).toBe(false);
      if (key.length > PAGE_KEY_MIN) expect(others.some((k) => k.startsWith(key.slice(0, -1)))).toBe(true);
    }
    // 3 000 keys over 26^4 prefixes: most rows stay at four letters, the few sharing four need five — the length is per row
    expect(lengths.has(PAGE_KEY_MIN)).toBe(true);
    expect(lengths.size).toBeGreaterThan(1);
  });
  it("re-slugs, when a member joins, only the members whose key shares four letters or more with its own", () => {
    const rows = Array.from({ length: 50 }, (_, i) => ({ identity: `fuel:${String(i)}`, description: "aral-ulm" }));
    const before = canonicalPageSlugs(rows);
    // a newcomer whose key shares its first four letters with row 0's
    const prefix = pageKeyOf("fuel:0", 10).slice(0, PAGE_KEY_MIN);
    let n = 0;
    while (!pageKeyOf(`fuel:new${String(n)}`, 10).startsWith(prefix)) n += 1;
    const newcomer = { identity: `fuel:new${String(n)}`, description: "aral-ulm" };
    const after = canonicalPageSlugs([...rows, newcomer]);
    const changed = rows.filter((r) => before.get(r.identity) !== after.get(r.identity)).map((r) => r.identity);
    expect(changed).toContain("fuel:0");
    for (const id of changed) expect(pageKeyOf(id, 10).startsWith(prefix)).toBe(true);
    expect(changed.length).toBeLessThan(rows.length);
    expect(new Set(after.values()).size).toBe(51);
  });
  it("keys an empty description always, and lengthens a key that would equal another row's bare slug", () => {
    const a = { identity: "fuel:a", description: "shell-koeln" };
    const b = { identity: "fuel:b", description: "shell-koeln" };
    const keyA = pageKeyOf(a.identity, 10).slice(0, PAGE_KEY_MIN);
    // a third row whose own description IS a's four-letter slug
    const c = { identity: "fuel:c", description: `shell-koeln-${keyA}` };
    const m = canonicalPageSlugs([a, b, c, { identity: "fuel:e", description: "" }]);
    expect(m.get(c.identity)).toBe(`shell-koeln-${keyA}`);
    expect(m.get(a.identity)).not.toBe(`shell-koeln-${keyA}`);
    expect((m.get(a.identity) ?? "").startsWith("shell-koeln-")).toBe(true);
    expect(new Set(m.values()).size).toBe(4);
    expect(m.get("fuel:e")).toBe(pageKeyOf("fuel:e", PAGE_KEY_MIN));
  });
});
