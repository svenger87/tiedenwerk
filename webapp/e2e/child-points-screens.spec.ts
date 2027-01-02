import { expect, test } from "@playwright/test";
import { createElement, type ComponentType } from "react";
import { PATCH as patchCreature } from "../src/app/api/creatures/[personId]/route";
import { PUT as putGrowth } from "../src/app/api/creatures/growth/route";
import { GET as weekSummary } from "../src/app/api/integration/v1/week-summary/route";
import { GET as listRewards } from "../src/app/api/integration/v1/rewards/route";
import { POST as askForReward } from "../src/app/api/rewards/redemptions/route";
import { SETTINGS_ENTRIES } from "../src/lib/settings-search/registry";
import en from "../messages/en.json";
import { appProbe, type AppProbe } from "./helpers/hook-probe";
import { DEVICE, FAMILY, OTHER_FAMILY, routeRequest, withTableDb } from "./helpers/table-db";

/**
 * A child's points wherever the family sees them: what is left to spend, not
 * everything ever earned, and the creature at the stage the family's own
 * growth numbers give it. Every screen that shows either is rendered on one
 * family's rows. The arithmetic itself is in point-rewards and growth-points.
 */

const db = withTableDb();
const MIA = "c1a0de00-0c01-4000-8000-0000000000a1";
const OLE = "c1a0de00-0c01-4000-8000-0000000000a2";
/** 100 points are stage 2 by the standard numbers and stage 4 by these. */
const OWN_NUMBERS = [20, 40, 80, 160, 320, 640, 1280];

test.beforeEach(() => {
  const person = (id: string, name: string, created_at: string) => ({ id, family_id: FAMILY, name, is_child: true, color: "#cc3300", deleted_at: null, created_at });
  const spent = (id: string, person_id: string, cost_points: number, status: string) =>
    ({ id, family_id: FAMILY, person_id, reward_id: null, title: "Kino", icon: null, cost_points, status, created_at: "2026-10-02T10:00:00Z" });
  Object.assign(db.tables, {
    people: [person(MIA, "Mia", "2026-01-01"), person(OLE, "Ole", "2026-01-02")],
    creatures: [{ person_id: MIA, family_id: FAMILY, enabled: true, shop_enabled: true, species: "fox", style: "gumdrop", look: {}, grows_with: "points", best_tier: 1, last_seen_tier: 1, created_at: "2026-01-01" }],
    // Mia: 100 earned, 30 and 25 spent, 10 waiting. Ole, without a creature: 40 earned, 15 spent.
    todo_point_totals: [
      { family_id: FAMILY, person_id: MIA, points: 100 }, { family_id: FAMILY, person_id: OLE, points: 40 },
      { family_id: OTHER_FAMILY, person_id: MIA, points: 5000 },
    ],
    point_redemptions: [spent("r1", MIA, 30, "approved"), spent("r2", MIA, 10, "pending"), spent("r3", MIA, 7, "denied"), spent("r4", OLE, 15, "approved")],
    point_purchases: [{ id: "p1", family_id: FAMILY, person_id: MIA, item_id: "cap", cost: 25, created_at: "2026-10-02T10:00:00Z" }],
    settings: [{ family_id: FAMILY, key: "growth_points", value: OWN_NUMBERS }],
    todos: [],
  });
});

test.describe("on the screens", () => {
  let app: AppProbe;
  test.beforeEach(async () => {
    db.elsewhere = (url, init) => {
      const path = new URL(url, "http://localhost").pathname;
      if (path === "/api/pocket-money/accounts") {
        // The creature's columns from before it had a table of its own: whatever they say, nothing reads them.
        const old = { avatar_species: "dragon", avatar_style: "classic", avatar_look: { name: "Alt" }, reward_mode: "money", best_tier: 8, last_seen_tier: 8 };
        const account = { ...old, id: "a1", family_id: FAMILY, person_id: MIA, balance_cents: 0, currency: "EUR", lifetime_saved_cents: 0, weekly_allowance_cents: 0, allowance_interval_days: 7 };
        return Response.json({ accounts: [account] });
      }
      if (path === "/api/time-zone") return Response.json({ server: "Europe/Berlin" });
      if (path === `/api/creatures/${MIA}`) return patchCreature(routeRequest("PATCH", url, init!.body as string), { params: Promise.resolve({ personId: MIA }) });
      if (path === "/api/creatures/growth") return putGrowth(routeRequest("PUT", url, init!.body as string));
      if (path === "/api/rewards/redemptions") return askForReward(routeRequest("POST", url, init!.body as string));
      return Response.json({ goals: [], transactions: [], requests: [] });
    };
    app = await appProbe(db);
  });
  test.afterEach(async () => {
    // A dialog that closes hands the focus back a moment later, and needs the page for it.
    await app.show(null);
    await app.dom.wait(20);
    await app.close();
    // Points and creatures are written by the routes: no screen here writes a table itself.
    expect(db.writes.filter((w) => w.by === "screen")).toEqual([]);
  });

  const all = (selector: string) => [...app.dom.document.querySelectorAll<HTMLElement>(selector)];
  /** The stages drawn; always the fox from the creature's own row, not what the account said once. */
  const tiers = (within = "") => [...new Set(all(`${within} [data-tier]`).map((el) => (el.dataset.species === "fox" ? el.dataset.tier : el.dataset.species)))];
  /** The tables written, and the routes asked to: a repeated write counts once. */
  const written = () => [
    [...new Set(db.writes.map((w) => w.table))],
    [...new Set(db.outside.filter((r) => r.method !== "GET").map((r) => r.url))],
  ];
  const show = async (component: ComponentType, path: string, ready: () => boolean) => {
    await app.show(createElement(component), path);
    await app.until(ready, path);
  };

  test("the tasks page shows what each child can still spend, and the creature at its stage", async () => {
    const page = require("../src/app/todos/page") as typeof import("../src/app/todos/page");
    const points = () => all('[data-testid="todo-child-points"]').map((el) => el.textContent);
    await show(page.default, "/todos", () => points().join().includes("45") && tiers().join() === "4");
    expect(points().map((text) => text!.match(/\d+/)![0])).toEqual(["45", "25"]);
  });

  test("the tasks widget on Home shows the same", async () => {
    const { TasksWidget } = require("../src/components/widgets/tasks-widget") as typeof import("../src/components/widgets/tasks-widget");
    await show(TasksWidget as ComponentType, "/", () => app.text().includes("Mia · ⭐ 45"));
    expect(app.text()).toContain("Ole · ⭐ 25");
  });

  test("a child's profile shows what is free to spend with a creature, and the balance without one", async () => {
    const { FamilyMembers } = require("../src/components/widgets/family-members") as typeof import("../src/components/widgets/family-members");
    const details = (name: string) => en.familyMembers.detailsAria.replace("{name}", name);
    /** Opens a profile; its points once everything is loaded are these. */
    const opened = async (name: string, points: string) => {
      await app.act(() => all(`[aria-label="${details(name)}"]`)[0].click());
      await app.until(() => all('[data-testid="profile-points"]').map((el) => el.textContent!.match(/\d+/)![0]).join() === points, `${name}'s ${points} points`);
    };
    await show(FamilyMembers as ComponentType, "/", () => all(`[aria-label="${details("Mia")}"]`).length === 1);
    // The 10 waiting for a parent are not free.
    await opened("Mia", "35");
    expect(tiers('[data-testid="profile-pet-avatar"]')).toEqual(["4"]);
    // Switched off, it is gone from the profile, and the points are the balance again.
    await app.act(() => {
      db.rows("creatures")[0].enabled = false;
      return app.client.invalidateQueries({ queryKey: ["creatures"] });
    });
    await opened("Mia", "45");
    expect(all('[data-testid="profile-pet-avatar"]')).toEqual([]);
    await opened("Ole", "25");
  });

  test("a profile has a points tile for a child who has points or a task that gives some, and for nobody else", async () => {
    const { FamilyMembers } = require("../src/components/widgets/family-members") as typeof import("../src/components/widgets/family-members");
    const [UDO, IDA, EVA] = ["b1", "b2", "b3"].map((end) => `c1a0de00-0c01-4000-8000-0000000000${end}`);
    const add = (id: string, name: string, is_child: boolean) => db.rows("people").push({ ...db.rows("people")[1], id, name, is_child, created_at: `2026-02-${id.slice(-1)}` });
    const task = (id: string, person_id: string, points: number) => db.rows("todos").push({ id, family_id: FAMILY, person_id, title: id, points, completed: false, created_at: "2026-10-01" });
    add(UDO, "Udo", true);
    task("tidy up", UDO, 5);
    add(IDA, "Ida", true);
    task("read", IDA, 0);
    // Eva is grown up: neither points from before nor a creature left behind show.
    add(EVA, "Eva", false);
    task("cook", EVA, 5);
    db.rows("todo_point_totals").push({ family_id: FAMILY, person_id: EVA, points: 60 });
    db.rows("creatures").push({ ...db.rows("creatures")[0], person_id: EVA });

    await app.show(createElement(FamilyMembers as ComponentType), "/");
    const face = (name: string) => all(`[aria-label="${en.familyMembers.detailsAria.replace("{name}", name)}"]`)[0];
    /** The points in this person's profile, or none. */
    const tile = async (name: string) => {
      await app.until(() => !!face(name), name);
      await app.act(() => face(name).click());
      await app.until(() => all('[role="dialog"] h2').some((el) => el.textContent!.includes(name)), `${name}'s profile`);
      return all('[data-testid="profile-points"]').map((el) => el.textContent!.match(/\d+/)![0]);
    };
    // Everything is loaded once Ole's points and Udo's task are there.
    await tile("Ole");
    await app.until(() => all('[data-testid="profile-points"]').length === 1, "Ole's points");
    await tile("Udo");
    await app.until(() => all('[data-testid="profile-points"]').length === 1, "Udo's task");
    expect(await tile("Udo")).toEqual(["0"]);
    expect(await tile("Ida")).toEqual([]);
    expect(await tile("Eva")).toEqual([]);
    expect(all('[data-testid="profile-pet-avatar"]')).toEqual([]);
  });

  test("the rewards page draws and records the stage, and says what is left to spend", async () => {
    const page = require("../src/app/rewards/page") as typeof import("../src/app/rewards/page");
    await show(page.default, `/rewards?child=${MIA}`, () => db.rows("creatures")[0].last_seen_tier === 4);
    expect(tiers('[data-testid="rewards-creature"]')).toEqual(["4"]);
    // Less the 10 a parent has not answered yet.
    expect(app.text()).toContain("⭐ 35");
    expect(app.text()).toContain("100 earned in total");
    // The stage goes to the creature's own route.
    expect(written()).toEqual([["creatures"], [`/api/creatures/${MIA}`]]);
  });

  test("asking for a reward goes through the route, for that child, from this screen", async () => {
    const { useRequestRedemption } = require("../src/hooks/use-point-rewards") as typeof import("../src/hooks/use-point-rewards");
    const REWARD = "c1a0de00-0c01-4000-8000-0000000000c1";
    db.rpc.request_person_point_redemption = () => ({ ok: true, redemption: { id: "r9", family_id: FAMILY, person_id: OLE, title: "Kino", icon: null, cost_points: 5 } });
    const ask = await app.hook(useRequestRedemption);
    await app.act(() => ask().mutateAsync({ personId: OLE, rewardId: REWARD }));
    expect(db.calls).toEqual([{ name: "request_person_point_redemption", args: { p_family_id: FAMILY, p_person_id: OLE, p_reward_id: REWARD, p_device_id: DEVICE } }]);
    // And the parents hear of it.
    expect(db.rows("scheduled_notifications")).toMatchObject([{ family_id: FAMILY, notification_type: "reward_requested" }]);
  });

  test("the pocket money page draws the stage and records it through the creature's route", async () => {
    const page = require("../src/app/pocket-money/page") as typeof import("../src/app/pocket-money/page");
    await show(page.default, "/pocket-money", () => tiers('[data-testid="pocket-money-page"]').join() === "4" && db.writes.length > 0);
    expect(db.rows("creatures")[0].last_seen_tier).toBe(4);
    expect(written()).toEqual([["creatures"], [`/api/creatures/${MIA}`]]);
  });

  test("the widgets on Home draw the stage", async () => {
    const { PocketMoneyWidget } = require("../src/components/widgets/pocket-money-widget") as typeof import("../src/components/widgets/pocket-money-widget");
    const { CreaturesWidget } = require("../src/components/widgets/creatures-widget") as typeof import("../src/components/widgets/creatures-widget");
    await show(PocketMoneyWidget as ComponentType, "/", () => tiers('[data-testid="pocket-money-widget"]').join() === "4");
    await show(CreaturesWidget, "/", () => tiers('[data-testid="creatures-widget"]').join() === "4");
    expect(all('[data-testid="creature-balance"]').map((el) => el.textContent)).toEqual(["⭐ 45"]);
  });

  test("Settings -> Creatures draws the stage; a growth number is saved as part of the whole list, and only once the family's are in", async () => {
    const page = require("../src/app/settings/creatures/page") as typeof import("../src/app/settings/creatures/page");
    const field = (stage: number) => all(`#growth-${stage}`)[0] as HTMLInputElement;
    const words = en.settings.creatures;
    await app.show(createElement(page.default), "/settings/creatures");
    expect(field(2).disabled).toBe(true);
    await app.until(() => tiers(`[data-testid="creature-card-${MIA}"]`).join() === "4" && !field(2).disabled, "the creature and the numbers");
    expect(app.text()).toContain("45");
    // Where the search in Settings leads.
    const { anchor } = SETTINGS_ENTRIES.find((e) => e.labelKey === "settings.creatures.growthLabel")!;
    expect(all(`#${anchor}[data-setting="${anchor}"]`)).toHaveLength(1);

    const enter = async (stage: number, value: string) => {
      field(stage).value = value;
      await app.act(() => void field(stage).dispatchEvent(new app.dom.window.FocusEvent("focusout", { bubbles: true })));
    };
    await enter(3, "10");
    expect(app.said).toEqual([["error", words.growthInvalid]]);
    expect([field(3).value, db.writes]).toEqual(["40", []]);

    db.rpc.point_person_totals = () => ({ earned: 100 });
    const answer = db.elsewhere;
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    db.elsewhere = async (url, init) => {
      if (init?.method === "PUT") await held;
      return answer(url, init);
    };
    await enter(4, "120");
    // A second change would be built on the old list and undo the first.
    await app.until(() => field(5).disabled, "the other fields to lock");
    release();
    await app.until(() => !field(5).disabled, "the save");
    expect(db.setting("growth_points")).toEqual([20, 40, 120, 160, 320, 640, 1280]);
    // Mia was at stage 4 with her 100 points and stays there.
    expect(db.rows("creatures")[0].best_tier).toBe(4);
    expect(tiers(`[data-testid="creature-card-${MIA}"]`)).toEqual(["4"]);
  });
});

test("the Integration API answers with the family's own stages too", async () => {
  db.rpc.point_person_totals = () => ({ earned: 100, spent: 30, purchased: 25, pending: 10, balance: 45, owed: 0 });
  const token = db.token(["family:read"]);
  const rewards = await (await listRewards(routeRequest("GET", "/api/integration/v1/rewards", undefined, { token }))).json();
  expect(rewards.children).toMatchObject([{ person_id: MIA, points: { balance: 45, available: 35 }, creature: { stage: 4, next_stage: { stage: 5, at: 160 } } }]);
  const week = await (await weekSummary(routeRequest("GET", "/api/integration/v1/week-summary", undefined, { token }))).json();
  expect(week.creatures).toMatchObject([{ person_id: MIA, to_stage: 4 }]);
});
