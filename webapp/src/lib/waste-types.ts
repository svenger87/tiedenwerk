/**
 * Which bin a calendar entry is about.
 *
 * Extracted from the widget so the API can classify a collection too. It was a
 * client component, and importing it server-side would have pulled React into
 * the server bundle to answer a question about strings.
 *
 * Only the matching lives here. Icons and colours stayed with the widget,
 * because they are presentation and nothing else needs them.
 */

export type WasteTypeId = "rest" | "bio" | "paper" | "recyclable" | "packaging";

export const WASTE_TYPES: { id: WasteTypeId; keywords: string[] }[] = [
  {
    id: "rest",
    keywords: [
      // de
      "restabfall", "restmüll", "restmuell", "schwarze tonne", "graue tonne", "hausmüll", "hausmuell",
      // en
      "general waste", "residual waste", "household waste", "black bin", "grey bin", "gray bin", "landfill",
      // fr
      "ordures ménagères", "ordures menageres", "déchets résiduels", "bac gris", "bac noir",
    ],
  },
  {
    id: "bio",
    keywords: [
      // de
      "bioabfall", "biotonne", "biomüll", "biomuell", "grüne tonne", "gruene tonne", "grünabfall", "gruenabfall",
      // en
      "food waste", "organic waste", "garden waste", "green bin", "brown bin", "compost", "caddy",
      // fr
      "déchets verts", "dechets verts", "biodéchets", "biodechets", "bac vert", "compost",
    ],
  },
  {
    id: "paper",
    keywords: [
      // de
      "papier", "pappe", "altpapier", "blaue tonne", "karton",
      // en
      "paper", "cardboard", "blue bin",
      // fr
      "papier", "carton", "bac bleu",
    ],
  },
  {
    id: "recyclable",
    keywords: [
      // de
      "wertstoff", "gelbe tonne", "gelber sack", "gelben sack", "gelbe säcke", "gelbe saecke", "gelben säcke", "gelben saecke",
      "verpackung", "duale system",
      // en
      "recycling", "recyclables", "dry mixed", "yellow bin", "co-mingled", "commingled",
      // fr
      "recyclage", "emballages", "tri sélectif", "tri selectif", "bac jaune", "sac jaune",
    ],
  },
  {
    id: "packaging",
    keywords: [
      // de
      "leichtverpackung",
      // en
      "light packaging", "plastic packaging",
      // fr
      "emballages légers", "emballages legers",
    ],
  },
];

/**
 * Which bin, if any, a calendar entry is about.
 *
 * Every language's keywords are checked regardless of the interface locale,
 * deliberately. A household in Germany may subscribe to an English-language
 * council feed, and a household in the UK may run Tiedenwerk in German; matching
 * only the active locale would show an empty widget in both cases, silently.
 * Before this, only German matched at all — an English calendar produced
 * nothing, with no indication anything was wrong.
 *
 * Longest keyword first, so a specific match beats a general one: "light
 * packaging" must not be decided by "packaging", and "garden waste" must not
 * be swallowed by "waste".
 */
export function detectWasteType(title: string): { id: WasteTypeId; keywords: string[] } | null {
  const lower = title.toLowerCase();
  const matches = WASTE_TYPES.flatMap((wasteType) =>
    wasteType.keywords
      .filter((keyword) => lower.includes(keyword))
      .map((keyword) => ({ wasteType, keyword })),
  );
  if (matches.length === 0) return null;
  matches.sort((a, b) => b.keyword.length - a.keyword.length);
  return matches[0].wasteType;
}

/** What separates the bins of a list: "Restmüll und Biotonne", "Restmüll u. Papier", "Restabfall / Papier". */
const LIST_SEPARATOR = /\s(?:und|and|et)\s|\su\.\s*|[,;/&+|\n]/gi;
const LIST = new RegExp(LIST_SEPARATOR.source, "i");
/** "Restmüll - Papier" is a list too, but just as often a dash leads to a street, so it never makes an unknown bin. */
const DASH = /\s[-–—]\s/;
/** A word that is some bin or refuse: "Sperrmüll", "Glastonne". */
const BIN_WORD = /\p{L}(?:müll|muell|abfall|tonne|sack)(?!\p{L})/iu;

interface Match { type: WasteTypeId; keyword: string; from: number; to: number }

/**
 * Whether two names mean one bin: "Food waste recycling", "Blue bin (general
 * waste)", "Gelber Sack (Leichtverpackungen)". "Restmüll (Biotonne)" is two.
 *
 * `between` is the text from one to the other. After a dash only a colour's
 * contents count ("Blue bin - recycling"; "Food waste - recycling" is a
 * list), and in a list only the yellow bin's own two names do ("Gelber Sack /
 * Leichtverpackungen").
 */
function sameBin(a: Match, b: Match, between: string): boolean {
  const colour = (m: Match) => /^\S+ bin$/.test(m.keyword);
  const recycling = (m: Match) => /^(recycl|dry mixed)/.test(m.keyword);
  const pair = new Set([a.type, b.type]);
  if (pair.has("recyclable") && pair.has("packaging")) return !LIST.test(between) || between.trim() === "/";
  if (LIST.test(between)) return false;
  if (colour(a) !== colour(b)) return true;
  // Residual waste is not recycled: there it is a second bin.
  return !DASH.test(between) && (recycling(a) || recycling(b)) && !pair.has("rest");
}

/** Every keyword in the title, without those a longer one covers or describes. */
function binMatches(lower: string): Match[] {
  const all = WASTE_TYPES.flatMap(({ id, keywords }) =>
    keywords.flatMap((keyword) => {
      const found: Match[] = [];
      for (let from = lower.indexOf(keyword); from >= 0; from = lower.indexOf(keyword, from + 1)) {
        found.push({ type: id, keyword, from, to: from + keyword.length });
      }
      return found;
    }),
  ).sort((a, b) => b.keyword.length - a.keyword.length);
  const kept: Match[] = [];
  for (const match of all) {
    const covered = kept.some((k) => {
      if (match.from < k.to && k.from < match.to) return true;
      const between = match.from < k.from ? lower.slice(match.to, k.from) : lower.slice(k.to, match.from);
      return sameBin(k, match, between);
    });
    if (!covered) kept.push(match);
  }
  return kept;
}

/** The bin of a part that leaves its ending to another: "Rest-" in "Rest- und Biomüll", "Gelbe" in "Gelbe und blaue Tonne". */
function sharedEnding(part: string, lower: string): WasteTypeId | null {
  const names = part.endsWith("-")
    ? ["abfall", "müll", "tonne"].map((ending) => part.slice(0, -1) + ending)
    : [
        ...(lower.match(/tonne|sack|säcke|saecke|\bbin(?=s?\b)/g) ?? []).map((ending) => `${part} ${ending}`),
        ...(/\bbacs?\b/.test(lower) ? [`bac ${part}`] : []),
      ];
  for (const name of names) {
    const type = detectWasteType(name);
    if (type) return type.id;
  }
  return null;
}

/**
 * Every bin a calendar entry names, in the order it names them, and whether
 * it seems to name another collection the app does not know: "Restmüll und
 * Sperrmüll", "Restmüll, LVP".
 */
export function readWasteTitle(title: string): { types: WasteTypeId[]; other: boolean } {
  const lower = title.toLowerCase();
  const matches = binMatches(lower);
  const found = matches.map(({ type, from }) => ({ type, from }));
  let other = false;
  let from = 0;
  for (const part of lower.split(LIST_SEPARATOR)) {
    const start = lower.indexOf(part, from);
    const end = start + part.length;
    from = end;
    if (matches.some((m) => m.from >= start && m.from < end)) {
      // What is left of the part without the words that named a bin.
      const rest = matches.reduce((text, m) => text.replace(new RegExp(`\\p{L}*${m.keyword}\\p{L}*`, "gu"), " "), part);
      if (BIN_WORD.test(rest)) other = true;
      continue;
    }
    // Names a bin in full that another part already stands for ("Gelber Sack / Leichtverpackungen").
    if (detectWasteType(part)) continue;
    const type = sharedEnding(part.trim(), lower);
    if (type) found.push({ type, from: start });
    else if (/\p{L}/u.test(part)) other = true;
  }
  const types = [...new Set(found.sort((a, b) => a.from - b.from).map((f) => f.type))];
  return { types, other: types.length > 0 && other };
}

export const detectWasteTypes = (title: string): WasteTypeId[] => readWasteTitle(title).types;
