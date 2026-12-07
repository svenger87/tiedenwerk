import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { hasServiceKey } from "./helpers/service-key";
import { allowNewFamilies, lanPeer } from "./helpers/test-peer";
import { createAdminClient } from "../src/lib/db/server";
import { SESSION_COOKIE } from "../src/lib/session";
import { POST as createFamily } from "../src/app/api/session/create/route";
import { POST as addItem } from "../src/app/api/catalogue/route";
import { PATCH as patchItem } from "../src/app/api/catalogue/[id]/route";
import { POST as reorder } from "../src/app/api/catalogue/reorder/route";
import { reorderedCatalogue } from "../src/hooks/use-catalogue";
import type { CatalogueItem } from "../src/types/database";

/**
 * Favourites, the all-off tick and one call to reorder the device catalogue
 * (migrations/124_catalogue_favourites.sql).
 *
 * The first block reads the migration; the second calls the routes in
 * process against a real database with real session cookies, and is skipped
 * without a stack (KINBOARD_SERVICE_ROLE_KEY and POSTGREST_URL). Families and
 * devices are `claude-catfav-*`, deleted afterwards.
 */

const MIGRATIONS = join(__dirname, "..", "docker", "migrations");
const SELF = "124_catalogue_favourites.sql";
const sqlOf = (f: string) => readFileSync(join(MIGRATIONS, f), "utf8").replace(/--[^\n]*/g, "");

test.describe("the migration", () => {
  test("adds the three columns idempotently, with the agreed types and defaults", () => {
    const sql = sqlOf(SELF);
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS\s+favourite\s+BOOLEAN\s+NOT NULL\s+DEFAULT\s+false/i);
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS\s+all_off\s+BOOLEAN\s+NOT NULL\s+DEFAULT\s+false/i);
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS\s+favourite_position\s+INTEGER(?!\s+NOT NULL)/i);
  });

  test("adds no second change-feed trigger: catalogue_items already has 084's", () => {
    expect(sqlOf("084_change_feed.sql")).toMatch(/'catalogue_items'/);
    const sql = sqlOf(SELF);
    expect(sql).not.toMatch(/CREATE\s+TRIGGER/i);
    expect(sql).not.toMatch(/PUBLICATION/i);
  });

  test("the reorder function runs as its caller, for the service role only", () => {
    const sql = sqlOf(SELF);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.catalogue_reorder\(/);
    expect(sql).toMatch(/SECURITY INVOKER/);
    expect(sql).not.toMatch(/SECURITY DEFINER/);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.catalogue_reorder\([^)]*\) FROM PUBLIC/);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.catalogue_reorder\([^)]*\) FROM anon/);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.catalogue_reorder\([^)]*\) FROM authenticated/);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.catalogue_reorder\([^)]*\) TO service_role/);
  });

  test("locks in id order, and a favourite always has a place and only a favourite has one", () => {
    const sql = sqlOf(SELF);
    expect(sql).toMatch(/ORDER BY c\.id\s+FOR UPDATE/);
    expect(sql).toMatch(/CHECK\s*\(\s*favourite\s*=\s*\(favourite_position IS NOT NULL\)\s*\)/);
    // Guarded, so a second run adds nothing.
    expect(sql).toMatch(/conname\s*=\s*'catalogue_items_favourite_position'/);
  });
});

test.describe("the optimistic reorder", () => {
  const item = (id: string, position: number, favourite_position: number | null = null) =>
    ({ id, name: id, position, favourite: favourite_position !== null, favourite_position }) as CatalogueItem;

  test("devices: named rows take their index and the cache stays in position order", () => {
    const out = reorderedCatalogue([item("a", 0), item("b", 1), item("c", 2)], "devices", ["c", "a", "b"]);
    expect(out.map((i) => [i.id, i.position])).toEqual([["c", 0], ["a", 1], ["b", 2]]);
  });

  test("favourites: only favourite_position moves; position is left alone", () => {
    const out = reorderedCatalogue([item("a", 0, 0), item("b", 1), item("c", 2, 1)], "favourites", ["c", "a"]);
    expect(out.map((i) => [i.id, i.position, i.favourite_position])).toEqual([["a", 0, 1], ["b", 1, null], ["c", 2, 0]]);
  });
});

const HAS_STACK = hasServiceKey() && !!(process.env.POSTGREST_URL || process.env.SUPABASE_URL);

test.describe("the routes", () => {
  test.skip(!HAS_STACK, "needs KINBOARD_SERVICE_ROLE_KEY and POSTGREST_URL for a running stack");
  allowNewFamilies();
  test.describe.configure({ mode: "serial" });

  const P = `claude-catfav-${Date.now()}`;
  interface Screen {
    family: string;
    cookie: string;
  }
  let db: any;
  let home: Screen;
  let other: Screen;
  const made: string[] = [];
  // Rows of `home`, by entity id.
  const ids: Record<string, string> = {};
  let foreignItem = "";
  let foreignRoom = "";

  function req(path: string, init: { method?: string; body?: unknown; cookie?: string } = {}): NextRequest {
    return new NextRequest(`http://localhost:3000${path}`, {
      method: init.method ?? "GET",
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      headers: {
        "content-type": "application/json",
        ...lanPeer("10.98"),
        ...(init.cookie ? { cookie: `${SESSION_COOKIE}=${init.cookie}` } : {}),
      },
    });
  }
  const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
  const patch = (who: Screen, id: string, body: Record<string, unknown>) =>
    patchItem(req(`/api/catalogue/${id}`, { method: "PATCH", cookie: who.cookie, body: { family_id: who.family, ...body } }), ctx(id));
  const sort = (who: Screen | null, body: unknown) =>
    reorder(req("/api/catalogue/reorder", { method: "POST", cookie: who?.cookie, body }));

  async function screen(name: string): Promise<Screen> {
    const res = await createFamily(req("/api/session/create", { method: "POST", body: { familyName: name, deviceName: name, hardwareId: name } }));
    const json = await res.json();
    if (json.family?.id) made.push(json.family.id);
    expect(res.status, JSON.stringify(json)).toBe(200);
    return { family: json.family.id, cookie: res.cookies.get(SESSION_COOKIE)!.value };
  }
  async function add(who: Screen, entity: string, extra: Record<string, unknown> = {}) {
    return addItem(
      req("/api/catalogue", {
        method: "POST",
        cookie: who.cookie,
        body: { family_id: who.family, kind: "ha_entity", entity_id: entity, name: entity, ...extra },
      }),
    );
  }
  async function row(id: string) {
    return (await db.from("catalogue_items").select("*").eq("id", id).single()).data;
  }

  test.beforeAll(async () => {
    test.setTimeout(60_000);
    db = createAdminClient();
    home = await screen(`${P}-home`);
    other = await screen(`${P}-other`);
    for (const e of ["light.kitchen", "light.hall", "switch.kettle", "switch.fan"]) {
      const res = await add(home, e);
      expect(res.status, await res.clone().text()).toBe(201);
      ids[e] = (await res.json()).item.id;
    }
    const f = await add(other, "light.elsewhere");
    foreignItem = (await f.json()).item.id;
    foreignRoom = (await db.from("rooms").insert({ family_id: other.family, name: "Their kitchen" }).select("id").single()).data.id;
  });

  test.afterAll(async () => {
    if (!db) return;
    try {
      if (made.length) await db.from("families").delete().in("id", made);
    } finally {
      await db.from("devices").delete().like("hardware_id", `${P}-%`);
    }
  });

  test("a new row starts unfavourited, not in All off, with no favourite position", async () => {
    const r = await row(ids["switch.kettle"]);
    expect(r).toMatchObject({ favourite: false, all_off: false, favourite_position: null });
  });

  test("favourite true on two rows: positions 0 and 1; false: null; again: the end", async () => {
    let res = await patch(home, ids["light.hall"], { favourite: true });
    expect(res.status, await res.clone().text()).toBe(200);
    expect((await res.json()).item).toMatchObject({ favourite: true, favourite_position: 0 });
    res = await patch(home, ids["switch.kettle"], { favourite: true });
    expect((await res.json()).item).toMatchObject({ favourite: true, favourite_position: 1 });

    // Favouriting an existing favourite keeps its place.
    res = await patch(home, ids["light.hall"], { favourite: true });
    expect((await res.json()).item.favourite_position).toBe(0);

    res = await patch(home, ids["light.hall"], { favourite: false });
    expect((await res.json()).item).toMatchObject({ favourite: false, favourite_position: null });

    res = await patch(home, ids["light.hall"], { favourite: true });
    expect((await res.json()).item).toMatchObject({ favourite: true, favourite_position: 2 });
  });

  test("favourite must be a boolean", async () => {
    const res = await patch(home, ids["light.kitchen"], { favourite: "yes" });
    expect(res.status).toBe(400);
    expect((await row(ids["light.kitchen"])).favourite).toBe(false);
  });

  test("all_off: refused on a light, allowed on a switch, always allowed off", async () => {
    let res = await patch(home, ids["light.kitchen"], { all_off: true });
    expect(res.status).toBe(400);
    expect((await row(ids["light.kitchen"])).all_off).toBe(false);

    res = await patch(home, ids["switch.fan"], { all_off: true });
    expect(res.status, await res.clone().text()).toBe(200);
    expect((await res.json()).item.all_off).toBe(true);

    res = await patch(home, ids["switch.fan"], { all_off: false });
    expect((await res.json()).item.all_off).toBe(false);
    res = await patch(home, ids["light.kitchen"], { all_off: false });
    expect(res.status).toBe(200);

    res = await patch(home, ids["switch.fan"], { all_off: 1 });
    expect(res.status).toBe(400);
  });

  test("PATCH on another family's row: 404, and it is not touched", async () => {
    const res = await patch(home, foreignItem, { favourite: true });
    expect(res.status).toBe(404);
    expect((await row(foreignItem)).favourite).toBe(false);
  });

  test("reorder devices: positions become the array indexes", async () => {
    const order = ["switch.fan", "light.kitchen", "switch.kettle", "light.hall"].map((e) => ids[e]);
    const res = await sort(home, { family_id: home.family, list: "devices", ids: order });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toEqual({ updated: 4 });
    for (const [i, id] of order.entries()) expect((await row(id)).position).toBe(i);
  });

  test("reorder favourites: favourite positions become the array indexes", async () => {
    const order = [ids["light.hall"], ids["switch.kettle"]];
    const res = await sort(home, { family_id: home.family, list: "favourites", ids: order });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toEqual({ updated: 2 });
    expect((await row(ids["light.hall"])).favourite_position).toBe(0);
    expect((await row(ids["switch.kettle"])).favourite_position).toBe(1);
  });

  test("reorder with another family's id: 400, and nothing changed on either side", async () => {
    const before = (await db.from("catalogue_items").select("id, position").in("family_id", [home.family, other.family])).data;
    const order = [ids["light.kitchen"], foreignItem, ids["switch.fan"]];
    const res = await sort(home, { family_id: home.family, list: "devices", ids: order });
    expect(res.status).toBe(400);
    const after = (await db.from("catalogue_items").select("id, position").in("family_id", [home.family, other.family])).data;
    const byId = (rows: Array<{ id: string; position: number }>) => Object.fromEntries(rows.map((r) => [r.id, r.position]));
    expect(byId(after)).toEqual(byId(before));
  });

  test("reorder favourites with a row that is not a favourite: 400, nothing changed", async () => {
    const res = await sort(home, { family_id: home.family, list: "favourites", ids: [ids["switch.kettle"], ids["light.kitchen"]] });
    expect(res.status).toBe(400);
    expect((await row(ids["switch.kettle"])).favourite_position).toBe(1);
    expect((await row(ids["light.kitchen"])).favourite_position).toBeNull();
  });

  test("reorder favourites with only part of the favourites: 400, nothing changed", async () => {
    const res = await sort(home, { family_id: home.family, list: "favourites", ids: [ids["switch.kettle"]] });
    expect(res.status).toBe(400);
    expect((await row(ids["light.hall"])).favourite_position).toBe(0);
    expect((await row(ids["switch.kettle"])).favourite_position).toBe(1);
  });

  test("the database refuses a favourite with no place, and a place with no favourite", async () => {
    const a = await db.from("catalogue_items").update({ favourite: true, favourite_position: null }).eq("id", ids["light.kitchen"]);
    expect(a.error?.code).toBe("23514");
    const b = await db.from("catalogue_items").update({ favourite: false, favourite_position: 5 }).eq("id", ids["light.kitchen"]);
    expect(b.error?.code).toBe("23514");
    expect(await row(ids["light.kitchen"])).toMatchObject({ favourite: false, favourite_position: null });
  });

  test("reorder devices is one room's whole list: two rooms, or a room missing a row, is 400", async () => {
    const rooms = (
      await db.from("rooms").insert([{ family_id: home.family, name: "Hall" }, { family_id: home.family, name: "Shed" }]).select("id, name")
    ).data as Array<{ id: string; name: string }>;
    const hall = rooms.find((r) => r.name === "Hall")!.id;
    const shed = rooms.find((r) => r.name === "Shed")!.id;
    for (const e of ["light.kitchen", "light.hall", "switch.fan"]) {
      expect((await patch(home, ids[e], { room_id: hall })).status).toBe(200);
    }
    expect((await patch(home, ids["switch.kettle"], { room_id: shed })).status).toBe(200);
    const before = (await db.from("catalogue_items").select("id, position").eq("family_id", home.family)).data;

    // Spanning two rooms.
    let res = await sort(home, { family_id: home.family, list: "devices", ids: [ids["light.kitchen"], ids["light.hall"], ids["switch.fan"], ids["switch.kettle"]] });
    expect(res.status).toBe(400);
    // One row of the room left out.
    res = await sort(home, { family_id: home.family, list: "devices", ids: [ids["light.hall"], ids["light.kitchen"]] });
    expect(res.status).toBe(400);
    const after = (await db.from("catalogue_items").select("id, position").eq("family_id", home.family)).data;
    const byId = (rows: Array<{ id: string; position: number }>) => Object.fromEntries(rows.map((r) => [r.id, r.position]));
    expect(byId(after)).toEqual(byId(before));

    // The room's whole list: positions become the indexes.
    const order = [ids["switch.fan"], ids["light.hall"], ids["light.kitchen"]];
    res = await sort(home, { family_id: home.family, list: "devices", ids: order });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toEqual({ updated: 3 });
    for (const [i, id] of order.entries()) expect((await row(id)).position).toBe(i);

    // A room with one row is a complete list of one.
    res = await sort(home, { family_id: home.family, list: "devices", ids: [ids["switch.kettle"]] });
    expect(res.status).toBe(200);
    expect((await row(ids["switch.kettle"])).position).toBe(0);
  });

  test("reorder refuses a bad list, bad ids, duplicates and no session", async () => {
    const good = [ids["light.kitchen"]];
    expect((await sort(home, { family_id: home.family, list: "rooms", ids: good })).status).toBe(400);
    expect((await sort(home, { family_id: home.family, list: "devices", ids: "x" })).status).toBe(400);
    expect((await sort(home, { family_id: home.family, list: "devices", ids: [] })).status).toBe(400);
    expect((await sort(home, { family_id: home.family, list: "devices", ids: ["not-a-uuid"] })).status).toBe(400);
    expect((await sort(home, { family_id: home.family, list: "devices", ids: [good[0], good[0]] })).status).toBe(400);
    expect((await sort(null, { family_id: home.family, list: "devices", ids: good })).status).toBe(401);
    // A family id in the body that is not the session's.
    expect((await sort(home, { family_id: other.family, list: "devices", ids: [foreignItem] })).status).toBe(401);
  });

  /*
    Two screens reorder the same list at the same moment. Each request is one
    statement that takes the family's row locks in id order, so the second
    waits for the first and then writes its whole order: both answer 200 and
    the list ends up exactly one of the two, never a mix of both and never two
    rows on one place. This pins that contract (both 200, one whole order, no
    gaps) and would catch a rewrite into per-row updates. It cannot see a
    dropped lock: without it the UPDATEs can deadlock (40P01), but PostgREST
    retries that and still answers 200 with a whole order. Several rounds,
    because one pair of requests may simply not overlap.
  */
  test("two screens reorder one room at once: both 200, and the room is one of the two orders", async () => {
    test.setTimeout(60_000);
    const room = (await db.from("rooms").insert({ family_id: home.family, name: "Race" }).select("id").single()).data.id;
    const race: string[] = [];
    for (let i = 0; i < 8; i++) {
      const res = await add(home, `switch.race_${i}`, { room_id: room });
      expect(res.status, await res.clone().text()).toBe(201);
      race.push((await res.json()).item.id);
    }
    for (let round = 0; round < 12; round++) {
      const a = [...race].sort(() => Math.random() - 0.5);
      const b = [...a].reverse();
      const [ra, rb] = await Promise.all([
        sort(home, { family_id: home.family, list: "devices", ids: a }),
        sort(home, { family_id: home.family, list: "devices", ids: b }),
      ]);
      expect([ra.status, rb.status], `round ${round}: ${await ra.clone().text()} ${await rb.clone().text()}`).toEqual([200, 200]);
      const rows = (await db.from("catalogue_items").select("id, position").eq("room_id", room).order("position")).data as Array<{ id: string; position: number }>;
      expect(rows.map((r) => r.position), `round ${round}`).toEqual(race.map((_, i) => i));
      expect([a, b], `round ${round}`).toContainEqual(rows.map((r) => r.id));
    }
  });

  test("two screens reorder the favourites at once: both 200, and the list is one of the two orders", async () => {
    test.setTimeout(60_000);
    const extra = (await db.from("catalogue_items").select("id").eq("family_id", home.family).like("entity_id", "switch.race_%")).data as Array<{ id: string }>;
    for (const { id } of extra) expect((await patch(home, id, { favourite: true })).status).toBe(200);
    const favs = ((await db.from("catalogue_items").select("id").eq("family_id", home.family).eq("favourite", true)).data as Array<{ id: string }>).map((r) => r.id);
    expect(favs.length).toBeGreaterThanOrEqual(8);
    for (let round = 0; round < 12; round++) {
      const a = [...favs].sort(() => Math.random() - 0.5);
      const b = [...a].reverse();
      const [ra, rb] = await Promise.all([
        sort(home, { family_id: home.family, list: "favourites", ids: a }),
        sort(home, { family_id: home.family, list: "favourites", ids: b }),
      ]);
      expect([ra.status, rb.status], `round ${round}: ${await ra.clone().text()} ${await rb.clone().text()}`).toEqual([200, 200]);
      const rows = (await db.from("catalogue_items").select("id, favourite_position").eq("family_id", home.family).eq("favourite", true).order("favourite_position")).data as Array<{ id: string; favourite_position: number }>;
      expect(rows.map((r) => r.favourite_position), `round ${round}`).toEqual(favs.map((_, i) => i));
      expect([a, b], `round ${round}`).toContainEqual(rows.map((r) => r.id));
    }
  });

  test("POST with another family's room_id is refused and adds nothing", async () => {
    const res = await add(home, "switch.lamp", { room_id: foreignRoom });
    // 404, as PATCH answers a foreign room_id: the same as a room that does
    // not exist, so the answer does not confirm another family's id.
    expect(res.status).toBe(404);
    const { count } = await db.from("catalogue_items").select("id", { count: "exact", head: true }).eq("family_id", home.family).eq("entity_id", "switch.lamp");
    expect(count).toBe(0);
  });

  test("POST with the family's own room_id puts the new row in that room", async () => {
    const room = (await db.from("rooms").insert({ family_id: home.family, name: "Kitchen" }).select("id").single()).data.id;
    const res = await add(home, "switch.toaster", { room_id: room });
    expect(res.status, await res.clone().text()).toBe(201);
    expect((await res.json()).item.room_id).toBe(room);
  });
});
