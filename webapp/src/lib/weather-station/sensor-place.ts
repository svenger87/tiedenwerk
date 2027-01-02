export type SensorPlace = "greenhouse" | "shed" | "water" | "outdoors" | "indoors" | "other";

/** In this order: a "Gartenhaus" is a shed, not a garden. */
const PLACES: readonly [SensorPlace, RegExp][] = [
  ["greenhouse", /gew(ä|ae)chshaus|greenhouse|serre|温室/],
  ["shed", /gartenhaus|schuppen|garage|carport|shed|cabane|remise|barn|scheune|stall|车库|棚/],
  ["water", /pool|teich|pond|piscine|aquarium|泳池|池塘/],
  ["outdoors", /au(ß|ss)en|garten|garden|outdoor|outside|balkon|balcon|terrasse|patio|jardin|ext(é|e)rieur|室外|花园|阳台/],
  ["indoors", /zimmer|room|k(ü|ue)che|kitchen|cuisine|\bbad\b|\bbath|flur|keller|b(ü|ue)ro|office|bureau|chambre|salon|cave|innen|indoor|dach|attic|室|房|厅/],
];

/** What kind of place a sensor's name speaks of, for its icon only. */
export function sensorPlace(name: string | undefined): SensorPlace {
  const words = (name ?? "").toLowerCase();
  return PLACES.find(([, pattern]) => pattern.test(words))?.[0] ?? "other";
}
