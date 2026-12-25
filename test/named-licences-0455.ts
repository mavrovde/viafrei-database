/**
 * What 0455 wrote into the register rows of thirteen of 0404's charging feeds (the data steward's ruling of 2026-12-25).
 * Two tests read it: 0455's own, and 0404's for what those rows hold at head.
 */
export type NamedLicence = { readonly id: string; readonly line: string; readonly label: string; readonly changes: string | null };

const zeroLine = (publisher: string, licence: string): string => `Ladepunkte und Verfügbarkeit: ${publisher} via Mobilithek, ${licence}`;

const CC0: readonly (readonly [string, string])[] = [
  ["afir_evry_dyn", "Evry Operations GmbH"],
  ["afir_evry_stat", "Evry Operations GmbH"],
  ["afir_ladegmbh_dyn", "LADE GmbH"],
  ["afir_ladegmbh_stat", "LADE GmbH"],
  ["afir_planungsbuero_jansen_stat", "Planungsbüro Jansen GmbH"],
  ["afir_pump_dyn", "800 Volt Technologies GmbH"],
  ["afir_stadtwerke_leipzig_stat", "Stadtwerke Leipzig GmbH"],
  ["afir_virta_dyn", "Virta International GmbH"],
  ["afir_virta_stat", "Virta International GmbH"],
  ["afir_widu_muehlenbau_stat", "WIDU Mühlenbau"],
];

export const NAMED_LICENCES: readonly NamedLicence[] = [
  ...CC0.map(([id, publisher]) => ({ id, line: zeroLine(publisher, "CC0 1.0"), label: "CC0 1.0", changes: null })),
  ...["afir_parklade_dyn", "afir_parklade_stat"].map((id) => ({ id, line: zeroLine("ParkLade", "Datenlizenz Deutschland – Zero – Version 2.0"), label: "dl-de/zero-2-0", changes: null })),
  { id: "afir_innocept_stat", line: "Ladepunkte: innocept mobility GmbH via Mobilithek, CC BY 4.0, bearbeitet", label: "CC BY 4.0", changes: "bearbeitet" },
];
