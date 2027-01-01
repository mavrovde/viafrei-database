/** The facts of an ingestor source, as its config sends them (0422), for the suites of 0422 and 0423. */
import type pg from "pg";

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Facts = { [key: string]: Json };

/** Complete facts of a source everybody may see and use. */
export const factsOf = (id: string): Facts => ({
  version: 1,
  id,
  name: "Test source",
  publisher: "Stadt Teststadt",
  country: "DE",
  topic: "roads",
  provider: "stadt_teststadt",
  unit: "test-unit",
  enabled: true,
  cadence_s: 604800,
  min_interval_s: 30,
  page: "https://example.org/dataset",
  licence: {
    id: "test_register_row",
    label: "CC BY 4.0",
    url: "https://creativecommons.org/licenses/by/4.0/",
    credit: "Stadt Teststadt, CC BY 4.0, {Jahr}, bearbeitet",
    changes: "bearbeitet",
    share_alike: false,
    share_alike_database: false,
    use_classes: ["consumer", "non_commercial", "commercial"],
    consumer_answers_only: false,
    no_redistribution: false,
    may_translate: true,
  },
  display: { shown: true, hold_reason: null, audience: "public", class: null, terms_gate: null, origin_restriction: null },
  notes: [{ kind: "condition", lang: "de", body: "Ein Satz." }],
  ruling: { date: "2026-11-12", ref: "test ruling" },
  config_sha256: "0123456789ab".padEnd(64, "0"),
  config_commit: "a".repeat(40),
});

/** The facts with the value at a dotted path replaced; undefined takes the key away. */
export function changed(facts: Facts, changes: Readonly<Record<string, Json | undefined>>): Facts {
  const out = structuredClone(facts);
  for (const [path, value] of Object.entries(changes)) {
    const keys = path.split(".");
    const last = keys.pop() ?? "";
    let at = out;
    for (const k of keys) at = at[k] as Facts;
    if (value === undefined) Reflect.deleteProperty(at, last);
    else at[last] = value;
  }
  return out;
}

/** Changes that hold a feed back from the public. */
export const HELD: readonly [what: string, changes: Record<string, Json>][] = [
  ["held", { "display.shown": false, "display.hold_reason": "held" }],
  ["own keys only", { "display.audience": "own" }],
  ["withheld", { "display.class": "withhold" }],
  ["gated", { "display.class": "gated", "display.terms_gate": "terms-1" }],
  ["terms without a class", { "display.terms_gate": "terms-1" }],
];

/** Registers `id` as a source of the ingestor, unless it is one. */
export async function registeredSource(c: pg.PoolClient, id: string): Promise<void> {
  await c.query(
    `insert into ingestor.sources (id, name, domain, provider, config_sha256, status, publisher, country, added_in, licence_id, attribution, schedule, registered_by)
     values ($1, $1, 'test', 'test', repeat('0', 64), 'enabled', 'test', 'DE', '0.1.0', 'x', 'x', '{}', 'test') on conflict (id) do nothing`,
    [id],
  );
}

/** Runs one statement as `role` under `source`, inside a savepoint kept only when it succeeds. */
export async function asRole(c: pg.PoolClient, role: string, source: string, sql: string, p: unknown[] = []): Promise<unknown[]> {
  await c.query("savepoint s");
  try {
    await c.query("select set_config('viafrei.source_id', $1, true)", [source]);
    await c.query(`set local role ${role}`);
    const r = await c.query<Record<string, unknown>>(sql, p);
    await c.query("reset role");
    return r.rows;
  } catch (e) {
    await c.query("rollback to savepoint s");
    throw e;
  }
}
