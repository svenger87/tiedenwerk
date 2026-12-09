import { expect, test, type Locator, type Page } from "@playwright/test";
import { execFileSync } from "child_process";
import { establishSession } from "./session";
import { acquireWholeDatabase, dbContainer, releaseWholeDatabase } from "./whole-database";

/**
 * The Notes board as a household uses it: a plain grid that reads in rows and
 * that WebKit paints whole, a sheet to write, draw and edit in (with Speichern
 * on screen on a phone, and a question before unsaved words are thrown away),
 * the one note on the wall marked as such, delete that asks and then undoes,
 * and the wall's ✕ that says what comes next and undoes too.
 * notes-board.spec.ts holds the rules a browser cannot see. Needs FAMILY_CODE
 * and a running stack.
 */
const familyCode = process.env.FAMILY_CODE;
test.skip(!familyCode, "Set FAMILY_CODE for the local stack");
test.describe.configure({ mode: "serial" });
const DEVICE = "notes-page-ui";

function psql(sql: string): string {
  return execFileSync(
    "docker",
    ["exec", "-i", dbContainer(), "psql", "-U", "postgres", "-d", "postgres", "-tA", "-q", "-c", sql],
    { encoding: "utf8" },
  ).trim();
}
const q = (s: string) => `'${s.replace(/'/g, "''")}'`;

let familyId = "";
let prefix = "";
test.beforeEach(async ({}, testInfo) => {
  await acquireWholeDatabase();
  familyId = psql(`SELECT id FROM families WHERE join_code = ${q(familyCode!)}`);
  prefix = `UI ${testInfo.project.name} ${Date.now()}`;
});
test.afterEach(() => {
  try {
    psql(`SELECT set_config('kinboard.hard_delete', 'on', false);
          DELETE FROM notes WHERE family_id = ${q(familyId)} AND content LIKE ${q(`${prefix}%`)};`);
  } finally {
    releaseWholeDatabase();
  }
});
test.afterAll(async () => {
  await acquireWholeDatabase();
  try {
    psql(`DELETE FROM devices WHERE hardware_id LIKE 'e2e-${DEVICE}%'`);
  } finally {
    releaseWholeDatabase();
  }
});

/** Insert a typed note; `minutes` ahead of now keeps it newer than anything already there. */
function addNote(content: string, { pinned = false, minutes = 1 } = {}) {
  psql(`INSERT INTO notes (family_id, content, pinned, created_at, updated_at)
        VALUES (${q(familyId)}, ${q(content)}, ${pinned}, now() + interval '${minutes} minutes', now() + interval '${minutes} minutes')`);
}

async function open(page: Page, path = "/notes") {
  await establishSession(page, familyCode!, DEVICE);
  await page.goto(path, { waitUntil: "domcontentloaded" });
  // The app replaces the URL once ~2 s after a load; WebKit collides with a
  // quick next navigation otherwise (CLAUDE.md, #378).
  await page.waitForTimeout(2500);
}

function card(page: Page, text: string): Locator {
  return page.getByTestId("note-card").filter({ hasText: text });
}

/** A card's tap opens its sheet. Retried: under `next dev` a first tap can land on a page being remounted. */
async function openSheet(page: Page, opener: Locator): Promise<Locator> {
  const sheet = page.getByTestId("note-sheet");
  await expect(opener).toBeVisible({ timeout: 30_000 });
  await expect(async () => {
    if (!(await sheet.isVisible())) await opener.click({ timeout: 2_000 });
    await expect(sheet).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  return sheet;
}

test("the board reads in rows, newest first, and every card is painted", async ({ page }) => {
  for (let i = 1; i <= 4; i++) addNote(`${prefix} n${i}`, { minutes: i });
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  await expect(card(page, `${prefix} n4`)).toBeVisible({ timeout: 30_000 });

  // The DOM order is the reading order: left to right, then the next row.
  const boxes = await page.getByTestId("note-card").evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      return { top: Math.round(r.top), left: Math.round(r.left) };
    }),
  );
  for (let i = 1; i < boxes.length; i++) {
    const [a, b] = [boxes[i - 1], boxes[i]];
    expect(b.top > a.top || (b.top === a.top && b.left > a.left), `card ${i} after card ${i - 1}`).toBe(true);
  }
  // Three columns at 1440 px: the first row holds three cards.
  expect(boxes.filter((b) => b.top === boxes[0].top)).toHaveLength(3);
  // Newest first among the unpinned: n4, n3, n2, n1 in that order.
  const texts = await page.getByTestId("note-card").allTextContents();
  const mine = texts.map((t) => t.match(new RegExp(`${prefix} (n\\d)`))?.[1]).filter(Boolean);
  expect(mine).toEqual(["n4", "n3", "n2", "n1"]);

  // Painted, not just laid out: WebKit drew the cards of the 2nd and 3rd
  // column of a CSS-columns board with rotated cards nowhere. A card's
  // pixels must change when it is hidden.
  const cards = page.getByTestId("note-card");
  const count = await cards.count();
  for (let i = 0; i < count; i++) {
    const c = cards.nth(i);
    await c.scrollIntoViewIfNeeded();
    const box = (await c.boundingBox())!;
    const clip = { x: box.x, y: box.y, width: Math.min(box.width, 200), height: Math.min(box.height, 80) };
    const shown = await page.screenshot({ clip, animations: "disabled" });
    await c.evaluate((el) => ((el as HTMLElement).style.visibility = "hidden"));
    const hidden = await page.screenshot({ clip, animations: "disabled" });
    await c.evaluate((el) => ((el as HTMLElement).style.visibility = ""));
    expect(shown.equals(hidden), `card ${i} is painted`).toBe(false);
  }
});

test("a long word or link stays inside its card", async ({ page }) => {
  addNote(`${prefix} Donaudampfschifffahrtsgesellschaftskapitänsmützenaufbewahrungsschrankschlüssel https://www.example.com/rezepte/123456789/Apfelkuchen-vom-Blech-mit-Streuseln-und-Vanillepudding.html`);
  await open(page);
  const c = card(page, prefix);
  await expect(c).toBeVisible({ timeout: 30_000 });
  const overflow = await c.evaluate((el) => {
    const p = el.querySelector("p")!;
    return p.scrollWidth - p.clientWidth;
  });
  expect(overflow).toBeLessThanOrEqual(1);
});

test("the note on the wall is marked, and only that one", async ({ page }) => {
  addNote(`${prefix} older pinned`, { pinned: true, minutes: 1 });
  addNote(`${prefix} wall`, { pinned: true, minutes: 2 });
  await open(page);
  await expect(card(page, `${prefix} wall`)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("note-on-wall")).toHaveCount(1);
  await expect(card(page, `${prefix} wall`).getByTestId("note-on-wall")).toBeVisible();
  await expect(card(page, `${prefix} older pinned`).getByTestId("note-pinned")).toBeVisible();
  // The wall's note stands first.
  await expect(page.getByTestId("note-card").first()).toContainText(`${prefix} wall`);
});

test("write a note in the sheet; Speichern is on screen, and closing with words asks first", async ({ page }) => {
  await open(page);
  await expect(page.getByTestId("notes-summary")).toBeVisible({ timeout: 30_000 });
  const viewport = page.viewportSize()!;
  // The header's button on a wide screen, the floating one on a phone: whichever shows.
  const opener = page.getByRole("button", { name: /^(Neue Notiz|New note|Nouvelle note|新便签)$/ }).locator("visible=true").first();
  const sheet = await openSheet(page, opener);
  const text = sheet.getByRole("textbox");
  await text.fill(`${prefix} Milch`);

  // Escape with words in it asks first; "Weiter bearbeiten" keeps them.
  await page.keyboard.press("Escape");
  const ask = page.getByRole("alertdialog");
  await expect(ask).toBeVisible();
  await ask.getByRole("button").first().click();
  await expect(sheet).toBeVisible();
  await expect(text).toHaveValue(`${prefix} Milch`);

  const save = sheet.getByTestId("note-sheet-save");
  const box = (await save.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
  await save.click();
  await expect(sheet).toBeHidden({ timeout: 15_000 });
  await expect(card(page, `${prefix} Milch`)).toBeVisible({ timeout: 15_000 });
  expect(psql(`SELECT count(*) FROM notes WHERE family_id = ${q(familyId)} AND content = ${q(`${prefix} Milch`)} AND deleted_at IS NULL`)).toBe("1");
});

test("delete asks first, then the toast's undo brings the note back", async ({ page }) => {
  addNote(`${prefix} delete me`);
  await open(page);
  const sheet = await openSheet(page, card(page, `${prefix} delete me`));
  await sheet.getByRole("button", { name: /Notiz löschen|Delete note|Supprimer la note|删除便签/ }).click();
  const ask = page.getByRole("alertdialog");
  await expect(ask).toBeVisible();
  await ask.getByRole("button").last().click();
  await expect(card(page, `${prefix} delete me`)).toHaveCount(0, { timeout: 15_000 });
  const undo = page.getByRole("button", { name: /^(Rückgängig|Undo|Annuler|撤销)$/ });
  await expect(undo).toBeVisible();
  await undo.click();
  await expect(card(page, `${prefix} delete me`)).toBeVisible({ timeout: 15_000 });
  expect(psql(`SELECT deleted_at IS NULL FROM notes WHERE content = ${q(`${prefix} delete me`)}`)).toBe("t");
});

test("the wall's ✕ takes the note down, names the next one, and undoes", async ({ page }) => {
  // Stamped just before now, not ahead of it: the undo's re-pin stamps the
  // note with now(), and must come out newest again.
  addNote(`${prefix} next up`, { pinned: true, minutes: -2 });
  addNote(`${prefix} on the wall`, { pinned: true, minutes: -1 });
  await open(page, "/");
  const dismiss = page.getByTestId("pinned-note-dismiss");
  await expect(dismiss).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("a[href='/notes']").filter({ hasText: `${prefix} on the wall` })).toBeVisible();
  const pinned = () => psql(`SELECT pinned FROM notes WHERE content = ${q(`${prefix} on the wall`)}`);
  // Retried: under `next dev` Home is still settling, and in WebKit a first tap can land on a page being remounted.
  await expect(async () => {
    if (pinned() === "t") await dismiss.click({ timeout: 2_000 });
    expect(pinned()).toBe("f");
  }).toPass({ timeout: 30_000 });
  const toastEl = page.locator("[data-sonner-toast]").filter({ hasText: `${prefix} next up` });
  await expect(toastEl).toBeVisible({ timeout: 15_000 });
  await toastEl.getByRole("button").click();
  await expect.poll(pinned).toBe("t");
  await expect(page.locator("a[href='/notes']").filter({ hasText: `${prefix} on the wall` })).toBeVisible({ timeout: 15_000 });
});
