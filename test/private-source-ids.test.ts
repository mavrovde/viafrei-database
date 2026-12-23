/**
 * The id of a private person's source is public and names nobody.
 *
 *  - wherever a file of this repository gives the publisher or the attribution of a source as "Privatperson", the
 *    source's id is a neutral one;
 *  - the database asks for a form that takes these and no name (the check of 0431, which allows other offers too);
 *  - the lint lets an applied file through when such ids, one for one and nothing else, were put in it.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { NEUTRAL_ID, onlyNeutralIds } from "../src/lint/check-migrations.js";
import { REPO } from "./helpers.js";

const SQL = readFileSync(join(REPO, "db", "migrations", "0431_neutral_source_ids.sql"), "utf8");
/** The check of ingestor.sources. */
const FORM = new RegExp(/or id ~ '([^']+)'/.exec(SQL)?.[1] ?? "(?!)");
const FILES = execFileSync("git", ["ls-files", "-z", "--", "*.sql", "*.ts", "*.mjs", "*.json", "*.tsv", "*.txt", "*.md", "*.yml", "*.yaml", "*.sh"], { cwd: REPO, encoding: "utf8" })
  .split("\0")
  .filter(Boolean);
const text = (f: string): string => readFileSync(join(REPO, f), "utf8");

/** The ids a text gives to a private person: a JSON object's "id", or the first value of a row in SQL. */
function privateIds(t: string): string[] {
  const json = [...t.matchAll(/\{[^{}]*Privatperson[^{}]*\}/gi)].map((m) => /"id":\s*"([^"]+)"/.exec(m[0])?.[1]);
  const rows = [...t.matchAll(/\(\s*'([a-z][a-z0-9_-]{2,62})',(?:\s*'(?:[^']|'')*',)*\s*'(?:[^']|'')*Privatperson/gi)].map((m) => m[1]);
  return [...json, ...rows].filter((x) => x !== undefined);
}

describe("the ids of private persons' sources", () => {
  it("are found in both forms, and a name among them is seen", () => {
    expect(privateIds(`{ "id": "afir_somebody_stat", "attribution": "Ladepunkte: Privatperson via x" }`)).toEqual(["afir_somebody_stat"]);
    expect(privateIds("values ('afir_other_stat', 'Ladepunkte: Firma'),\n ('afir_somebody_dyn', 'CC0', 'Ladepunkte: Privatperson via x')")).toEqual(["afir_somebody_dyn"]);
    for (const id of ["afir_somebody_stat", "afir_privat_somebody_01_stat", "afir_privat_laden_01_somebody", "somebody_privat_laden_01_stat"]) expect([id, NEUTRAL_ID.test(id), FORM.test(id)]).toEqual([id, false, false]);
    expect([NEUTRAL_ID.test("afir_privat_laden_01_stat"), FORM.test("afir_privat_laden_01_stat")]).toEqual([true, true]);
  });

  it("have the neutral form in every file that names such a publisher", () => {
    const found = FILES.filter((f) => /^(db|test\/families)\//.test(f)).flatMap((f) => privateIds(text(f)).map((id) => [f, id] as const));
    expect(new Set(found.map(([, id]) => id)).size).toBe(4);
    expect(found.filter(([, id]) => !NEUTRAL_ID.test(id) || !FORM.test(id))).toEqual([]);
  });

  it("0431 leaves out what its check would take, so it can run again", () => {
    expect([...SQL.matchAll(/id !?~ '([^']+)'/g)].map((m) => m[1])).toEqual([FORM.source, FORM.source]);
  });

  it("an applied file may change by such ids alone, one for one", () => {
    const was = "values ('^(afir_a_stat|afir_somebody_stat)$', 'afir_somebody_stat'), ('afir_somebody_dyn');\n";
    const now = "values ('^(afir_a_stat|afir_privat_laden_09_stat)$', 'afir_privat_laden_09_stat'), ('afir_privat_laden_09_dyn');\n";
    expect(onlyNeutralIds(was, now)).toBe(true);
    for (const [what, a, b] of [
      ["no change", was, was],
      ["no change of a neutral file", now, now],
      ["another id beside it", was, now.replace("afir_a_stat", "afir_b_stat")],
      ["more text", was, `${now}-- more\n`],
      ["another sign between the words", was, now.replace("$'", "'")],
      ["one place left out", was, now.replace("'afir_privat_laden_09_stat'", "'afir_somebody_stat'")],
      ["one place under another number", was, now.replace("'afir_privat_laden_09_stat'", "'afir_privat_laden_08_stat'")],
      ["another kind", was, now.replace("'afir_privat_laden_09_stat'", "'afir_privat_laden_09_dyn'")],
      ["two ids become one", was, now.replace("afir_a_stat", "afir_privat_laden_09_stat")],
      ["a number changed later", now, now.replaceAll("_09_", "_08_")],
      ["a word that is no id", "select somebody_stat;\n", "select afir_privat_laden_09_stat;\n"],
    ] as const)
      expect(onlyNeutralIds(a, b), what).toBe(false);
  });
});
