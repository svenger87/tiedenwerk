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
