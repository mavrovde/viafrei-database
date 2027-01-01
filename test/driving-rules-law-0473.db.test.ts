/**
 * 0473: the curated driving rules say what the law says on 1 January 2027.
 *
 *  - no key, topic, position or headline moves, and a rule the file does not name keeps every word of 0310;
 *  - the thresholds, sums and exceptions the law states stand in both languages, and no address that is gone is a basis;
 *  - a rule that is not there stops the file with its name, and nothing is changed; applied again, it writes the same.
 *
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/empty npm run test:db
 *
 * Skipped without TEST_DATABASE_URL unless VF_REQUIRE_DB=1.
 */
import { readFileSync } from "node:fs";
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { requireDatabase } from "./charging-status-fixture.js";
import { rerunIsNoop } from "./domain-db.js";
import { migratedSuite } from "./no-transaction-index.js";

const url = process.env["TEST_DATABASE_URL"];
const FILE = "0473_driving_rules_law_2027.sql";
requireDatabase(url, "0473 driving rules", "0473");

const read = (file: string): string => readFileSync(new URL(`../db/migrations/${file}`, import.meta.url), "utf8");
const KEYS = [...read(FILE).matchAll(/^ {4}\('([a-z_]+\.[a-z0-9_]+)', /gmu)].map((m) => m[1] ?? "").sort();
const WORDS = "body_de, body_en, source_url, source_name, source_note_de, source_note_en, to_verify_de, to_verify_en";
const FACTS = `select fact_key, topic_code, position, headline, ${WORDS}, reviewed_on::text from public.driving_rule_facts order by fact_key`;
const TOPICS = "select topic_code, title_de, title_en, reviewed_on::text from public.driving_rule_topics order by topic_code";

type Fact = { fact_key: string; body_de: string; body_en: string; source_url: string; source_name: string };

/** The rows as 0310 wrote them, in a temp table of the transaction. */
async function first(c: pg.PoolClient): Promise<void> {
  const insert = /insert into public\.driving_rule_facts .*?;\n/su.exec(read("0310_driving_rules.sql"))?.[0] ?? "";
  await c.query("create temp table facts_0310 (like public.driving_rule_facts) on commit drop");
  await c.query(insert.replace("public.driving_rule_facts", "facts_0310"));
}

describe.skipIf(url === undefined)("0473 driving rules", () => {
  const { t } = migratedSuite(url ?? "postgresql://x@127.0.0.1/x", "rules0473");

  it("changes the rules it names and no other, and keeps every key, topic, position and headline", async () => {
    expect(KEYS).toHaveLength(50);
    await t.planted(async (c) => {
      await first(c);
      const moved = await c.query(
        `select coalesce(f.fact_key, o.fact_key) as fact_key from public.driving_rule_facts f full join facts_0310 o using (fact_key)
          where (f.topic_code, f.position, f.headline) is distinct from (o.topic_code, o.position, o.headline)`,
      );
      expect(moved.rows).toEqual([]);
      const changed = await c.query<{ fact_key: string; day: string }>(
        `select f.fact_key, f.reviewed_on::text as day from public.driving_rule_facts f join facts_0310 o using (fact_key)
          where to_jsonb(f) is distinct from to_jsonb(o) order by f.fact_key collate "C"`,
      );
      expect(changed.rows).toEqual(KEYS.map((fact_key) => ({ fact_key, day: "2027-01-01" })));
      const onlyDate = await c.query(
        "select f.fact_key from public.driving_rule_facts f join facts_0310 o using (fact_key) where f.reviewed_on <> o.reviewed_on and to_jsonb(f) - 'reviewed_on' = to_jsonb(o) - 'reviewed_on'",
      );
      expect(onlyDate.rows).toEqual([]);
    });
    const late = await t.pool.query(
      "select t.topic_code from public.driving_rule_topics t where t.reviewed_on <> (select max(f.reviewed_on) from public.driving_rule_facts f where f.topic_code = t.topic_code)",
    );
    expect(late.rows).toEqual([]);
  });

  it("states the thresholds, sums and exceptions of the law in both languages", async () => {
    const rule = Object.fromEntries((await t.pool.query<Fact>(FACTS)).rows.map((r) => [r.fact_key, r]));
    const says: readonly [string, RegExp, RegExp][] = [
      ["toll.truck", /mehr als 3,5 t .*unter 7,5 t.*nicht gewerblich/u, /more than 3\.5 t.*under 7\.5 t.*not commercial haulage/u],
      ["alcohol.novice", /jedem ausländischen Führerschein, die Probezeit auch mit einem EU- oder EWR-Führerschein/u, /any foreign licence; the probationary period also applies with an EU or EEA licence/u],
      ["alcohol.bicycle", /ab 1,6 ‰.*ab 0,3 ‰/u, /from 1\.6 ‰.*0\.3 ‰/u],
      ["alcohol.penalty", /ab 0,5 ‰ .*500 €, zwei Punkte und einen Monat/u, /from 0\.5 ‰ .*€500, two points and a one-month/u],
      ["equipment.first_aid_kit", /Januar 1998 oder Januar 2014/u, /January 1998 or January 2014/u],
      ["equipment.foreign_licence", /solange sie selbst gültig sind.*sechs Monate.*Lernführerscheine.*18 Jahre.*Pflicht/u, /as long as they are valid themselves.*six months.*Learner.*18 for cars.*compulsory/u],
      ["equipment.lights", /im Tunnel .*die Sicht erheblich behindert/u, /in tunnels .*considerably impairs visibility/u],
      ["ev.e_kennzeichen", /höchstens 50 g .*mindestens 80 km/u, /at most 50 g .*at least 80 km/u],
      ["ev.green_plakette", /ohne Feinstaubplakette in die Umweltzone/u, /enter the Umweltzone without a Feinstaubplakette/u],
      ["ev.price_shape", /Ab 50 kW .*an der Station selbst/u, /From 50 kW.*at the station itself/u],
      ["lez.penalty", /zu fahren oder zu parken .*100 €, wenn das Fahrzeug nicht ausgenommen ist/u, /Driving or parking .*€100, unless the vehicle is exempt/u],
      ["speed.trailer_truck", /mit Anhänger oder über 7,5 t außerorts 60 km\/h\. Wohnmobile über 3,5 t bis 7,5 t .*auf der Autobahn 100 km\/h/u, /60 km\/h on rural roads with a trailer or over 7\.5 t\. Motorhomes over 3\.5 t up to 7\.5 t .*100 km\/h on the Autobahn/u],
      ["truck_ban.sunday", /geschäftsmäßig oder gegen Entgelt.*Leerfahrten/u, /commercially or for payment.*empty runs/u],
      ["winter.situational", /auch im Winter mit Sommerreifen/u, /on summer tyres even in winter/u],
    ];
    for (const [key, de, en] of says) {
      expect(rule[key]?.body_de, key).toMatch(de);
      expect(rule[key]?.body_en, key).toMatch(en);
    }
    // Three rules speak of foreign plates and stickers: they say the same.
    for (const key of ["lez.foreign_stickers", "ev.green_plakette", "ev.e_kennzeichen"]) {
      expect(rule[key]?.body_de, key).toMatch(/Kennzeichen und Plaketten, die andere Staaten eigens für Elektrofahrzeuge ausgeben/u);
      expect(rule[key]?.body_en, key).toMatch(/plates and stickers that other countries issue specifically for electric vehicles/u);
    }
  });

  it("names the same figures in German and English, and no address that is gone", async () => {
    // A figure of one language is a figure of the other: 3,5 is 3.5, 20 Uhr is 20:00; numbers written as words are not compared.
    const figures = (s: string): string[] =>
      [...s.replaceAll(/(\d),(\d)/gu, "$1.$2").replaceAll(":00", "").matchAll(/\d+(?:\.\d+)?/gu)].map((m) => String(Number(m[0]))).sort();
    for (const r of (await t.pool.query<Fact>(FACTS)).rows) {
      if (KEYS.includes(r.fact_key)) expect(figures(r.body_en), r.fact_key).toEqual(figures(r.body_de));
      expect(r.source_url, r.fact_key).not.toMatch(/autobahnrichtgv|bimschv_35_2007|ferienreisev|lsv_2016|vignette\/vignette|verkehr\/autobahnvignette/u);
    }
  });

  it("stops with the name of a rule that is not there and changes nothing; applied again, it writes the same", async () => {
    await t.planted(async (c) => {
      await first(c);
      await c.query(`update public.driving_rule_facts f set (${WORDS}, reviewed_on) = (select ${WORDS}, reviewed_on from facts_0310 o where o.fact_key = f.fact_key)`);
      await c.query("delete from public.driving_rule_facts where fact_key = 'toll.truck'");
      const before = (await c.query(FACTS)).rows;
      await c.query("savepoint gone");
      await expect(c.query(read(FILE))).rejects.toThrow("0473: no such driving rule: toll.truck");
      await c.query("rollback to savepoint gone");
      expect((await c.query(FACTS)).rows).toEqual(before);
    });
    await rerunIsNoop(t, FILE, FACTS);
    await rerunIsNoop(t, FILE, TOPICS);
  });
});
