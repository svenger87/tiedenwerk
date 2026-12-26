import { test, expect } from "@playwright/test";
import { act, createElement, useState, type ComponentProps } from "react";
import { NextIntlClientProvider } from "next-intl";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import en from "../messages/en.json";
import { domRender, type DomRender } from "./helpers/dom-render";
import { useFamilyStore } from "../src/stores/family-store";
import type { RecipeFormValues } from "../src/lib/recipe-edit";

/*
  Choosing a picture inside the recipe form (components/recipe-image-picker.tsx)
  must not save the recipe: a button without a type submits the form around it.
  Search, retry, a result, removing and the camera each leave the recipe
  unsaved; only the form's own save button submits.
*/

const p = en.components.recipeImagePicker;
const intlProps: Omit<ComponentProps<typeof NextIntlClientProvider>, "children"> = { locale: "en", messages: en, timeZone: "UTC" };
const intl = intlProps as ComponentProps<typeof NextIntlClientProvider>;
const PICTURE = "https://pictures.example/cake.jpg";

let dom: DomRender;
let client: QueryClient;
let submits: number;
let searches: number;
let searchOk: boolean;
let realFetch: typeof fetch;

test.beforeEach(async () => {
  submits = 0;
  searches = 0;
  searchOk = true;
  realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (!String(input).startsWith("/api/images/search")) return Response.json([]);
    searches++;
    return searchOk
      ? Response.json({ results: [{ url: PICTURE, thumbnail: PICTURE, title: "Cake", source: "example" }] })
      : new Response("", { status: 502 });
  }) as typeof fetch;

  dom = await domRender();
  Object.defineProperty(dom.window.navigator, "mediaDevices", {
    configurable: true,
    value: {
      enumerateDevices: async () => [{ kind: "videoinput" }],
      getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }),
    },
  });
  dom.window.HTMLMediaElement.prototype.play = async () => {};
  dom.window.HTMLCanvasElement.prototype.getContext = (() => null) as never;

  // Loaded only now, with a document in place.
  const { RecipeForm } = require("../src/components/recipes/recipe-form") as typeof import("../src/components/recipes/recipe-form");
  const { emptyRecipeForm } = require("../src/lib/recipe-edit") as typeof import("../src/lib/recipe-edit");
  function Page() {
    const [values, setValues] = useState<RecipeFormValues>({ ...emptyRecipeForm(), title: "Cake" });
    return createElement(RecipeForm, {
      values,
      onChange: setValues,
      onSubmit: () => void submits++,
      submitting: false,
      submitLabel: "Save recipe",
    });
  }
  useFamilyStore.setState({ family: null });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await dom.render(
    createElement(NextIntlClientProvider, intl, createElement(QueryClientProvider, { client }, createElement(Page)))
  );
  await press(en.recipes.form.addImage);
});

test.afterEach(() => {
  client.clear();
  dom.close();
  globalThis.fetch = realFetch;
});

/** The button that shows or is labelled `name`. */
function button(name: string): HTMLButtonElement {
  const found = [...dom.document.querySelectorAll("button")].find(
    (b) => b.getAttribute("aria-label") === name || b.textContent?.trim() === name || b.querySelector("img")?.alt === name
  );
  if (!found) throw new Error(`no button "${name}"`);
  return found;
}

async function press(name: string) {
  await act(async () => button(name).click());
  await dom.wait(400); // the picker fades one state out before the next comes in
}

/** The magnifier; the tab beside it carries the same words, as its text. */
const magnifier = () => dom.document.querySelector<HTMLButtonElement>(`button[aria-label="${p.tabSearch}"]`)!;

async function search() {
  await act(async () => magnifier().click());
  await dom.wait(400);
}

test("searching, picking a result and removing it leave the recipe unsaved", async () => {
  await search();
  expect(searches).toBe(1);
  expect(submits, "after the search").toBe(0);

  await press("Cake");
  expect(dom.document.querySelector(`img[alt="${p.imageAlt}"]`)?.getAttribute("src")).toBe(PICTURE);
  expect(submits, "after picking a picture").toBe(0);

  await press(p.removeAria);
  expect(dom.document.querySelector(`img[alt="${p.imageAlt}"]`)).toBeNull();
  expect(submits, "after removing the picture").toBe(0);

  await press("Save recipe");
  expect(submits, "the form's own button still saves").toBe(1);
});

test("retrying a failed search leaves the recipe unsaved", async () => {
  searchOk = false;
  await search();
  submits = 0;
  await press(p.searchRetry);
  expect(searches).toBe(2);
  expect(submits).toBe(0);
});

test("Enter in the search field searches and does not submit, also with nothing typed", async () => {
  const field = dom.document.querySelector<HTMLInputElement>(`input[placeholder="${p.searchPlaceholder}"]`)!;
  // Submitting is what a browser does with an Enter nobody prevented; jsdom does not play that part.
  const enter = async () => {
    const event = new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    await act(async () => void field.dispatchEvent(event));
    await dom.wait(400);
    return event.defaultPrevented;
  };
  expect(await enter()).toBe(true);
  expect(searches).toBe(1);
  await dom.type(field, "");
  expect(await enter()).toBe(true);
  expect(searches).toBe(1);
});

test("starting, using and closing the camera leave the recipe unsaved", async () => {
  const tab = [...dom.document.querySelectorAll<HTMLElement>('[role="tab"]')].find((el) => el.textContent === p.tabCamera)!;
  await act(async () => void tab.dispatchEvent(new dom.window.MouseEvent("mousedown", { bubbles: true, button: 0 })));
  await press(p.cameraStart);
  expect(submits, "after starting the camera").toBe(0);
  await press(p.cameraCapture);
  expect(submits, "after taking a photo").toBe(0);
  await press(p.cameraCancel);
  expect(button(p.cameraStart)).toBeTruthy();
  expect(submits, "after closing the camera").toBe(0);
});
