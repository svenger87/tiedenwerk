import { test, expect } from "@playwright/test";
import { POST as syncNow } from "../src/app/api/google/sync/route";
import { familyMembers, familyPersonIds, syncedEventPersonId } from "../src/lib/google-sync-person";
import type { PersonMappingRule } from "../src/lib/calendar-person-matcher";
import type { TaskDb } from "../src/lib/integration-tasks";
import { connectGoogle, googleItem, withGoogleAccount } from "./helpers/google-account";
import { FAMILY, OTHER_FAMILY, routeRequest, withTableDb } from "./helpers/table-db";

/**
 * Google sync reads an event's assignee from the private extended property
 * `person_id`, which anyone who can edit the Google calendar can set. It is
 * trusted only when it names one of the family's people outside the recycle
 * bin; anything else falls back exactly as an absent property does.
 */

const OURS = "11111111-1111-1111-1111-111111111111";
const THEIRS = "22222222-2222-2222-2222-222222222222";
const MIA = "aaaaaaaa-aaaa-aaaa-aaaa-000000000001";
const BINNED = "aaaaaaaa-aaaa-aaaa-aaaa-000000000002";
const DAD = "aaaaaaaa-aaaa-aaaa-aaaa-000000000003";
const OTHER_CHILD = "bbbbbbbb-bbbb-bbbb-bbbb-000000000001";

const RULES: PersonMappingRule[] = [{ id: "r1", person_id: DAD, match_type: "contains", pattern: "football", priority: 1 }];

function peopleDb() {
  const people = [
    // Stored out of order on purpose: familyMembers must sort, because the
    // name fallback breaks a tie by this order.
    { id: DAD, family_id: OURS, deleted_at: null, name: "Dad", created_at: "2026-02-01T00:00:00Z" },
    { id: MIA, family_id: OURS, deleted_at: null, name: "Mia", created_at: "2026-01-01T00:00:00Z" },
    { id: BINNED, family_id: OURS, deleted_at: "2026-09-30T10:00:00Z", name: "Binned" },
    { id: OTHER_CHILD, family_id: THEIRS, deleted_at: null, name: "Other" },
  ];
  return {
    from(table: string) {
      expect(table).toBe("people");
      const filters: Array<[string, unknown]> = [];
      const orders: string[] = [];
      const chain = {
        select: () => chain,
        eq: (c: string, v: unknown) => { filters.push([c, v]); return chain; },
        is: (c: string, v: unknown) => { filters.push([c, v]); return chain; },
        order: (c: string) => { orders.push(c); return chain; },
        then: <T>(resolve: (r: { data: unknown[]; error: null }) => T) => {
          const key = (p: unknown, c: string) => String((p as Record<string, unknown>)[c] ?? "");
          const data = people
            .filter((p) => filters.every(([c, v]) => ((p as Record<string, unknown>)[c] ?? null) === v))
            .sort((a, b) => {
              for (const c of orders) {
                const d = key(a, c).localeCompare(key(b, c));
                if (d !== 0) return d;
              }
              return 0;
            });
          return Promise.resolve(resolve({ data, error: null }));
        },
      };
      return chain;
    },
  } as unknown as TaskDb;
}

test.describe("the family's people", () => {
  test("only this family's, and not the binned", async () => {
    expect([...await familyPersonIds(peopleDb(), OURS)].sort()).toEqual([MIA, DAD].sort());
  });

  test("with their names, for the title fallback — same family, same bin rule", async () => {
    expect(await familyMembers(peopleDb(), OURS)).toEqual([
      { id: MIA, name: "Mia" },
      { id: DAD, name: "Dad" },
    ]);
  });
});

test.describe("who a synced Google event is for", () => {
  const db = withTableDb();
  const google = withGoogleAccount();
  const base = { calendarPersonId: undefined, title: "Dentist", mappingRules: [] as PersonMappingRule[] };
  const people = new Set([MIA, DAD]);

  test("the property wins when it names one of the family's people", () => {
    expect(syncedEventPersonId({ ...base, fromGoogle: MIA, familyPeople: people, calendarPersonId: DAD })).toBe(MIA);
  });

  test("another family's person, a binned one or garbage is ignored, and the calendar's person used", () => {
    for (const fromGoogle of [OTHER_CHILD, BINNED, "not-a-uuid", "", 7, null, undefined]) {
      expect(syncedEventPersonId({ ...base, fromGoogle, familyPeople: people, calendarPersonId: DAD }), String(fromGoogle)).toBe(DAD);
    }
  });

  test("with no calendar person, an ignored property falls through to the mapping rules, then to nobody", () => {
    expect(syncedEventPersonId({ ...base, fromGoogle: OTHER_CHILD, familyPeople: people, title: "Football practice", mappingRules: RULES })).toBe(DAD);
    expect(syncedEventPersonId({ ...base, fromGoogle: OTHER_CHILD, familyPeople: people })).toBeUndefined();
  });

  test("last of all, a name in the title — after the property, the calendar and the rules", () => {
    const named = [
      { id: MIA, name: "Mia" },
      { id: DAD, name: "Dad" },
    ];
    // The name alone is enough when nothing earlier speaks.
    expect(syncedEventPersonId({ ...base, fromGoogle: undefined, familyPeople: people, title: "Mia eye appointment", people: named })).toBe(MIA);
    // Everything earlier still wins over it.
    expect(syncedEventPersonId({ ...base, fromGoogle: DAD, familyPeople: people, title: "Mia eye appointment", people: named })).toBe(DAD);
    expect(syncedEventPersonId({ ...base, fromGoogle: undefined, familyPeople: people, calendarPersonId: DAD, title: "Mia eye appointment", people: named })).toBe(DAD);
    expect(syncedEventPersonId({ ...base, fromGoogle: undefined, familyPeople: people, title: "Mia football", mappingRules: RULES, people: named })).toBe(DAD);
    // And without the people, a name in the title changes nothing.
    expect(syncedEventPersonId({ ...base, fromGoogle: undefined, familyPeople: people, title: "Mia eye appointment" })).toBeUndefined();
  });

  test("\"Sync now\" gives an event to a person of the family being synced, never to another family's", async () => {
    connectGoogle(db, ["g-1"], { mapping_rules: RULES });
    db.tables.calendars = [{ id: "cal-1", family_id: FAMILY, google_calendar_id: "g-1", name: "Familie", person_id: null }];
    db.tables.people = [
      { id: MIA, family_id: FAMILY, name: "Mia", deleted_at: null },
      { id: DAD, family_id: FAMILY, name: "Dad", deleted_at: null },
      { id: OTHER_CHILD, family_id: OTHER_FAMILY, name: "Zoe", deleted_at: null },
    ];
    const named = (person_id: string) => ({ extendedProperties: { private: { person_id } } });
    google.pages["g-1"] = [[
      googleItem("a", "Dentist", 1, named(MIA)),
      googleItem("b", "Dentist", 1, named(OTHER_CHILD)),
      googleItem("c", "Football practice", 1, named(OTHER_CHILD)),
      googleItem("d", "Mia eye appointment"),
      googleItem("e", "Zoe visits"),
    ]];
    const res = await syncNow(routeRequest("POST", "/api/google/sync", { family_id: FAMILY }));
    expect(res.status).toBe(200);
    expect(Object.fromEntries(db.rows("events").map((e) => [e.google_event_id, e.person_id]))).toEqual({ a: MIA, b: null, c: DAD, d: MIA, e: null });
  });
});
