import { expect, test, type Locator, type Page, type Request } from "@playwright/test";
import de from "../messages/de.json";
import { psql, sqlText } from "./helpers/assistant-connect";
import { createOwnFamily, deleteOwnFamilies, type OwnFamily } from "./helpers/own-family";
import { establishSession } from "./session";

/**
 * Settings → Notifications, the mail part: a person's address and choices,
 * the family's mail server, and what is said when the server refuses. All but
 * the last test answer /api/notifications/email-settings themselves and count
 * what was asked; the last one goes through the real route and the database.
 * In a family of its own, removed afterwards. No mail leaves: the real route
 * is only given a host that cannot exist (.invalid).
 *
 * MAIL_SETTINGS_SHOTS=<dir> saves a picture of each state, in both themes and sizes.
 */
test.skip(!process.env.FAMILY_CODE, "needs FAMILY_CODE and a running stack");
test.use({ serviceWorkers: "block", locale: "de-DE", viewport: { width: 390, height: 844 } });
test.describe.configure({ mode: "default", timeout: 180_000 });

const SHOTS = process.env.MAIL_SETTINGS_SHOTS;
const BASE = process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:3000";
const t = de.settings.notifications;

let family: OwnFamily;
let prefix = "";
test.beforeAll(({}, info) => {
  prefix = `e2e-mail-settings-${info.project.name}-`;
  family = createOwnFamily(prefix);
});
test.afterAll(() => { if (prefix) deleteOwnFamilies(prefix); });

const PERSON = {
  id: "c1a0de00-7ab1-4000-8000-0000000000b1", name: "Mira", email: null as string | null, email_notifications_enabled: false,
  email_shopping_collaborative: true, email_todo_collaborative: true, email_todo_reminders: true, email_calendar_reminders: true,
  email_birthday_reminders: true, email_meal_prep_reminders: true, email_reward_requests: true,
};
const NO_SERVER = { configured: false, locked: false, host: "", port: 587, username: "", fromAddress: "", fromName: "Tiedenwerk", passwordConfigured: false };
const SERVER = { configured: true, locked: false, host: "smtp.example.com", port: 587, username: "familie@example.com", fromAddress: "familie@example.com", fromName: "Zuhause", passwordConfigured: true };

type Asked = { method: string; body: any };
type Answer = { status: number; json: unknown } | null;

/** Stands in for the route. `refuse` may answer a request with an error; otherwise what was sent is kept, as the route does. */
async function standIn(page: Page, state: { person: typeof PERSON | null; smtp: typeof NO_SERVER }, refuse: (asked: Asked) => Answer = () => null) {
  const asked: Asked[] = [];
  const read = (request: Request) => (request.postData() ? request.postDataJSON() : null);
  await page.route("**/api/notifications/email-settings", async (route) => {
    const one = { method: route.request().method(), body: read(route.request()) };
    asked.push(one);
    const refused = refuse(one);
    if (refused) return route.fulfill(refused);
    if (one.method === "POST") return route.fulfill({ json: { sent: true } });
    if (one.method === "DELETE") state.smtp = NO_SERVER;
    if (one.body?.person && state.person) state.person = { ...state.person, ...one.body.person };
    if (one.body?.smtp) {
      const { password: _, ...server } = one.body.smtp;
      state.smtp = { ...server, configured: true, locked: false, passwordConfigured: true };
    }
    return route.fulfill({ json: state });
  });
  return { sent: (method: string) => asked.filter((a) => a.method === method) };
}
const refusal = (status: number, error: string): Answer => ({ status, json: { error } });

async function open(page: Page) {
  await establishSession(page, family.joinCode, "claude-mail-settings");
  await page.context().addCookies([{ name: "NEXT_LOCALE", value: "de", url: BASE }]);
  for (let attempt = 0; ; attempt++) {
    try {
      await page.goto("/settings/notifications", { waitUntil: "domcontentloaded" });
      break;
    } catch (err) {
      // The app's own navigation after a load interrupts this one in WebKit (#378).
      if (attempt >= 4 || !/interrupted by another navigation/i.test(String(err))) throw err;
    }
  }
  await expect(page.getByTestId("mail-server-card")).toBeVisible({ timeout: 60_000 });
}

const personCard = (page: Page) => page.getByTestId("email-person");
const serverCard = (page: Page) => page.getByTestId("mail-server-card");
const button = (within: Locator, name: string) => within.getByRole("button", { name, exact: true });

/** The section in both themes and both sizes. */
async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  // The dev server's own badge, and room for the bar at the bottom.
  await page.addStyleTag({ content: "nextjs-portal { display: none } #mail-server { scroll-margin-bottom: 6rem }" });
  for (const [width, height] of [[1280, 900], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    for (const theme of ["light", "dark"]) {
      await page.evaluate((dark) => {
        document.documentElement.classList.toggle("dark", dark);
        document.documentElement.classList.toggle("light", !dark);
        document.querySelector("#email-notifications")!.scrollIntoView({ block: "start" });
      }, theme === "dark");
      await page.waitForTimeout(600);
      await page.screenshot({ path: `${SHOTS}/${name}-${width}x${height}-${theme}.png` });
      await page.evaluate(() => document.querySelector("#mail-server")!.scrollIntoView({ block: "end" }));
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${SHOTS}/${name}-${width}x${height}-${theme}-server.png` });
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
}

test("switching on without an address says so; with one it is saved, and every kind has its switch", async ({ page }) => {
  const route = await standIn(page, { person: { ...PERSON }, smtp: NO_SERVER }, ({ body }) =>
    body?.person?.email_notifications_enabled && !body.person.email ? refusal(400, "email_required") : null);
  await open(page);
  const card = personCard(page);
  const main = card.getByRole("switch", { name: "E-Mails an Mira" });
  await expect(main).not.toBeChecked();
  await expect(card.getByRole("switch")).toHaveCount(1);
  await shot(page, "not-set-up");

  await main.click();
  await expect(card.getByRole("alert")).toHaveText(t.emailErrorAddressMissing);
  await expect(main).not.toBeChecked();

  await card.getByLabel(t.emailAddressLabel).fill("mira@example.com");
  await main.click();
  await expect(main).toBeChecked();
  expect(route.sent("PUT").at(-1)!.body).toEqual({ person: { email: "mira@example.com", email_notifications_enabled: true } });
  await expect(card.getByRole("alert")).toHaveCount(0);
  // Nothing goes out yet, and it says why.
  await expect(page.getByTestId("email-no-server")).toHaveText(t.emailNoServer);

  const shopping = card.getByRole("switch", { name: t.emailShoppingLabel });
  await expect(card.getByRole("switch")).toHaveCount(8);
  await shopping.click();
  await expect(shopping).not.toBeChecked();
  expect(route.sent("PUT").at(-1)!.body).toEqual({ person: { email_shopping_collaborative: false } });
  expect(route.sent("GET").length).toBeGreaterThan(0);
  expect(route.sent("PUT")).toHaveLength(3);
});

test("an address that is not one is refused in words, and what was typed stays", async ({ page }) => {
  const route = await standIn(page, { person: { ...PERSON, email: "alt@example.com" }, smtp: SERVER }, ({ method }) =>
    method === "PUT" ? refusal(400, "invalid_email") : null);
  await open(page);
  const card = personCard(page);
  await card.getByLabel(t.emailAddressLabel).fill("mira@");
  await button(card, t.saveButton).click();
  await expect(card.getByRole("alert")).toHaveText(t.emailErrorAddress);
  await expect(card.getByLabel(t.emailAddressLabel)).toHaveValue("mira@");
  expect(route.sent("PUT")).toHaveLength(1);
});

test("the mail server is saved, tested and removed again", async ({ page }) => {
  const route = await standIn(page, { person: { ...PERSON, email: "mira@example.com", email_notifications_enabled: true }, smtp: NO_SERVER });
  await open(page);
  const card = serverCard(page);
  const status = page.getByTestId("mail-server-status");
  await expect(status).toHaveText(t.smtpStatusOff);
  await expect(button(card, t.smtpRemoveLabel)).toHaveCount(0);

  await card.getByLabel(t.smtpHostLabel).fill("smtp.example.com");
  await expect(card.getByRole("spinbutton", { name: t.smtpPortLabel })).toHaveValue("587");
  await card.getByLabel(t.smtpPortLabel).fill("465");
  await card.getByLabel(t.smtpUsernameLabel).fill("familie@example.com");
  await card.getByLabel(t.smtpPasswordLabel, { exact: true }).fill("geheim");
  await card.getByLabel(t.smtpFromAddressLabel).fill("familie@example.com");
  await button(card, t.smtpSaveLabel).click();
  await expect(status).toHaveText(t.smtpStatusOn);
  expect(route.sent("PUT").map((a) => a.body)).toEqual([{
    smtp: { host: "smtp.example.com", port: 465, username: "familie@example.com", password: "geheim", fromAddress: "familie@example.com", fromName: "Tiedenwerk" },
  }]);
  // The password is not kept in the page, and not asked for again.
  await expect(card.getByLabel(t.smtpPasswordLabel, { exact: true })).toHaveValue("");
  await expect(card.getByText(t.smtpPasswordKept)).toBeVisible();

  await button(card, t.smtpTestLabel).click();
  await expect(card.getByTestId("test-mail-sent")).toHaveText(t.smtpTestSent.replace("{address}", "mira@example.com"));
  expect(route.sent("POST").map((a) => a.body)).toEqual([{ to: "mira@example.com" }]);
  await shot(page, "set-up");

  // Another server needs the password again, and is not tested before it is saved.
  await card.getByLabel(t.smtpHostLabel).fill("anderer.example.com");
  await expect(card.getByText(t.smtpPasswordAgain)).toBeVisible();
  await expect(button(card, t.smtpTestLabel)).toBeDisabled();

  await button(card, t.smtpRemoveLabel).click();
  const question = page.getByRole("alertdialog");
  await question.getByRole("button", { name: de.common.cancel }).click();
  await expect(question).toHaveCount(0);
  expect(route.sent("DELETE")).toHaveLength(0);
  await button(card, t.smtpRemoveLabel).click();
  await question.getByRole("button", { name: t.smtpRemoveConfirm }).click();
  await expect(status).toHaveText(t.smtpStatusOff);
  await expect(card.getByLabel(t.smtpHostLabel)).toHaveValue("");
  expect(route.sent("DELETE")).toHaveLength(1);
});

test("each reason a test mail did not go out is said in words", async ({ page }) => {
  let code = "";
  const route = await standIn(page, { person: { ...PERSON, email: "mira@example.com", email_notifications_enabled: true }, smtp: SERVER }, ({ method }) =>
    method === "POST" ? refusal(502, code) : null);
  await open(page);
  const card = serverCard(page);
  const reasons: Record<string, string> = {
    smtp_login_refused: t.smtpErrorLogin,
    smtp_unreachable: t.smtpErrorUnreachable,
    smtp_timeout: t.smtpErrorTimeout,
    smtp_certificate: t.smtpErrorCertificate,
    smtp_no_encryption: t.smtpErrorNoEncryption,
    smtp_sender_refused: t.smtpErrorSender,
    smtp_recipient_refused: t.smtpErrorRecipient,
    smtp_rejected: t.smtpErrorRejected,
    smtp_not_understood: t.smtpErrorNotUnderstood,
    smtp_invalid: t.smtpErrorFields,
    smtp_test_failed: t.smtpTestFailed,
  };
  for (const [name, words] of Object.entries(reasons)) {
    code = name;
    await button(card, t.smtpTestLabel).click();
    await expect(card.getByRole("alert"), name).toHaveText(words);
    if (name === "smtp_login_refused") await shot(page, "error");
  }
  expect(route.sent("POST")).toHaveLength(Object.keys(reasons).length);
});

test("a save the server wants the PIN for asks in place, and nothing is typed twice", async ({ page }) => {
  let unlocked = false;
  let checks = 0;
  const route = await standIn(page, { person: null, smtp: SERVER }, ({ method }) =>
    method === "PUT" && !unlocked ? refusal(403, "pin_required") : null);
  await page.route("**/api/pin", (r) => {
    if (r.request().method() !== "POST") return r.fallback();
    checks++;
    unlocked = true;
    return r.fulfill({ json: { valid: true } });
  });
  await open(page);
  // A device that belongs to nobody says so, and still reaches the mail server.
  await expect(page.locator("#email-notifications")).toContainText(t.emailNoPerson);
  const card = serverCard(page);
  await card.getByLabel(t.smtpFromNameLabel).fill("Küche");

  const save = button(card, t.smtpSaveLabel);
  await save.click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: de.components.pin.cancel }).click();
  await expect(card.getByRole("alert")).toHaveText(t.emailErrorPin);
  await expect(card.getByLabel(t.smtpFromNameLabel)).toHaveValue("Küche");
  expect(checks).toBe(0);

  await save.click();
  await page.locator("#settings-pin-retry-0").click();
  await page.keyboard.type("1234", { delay: 60 });
  await expect(dialog).toHaveCount(0);
  await expect(card.getByRole("alert")).toHaveCount(0);
  expect(checks).toBe(1);
  expect(route.sent("PUT")).toHaveLength(3);
  // The stored password is kept: none is sent.
  expect(route.sent("PUT").at(-1)!.body.smtp).toMatchObject({ fromName: "Küche", password: "" });
});

test("on a phone nothing is cut off, and everything to tap is at least 44 px", async ({ page }) => {
  const route = await standIn(page, { person: { ...PERSON, email: "mira@example.com", email_notifications_enabled: true }, smtp: SERVER });
  await open(page);
  await expect(personCard(page).getByRole("switch")).toHaveCount(8);
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    const small = await page.evaluate(() => {
      const out: string[] = [];
      for (const card of document.querySelectorAll("[data-testid=email-person], [data-testid=mail-server-card]")) {
        const edge = card.getBoundingClientRect();
        for (const el of card.querySelectorAll<HTMLElement>("button, input, a")) {
          const box = el.getBoundingClientRect();
          // A small control may carry its finger-sized area as ::after (hit-44).
          const area = getComputedStyle(el, "::after");
          const height = Math.max(box.height, area.position === "absolute" ? parseFloat(area.height) || 0 : 0);
          if (height < 44 || box.left < edge.left || box.right > edge.right) out.push(`${el.id || el.textContent}: ${box.width}x${height}`);
        }
      }
      return out;
    });
    expect(small, `${width}`).toEqual([]);
  }
  expect(route.sent("GET").length).toBeGreaterThan(0);
});

test("through the real route: what is saved is there after a reload, and a server that isn't there is said", async ({ page }) => {
  await open(page);
  const person = psql(`INSERT INTO people (family_id, name, color) VALUES (${sqlText(family.id)}, 'Mira', '#7c6fd6') RETURNING id`).split("\n")[0];
  psql(`UPDATE devices SET person_id = ${sqlText(person)} WHERE family_id = ${sqlText(family.id)}`);
  await open(page);

  const mails = personCard(page).getByRole("switch", { name: "E-Mails an Mira" });
  await personCard(page).getByLabel(t.emailAddressLabel).fill("mira@example.com");
  await mails.click();
  await expect(mails).toBeChecked();
  const birthdays = personCard(page).getByRole("switch", { name: t.emailBirthdayLabel });
  await birthdays.click();
  await expect(birthdays).not.toBeChecked();
  await expect(birthdays).toBeEnabled();

  const card = serverCard(page);
  await card.getByLabel(t.smtpHostLabel).fill("mail.tiedenwerk.invalid");
  await card.getByLabel(t.smtpUsernameLabel).fill("familie");
  await card.getByLabel(t.smtpFromAddressLabel).fill("familie@example.com");
  await button(card, t.smtpSaveLabel).click();
  // CI's stack is set up as the public demo, which takes no mail server.
  const { code: demo } = await (await page.request.get("/api/demo")).json() as { code: string | null };
  if (demo) {
    await expect(card.getByRole("alert")).toHaveText(t.emailErrorDemo);
    expect(psql(`SELECT count(*) FROM integration_secrets WHERE family_id = ${sqlText(family.id)} AND key = 'smtp_mail'`)).toBe("0");
    await open(page);
    await expect(mails).toBeChecked();
    await expect(birthdays).not.toBeChecked();
    return;
  }
  await expect(card.getByRole("alert")).toHaveText(t.smtpErrorPasswordAgain);
  await card.getByLabel(t.smtpPasswordLabel, { exact: true }).fill("geheim");
  await button(card, t.smtpSaveLabel).click();
  await expect(page.getByTestId("mail-server-status")).toHaveText(t.smtpStatusOn);

  await open(page);
  await expect(mails).toBeChecked();
  await expect(birthdays).not.toBeChecked();
  await expect(personCard(page).getByLabel(t.emailAddressLabel)).toHaveValue("mira@example.com");
  await expect(card.getByLabel(t.smtpHostLabel)).toHaveValue("mail.tiedenwerk.invalid");
  await expect(card.getByLabel(t.smtpPasswordLabel, { exact: true })).toHaveValue("");

  await button(card, t.smtpTestLabel).click();
  await expect(card.getByRole("alert")).toHaveText(t.smtpErrorUnreachable, { timeout: 40_000 });

  await button(card, t.smtpRemoveLabel).click();
  await page.getByRole("alertdialog").getByRole("button", { name: t.smtpRemoveConfirm }).click();
  await expect(page.getByTestId("mail-server-status")).toHaveText(t.smtpStatusOff);
  expect(psql(`SELECT count(*) FROM integration_secrets WHERE family_id = ${sqlText(family.id)} AND key = 'smtp_mail'`)).toBe("0");
});
