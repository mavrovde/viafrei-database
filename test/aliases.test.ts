/**
 * db/baseline/aliases.tsv: the other checksum a ledger may hold for a
 * baseline version whose file was edited (in its comments only) after the
 * baseline was cut. Parsed against ledger.tsv, accepted by migrate, readiness
 * and ledger-compare, and refused for any third checksum.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ALIASES_HEADER, assembleSchema, loadSchema, BaselineError, baselineEntry, compareLedgerExport, laterAliasFault, LEDGER_HEADER, parseAliasesTsv, parseLedgerTsv, readAliasRows, readBaseline, type Baseline } from "../src/migrations/baseline.js";
import { acceptsChecksum, describeFile, sha256Hex } from "../src/migrations/files.js";
import { migrate } from "../src/migrations/migrate.js";
import { compare } from "../src/migrations/plan.js";
import { fsIo, gitBlobId, lint, onlyLoosenedRoleCheck, type LintIo } from "../src/lint/check-migrations.js";
import { fakePsql, flatPlanter, REPO } from "./helpers.js";

const sum = (n: number): string => sha256Hex(Buffer.from(`original ${String(n)}`));
const edited = (n: number): string => sha256Hex(Buffer.from(`edited ${String(n)}`));
const name = (n: number): string => `${String(n).padStart(4, "0")}_m${String(n)}.sql`;
const tsv = (n: number): string => `${LEDGER_HEADER}\n${Array.from({ length: n }, (_, i) => `${String(i + 1)}\t${name(i + 1)}\t${sum(i + 1)}`).join("\n")}\n`;
const alias = (n: number, checksum = edited(n), reason = "comments edited after the cut"): string => `${String(n)}\t${name(n)}\t${checksum}\t${reason}`;
const aliases = (...lines: string[]): string => `${ALIASES_HEADER}\n${lines.join("\n")}\n`;
const DUMP = "create table a(id int);\n";

const plant = flatPlanter("vf-aliases-");
const withAliases = (head: number, text: string): Baseline => {
  const b = readBaseline(plant({ "ledger.tsv": tsv(head), [`${String(head).padStart(4, "0")}_baseline.sql`]: DUMP, "aliases.tsv": text }));
  if (b === null) throw new Error("no baseline");
  return b;
};

describe("parseAliasesTsv", () => {
  const rows = parseLedgerTsv(tsv(3));

  it("maps each version to its other checksums, in file order", () => {
    const m = parseAliasesTsv(aliases(alias(2), alias(3), alias(2, sum(9))), rows);
    expect([...m.entries()]).toEqual([
      [2, [edited(2), sum(9)]],
      [3, [edited(3)]],
    ]);
  });

  it.each([
    ["a wrong header", "version\tname\tchecksum\n", "the first line must be"],
    ["three columns", aliases(`2\t${name(2)}\t${edited(2)}`), "line 2: expected 4 tab-separated columns, got 3"],
    ["a version that is no number", aliases(`x\t${name(2)}\t${edited(2)}\tr`), "'x' is not a version of ledger.tsv or of a migration after it"],
    ["a version past the ledger under another version's name", aliases(`4\t${name(5)}\t${edited(4)}\tr`), "'0005_m5.sql' is not a migration name for version 4"],
    ["a version past the ledger under a name with a quote", aliases(`4\t0004_m'4.sql\t${edited(4)}\tr`), "is not a migration name for version 4"],
    ["a version past the ledger that is no migration name", aliases(`4\tm4.sql\t${edited(4)}\tr`), "'m4.sql' is not a migration name for version 4"],
    ["a version past the ledger without a reason", aliases(alias(4, edited(4), "")), "line 2: an alias needs its reason"],
    ["a version past the ledger twice with one checksum", aliases(alias(4), alias(4)), "line 3: version 4 already stands for that checksum"],
    ["another name", aliases(`2\t0002_other.sql\t${edited(2)}\tr`), "version 2 is 0002_m2.sql in ledger.tsv, not '0002_other.sql'"],
    ["a bad checksum", aliases(alias(2, "X".repeat(64))), "64 lower-case hex"],
    ["ledger.tsv's own checksum", aliases(alias(2, sum(2))), "version 2 already stands for that checksum"],
    ["the same alias twice", aliases(alias(2), alias(2)), "line 3: version 2 already stands for that checksum"],
    ["no reason", aliases(alias(2, edited(2), "  ")), "an alias needs its reason"],
    ["no rows", `${ALIASES_HEADER}\n`, "no rows; delete the file instead"],
  ])("refuses %s", (_n, text, msg) => {
    expect(() => parseAliasesTsv(text, rows)).toThrow(BaselineError);
    expect(() => parseAliasesTsv(text, rows)).toThrow(msg);
  });
});

describe("a baseline with aliases", () => {
  it("readBaseline attaches them to their entries, and only to them", () => {
    const b = withAliases(3, aliases(alias(2)));
    expect(b.entries.map((e) => e.aliases ?? null)).toEqual([null, [edited(2)], null]);
    expect(baselineEntry(parseLedgerTsv(tsv(1))[0] ?? { version: 1, name: name(1), checksum: sum(1) })).not.toHaveProperty("aliases");
  });

  it("readBaseline refuses an aliases.tsv that does not parse", () => {
    const dir = plant({ "ledger.tsv": tsv(2), "0002_baseline.sql": DUMP, "aliases.tsv": aliases(`5\t${name(4)}\t${edited(5)}\tr`) });
    expect(() => readBaseline(dir)).toThrow("'0004_m4.sql' is not a migration name for version 5");
  });

  it("acceptsChecksum takes the own checksum or an alias, nothing else", () => {
    const e = { checksum: sum(2), aliases: [edited(2)] };
    expect([acceptsChecksum(e, sum(2)), acceptsChecksum(e, edited(2)), acceptsChecksum(e, sum(9)), acceptsChecksum({ checksum: sum(2) }, edited(2))]).toEqual([true, true, false, false]);
  });

  it("readiness counts an aliased row as applied and a third checksum as a mismatch", () => {
    const b = withAliases(2, aliases(alias(2)));
    const ok = compare(b.entries, [
      { version: 1, checksum: sum(1) },
      { version: 2, checksum: edited(2) },
    ]);
    expect([ok.applied, ok.mismatches]).toEqual([2, []]);
    const bad = compare(b.entries, [
      { version: 1, checksum: sum(1) },
      { version: 2, checksum: sum(9) },
    ]);
    expect(bad.mismatches.map((m) => m.version)).toEqual([2]);
  });

  it("migrate goes past an aliased row and stops on a third checksum", async () => {
    const b = withAliases(2, aliases(alias(2)));
    const after = describeFile("0003_c.sql", Buffer.from("select 1;\n"));
    const run = async (two: string): Promise<{ code: number; applied: readonly string[]; lines: readonly string[] }> => {
      const p = fakePsql({ ledger: [`1 ${sum(1)}`, `2 ${two}`] });
      const lines: string[] = [];
      const r = await migrate({ psql: p.run, files: [after], baseline: b, lockPauseS: 0, out: (l) => lines.push(l), err: (l) => lines.push(l) });
      return { code: r.exitCode, applied: r.applied, lines: [...lines, r.message] };
    };
    const ok = await run(edited(2));
    expect([ok.code, ok.applied]).toEqual([0, ["0003_c.sql"]]);
    const bad = await run(sum(9));
    expect(bad.code).toBe(1);
    expect(bad.lines.join("\n")).toContain("0002_m2.sql is applied with a different checksum than the baseline's ledger.tsv or a recorded alias");
  });

  it("ledger-compare counts an aliased row as equal and says how many", () => {
    const b = withAliases(2, aliases(alias(2)));
    const r = compareLedgerExport(b, `1\t${name(1)}\t${sum(1)}\n2\t${name(2)}\t${edited(2)}\n`);
    expect(r).toEqual({ exitCode: 0, lines: ["✓ the export holds all 2 versions of ledger.tsv with equal names and checksums (1 by a recorded alias in aliases.tsv)"] });
  });
});

describe("ledger-compare and the carried tail", () => {
  const head3 = (): Baseline => {
    const b = readBaseline(plant({ "ledger.tsv": tsv(3), "0003_baseline.sql": DUMP }));
    if (b === null) throw new Error("no baseline");
    return assembleSchema(b, [describeFile(name(3), Buffer.from("original 3"))]).baseline ?? b;
  };

  it("an export that stops before a carried tail is clean, the tail named pending", () => {
    const r = compareLedgerExport(head3(), `1\t${name(1)}\t${sum(1)}\n2\t${name(2)}\t${sum(2)}\n`);
    expect(r).toEqual({ exitCode: 0, lines: ["✓ the export holds versions 1..2 of ledger.tsv with equal names and checksums; 0003_m3.sql pending, carried as file(s) that migrate applies"] });
  });

  it("a missing version the image does not carry is still a difference", () => {
    const r = compareLedgerExport(head3(), `1\t${name(1)}\t${sum(1)}\n`);
    expect(r.exitCode).toBe(1);
    expect(r.lines).toEqual(["  ✗ version 2 (0002_m2.sql): not in the export", "  ✗ version 3 (0003_m3.sql): not in the export", "✗ 2 of the baseline's 3 versions differ from the export"]);
  });

  it("a gap below what the export holds is a difference even when the tail is carried", () => {
    const r = compareLedgerExport(head3(), `1\t${name(1)}\t${sum(1)}\n3\t${name(3)}\t${sum(3)}\n`);
    expect(r.lines).toEqual(["  ✗ version 2 (0002_m2.sql): not in the export", "✗ 1 of the baseline's 3 versions differ from the export"]);
  });
});

describe("the lint and aliases.tsv", () => {
  const planted = (baseline: Record<string, string>): LintIo => ({
    list: (d) => (d === "baseline" ? Object.keys(baseline) : []),
    read: (d, n) => Buffer.from(d === "baseline" ? (baseline[n] ?? "") : ""),
    base: () => ({ kind: "absent", note: "no 'origin' remote" }),
    baseBlob: () => null,
  });

  it("passes a valid aliases.tsv and names an invalid one", () => {
    expect(lint(planted({ "ledger.tsv": tsv(3), "0003_baseline.sql": DUMP, "aliases.tsv": aliases(alias(2)) })).exitCode).toBe(0);
    const r = lint(planted({ "ledger.tsv": tsv(3), "0003_baseline.sql": DUMP, "aliases.tsv": aliases(alias(2, sum(2))) }));
    expect(r.lines.filter((l) => l.startsWith("  ✗ "))).toEqual(["  ✗ db/baseline/aliases.tsv line 2: version 2 already stands for that checksum"]);
  });

  it("judges aliases.tsv only against a readable ledger, and lets an unreadable file's error through", () => {
    const r = lint(planted({ "ledger.tsv": "not a ledger\n", "0003_baseline.sql": DUMP, "aliases.tsv": aliases(alias(2)) }));
    expect(r.lines.filter((l) => l.startsWith("  ✗ db/baseline/aliases"))).toEqual([]);
    const io = planted({ "ledger.tsv": tsv(3), "0003_baseline.sql": DUMP, "aliases.tsv": "" });
    const broken: LintIo = {
      ...io,
      read: (d, n) => {
        if (n === "aliases.tsv") throw new Error("EIO");
        return io.read(d, n);
      },
    };
    expect(() => lint(broken)).toThrow("EIO");
  });
});

describe("an alias after the baseline", () => {
  const f4 = describeFile(name(4), Buffer.from("loosened 4"));
  const f5 = describeFile(name(5), Buffer.from("select 5;\n"));
  const later = (text: string, files = [f4, f5]): ReturnType<typeof assembleSchema> => assembleSchema(withAliases(3, text), files);

  it("attaches to its file, and only to it", () => {
    const s = later(aliases(alias(4, sum(4))));
    expect(s.files.map((f) => f.aliases ?? null)).toEqual([[sum(4)], null]);
    expect(s.all.filter((f) => f.aliases !== undefined).map((f) => f.name)).toEqual([name(4)]);
    expect(withAliases(3, aliases(alias(4, sum(4)))).entries.every((e) => e.aliases === undefined)).toBe(true);
  });

  it("a baseline without one carries no laterAliases", () => {
    expect(withAliases(3, aliases(alias(2)))).not.toHaveProperty("laterAliases");
  });

  it.each([
    ["names a version with no file below the last one", () => later(aliases(alias(5, sum(5))), [f4, describeFile(name(6), Buffer.from("select 6;\n"))]), "aliases.tsv: version 5 names 0005_m5.sql, but db/migrations holds no file of that version"],
    ["names the file under another name", () => later(aliases(alias(4, sum(4))), [describeFile("0004_other.sql", Buffer.from("x")), f5]), "aliases.tsv: version 4 names 0004_m4.sql, but db/migrations holds 0004_other.sql"],
    ["records the file's own checksum", () => later(aliases(alias(4, f4.checksum))), "aliases.tsv: 0004_m4.sql already has that checksum"],
  ])("refuses one that %s", (_n, run, msg) => {
    expect(run).toThrow(BaselineError);
    expect(run).toThrow(msg);
  });

  it("skips one above the last file: a schema assembled from the files up to an earlier version", () => {
    const s = later(aliases(alias(4, sum(4)), alias(6, sum(6))));
    expect(s.files.map((f) => f.aliases ?? null)).toEqual([[sum(4)], null]);
    expect(assembleSchema(withAliases(3, aliases(alias(4, sum(4)))), []).files).toEqual([]);
    expect(laterAliasFault({ version: 6, name: name(6), checksum: sum(6) }, [f4, f5])).toBeNull();
    expect(laterAliasFault({ version: 5, name: name(5), checksum: sum(5) }, [f4, f5])).toBeNull();
    expect(laterAliasFault({ version: 5, name: name(5), checksum: sum(5) }, [f4])).toBeNull();
  });

  it("laterAliasFault is null for a good row", () => {
    expect(laterAliasFault({ version: 4, name: name(4), checksum: sum(4) }, [f4])).toBeNull();
  });

  it("migrate goes past a file applied under its alias, and stops on a third checksum", async () => {
    const s = later(aliases(alias(4, sum(4))));
    const run = async (four: string): Promise<{ code: number; applied: readonly string[]; lines: readonly string[] }> => {
      const p = fakePsql({ ledger: [`1 ${sum(1)}`, `2 ${sum(2)}`, `3 ${sum(3)}`, `4 ${four}`] });
      const lines: string[] = [];
      const r = await migrate({ psql: p.run, files: s.files, baseline: s.baseline, lockPauseS: 0, out: (l) => lines.push(l), err: (l) => lines.push(l) });
      return { code: r.exitCode, applied: r.applied, lines: [...lines, r.message] };
    };
    const ok = await run(sum(4));
    expect([ok.code, ok.applied]).toEqual([0, [name(5)]]);
    const bad = await run(sum(9));
    expect(bad.code).toBe(1);
    expect(bad.lines.join("\n")).toContain("0004_m4.sql is applied with a different checksum than the file or a recorded alias");
  });

  it("readiness counts the aliased file as applied", () => {
    const s = later(aliases(alias(4, sum(4))));
    const st = compare(s.all, [1, 2, 3].map((v) => ({ version: v, checksum: sum(v) })).concat([{ version: 4, checksum: sum(4) }]));
    expect([st.applied, st.mismatches, st.pending.map((f) => f.name)]).toEqual([4, [], [name(5)]]);
  });
});

describe("the lint and an alias after the baseline", () => {
  const CHECK = (limit: string): string =>
    `  ELSIF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'r4' AND rolcanlogin = true${limit} AND NOT EXISTS (SELECT FROM pg_catalog.pg_auth_members WHERE member = 'r4'::regrole)) THEN`;
  const file = (limit: string, extra = "", grant = "grant select on t to r4;"): string =>
    `-- rollback: delete from schema_migrations where version = 4;\n${extra}DO $$\nBEGIN\n  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'r4') THEN\n    CREATE ROLE r4 WITH LOGIN CONNECTION LIMIT 4;\n${CHECK(limit)}\n    RAISE EXCEPTION 'r4';\n  END IF;\nEND $$;\n${grant}\n`;
  const OLD = file(" AND rolconnlimit = 4");
  let NEW = file("", "-- the limit is a setting now\n\n");
  const io = (aliasText: string | null, opts: { baseBytes?: boolean } = {}): LintIo => {
    const baseline: Record<string, string> = { "ledger.tsv": tsv(3), "0003_baseline.sql": DUMP, ...(aliasText === null ? {} : { "aliases.tsv": aliasText }) };
    return {
      list: (d) => (d === "baseline" ? Object.keys(baseline) : [name(4)]),
      read: (d, n) => Buffer.from(d === "baseline" ? (baseline[n] ?? "") : NEW),
      base: () => ({ kind: "ok" }),
      baseBlob: (d, n) => (d === "migrations" && n === name(4) ? gitBlobId(Buffer.from(OLD)) : null),
      ...(opts.baseBytes === false ? {} : { baseBytes: (d: string, n: string) => (d === "migrations" && n === name(4) ? Buffer.from(OLD) : null) }),
    };
  };
  const fails = (x: LintIo): string[] => lint(x).lines.filter((l) => l.startsWith("  ✗ "));
  const EDITED = "  ✗ 0004_m4.sql: already on origin/main and was EDITED — write a new migration instead (or, for a loosened role check only, record its origin/main checksum in db/baseline/aliases.tsv)";

  const OK_ALIAS = (): string => aliases(alias(4, sha256Hex(Buffer.from(OLD))));
  const BEYOND = "  ✗ 0004_m4.sql: already on origin/main and was EDITED beyond taking 'AND rolconnlimit = <n>' out of its role check (and comments) — the alias in db/baseline/aliases.tsv covers that edit alone";
  const withNew = <R>(now: string, fn: () => R): R => {
    const was = NEW;
    NEW = now;
    try {
      return fn();
    } finally {
      NEW = was;
    }
  };

  it("passes an applied file whose role check lost its connection limit (comments aside), its origin/main checksum recorded", () => {
    expect(fails(io(OK_ALIAS()))).toEqual([]);
  });

  it.each([
    ["a changed GRANT", file("", "", "grant select, insert on t to r4;")],
    ["a new statement", file("", "", "grant select on t to r4;\nalter role r4 superuser;")],
    ["another attribute dropped from the role check too", file("").replace(" AND rolcanlogin = true", "")],
    ["a comment-only edit that removes no limit", file(" AND rolconnlimit = 4", "-- a note\n")],
    ["a limit changed instead of removed", file(" AND rolconnlimit = 24")],
  ])("refuses %s even with the alias", (_n, now) => {
    expect(withNew(now, () => fails(io(OK_ALIAS())))).toEqual([BEYOND]);
  });

  it("onlyLoosenedRoleCheck takes the limit out of the role check line alone", () => {
    const ELSEWHERE = "select 1 where rolconnlimit_x = 1 AND rolconnlimit = 4;\nDO $$ BEGIN\n  IF EXISTS (SELECT FROM t WHERE a AND rolconnlimit = 4) THEN\n  END IF;\nEND $$;\n";
    const limitElsewhere = (l: string, rest = ELSEWHERE): string => `${file(l)}${rest}`;
    expect(onlyLoosenedRoleCheck(limitElsewhere(" AND rolconnlimit = 4"), limitElsewhere(""))).toBe(true);
    expect(onlyLoosenedRoleCheck(limitElsewhere(" AND rolconnlimit = 4"), limitElsewhere("", ELSEWHERE.replace(" AND rolconnlimit = 4;", ";")))).toBe(false);
    expect(onlyLoosenedRoleCheck(limitElsewhere(" AND rolconnlimit = 4"), limitElsewhere("", ELSEWHERE.replace(" AND rolconnlimit = 4)", ")")))).toBe(false);
    expect(onlyLoosenedRoleCheck(OLD.replace(/\n/g, "\r\n"), NEW)).toBe(true);
    // A file with no limit to remove: a comment-only edit is not the covered one.
    expect(onlyLoosenedRoleCheck(file(""), file("", "-- a note\n"))).toBe(false);
    // A role check split over lines is not the one-line check the edit covers.
    const split = (l: string): string => file("").replace(CHECK(""), `  ELSIF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'r4'${l}\n    AND rolcanlogin = true) THEN`);
    expect(onlyLoosenedRoleCheck(split(" AND rolconnlimit = 4"), split(""))).toBe(false);
  });

  it("refuses an unaliased edit of an applied file", () => {
    expect(fails(io(null))).toEqual([EDITED]);
  });

  it("refuses an edit whose alias records another checksum than origin/main's", () => {
    expect(fails(io(aliases(alias(4, sum(4)))))).toEqual([EDITED]);
  });

  it("refuses an edit when origin/main's bytes cannot be read", () => {
    expect(fails(io(aliases(alias(4, sha256Hex(Buffer.from(OLD)))), { baseBytes: false }))).toEqual([EDITED]);
  });

  it("refuses an alias without a reason", () => {
    expect(fails(io(aliases(alias(4, sha256Hex(Buffer.from(OLD)), " "))))).toEqual(["  ✗ db/baseline/aliases.tsv line 2: an alias needs its reason", EDITED]);
  });

  it("skips an alias above the last file, and refuses one that records the file's own checksum", () => {
    expect(fails(io(aliases(alias(4, sha256Hex(Buffer.from(OLD))), alias(5, sum(5)))))).toEqual([]);
    expect(fails(io(aliases(alias(4, sha256Hex(Buffer.from(NEW))))))).toEqual(["  ✗ db/baseline/aliases.tsv: 0004_m4.sql already has that checksum — an alias names the checksum the file HAD when databases applied it", EDITED]);
  });

  it("fsIo reads origin/main's bytes of a tracked file, and null for none", () => {
    const f = fsIo(REPO);
    if (f.base().kind !== "ok") return;
    expect(f.baseBytes?.("migrations", "0307_contract_read_model.sql")?.length ?? 0).toBeGreaterThan(1000);
    expect(f.baseBytes?.("migrations", "9999_none.sql")).toBeNull();
  });
});

describe("the shipped aliases.tsv", () => {
  it("names exactly 0288..0292, each under ledger.tsv's name, with a reason", () => {
    const rows = parseLedgerTsv(readFileSync(join(REPO, "db", "baseline", "ledger.tsv"), "utf8"));
    const m = parseAliasesTsv(readFileSync(join(REPO, "db", "baseline", "aliases.tsv"), "utf8"), rows);
    expect([...m.keys()]).toEqual([288, 289, 290, 291, 292, 307, 308]);
    expect([...m.values()].every((v) => v.length === 1)).toBe(true);
  });

  it("holds 0307 and 0308 under the checksums databases applied them with, before their role checks stopped asserting a connection limit", () => {
    const rows = readAliasRows(readFileSync(join(REPO, "db", "baseline", "aliases.tsv"), "utf8"), parseLedgerTsv(readFileSync(join(REPO, "db", "baseline", "ledger.tsv"), "utf8")));
    expect(rows.filter((x) => x.version > 293)).toEqual([
      { version: 307, name: "0307_contract_read_model.sql", checksum: "a1798ba046cc3c661c4017565e59bdc163f6c09b08af54a4a02a54961f81ec44" },
      { version: 308, name: "0308_access_store.sql", checksum: "e52cbef89b0e19c33b4e055a62b10f393191d51910a18116234147fa950994b1" },
    ]);
    const s = loadSchema(join(REPO, "db", "migrations"), join(REPO, "db", "baseline"));
    expect(s.files.filter((f) => f.aliases !== undefined).map((f) => [f.name, f.aliases])).toEqual([
      ["0307_contract_read_model.sql", ["a1798ba046cc3c661c4017565e59bdc163f6c09b08af54a4a02a54961f81ec44"]],
      ["0308_access_store.sql", ["e52cbef89b0e19c33b4e055a62b10f393191d51910a18116234147fa950994b1"]],
    ]);
    for (const f of ["0307_contract_read_model.sql", "0308_access_store.sql"]) expect(readFileSync(join(REPO, "db", "migrations", f), "utf8")).not.toMatch(/rolconnlimit/);
  });

  it("makes the export of a database migrated file by file to 0292 compare clean, 0293 pending", () => {
    const b = loadSchema(join(REPO, "db", "migrations"), join(REPO, "db", "baseline")).baseline;
    if (b === null) throw new Error("no baseline");
    const r = compareLedgerExport(b, readFileSync(join(REPO, "test", "ledger-at-0292.tsv"), "utf8"));
    expect(r).toEqual({
      exitCode: 0,
      lines: ["✓ the export holds versions 1..292 of ledger.tsv with equal names and checksums (5 by a recorded alias in aliases.tsv); 0293_neutral_texts.sql pending, carried as file(s) that migrate applies"],
    });
  });
});
