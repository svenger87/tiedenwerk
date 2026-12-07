import { test, expect } from "@playwright/test";
import { act, createElement, type ComponentProps, type ReactNode } from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";
import de from "../messages/de.json";
import fr from "../messages/fr.json";
import zh from "../messages/zh.json";
import { domRender, type DomRender } from "./helpers/dom-render";

/*
  SortableList: the settings list of devices (one per room) and of
  favourites, put in order by dragging a grip. Rendered for real in jsdom and
  driven by the keyboard the way someone without a mouse would: focus the
  grip, Space to pick up, an arrow to move, Space to drop.

  jsdom lays nothing out, and dnd-kit's keyboard moves by where the rows are,
  so each row is given a rect here from its place in its list (60 px apart).

  What it must get right: the grip is a 44 px button named for the device; a
  drop hands over the whole new order of that list and nothing from any other
  list; what is happening is said out loud, in the household's language; and
  the settings page wires each room, the room-less group and the favourites to
  the one reorder call the server accepts for each.
*/

type Sortable = typeof import("../src/components/catalogue/sortable-list");
type Item = { id: string; name: string };

const ROW = 60;

test.describe("SortableList", () => {
  let dom: DomRender;
  let mod: Sortable;

  test.beforeEach(async () => {
    dom = await domRender();
    const win = dom.window;
    // Each row sits ROW px below the one before it in its own list.
    win.Element.prototype.getBoundingClientRect = function (this: Element) {
      const row = this.closest("[data-sortable-item]");
      if (!row) return new win.DOMRect(0, 0, 0, 0);
      const rows = Array.from(row.parentElement!.querySelectorAll(":scope > [data-sortable-item]"));
      return new win.DOMRect(0, rows.indexOf(row) * ROW, 300, ROW - 10);
    };
    win.Element.prototype.scrollIntoView = () => {};
    for (const key of Object.keys(require.cache)) {
      if (/[\\/]@dnd-kit[\\/]|[\\/]src[\\/](components|hooks)[\\/]/.test(key)) delete require.cache[key];
    }
    mod = require("../src/components/catalogue/sortable-list") as Sortable;
  });

  test.afterEach(async () => {
    await dom.render(null);
    dom.close();
  });

  const items = (...names: string[]): Item[] => names.map((n) => ({ id: n.toLowerCase(), name: n }));

  const list = (
    label: string,
    rows: Item[],
    onReorder: (ids: string[]) => void | Promise<unknown>,
  ): ReactNode =>
    createElement(mod.SortableList<Item>, {
      key: label,
      label,
      items: rows,
      itemName: (item: Item) => item.name,
      onReorder,
      renderItem: (item: Item, handle: ReactNode) =>
        createElement("div", { "data-row": item.id }, createElement("span", null, item.name), handle),
    });

  const render = (node: ReactNode, messages: typeof en = en) =>
    dom.render(
      createElement(
        NextIntlClientProvider,
        { locale: messages === en ? "en" : "de", messages, timeZone: "UTC", children: node } as ComponentProps<
          typeof NextIntlClientProvider
        >,
      ),
    );

  /** A row's grip, named for the row and the list it is in: a favourite is in two. */
  const grip = (name: string, list: string, messages: typeof en = en) => {
    const label = messages.catalogue.reorder.move.replace("{name}", name).replace("{list}", list);
    const el = dom.document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    if (!el) throw new Error(`no grip named "${label}"`);
    return el;
  };

  const key = async (target: EventTarget, code: string, keyName: string) => {
    await act(async () => {
      target.dispatchEvent(new dom.window.KeyboardEvent("keydown", { code, key: keyName, bubbles: true }));
    });
    // The keyboard sensor listens on the document a tick after it starts.
    await dom.wait(20);
  };

  const liveRegion = () =>
    Array.from(dom.document.querySelectorAll('[role="status"][aria-live]'))
      .map((el) => el.textContent ?? "")
      .join(" ");

  test("each grip is a 44 px button named for its device", async () => {
    await render(list("Kitchen", items("Alpha", "Beta"), () => {}));
    const g = grip("Alpha", "Kitchen");
    expect(g.tagName).toBe("BUTTON");
    expect(g.getAttribute("type")).toBe("button");
    expect(g.className).toMatch(/\bsize-11\b/);
    // Without touch-none a finger's move scrolls the page and the drag is cancelled.
    expect(g.className).toMatch(/\btouch-none\b/);
  });

  test("the same device in two lists has a grip for each, and each says which list", async () => {
    await render([
      list("Favourites", items("Alpha"), () => {}),
      list("Kitchen", items("Alpha", "Beta"), () => {}),
    ]);
    expect(grip("Alpha", "Favourites")).not.toBe(grip("Alpha", "Kitchen"));
    for (const [locale, messages] of Object.entries({ en, de, fr, zh })) {
      expect(messages.catalogue.reorder.move, locale).toContain("{name}");
      expect(messages.catalogue.reorder.move, locale).toContain("{list}");
    }
  });

  test("Space, ArrowDown, Space moves a row down one and hands over the list's whole new order", async () => {
    const calls: string[][] = [];
    await render(list("Kitchen", items("Alpha", "Beta", "Gamma"), (ids) => void calls.push(ids)));
    const g = grip("Alpha", "Kitchen");
    g.focus();
    await key(g, "Space", " ");
    await key(g, "ArrowDown", "ArrowDown");
    await key(g, "Space", " ");
    expect(calls).toEqual([["beta", "alpha", "gamma"]]);
  });

  test("a move in one list sends that list's ids only, and the other list hears nothing", async () => {
    const kitchen: string[][] = [];
    const hall: string[][] = [];
    await render([
      list("Kitchen", items("Alpha", "Beta", "Gamma"), (ids) => void kitchen.push(ids)),
      list("Hall", items("Delta", "Epsilon"), (ids) => void hall.push(ids)),
    ]);
    const g = grip("Gamma", "Kitchen");
    g.focus();
    await key(g, "Space", " ");
    await key(g, "ArrowUp", "ArrowUp");
    await key(g, "Space", " ");
    expect(kitchen).toEqual([["alpha", "gamma", "beta"]]);
    expect(hall).toEqual([]);
  });

  test("Escape puts it back and sends nothing", async () => {
    const calls: string[][] = [];
    await render(list("Kitchen", items("Alpha", "Beta"), (ids) => void calls.push(ids)));
    const g = grip("Alpha", "Kitchen");
    g.focus();
    await key(g, "Space", " ");
    await key(g, "ArrowDown", "ArrowDown");
    await key(g, "Escape", "Escape");
    expect(calls).toEqual([]);
  });

  test("a drop where it began sends nothing", async () => {
    const calls: string[][] = [];
    await render(list("Kitchen", items("Alpha", "Beta"), (ids) => void calls.push(ids)));
    const g = grip("Alpha", "Kitchen");
    g.focus();
    await key(g, "Space", " ");
    await key(g, "Space", " ");
    expect(calls).toEqual([]);
  });

  test("the row stays where it was dropped while the save is on its way", async () => {
    let settle!: () => void;
    await render(
      list("Kitchen", items("Alpha", "Beta", "Gamma"), () => new Promise<void>((r) => (settle = r))),
    );
    const g = grip("Alpha", "Kitchen");
    g.focus();
    await key(g, "Space", " ");
    await key(g, "ArrowDown", "ArrowDown");
    await key(g, "Space", " ");
    const order = () => Array.from(dom.document.querySelectorAll("[data-row]")).map((el) => el.getAttribute("data-row"));
    expect(order()).toEqual(["beta", "alpha", "gamma"]);
    // The parent's list (here unchanged, as after a refused save) is what shows once it is answered.
    await act(async () => settle());
    await dom.wait(10);
    expect(order()).toEqual(["alpha", "beta", "gamma"]);
  });

  test("picking up and dropping is announced, in the household's language", async () => {
    await render(list("Küche", items("Alpha", "Beta"), () => {}), de as unknown as typeof en);
    const g = grip("Alpha", "Küche", de as unknown as typeof en);
    g.focus();
    await key(g, "Space", " ");
    const r = de.catalogue.reorder;
    expect(liveRegion()).toContain(
      r.pickedUp.replace("{name}", "Alpha").replace("{position}", "1").replace("{count}", "2"),
    );
    await key(g, "ArrowDown", "ArrowDown");
    await key(g, "Space", " ");
    expect(liveRegion()).toContain(
      r.dropped.replace("{name}", "Alpha").replace("{position}", "2").replace("{count}", "2"),
    );
  });
});

test.describe("the catalogue settings page", () => {
  const page = readFileSync(join(__dirname, "..", "src", "app", "settings", "catalogue", "page.tsx"), "utf8");

  test("each room's list, the room-less group and the favourites are sortable lists", () => {
    expect(page).toMatch(/from "@\/components\/catalogue\/sortable-list"/);
    // Rooms and the room-less group share one per-group renderer.
    expect(page).toMatch(/reorder\.mutateAsync\(\{ list, ids \}\)/);
    expect(page).toMatch(/onReorder=\{\(ids\) => handleReorder\("devices", ids\)\}/);
    expect(page).toMatch(/onReorder=\{\(ids\) => handleReorder\("favourites", ids\)\}/);
    expect((page.match(/<SortableList/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });

  test("favourites are listed by their own position, and a failed reorder says so", () => {
    // The room screen's own ordering rule (lib/ha/room-rows.ts), not a copy of it.
    expect(page).toMatch(/favouritesOf\(catalogue\)/);
    expect(page).toMatch(/useReorderCatalogue\(\)/);
    expect(page).toMatch(/toast\.error\(t\("reorder\.failed"\)\)/);
  });

  test("a row under its room's heading does not name the room again; a favourite's room line wraps rather than cuts", () => {
    // In a room's list the heading names the room; the row says only its own state.
    expect(page).toMatch(/renderItem=\{\(item, handle\) => deviceRow\(item, null, handle\)\}/);
    // Under Favourites the room is said, and on a phone it wraps with the
    // badge dropping below it, instead of "Küc…" beside the badge.
    expect(page).toMatch(/renderItem=\{\(item, handle\) => deviceRow\(item, favouriteRoomLabel\(item\), handle\)\}/);
    expect(page).toMatch(/data-room-line[\s\S]{0,80}?\bflex-wrap\b/);
    expect(page).not.toMatch(/<div className="min-w-0 truncate">\{roomLabel\}<\/div>/);
  });
});
