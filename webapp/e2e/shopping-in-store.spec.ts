import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { act, createElement, useRef } from "react";
import { domRender, type DomRender } from "./helpers/dom-render";
import type { OfflineShoppingItem } from "../src/hooks/use-offline-shopping";
import { SETTLE_MS, useSettledList } from "../src/components/shopping/in-store/use-settled-list";
import { SHOPPING_PHOTO_CACHE } from "../src/lib/shopping-photos";
import { useFamilyStore } from "../src/stores/family-store";

/**
 * The list in the shop: what stands still while somebody ticks, and the photos
 * the service worker keeps for a shop without a network.
 */
const item = (id: string, checked = false) => ({ id, name: id, checked }) as OfflineShoppingItem;

function List({ items }: { items: OfflineShoppingItem[] }) {
  const ref = useRef<HTMLUListElement>(null);
  const { rows, hold } = useSettledList(items, ref);
  // eslint-disable-next-line react-hooks/refs -- createElement hands the ref on, it does not read it
  return createElement("ul", { ref, onClick: hold }, rows.map((row) =>
    createElement("li", { key: row.item.id }, `${row.item.id}${row.gone ? "-" : row.done ? "x" : ""}`)));
}
const shown = (dom: DomRender) => [...dom.document.querySelectorAll("li")].map((li) => li.textContent).join(" ");

test("rows keep their place while somebody ticks, and close up once it is quiet", async () => {
  const dom = await domRender();
  try {
    await dom.render(createElement(List, { items: [item("a"), item("b"), item("c")] }));
    expect(shown(dom)).toBe("a b c");
    await act(async () => dom.document.querySelector("ul")!.click());
    // Ticked here; deleted and added by somebody else.
    await dom.render(createElement(List, { items: [item("new"), item("a"), item("b", true)] }));
    expect(shown(dom)).toBe("a bx c-");

    // A finger on the screen keeps it that way for as long as it stays.
    await dom.wait(SETTLE_MS - 1_000);
    dom.window.dispatchEvent(new dom.window.Event("pointerdown"));
    await dom.wait(SETTLE_MS);
    expect(shown(dom)).toBe("a bx c-");
    dom.window.dispatchEvent(new dom.window.Event("pointerup"));
    await dom.wait(SETTLE_MS - 1_000);
    expect(shown(dom)).toBe("a bx c-");
    await dom.wait(1_200);
    expect(shown(dom)).toBe("new a");
  } finally {
    dom.close();
  }
});

const ORIGIN = "https://tiedenwerk.example";
const PHOTOS = "/storage/v1/object/public/shopping-images/";

/** public/sw.js with a cache storage that remembers, in the order things were stored. */
function worker() {
  const handlers: Record<string, (event: unknown) => void> = {};
  const stores = new Map<string, Map<string, unknown>>();
  const net = { online: true, size: 1_000 };
  const open = (name: string) => {
    const kept = stores.get(name) ?? new Map<string, unknown>();
    stores.set(name, kept);
    return {
      match: async (r: { url: string }) => kept.get(r.url),
      put: async (r: { url: string }, response: unknown) => {
        kept.delete(r.url);
        kept.set(r.url, response);
      },
      keys: async () => [...kept.keys()].map((url) => ({ url })),
      delete: async (r: { url: string }) => kept.delete(r.url),
      addAll: async () => {},
    };
  };
  const response = () => ({ ok: true, clone: response, blob: async () => ({ size: net.size }) });
  vm.runInNewContext(readFileSync("public/sw.js", "utf8"), {
    self: { addEventListener: (t: string, h: (e: unknown) => void) => (handlers[t] = h), clients: { claim: async () => {} } },
    location: { origin: ORIGIN },
    caches: {
      open: async (name: string) => open(name),
      keys: async () => [...stores.keys()],
      delete: async (name: string) => stores.delete(name),
      match: async (r: { url: string }) => [...stores.values()].map((kept) => kept.get(r.url)).find(Boolean),
    },
    fetch: async () => {
      if (!net.online) throw new TypeError("offline");
      return response();
    },
    console: { log() {}, error() {} }, URL, Promise, setTimeout, clearTimeout,
  });
  async function fire(type: string, event: object): Promise<unknown> {
    const waits: Promise<unknown>[] = [];
    let answer: Promise<unknown> | undefined;
    handlers[type]({ ...event, waitUntil: (p: Promise<unknown>) => waits.push(p), respondWith: (p: Promise<unknown>) => (answer = p) });
    const result = await answer;
    for (const wait of waits) await wait;
    return result;
  }
  const load = (path: string) => fire("fetch", { request: { url: ORIGIN + path, mode: "no-cors", destination: "image" } });
  return { net, stores, load, activate: () => fire("activate", {}) };
}

test("a photo loaded once shows without a network, also after an update of the app", async () => {
  const sw = worker();
  await sw.load(`${PHOTOS}milk.webp`);
  sw.stores.set("tiedenwerk-older-build", new Map());
  await sw.activate();
  expect([...sw.stores.keys()]).toEqual([SHOPPING_PHOTO_CACHE]);
  sw.net.online = false;
  expect(await sw.load(`${PHOTOS}milk.webp`)).toMatchObject({ ok: true });
  await expect(sw.load(`${PHOTOS}bread.webp`)).rejects.toThrow("offline");
});

test("a hundred photos are kept, the ones not seen for longest go, and a huge one is not kept", async () => {
  const sw = worker();
  for (let i = 0; i < 100; i++) await sw.load(`${PHOTOS}${i}.webp`);
  await sw.load(`${PHOTOS}0.webp`); // seen again
  await sw.load(`${PHOTOS}100.webp`);
  const kept = [...sw.stores.get(SHOPPING_PHOTO_CACHE)!.keys()];
  expect(kept).toHaveLength(100);
  expect(kept).toContain(`${ORIGIN}${PHOTOS}0.webp`);
  expect(kept).not.toContain(`${ORIGIN}${PHOTOS}1.webp`);
  sw.net.size = 5_000_000;
  await sw.load(`${PHOTOS}huge.webp`);
  expect(sw.stores.get(SHOPPING_PHOTO_CACHE)!.has(`${ORIGIN}${PHOTOS}huge.webp`)).toBe(false);
});

test("signing out takes the photos off the device", () => {
  const deleted: string[] = [];
  const had = Object.getOwnPropertyDescriptor(globalThis, "caches");
  Object.defineProperty(globalThis, "caches", { configurable: true, value: { delete: async (name: string) => deleted.push(name) } });
  try {
    useFamilyStore.getState().clearSession();
    expect(deleted).toEqual([SHOPPING_PHOTO_CACHE]);
  } finally {
    if (had) Object.defineProperty(globalThis, "caches", had);
    else delete (globalThis as { caches?: unknown }).caches;
  }
});
