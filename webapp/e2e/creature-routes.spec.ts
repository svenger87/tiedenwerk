import { test, expect } from "@playwright/test";
import { POST as addCreature } from "../src/app/api/creatures/route";
import { PATCH as patchCreature } from "../src/app/api/creatures/[personId]/route";
import { DELETE as refund } from "../src/app/api/creatures/purchases/[id]/route";
import { POST as buy } from "../src/app/api/creatures/[personId]/purchases/route";
import { PUT as putGrowth } from "../src/app/api/creatures/growth/route";
import { DELETE as deleteSetting, PUT as putSetting } from "../src/app/api/settings/route";
import { expectBehindThePin, FAMILY, OTHER_FAMILY, routeRequest, withTableDb } from "./helpers/table-db";

/**
 * The creature routes, in-process: what is a parent's (the settings PIN) and
 * what a child may do alone, what a purchase costs and what may be worn, the
 * stage a screen may record, and what a change of species touches. That every
 * such route asks for the PIN at all is the scan in pocket-money-pin.spec.ts.
 */

const db = withTableDb();
const KID = "c1a0de00-0916-4000-8000-0000000000a1";
const ROW = "c1a0de00-0916-4000-8000-0000000000b1";
const params = <T>(value: T) => ({ params: Promise.resolve(value) });

test("the shop: a refund is the parent's and moves nothing before the PIN", async () => {
  db.rpc.refund_person_point_purchase = () => ({ ok: true, refunded: 25, balance: 40 });
  const res = await expectBehindThePin(db, (request) => refund(request, params({ id: ROW })), "DELETE", `/api/creatures/purchases/${ROW}`);
  expect([res.status, await res.json()]).toEqual([200, { refunded: 25, balance: 40 }]);
  expect(db.calls).toEqual([{ name: "refund_person_point_purchase", args: { p_family_id: FAMILY, p_purchase_id: ROW } }]);
});

test("the creature PATCH gates only the parental fields, not the kid-side look and stage", async () => {
  const change = (body: object) =>
    patchCreature(routeRequest("PATCH", `/api/creatures/${KID}`, body), params({ personId: KID }));
  db.setPin();
  const creature = { person_id: KID, family_id: FAMILY, enabled: true, species: "rex", grows_with: "points", best_tier: 1, last_seen_tier: 1, style: "classic" };
  db.tables.creatures = [creature];

  for (const parental of [{ enabled: false }, { species: "fox" }, { grows_with: "money" }, { shop_enabled: false }]) {
    // A kid's field sent along does not get past the PIN either.
    for (const body of [parental, { ...parental, style: "gumdrop" }]) {
      const res = await change(body);
      expect([res.status, await res.json()], JSON.stringify(body)).toEqual([403, { error: "pin_required" }]);
    }
  }
  expect(db.writes).toEqual([]);

  for (const own of [{ style: "gumdrop" }, { look: { name: "Rexi" } }, { best_tier: 1 }, { last_seen_tier: 1 }]) {
    expect((await change(own)).status, JSON.stringify(own)).toBe(200);
  }
  expect(creature).toMatchObject({ style: "gumdrop", look: { name: "Rexi" } });

  db.unlock();
  expect((await change({ species: "fox" })).status).toBe(200);
  expect(creature.species).toBe("fox");
});

test.describe("a change of species", () => {
  const KID = "c1a0de00-0916-4000-8000-0000000000a2";
  const creature = { person_id: KID, family_id: FAMILY, enabled: true, species: "rex", grows_with: "points", best_tier: 3, last_seen_tier: 2, style: "gumdrop", look: { name: "Rexi" } };
  const change = (body: unknown, options = {}) =>
    patchCreature(routeRequest("PATCH", `/api/creatures/${KID}`, body, options), { params: Promise.resolve({ personId: KID }) });
  test.beforeEach(() => {
    db.setPin();
    db.unlock();
    db.tables.creatures = [{ ...creature }];
  });

  test("takes only the catalog's species, and changes nothing but the species", async () => {
    for (const id of ["crocodile", "", 7, null]) expect((await change({ species: id })).status, String(id)).toBe(400);
    expect(db.rows("creatures")).toEqual([creature]);
    for (const id of ["trike", "stego", "princess", "prince", "unicorn", "fox", "penguin", "bunny", "axolotl", "owl", "robot", "shark", "dog", "rex"]) {
      expect((await change({ species: id })).status, id).toBe(200);
      const { updated_at: _, ...row } = db.rows("creatures")[0];
      expect(row).toEqual({ ...creature, species: id });
    }
  });

  test("a body that is not JSON, or not an object, is a 400 checked after the session", async () => {
    for (const body of ["{", "null", "[]", '"fox"', "7"]) {
      expect((await change(body)).status, body).toBe(400);
      expect((await change(body, { anonymous: true })).status, body).toBe(401);
    }
    expect(db.writes).toEqual([]);
  });
});

test.describe("buying in the shop", () => {
  const ask = (body: unknown, options = {}) => buy(routeRequest("POST", `/api/creatures/${KID}/purchases`, body, options), params({ personId: KID }));
  test.beforeEach(() => {
    db.rpc.purchase_person_point_item = ({ p_item_id, p_cost }) => ({ ok: true, purchase: { item_id: p_item_id, cost: p_cost }, balance: 5 });
  });

  test("the child's own doing, without the PIN, at the family's price or else the catalogue's; the body says only which item", async () => {
    db.setPin();
    db.rows("settings").push(
      { family_id: OTHER_FAMILY, key: "shop_prices", value: { cap: 1, cape: 2 } },
      { family_id: FAMILY, key: "shop_prices", value: { cap: 12 } },
    );
    const cheat = { price: 1, cost: 1, prices: { cap: 1, cape: 1 }, family_id: OTHER_FAMILY, person_id: ROW };
    expect((await ask({ item_id: "cap", ...cheat })).status).toBe(201);
    expect((await ask({ item_id: "cape", ...cheat })).status).toBe(201);
    expect(db.calls).toEqual([["cap", 12], ["cape", 45]].map(([p_item_id, p_cost]) => ({
      name: "purchase_person_point_item", args: { p_family_id: FAMILY, p_person_id: KID, p_item_id, p_cost },
    })));
  });

  test("nothing is bought without a session, without an item, or when the family's prices cannot be read", async () => {
    expect((await ask({ item_id: "cap" }, { anonymous: true })).status).toBe(401);
    for (const body of [{}, { item_id: "" }, { item_id: 7 }, "null", "{"]) expect((await ask(body)).status, JSON.stringify(body)).toBe(400);
    db.refuse = (_method, table) => (table === "settings" ? { status: 500, code: "XX000" } : null);
    expect((await ask({ item_id: "cap" })).status).toBe(500);
    expect(db.calls).toEqual([]);
  });
});

test.describe("what a creature's PATCH holds the screen to", () => {
  const creature = { person_id: KID, family_id: FAMILY, enabled: true, species: "rex", grows_with: "points", best_tier: 1, last_seen_tier: 1, style: "gumdrop", look: {} };
  const change = async (body: object) => {
    const res = await patchCreature(routeRequest("PATCH", `/api/creatures/${KID}`, body), params({ personId: KID }));
    return [res.status, await res.json()] as const;
  };
  const account = (balance_cents: number, family_id = FAMILY) => ({ id: `account-${family_id}`, family_id, person_id: KID, balance_cents });
  test.beforeEach(() => {
    db.tables.creatures = [{ ...creature }];
  });

  test("only what this child bought can be worn; anything else changes nothing", async () => {
    db.tables.point_purchases = [
      { family_id: FAMILY, person_id: KID, item_id: "cap" },
      { family_id: FAMILY, person_id: ROW, item_id: "monocle" },
      { family_id: OTHER_FAMILY, person_id: KID, item_id: "scarf" },
    ];
    expect(await change({ look: { head: "cap", face: "monocle", neck: "scarf" } })).toEqual([409, { error: "not_owned", items: ["monocle", "scarf"] }]);
    expect(db.writes).toEqual([]);
    db.refuse = (_method, table) => (table === "point_purchases" ? { status: 500, code: "XX000" } : null);
    expect((await change({ look: { head: "cap" } }))[0]).toBe(500);
    expect(db.writes).toEqual([]);
    db.refuse = () => null;
    expect((await change({ look: { head: "cap" } }))[0]).toBe(200);
    expect(db.rows("creatures")[0].look).toEqual({ head: "cap" });
  });

  test("it grows with money only with pocket money switched on and an account in this family", async () => {
    const plugins = { family_id: FAMILY, key: "enabled_plugins", value: { "pocket-money": false } as object };
    db.rows("settings").push(plugins);
    db.tables.pocket_money_accounts = [account(400)];
    expect(await change({ grows_with: "money" })).toEqual([409, { error: "money_unavailable" }]);
    plugins.value = {};
    db.tables.pocket_money_accounts = [account(400, OTHER_FAMILY)];
    expect(await change({ grows_with: "money" })).toEqual([409, { error: "money_unavailable" }]);
    expect(db.writes).toEqual([]);
    db.tables.pocket_money_accounts = [account(400)];
    expect((await change({ grows_with: "money" }))[0]).toBe(200);
    expect(db.rows("creatures")[0].grows_with).toBe("money");
  });

  test("a stage above what the child earned is held to it, by the family's own numbers and by what it grows with after the change", async () => {
    const top = { best_tier: 8, last_seen_tier: 8 };
    const stages = () => {
      const { grows_with, best_tier, last_seen_tier } = db.rows("creatures")[0];
      return { grows_with, best_tier, last_seen_tier };
    };
    db.tables.todo_point_totals = [
      { family_id: OTHER_FAMILY, person_id: KID, points: 9_999 }, { family_id: FAMILY, person_id: ROW, points: 9_999 },
      { family_id: FAMILY, person_id: KID, points: 160 },
    ];
    db.tables.pocket_money_accounts = [account(400)];

    expect((await change(top))[0]).toBe(200);
    expect(stages()).toEqual({ grows_with: "points", best_tier: 3, last_seen_tier: 3 });

    db.rows("settings").push({ family_id: FAMILY, key: "growth_points", value: [20, 40, 80, 160, 320, 640, 1280] });
    db.tables.creatures = [{ ...creature }];
    await change(top);
    expect(stages()).toEqual({ grows_with: "points", best_tier: 5, last_seen_tier: 5 });

    // 4 € is stage 4: the change to money counts already for the stages sent with it.
    db.tables.creatures = [{ ...creature }];
    await change({ ...top, grows_with: "money" });
    expect(stages()).toEqual({ grows_with: "money", best_tier: 4, last_seen_tier: 4 });
  });

  test("a child in the recycle bin, a grown-up or another family's child gets no creature", async () => {
    const child = { id: ROW, family_id: FAMILY, is_child: true, deleted_at: null as string | null };
    const add = async (person: object) => {
      db.tables.people = [person as Record<string, unknown>];
      return (await addCreature(routeRequest("POST", "/api/creatures", { person_id: ROW }))).status;
    };
    expect(await add({ ...child, deleted_at: "2026-12-01T00:00:00Z" })).toBe(404);
    expect(await add({ ...child, family_id: OTHER_FAMILY })).toBe(404);
    expect(await add({ ...child, is_child: false })).toBe(400);
    expect(db.writes).toEqual([]);
    expect(await add(child)).toBe(201);
    expect(db.rows("creatures").map((c) => c.person_id)).toEqual([KID, ROW]);
  });
});

test.describe("the family's own growth numbers", () => {
  const HARDER = [100, 300, 600, 1200, 2000, 3200, 5000];
  const SECOND = "c1a0de00-0916-4000-8000-0000000000a3";
  const put = (points: unknown) => putGrowth(routeRequest("PUT", "/api/creatures/growth", { points }));
  test.beforeEach(() => {
    // 160 points are stage 3 by the standard numbers and stage 2 by the harder ones; 20 are the egg by both.
    db.tables.creatures = [
      { person_id: KID, family_id: FAMILY, grows_with: "points", best_tier: 1 },
      { person_id: SECOND, family_id: FAMILY, grows_with: "points", best_tier: 1 },
      { person_id: ROW, family_id: OTHER_FAMILY, grows_with: "points", best_tier: 1 },
    ];
    db.rpc.point_person_totals = ({ p_person_id }) => ({ earned: p_person_id === SECOND ? 20 : 160 });
  });
  const tiers = () => db.rows("creatures").map((c) => c.best_tier);

  test("are a parent's to change, and nobody shrinks: the stage reached is kept before the numbers are saved", async () => {
    // The PIN answers before the body is looked at.
    db.setPin();
    expect((await put("nonsense")).status).toBe(403);
    db.tables.integration_secrets = [];

    const res = await expectBehindThePin(db, putGrowth, "PUT", "/api/creatures/growth", { points: HARDER });
    expect([res.status, await res.json()]).toEqual([200, { points: HARDER, kept: 1 }]);
    expect(db.writes.map((w) => w.table)).toEqual(["creatures", "settings"]);
    expect(tiers()).toEqual([3, 1, 1]);
    expect(db.setting("growth_points")).toEqual(HARDER);
  });

  test("a stage that cannot be kept saves no numbers", async () => {
    db.refuse = (method, table) => (method === "PATCH" && table === "creatures" ? { status: 500, code: "XX000" } : null);
    expect((await put(HARDER)).status).toBe(500);
    expect(db.setting("growth_points")).toBeUndefined();
  });

  test("anything but seven rising whole numbers is refused; null and the standard list remove the setting", async () => {
    for (const bad of ["20", [20, 40], [0, 40, 80, 160, 320, 640, 1280], [20, 20, 80, 160, 320, 640, 1280], [20.5, 40, 80, 160, 320, 640, 1280]]) {
      const res = await put(bad);
      expect([res.status, await res.json()], JSON.stringify(bad)).toEqual([400, { error: "bad_points" }]);
    }
    expect((await putGrowth(routeRequest("PUT", "/api/creatures/growth", {}))).status).toBe(400);
    expect(db.writes).toEqual([]);
    for (const standard of [null, [50, 150, 300, 600, 1000, 1600, 2500]]) {
      db.tables.settings = [{ family_id: FAMILY, key: "growth_points", value: HARDER }, { family_id: OTHER_FAMILY, key: "growth_points", value: HARDER }];
      expect(await (await put(standard)).json()).toMatchObject({ points: null });
      expect(db.setting("growth_points")).toBeUndefined();
      expect(db.setting("growth_points", OTHER_FAMILY)).toEqual(HARDER);
    }
  });

  test("the generic settings route does not take them", async () => {
    for (const call of [putSetting, deleteSetting]) {
      const res = await call(routeRequest(call === putSetting ? "PUT" : "DELETE", "/api/settings", { family_id: FAMILY, key: "growth_points", value: HARDER }));
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(JSON.stringify(await res.json())).toContain("/api/creatures/growth");
    }
    expect(db.writes).toEqual([]);
  });
});
