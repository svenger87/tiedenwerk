import { expect, test } from "@playwright/test";
import { forgetLimits } from "./helpers/forget-limits";
import { restoredRows, withRestoreInto } from "./helpers/restore-stand-in";
import { FAMILY, OTHER_FAMILY, routeRequest, withTableDb, type Row } from "./helpers/table-db";

/**
 * A child's creature, what they bought for it and the rewards they asked for,
 * out through the backup's route and in again through the restore's: every
 * row belongs to the new family's child, a backup from before creatures had a
 * table of their own gets them made from its accounts, and a cosmetic value
 * this version does not know never fails a restore. The database's half is in
 * restore-series-live and restore-whole-live.
 */

const db = withTableDb();
const restore = withRestoreInto(db);
const MIA = "c1a0de00-0c04-4000-8000-0000000000a1";
const OLE = "c1a0de00-0c04-4000-8000-0000000000a2";
const ADA = "c1a0de00-0c04-4000-8000-0000000000a3";
const id = (n: number) => `c1a0de00-0c04-4000-8000-${String(n).padStart(12, "0")}`;
const AT = "2026-10-01T10:00:00Z";
const LOOK = { name: "Flamme", body: "#56B6E8", head: "cap" };

test.beforeEach(() => {
  forgetLimits();
  const person = (personId: string, name: string, is_child = true) => ({ id: personId, family_id: FAMILY, name, is_child, color: "#cc3300", deleted_at: null, created_at: AT });
  Object.assign(db.tables, {
    people: [person(MIA, "Mia"), person(OLE, "Ole"), person(ADA, "Ada", false)],
    creatures: [
      { person_id: MIA, family_id: FAMILY, enabled: true, shop_enabled: false, species: "fox", style: "gumdrop", look: LOOK, grows_with: "points", best_tier: 4, last_seen_tier: 3, created_at: AT },
      { person_id: OLE, family_id: OTHER_FAMILY, enabled: true, species: "rex", created_at: AT },
    ],
    point_rewards: [{ id: id(1), family_id: FAMILY, title: "Kino", icon: null, cost_points: 30, active: true, created_at: AT }],
    point_redemptions: [{ id: id(2), family_id: FAMILY, person_id: MIA, reward_id: id(1), title: "Kino", icon: null, cost_points: 30, status: "approved", requested_by_device_id: "d", decided_by_device_id: "d", created_at: AT }],
    point_purchases: [
      { id: id(3), family_id: FAMILY, person_id: MIA, item_id: "cap", cost: 20, created_at: AT },
      { id: id(4), family_id: OTHER_FAMILY, person_id: OLE, item_id: "scarf", cost: 20, created_at: AT },
    ],
    pocket_money_accounts: [{ id: id(5), family_id: FAMILY, person_id: MIA, balance_cents: 400, currency: "EUR", created_at: AT }],
    settings: [{ id: id(6), family_id: FAMILY, key: "holiday_country", value: "CH" }],
  });
});

/** The family's backup, as Settings downloads it. */
async function backup() {
  const { GET } = require("../src/app/api/export/route") as typeof import("../src/app/api/export/route");
  const res = await GET(routeRequest("GET", `/api/export?family_id=${FAMILY}`));
  expect(res.status).toBe(200);
  return (await res.json()) as { data: Record<string, Row[]> };
}
/** Restores it as another family of this server, and gives that family's rows. */
async function restored(payload: unknown) {
  forgetLimits();
  const res = await restore.importBackup()(routeRequest("POST", "/api/import", payload));
  const answer = (await res.json()) as { family_id: string };
  expect(res.status, JSON.stringify(answer)).toBe(200);
  const rows = restoredRows(db, answer.family_id);
  return { rows, who: (name: string) => rows("people").find((p) => p.name === name)!.id };
}

test("a creature, its look, purchases and requests come back on the new family's child", async () => {
  const saved = await backup();
  expect(saved.data.creatures).toHaveLength(1);
  expect(saved.data.point_purchases).toHaveLength(1);
  const { rows, who } = await restored(saved);
  const mia = who("Mia");
  expect(mia).not.toBe(MIA);
  expect(rows("creatures")).toEqual([
    { person_id: mia, family_id: expect.any(String), enabled: true, shop_enabled: false, species: "fox", style: "gumdrop", look: LOOK, grows_with: "points", best_tier: 4, last_seen_tier: 3, created_at: AT },
  ]);
  expect(rows("point_purchases")).toMatchObject([{ person_id: mia, item_id: "cap", cost: 20 }]);
  // Devices are never carried over, so who asked and who decided is lost.
  expect(rows("point_redemptions")).toMatchObject([{ person_id: mia, reward_id: rows("point_rewards")[0].id, status: "approved", cost_points: 30, requested_by_device_id: null, decided_by_device_id: null }]);
  expect(rows("pocket_money_accounts")).toMatchObject([{ person_id: mia, balance_cents: 400 }]);
});

test("a row whose child is not in the backup is left out; a reward that is gone leaves the request", async () => {
  const saved = await backup();
  saved.data.creatures.push({ ...saved.data.creatures[0], person_id: id(90) });
  saved.data.point_purchases.push({ ...saved.data.point_purchases[0], id: id(91), person_id: id(90) });
  saved.data.point_redemptions.push({ ...saved.data.point_redemptions[0], id: id(92), person_id: id(90) });
  saved.data.point_redemptions[0].reward_id = id(93);
  const { rows, who } = await restored(saved);
  for (const table of ["creatures", "point_purchases", "point_redemptions"]) expect(rows(table).map((r) => r.person_id), table).toEqual([who("Mia")]);
  expect(rows("point_redemptions")[0].reward_id).toBeNull();
});

test("a style or a look this version does not know becomes the plain one", async () => {
  const saved = await backup();
  Object.assign(saved.data.creatures[0], { style: "holographic", look: { hologram: true } });
  const { rows } = await restored(saved);
  expect(rows("creatures")).toMatchObject([{ species: "fox", style: "classic", best_tier: 4 }]);
  expect(rows("creatures")[0].look).toEqual({});
});

test("a backup from before creatures had a table gets them from the accounts, whose old columns are not written back", async () => {
  const saved = await backup();
  delete (saved.data as Record<string, unknown>).creatures;
  delete (saved.data as Record<string, unknown>).point_purchases;
  const old = { avatar_species: "unicorn", avatar_style: "sticker", avatar_look: { name: "Alt" }, best_tier: 5, last_seen_tier: 5, reward_mode: "points" };
  saved.data.pocket_money_accounts = [
    { ...saved.data.pocket_money_accounts[0], ...old },
    { ...saved.data.pocket_money_accounts[0], ...old, id: id(7), person_id: ADA },
  ];
  // Then a request named the account, not the child.
  const [asked] = saved.data.point_redemptions;
  saved.data.point_redemptions = [{ ...asked, person_id: undefined, account_id: id(5) }];
  const { rows, who } = await restored(saved);
  expect(rows("creatures")).toEqual([
    { person_id: who("Mia"), family_id: expect.any(String), species: "unicorn", style: "sticker", look: { name: "Alt" }, best_tier: 5, last_seen_tier: 5, grows_with: "points", shop_enabled: true, enabled: true },
  ]);
  expect(rows("point_purchases")).toEqual([]);
  expect(rows("point_redemptions")).toMatchObject([{ person_id: who("Mia"), status: "approved" }]);
  expect(rows("point_redemptions")[0]).not.toHaveProperty("account_id");
  for (const account of rows("pocket_money_accounts")) for (const column of Object.keys(old)) expect(account).not.toHaveProperty(column);
});

test("the holiday region is worked out for a backup without one; the school holidays keep the choice and start afresh", async () => {
  const saved = await backup();
  const sync = { enabled: true, region: "CH-ZH", group: "CH-ZH-VS", pending: null, last_success_at: "2026-08-01T00:00:00Z", language: "de", last_error_at: "2026-09-01T00:00:00Z", last_error: "down" };
  saved.data.settings.push({ id: id(8), family_id: FAMILY, key: "school_holiday_sync", value: sync });
  const { rows } = await restored(saved);
  const setting = (key: string) => rows("settings").filter((s) => s.key === key);
  expect(setting("holiday_region")).toEqual([{ id: expect.any(String), family_id: expect.any(String), key: "holiday_region", value: expect.anything() }]);
  expect(setting("school_holiday_sync")).toMatchObject([{ value: { enabled: true, region: "CH-ZH", group: "CH-ZH-VS", last_success_at: null, last_error_at: null, last_error: null } }]);
});
