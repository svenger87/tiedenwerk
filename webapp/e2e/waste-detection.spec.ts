import { test, expect } from "@playwright/test";
import { detectWasteType, detectWasteTypes, readWasteTitle } from "../src/lib/waste-types";
import { wasteCollections } from "../src/components/widgets/waste-collection-widget";

/**
 * Which bin a calendar entry is about.
 *
 * This is a keyword match over free text a council wrote, so the interesting
 * cases are the ones where a shorter keyword would win over a better one, and
 * the ones where an ordinary appointment happens to contain a bin word.
 *
 * Before this, only German matched. An English-speaking household saw an empty
 * widget with nothing to indicate the feature had simply never applied to them.
 */

const id = (title: string) => detectWasteType(title)?.id ?? null;

test.describe("German — what already worked, and must keep working", () => {
  test("matches the common bin names", () => {
    expect(id("Restmüll")).toBe("rest");
    expect(id("Bioabfall wird abgeholt")).toBe("bio");
    expect(id("Altpapier")).toBe("paper");
    expect(id("Gelber Sack")).toBe("recyclable");
    expect(id("Leichtverpackung")).toBe("packaging");
  });

  test("matches the yellow bag in the plural and after a preposition, with and without umlaut (#793)", () => {
    // "Gelbe Saecke" is verbatim from a council feed: the plural matched
    // neither "gelber sack" nor anything else, and the collection was dropped.
    expect(id("Gelbe Säcke")).toBe("recyclable");
    expect(id("Gelbe Saecke")).toBe("recyclable");
    expect(id("Abholung der Gelben Säcke")).toBe("recyclable");
    expect(id("Abfuhr Gelben Sack")).toBe("recyclable");
  });

  test("a feed that writes ae/ue for umlauts matches every bin, not only some", () => {
    expect(id("Hausmuell")).toBe("rest");
    expect(id("Gruenabfall")).toBe("bio");
  });

  test("matches the real-world entry from this household's calendar", () => {
    // Taken verbatim from the calendar this was tested against.
    expect(id("Bioabfallbehaelter")).toBe("bio");
  });

  test("is case-insensitive", () => {
    expect(id("RESTMÜLL")).toBe("rest");
    expect(id("bioTonne")).toBe("bio");
  });
});

test.describe("English — silently unsupported before", () => {
  test("matches the names UK and US councils actually use", () => {
    expect(id("General waste collection")).toBe("rest");
    expect(id("Black bin")).toBe("rest");
    expect(id("Food waste")).toBe("bio");
    expect(id("Garden waste")).toBe("bio");
    expect(id("Brown bin")).toBe("bio");
    expect(id("Paper and cardboard")).toBe("paper");
    expect(id("Blue bin")).toBe("paper");
    expect(id("Recycling")).toBe("recyclable");
  });
});

test.describe("French", () => {
  test("matches with and without accents", () => {
    // A feed may or may not be accented; both are common.
    expect(id("Ordures ménagères")).toBe("rest");
    expect(id("Ordures menageres")).toBe("rest");
    expect(id("Déchets verts")).toBe("bio");
    expect(id("Dechets verts")).toBe("bio");
    expect(id("Bac jaune")).toBe("recyclable");
  });
});

test.describe("a specific match beats a general one", () => {
  test("light packaging is packaging, not recyclable", () => {
    // "packaging" appears in the recyclable list; "light packaging" is longer
    // and more specific, so it must win.
    expect(id("Light packaging")).toBe("packaging");
    expect(id("Leichtverpackung")).toBe("packaging");
  });

  test("garden waste is bio, not general waste", () => {
    // "waste" alone is not a keyword, but "general waste" and "garden waste"
    // both contain "waste" — the longer, specific term has to decide it.
    expect(id("Garden waste")).toBe("bio");
    expect(id("Food waste")).toBe("bio");
    expect(id("General waste")).toBe("rest");
  });
});

test.describe("an ordinary appointment is not a bin day", () => {
  test("returns null for unrelated entries", () => {
    expect(id("Zahnarzt")).toBeNull();
    expect(id("Enno Physio")).toBeNull();
    expect(id("Schulferien")).toBeNull();
    expect(id("Team meeting")).toBeNull();
    expect(id("")).toBeNull();
  });
});

test.describe("an entry that names two bins", () => {
  test("gives both, in the order it names them", () => {
    expect(detectWasteTypes("Restmüll und Biotonne")).toEqual(["rest", "bio"]);
    expect(detectWasteTypes("Restabfall / Papier")).toEqual(["rest", "paper"]);
    expect(detectWasteTypes("Gelber Sack, Restmüll")).toEqual(["recyclable", "rest"]);
    expect(detectWasteTypes("Black bin and food waste")).toEqual(["rest", "bio"]);
    expect(detectWasteTypes("Gelbe Säcke & Altpapier")).toEqual(["recyclable", "paper"]);
    expect(detectWasteTypes("Bac gris et bac jaune")).toEqual(["rest", "recyclable"]);
    expect(detectWasteTypes("Rest- und Biomüll")).toEqual(["rest", "bio"]);
    expect(detectWasteTypes("Rest-/Bio-/Papiertonne")).toEqual(["rest", "bio", "paper"]);
    expect(detectWasteTypes("Haus- und Biomüll")).toEqual(["rest", "bio"]);
  });

  test("whatever stands between them", () => {
    for (const title of ["Restmüll u. Biotonne", "Restmüll u.Biotonne", "Restmüll Biotonne", "Restmüll (Biotonne)", "Restmüll | Biotonne", "Restmüll – Biotonne"]) {
      expect(detectWasteTypes(title), title).toEqual(["rest", "bio"]);
    }
    expect(detectWasteTypes("Restmüll - Papier")).toEqual(["rest", "paper"]);
    expect(detectWasteTypes("General waste - Recycling")).toEqual(["rest", "recyclable"]);
  });

  test("two colours that share one Tonne, bin or bac", () => {
    expect(detectWasteTypes("Gelbe und blaue Tonne")).toEqual(["recyclable", "paper"]);
    expect(detectWasteTypes("Schwarze und Grüne Tonne")).toEqual(["rest", "bio"]);
    expect(detectWasteTypes("Schwarze, gelbe und blaue Tonnen")).toEqual(["rest", "recyclable", "paper"]);
    expect(detectWasteTypes("Green and black bin")).toEqual(["bio", "rest"]);
    expect(detectWasteTypes("Yellow and blue bins")).toEqual(["recyclable", "paper"]);
    expect(detectWasteTypes("Bac gris et jaune")).toEqual(["rest", "recyclable"]);
  });

  test("says when it names one the app does not know, but not for a street or a word about the bin", () => {
    for (const title of ["Restmüll und Sperrmüll", "Restmüll, LVP", "Restmüll (Sperrmüll)", "Restmüll - Sperrmüll"]) {
      expect(readWasteTitle(title), title).toEqual({ types: ["rest"], other: true });
    }
    for (const title of ["Restmüll", "Restmülltonne 14-täglich", "Restmüll - Hauptstraße 5", "Restmüll (Bezirk 3)", "Abholung Restmüll und Biotonne", "Gelbe und blaue Tonne", "Rest- u. Biomüll"]) {
      expect(readWasteTitle(title).other, title).toBe(false);
    }
  });

  test("one bin described in two words stays one", () => {
    expect(detectWasteTypes("Food waste recycling")).toEqual(["bio"]);
    // A dash between a colour and its contents, or the yellow bin's own two names.
    expect(detectWasteTypes("Blue bin - recycling")).toEqual(detectWasteTypes("Blue bin: recycling"));
    expect(detectWasteTypes("Grey bin - food waste")).toHaveLength(1);
    expect(detectWasteTypes("Green bin – recycling")).toHaveLength(1);
    expect(detectWasteTypes("Gelber Sack - Leichtverpackungen")).toHaveLength(1);
    expect(detectWasteTypes("Gelber Sack / Leichtverpackungen")).toHaveLength(1);
    // Not a list of its own: two bins stay two after a dash.
    expect(detectWasteTypes("Restmüll - Papier")).toEqual(["rest", "paper"]);
    expect(detectWasteTypes("General waste - Recycling")).toEqual(["rest", "recyclable"]);
    expect(detectWasteTypes("Blue bin - brown bin")).toEqual(["paper", "bio"]);
    expect(detectWasteTypes("Blue bin recycling")).toEqual(["recyclable"]);
    expect(detectWasteTypes("Blue bin (general waste)")).toEqual(["rest"]);
    expect(detectWasteTypes("Gelber Sack (Leichtverpackungen)")).toEqual(["packaging"]);
    expect(detectWasteTypes("Bioabfallbehaelter")).toEqual(["bio"]);
    expect(detectWasteTypes("Light packaging")).toEqual(["packaging"]);
    expect(detectWasteTypes("Paper and cardboard")).toEqual(["paper"]);
    expect(detectWasteTypes("Zahnarzt und Papa")).toEqual([]);
  });
});

test.describe("the collections the widget lists", () => {
  // The family's Friday 25 December 2026, as useToday gives it.
  const today = new Date(2026, 11, 25).getTime();
  const event = (id: string, title: string, day: string, waste: boolean) =>
    ({ id, title, all_day: true, starts_on: day, ends_on: day, start_at: `${day}T00:00:00Z`, end_at: `${day}T12:00:00Z`,
      calendar: { is_waste_collection: waste } }) as unknown as Parameters<typeof wasteCollections>[0] extends readonly (infer E)[] | null | undefined ? E : never;
  const list = (events: ReturnType<typeof event>[], hasWasteCalendar: boolean) =>
    wasteCollections(events, today, "Europe/Berlin", hasWasteCalendar).map((c) => `${c.daysUntil} ${c.type ?? c.title}`);

  test("a row for each bin of a combined entry, each with its own key", () => {
    const rows = wasteCollections([event("a", "Restmüll und Biotonne", "2026-12-28", true)], today, "Europe/Berlin", true);
    expect(rows.map((r) => r.type)).toEqual(["rest", "bio"]);
    expect(new Set(rows.map((r) => r.id)).size).toBe(2);
  });

  test("with a waste calendar, an appointment elsewhere is not a bin and hides none", () => {
    const events = [event("a", "Geburtstagskarton basteln", "2026-12-26", false), event("b", "Papiertonne", "2026-12-30", true)];
    expect(list(events, true)).toEqual(["5 paper"]);
  });

  test("an entry on the waste calendar that names no known bin goes by its title", () => {
    expect(list([event("a", "LVP", "2026-12-28", true), event("b", "LVP", "2027-01-04", true)], true)).toEqual(["3 LVP"]);
  });

  test("a combined entry with an unknown bin gives the known one and its own title", () => {
    const events = [event("a", "Restmüll und Sperrmüll", "2026-12-28", true), event("b", "Restmüll", "2027-01-04", true)];
    expect(list(events, true)).toEqual(["3 rest", "3 Restmüll und Sperrmüll"]);
    expect(list(events, false)).toEqual(["3 rest"]);
  });

  test("without a waste calendar, titles on every calendar are read as before", () => {
    expect(list([event("a", "Restmüll", "2026-12-28", false), event("b", "Zahnarzt", "2026-12-28", false)], false)).toEqual(["3 rest"]);
  });
});
