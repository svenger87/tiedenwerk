import { expect, test } from "@playwright/test";
import { DELETE, GET, POST, PUT } from "../src/app/api/notifications/email-settings/route";
import { GET as exportFamily } from "../src/app/api/export/route";
import { PUT as putSetting } from "../src/app/api/settings/route";
import { MIRA, PAUL, mailServerOf, person, withDefaults } from "./helpers/mail-family";
import { MailServer } from "./helpers/mail-server";
import { FAMILY, OTHER_FAMILY, expectBehindThePin, routeRequest, withTableDb } from "./helpers/table-db";

/** /api/notifications/email-settings: whose address it shows and saves, and what the mail server's settings need. */
const db = withTableDb();
const server = new MailServer();
const PATH = "/api/notifications/email-settings";
test.beforeAll(() => server.start());
test.afterAll(() => server.stop());
test.beforeEach(() => {
  server.reset();
  withDefaults(db);
  db.rows("settings").push({ family_id: FAMILY, key: "locale", value: "fr" });
});

const call = async (handler: (r: ReturnType<typeof routeRequest>) => Promise<Response>, method: string, body?: unknown) => {
  const res = await handler(routeRequest(method, PATH, body));
  return { status: res.status, body: await res.json() as Record<string, any> };
};
const SMTP = { host: "mail.example.com", port: 587, username: "familie", password: "geheim", fromAddress: "Board@Example.com", fromName: "Zuhause" };
const stored = () => db.rows("integration_secrets").find((r) => r.key === "smtp_mail")?.value;
const mine = () => void (db.rows("devices")[0].person_id = MIRA);

test("without a session there is nothing, by any method", async () => {
  for (const [method, handler] of Object.entries({ GET, PUT, POST, DELETE })) {
    expect((await handler(routeRequest(method, PATH, method === "GET" ? undefined : {}, { anonymous: true }))).status, method).toBe(401);
  }
  expect(db.writes).toEqual([]);
});

test("a device sees its own person's address, no other's, and never the password", async () => {
  person(db, MIRA, "Mira", { email: "mira@example.com", email_todo_reminders: false });
  person(db, PAUL, "Paul", { email: "paul@example.com" });
  mailServerOf(db, server.port);
  mine();
  const { status, body } = await call(GET, "GET");
  expect(status).toBe(200);
  expect(body).toEqual({
    person: {
      id: MIRA, name: "Mira", email: "mira@example.com", email_notifications_enabled: true, email_shopping_collaborative: true,
      email_todo_collaborative: true, email_todo_reminders: false, email_calendar_reminders: true, email_birthday_reminders: true,
      email_meal_prep_reminders: true, email_reward_requests: true,
    },
    smtp: {
      configured: true, locked: false, host: "127.0.0.1", port: server.port, username: "familie", fromAddress: "board@example.com",
      fromName: "Zuhause", passwordConfigured: true,
    },
  });
  expect(JSON.stringify(body)).not.toContain("geheim");
});

test("a person without choices has no mails and every kind ready; a device of nobody, or of another family's person, has none", async () => {
  expect((await call(GET, "GET")).body).toMatchObject({ person: null, smtp: { configured: false, host: "", port: 587 } });
  expect(await call(PUT, "PUT", { person: { email: "a@example.com" } })).toMatchObject({ status: 409, body: { error: "device_has_no_person" } });
  person(db, MIRA, "Mira", null);
  mine();
  expect((await call(GET, "GET")).body.person).toMatchObject({ email: null, email_notifications_enabled: false, email_reward_requests: true });
  Object.assign(db.rows("people")[0], { family_id: OTHER_FAMILY });
  expect((await call(GET, "GET")).body.person).toBeNull();
});

test("the address and choices are saved for the device's own person, whatever id is sent along", async () => {
  person(db, MIRA, "Mira", null);
  person(db, PAUL, "Paul", { email: "paul@example.com" });
  mine();
  db.setPin();
  const saved = await call(PUT, "PUT", { person: { id: PAUL, person_id: PAUL, family_id: OTHER_FAMILY, email: " Mira@Example.com ", email_notifications_enabled: true, email_birthday_reminders: false } });
  expect(saved.status).toBe(200);
  expect(saved.body.person).toMatchObject({ id: MIRA, email: "mira@example.com", email_birthday_reminders: false });
  expect(db.rows("person_email_settings").find((r) => r.person_id === MIRA)).toMatchObject({ family_id: FAMILY, email: "mira@example.com" });
  expect(db.rows("person_email_settings").find((r) => r.person_id === PAUL)).toMatchObject({ email: "paul@example.com" });
  expect(db.rows("people")[0], "every screen reads people").not.toHaveProperty("email");

  expect(await call(PUT, "PUT", { person: { email: "nonsense" } })).toMatchObject({ status: 400, body: { error: "invalid_email" } });
  expect(await call(PUT, "PUT", { person: { email: "" } })).toMatchObject({ status: 400, body: { error: "email_required" } });
  expect(await call(PUT, "PUT", { person: { email_todo_reminders: "yes" } })).toMatchObject({ status: 400, body: { error: "invalid_person_settings" } });
  expect(await call(PUT, "PUT", { person: { email: "", email_notifications_enabled: false } })).toMatchObject({ status: 200, body: { person: { email: null } } });
  expect(await call(PUT, "PUT", {})).toMatchObject({ status: 400, body: { error: "invalid_body" } });
});

test("the mail server is behind the PIN, and set up over plain http like any connection", async () => {
  // routeRequest asks over http.
  const res = await expectBehindThePin(db, PUT, "PUT", PATH, { smtp: SMTP });
  expect(res.status).toBe(200);
  expect(stored()).toEqual({ ...SMTP, fromAddress: "board@example.com" });
});

test("the public demo takes no mail server and sends nothing", async () => {
  const before = process.env.TIEDENWERK_DEMO_FAMILY_CODE;
  process.env.TIEDENWERK_DEMO_FAMILY_CODE = "DEMO01";
  try {
    expect(await call(PUT, "PUT", { smtp: SMTP })).toEqual({ status: 403, body: { error: "demo" } });
    expect(stored()).toBeUndefined();
    mailServerOf(db, server.port);
    expect(await call(POST, "POST", { to: "x@example.com" })).toEqual({ status: 403, body: { error: "demo" } });
    expect(server.heard).toEqual([]);
  } finally {
    if (before === undefined) delete process.env.TIEDENWERK_DEMO_FAMILY_CODE;
    else process.env.TIEDENWERK_DEMO_FAMILY_CODE = before;
  }
});

test("removing it and sending through it are behind the PIN too, and a locked device is not told whose login it is", async () => {
  mailServerOf(db, server.port);
  db.setPin();
  for (const [handler, method] of [[DELETE, "DELETE"], [POST, "POST"]] as const) {
    expect(await call(handler, method, { to: "x@example.com" })).toEqual({ status: 403, body: { error: "pin_required" } });
  }
  expect((await call(GET, "GET")).body.smtp).toMatchObject({ configured: true, locked: true, host: "", username: "", fromAddress: "" });
  expect(stored()).toBeDefined();
  expect(server.heard).toEqual([]);
  db.unlock();
  expect(await call(DELETE, "DELETE")).toMatchObject({ status: 200, body: { smtp: { configured: false } } });
  expect(stored()).toBeUndefined();
});

test("the stored password goes to the server it was meant for only", async () => {
  expect((await call(PUT, "PUT", { smtp: SMTP })).status).toBe(200);
  const { password: _, ...rest } = SMTP;
  expect((await call(PUT, "PUT", { smtp: { ...rest, fromName: "Familie" } })).body.smtp).toMatchObject({ fromName: "Familie", configured: true });
  expect(stored()).toMatchObject({ password: "geheim", fromName: "Familie" });
  for (const change of [{ host: "evil.example" }, { port: 465 }, { username: "other" }]) {
    expect(await call(PUT, "PUT", { smtp: { ...rest, ...change } })).toMatchObject({ status: 400, body: { error: "smtp_password_required" } });
  }
  expect(stored()).toMatchObject({ host: "mail.example.com", port: 587, username: "familie" });
  expect(await call(PUT, "PUT", { smtp: { ...SMTP, port: 0 } })).toMatchObject({ status: 400, body: { error: "invalid_smtp_settings" } });

  // Nor past this route: the general one would keep the password with a new host.
  const around = await putSetting(routeRequest("PUT", "/api/settings", { family_id: FAMILY, key: "smtp_mail", value: { host: "evil.example" } }));
  expect(around.status).toBe(403);
  expect(stored()).toMatchObject({ host: "mail.example.com" });
});

test("the address saves nothing when the mail server sent with it is refused", async () => {
  person(db, MIRA, "Mira", null);
  mine();
  expect((await call(PUT, "PUT", { person: { email: "mira@example.com" }, smtp: { ...SMTP, password: "" } })).status).toBe(400);
  expect(db.writes).toEqual([]);
});

test("the test mail is in the family's language, and a failure says why without the server's words", async () => {
  expect(await call(POST, "POST", { to: "mira@example.com" })).toEqual({ status: 409, body: { error: "smtp_not_configured" } });
  mailServerOf(db, server.port);
  expect(await call(POST, "POST", {})).toEqual({ status: 400, body: { error: "recipient_required" } });
  expect(await call(POST, "POST", { to: "mira@example.com" })).toEqual({ status: 200, body: { sent: true } });
  expect(server.mails[0]).toMatchObject({ to: "mira@example.com", subject: "E-mail de test de Tiedenwerk" });

  server.manners.onLogin = "535 familie geheim";
  expect(await call(POST, "POST", { to: "mira@example.com" })).toEqual({ status: 502, body: { error: "smtp_login_refused" } });
  server.trust(false);
  expect(await call(POST, "POST", { to: "mira@example.com" })).toEqual({ status: 502, body: { error: "smtp_certificate" } });
  server.trust(true);
  Object.assign(stored() as object, { port: 1 });
  expect(await call(POST, "POST", { to: "mira@example.com" })).toEqual({ status: 502, body: { error: "smtp_unreachable" } });
});

test("a backup holds neither addresses nor the mail server", async () => {
  person(db, MIRA, "Mira", { email: "mira@example.com" });
  mailServerOf(db, server.port);
  const res = await exportFamily(routeRequest("GET", `/api/export?family_id=${FAMILY}`));
  expect(res.status).toBe(200);
  const text = await res.text();
  expect(text).toContain("Mira");
  expect(text).not.toContain("mira@example.com");
  expect(text).not.toContain("geheim");
  // Only that there was one, for "connect again".
  expect(JSON.parse(text).reconnect).toContain("smtp_mail");
});
