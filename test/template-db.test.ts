/** The template database's name follows the tree it was migrated from (template-db.ts), and the mutation run makes none. */
import { appendFileSync, mkdtempSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { templateDb, treeKey } from "./template-db.js";

const roots: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

function tree(): string {
  const root = mkdtempSync(join(tmpdir(), "vfdb-tpl-"));
  roots.push(root);
  for (const d of ["db/migrations", "db/roles", "src", "test"]) mkdirSync(join(root, d), { recursive: true });
  writeFileSync(join(root, "db/migrations/0001_a.sql"), "select 1;\n");
  writeFileSync(join(root, "db/roles/settings.sql"), "select 2;\n");
  writeFileSync(join(root, "src/service.ts"), "export {};\n");
  writeFileSync(join(root, "test/a.test.ts"), "export {};\n");
  return root;
}

describe("the template database's key", () => {
  it("is the same for the same files, wherever they lie, and does not read what lies beside them", () => {
    const [a, b] = [tree(), tree()];
    expect(treeKey(a, ["db", "src"])).toMatch(/^[0-9a-f]{16}$/);
    expect(treeKey(b, ["db", "src"])).toBe(treeKey(a, ["db", "src"]));
    appendFileSync(join(b, "test/a.test.ts"), "//\n");
    expect(treeKey(b, ["db", "src"])).toBe(treeKey(a, ["db", "src"]));
  });

  it.each([
    ["a migration's text", (r: string) => appendFileSync(join(r, "db/migrations/0001_a.sql"), "--\n")],
    ["a migration's name", (r: string) => renameSync(join(r, "db/migrations/0001_a.sql"), join(r, "db/migrations/0002_a.sql"))],
    ["a new migration", (r: string) => writeFileSync(join(r, "db/migrations/0002_b.sql"), "")],
    ["the role settings", (r: string) => appendFileSync(join(r, "db/roles/settings.sql"), "--\n")],
    ["the service", (r: string) => appendFileSync(join(r, "src/service.ts"), "//\n")],
  ])("changes with %s", (_what, change) => {
    const r = tree();
    const before = treeKey(r, ["db", "src"]);
    change(r);
    expect(treeKey(r, ["db", "src"])).not.toBe(before);
  });

  it("VF_DB_TEMPLATE=0 makes and names none, and asks no server", async () => {
    vi.stubEnv("VF_DB_TEMPLATE", "0");
    expect(await templateDb("postgresql://x@127.0.0.1:1/x")).toBeNull();
  });
});
