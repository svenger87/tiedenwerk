import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { POST as processMails } from "../src/app/api/cron/process-email-notifications/route";
import { MIRA, PAUL, mailServerOf, person, withDefaults } from "./helpers/mail-family";
import { MailServer } from "./helpers/mail-server";
import { DEVICE, FAMILY, OTHER_FAMILY, withTableDb, type Row } from "./helpers/table-db";

/**
 * From a queued notification to the mail (api/cron/process-email-notifications),
 * with the family's tables in memory and a mail server on this machine.
 */
const db = withTableDb();
const server = new MailServer();
const SECRET = "email-worker-cron-secret";
const MINUTE = 60_000;
const ago = (minutes: number) => new Date(Date.now() - minutes * MINUTE).toISOString();

let cronSecret: string | undefined;
let logged: string[];
const realError = console.error;
test.beforeAll(() => server.start());
test.afterAll(() => server.stop());
test.beforeEach(() => {
  cronSecret = process.env.CRON_SECRET;
  process.env.CRON_SECRET = SECRET;
  logged = [];
  console.error = (...args: unknown[]) => void logged.push(args.map(String).join(" "));
  server.reset();
  withDefaults(db);
  db.rows("settings").push({ family_id: FAMILY, key: "locale", value: "en" }, { family_id: FAMILY, key: "timezone", value: "America/New_York" });
});
test.afterEach(() => {
  console.error = realError;
  if (cronSecret === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = cronSecret;
});

const run = async () => {
  const res = await processMails(new NextRequest("http://localhost/api/cron/process-email-notifications", {
    method: "POST", headers: { authorization: `Bearer ${SECRET}` },
  }));
  return { status: res.status, body: await res.json() as Record<string, unknown> };
};
const deliveries = () => db.rows("notification_email_deliveries");
const states = () => deliveries().map((d) => d.status).sort();
/** As if the wait before the next try were over. */
const retryNow = () => { for (const d of deliveries()) d.next_attempt_at = ago(0.1); };

function queued(type: string, minutesAgo: number, data: Row = {}, more: Row = {}): Row {
  const row: Row = {
    id: randomUUID(), family_id: FAMILY, notification_type: type, scheduled_for: ago(minutesAgo), title: "Neuer Artikel", body: null,
    data, related_entity_type: null, related_entity_id: null, processed: false, mail_checked: false, ...more,
  };
  db.rows("scheduled_notifications").push(row);
  return row;
}
const item = (name: string, minutesAgo: number, more: Row = {}) => queued("shopping_collaborative", minutesAgo, { item_name: name, source_device_id: "" }, { body: name, ...more });
function event(title: string, startsInMinutes: number, lead: string, id: string = randomUUID()): Row {
  const start_at = new Date(Date.now() + startsInMinutes * MINUTE).toISOString();
  if (!db.rows("events").some((e) => e.id === id)) db.rows("events").push({ id, start_at, title });
  return queued("calendar_reminder", 1, { event_id: id, start_at, reminder_minutes: lead }, { title, related_entity_type: "event", related_entity_id: id });
}
/** Mira, who wants mails, and the family's mail server. */
function mira(settings: Row = {}): void {
  person(db, MIRA, "Mira", { email: "mira@example.com", ...settings });
  mailServerOf(db, server.port);
}

test("only the scheduler starts it", async () => {
  const res = await processMails(new NextRequest("http://localhost/api/cron/process-email-notifications", { method: "POST" }));
  expect(res.status).toBe(401);
  expect(db.reads).toEqual([]);
});

test("shopping items are collected into one mail for each person, complete and in the family's language", async () => {
  mira();
  person(db, PAUL, "Paul", { email: "paul@example.com" });
  for (const [i, name] of ["Milk", "Eggs", "Bread", "Flour"].entries()) item(name, 4 - i);
  expect((await run()).body).toMatchObject({ queued: 8, sent: 0 });
  expect(server.mails, "more may still come").toEqual([]);

  for (const n of db.rows("scheduled_notifications")) n.scheduled_for = new Date(Date.parse(String(n.scheduled_for)) - 5 * MINUTE).toISOString();
  expect((await run()).body).toMatchObject({ sent: 2, failed: 0 });
  expect(server.mails.map((m) => m.to).sort()).toEqual(["mira@example.com", "paul@example.com"]);
  // Not "Neuer Artikel", the title the trigger writes for everyone, and no "+1 more".
  expect(server.mails[0].subject).toBe("4 new items");
  expect(server.mails[0].text).toContain("– Milk\n– Eggs\n– Bread\n– Flour\n");
  expect(server.mails[0].text).toContain("Settings → Notifications");
  expect(states()).toEqual(Array(8).fill("sent"));

  expect((await run()).body).toMatchObject({ queued: 0, sent: 0 });
  expect(server.mails).toHaveLength(2);
});

test("a list that keeps growing is sent 15 minutes after its first item", async () => {
  mira();
  for (const minutes of [14, 10, 6, 2]) item(`Item ${minutes}`, minutes);
  await run();
  expect(server.mails).toEqual([]);
  db.rows("scheduled_notifications")[0].scheduled_for = ago(15.1);
  await run();
  expect(server.mails.map((m) => m.subject)).toEqual(["4 new items"]);
});

test("a very long list is still one mail for each person", async () => {
  mira();
  person(db, PAUL, "Paul", { email: "paul@example.com" });
  for (let i = 0; i < 300; i++) item(`Item ${i}`, 4);
  await run();
  await run();
  expect(deliveries()).toHaveLength(600);
  for (const n of db.rows("scheduled_notifications")) n.scheduled_for = ago(6);
  expect((await run()).body).toMatchObject({ sent: 2, failed: 0 });
  expect(server.mails.map((m) => `${m.to}: ${m.subject}`).sort()).toEqual(["mira@example.com: 300 new items", "paul@example.com: 300 new items"]);
  expect(states()).toEqual(Array(600).fill("sent"));
});

test("whoever added it is not told", async () => {
  mira();
  person(db, PAUL, "Paul", { email: "paul@example.com" });
  db.rows("devices")[0].person_id = MIRA;
  item("Milk", 6).data = { item_name: "Milk", source_device_id: DEVICE };
  await run();
  expect(server.mails.map((m) => m.to)).toEqual(["paul@example.com"]);
});

test("an event is mailed once, with the default lead time, at the family's own time of day", async () => {
  mira();
  db.rows("settings").push({ family_id: FAMILY, key: "theme", value: { use24Hour: true } });
  const id = randomUUID();
  const start = event("Dentist", 12, "5", id);
  event("Dentist", 12, "60", id).data = { ...(start.data as Row), reminder_minutes: "60" };
  event("Dentist", 12, "15", id).data = { ...(start.data as Row), reminder_minutes: "15" };
  await run();
  const time = new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit" })
    .format(new Date(String((start.data as Row).start_at)));
  expect(server.mails.map((m) => m.subject)).toEqual(["Dentist"]);
  expect(server.mails[0].text).toContain(`Starts at ${time}\n`);
});

test("a German family reads German", async () => {
  mira();
  db.rows("settings")[0].value = "de";
  queued("meal_prep_reminder", 1, { titles_json: '["Suppe","Brot","Salat","Eis"]' }, { title: "Tomorrow's meals" });
  await run();
  expect(server.mails[0].subject).toBe("Morgen auf dem Plan");
  expect(server.mails[0].text).toContain("– Suppe\n– Brot\n– Salat\n– Eis\n");
  expect(server.mails[0].text).not.toContain("Tomorrow");
});

test("a child's wish goes to the grown-ups, the answer to the child", async () => {
  mira();
  person(db, PAUL, "Paul", { email: "paul@example.com" }, { is_child: true });
  const wish = { child_name: "Paul", reward_title: "Cinema", reward_icon: "", cost_points: "50" };
  queued("reward_requested", 1, wish);
  queued("reward_decided", 1, { ...wish, target_person_id: PAUL, status: "approved" });
  await run();
  expect(server.mails.map((m) => `${m.to}: ${m.subject}`).sort()).toEqual([
    "mira@example.com: Paul would like Cinema (50 ⭐)", "paul@example.com: Yes! Cinema",
  ]);
});

test.describe("a child's wish whose first try failed", () => {
  const wish = (title: string, status: string) => {
    const id = randomUUID();
    db.rows("point_redemptions").push({ id, family_id: FAMILY, title, status });
    queued("reward_requested", 1, { child_name: "Paul", reward_title: title, reward_icon: "", cost_points: "50" },
      { related_entity_type: "point_redemption", related_entity_id: id, processed: true });
  };
  async function waiting(): Promise<void> {
    mira();
    wish("Cinema", "pending");
    wish("Ice cream", "pending");
    server.manners.onLogin = "454 not now";
    await run();
    expect(states()).toEqual(["pending", "pending"]);
    server.reset();
    retryNow();
  }
  const settled: Array<[string, () => void]> = [
    ["withdrawn", () => void db.rows("point_redemptions").shift()],
    ["approved", () => void (db.rows("point_redemptions")[0].status = "approved")],
    ["denied", () => void (db.rows("point_redemptions")[0].status = "denied")],
  ];
  for (const [what, settle] of settled) {
    test(`is not mailed once it was ${what}; the one still waiting is`, async () => {
      await waiting();
      settle();
      expect((await run()).body).toMatchObject({ sent: 1, skipped: 1 });
      expect(server.mails.map((m) => m.subject)).toEqual(["Paul would like Ice cream (50 ⭐)"]);
      expect(deliveries().map((d) => [d.status, d.last_error])).toEqual([["skipped", "outdated"], ["sent", null]]);
    });
  }

  test("is mailed when it cannot be looked up", async () => {
    await waiting();
    db.refuse = (_method, table) => (table === "point_redemptions" ? { status: 500, code: "57014" } : null);
    try {
      expect((await run()).body).toMatchObject({ sent: 1, skipped: 0 });
    } finally {
      db.refuse = () => null;
    }
  });
});

test.describe("once the mail server has a mail it is not sent again", () => {
  for (const afterMail of ["close", "no-goodbye"] as const) {
    test(`when the connection ends badly afterwards: ${afterMail}`, async () => {
      mira();
      event("Dentist", 12, "15");
      server.manners.afterMail = afterMail;
      expect((await run()).body).toMatchObject({ sent: 1, failed: 0 });
      retryNow();
      await run();
      expect(server.mails).toHaveLength(1);
    });
  }

  test("when that it was sent cannot be written down", async () => {
    mira();
    event("Dentist", 12, "15");
    const handle = db.handle.bind(db);
    db.handle = async (input, init) => {
      if (init?.method === "PATCH" && String(init.body).includes('"sent"')) return Response.json({ code: "57014", message: "timeout" }, { status: 500 });
      return handle(input, init);
    };
    try {
      expect((await run()).body).toMatchObject({ sent: 1 });
      expect(states()).toEqual(["sending"]);
      retryNow();
      deliveries()[0].updated_at = ago(11);
      await run();
      await run();
    } finally {
      db.handle = handle;
    }
    expect(server.mails).toHaveLength(1);
    expect(deliveries()[0]).toMatchObject({ status: "failed", last_error: "outcome_unknown" });
  });
});

test("a run that ended before handing the mail over leaves it for a later one", async () => {
  mira();
  event("Dentist", 12, "15");
  server.manners.onLogin = "454 not now";
  await run();
  Object.assign(deliveries()[0], { status: "claimed", updated_at: ago(11), next_attempt_at: ago(1) });
  server.reset();
  await run();
  expect(server.mails).toHaveLength(1);
});

test("a mail whose answer was lost is tried again, recognisable as the same", async () => {
  mira();
  event("Dentist", 12, "15");
  server.manners.afterMail = "lost-answer";
  expect((await run()).body).toMatchObject({ sent: 0, failed: 1 });
  await run();
  expect(server.mails, "not before its wait is over").toHaveLength(1);
  server.manners.afterMail = "proper";
  retryNow();
  expect((await run()).body).toMatchObject({ sent: 1, failed: 0 });
  expect(server.mails).toHaveLength(2);
  expect(server.mails[0].headers["message-id"]).toBe(server.mails[1].headers["message-id"]);
  expect(states()).toEqual(["sent"]);
});

test("what came in since is not added to a mail that is being tried again", async () => {
  mira();
  item("Milk", 6);
  server.manners.afterMail = "lost-answer";
  await run();
  server.manners.afterMail = "proper";
  item("Eggs", 6);
  retryNow();
  await run();
  expect(server.mails.map((m) => m.text.split("\n")[0])).toEqual(["Milk", "Milk", "Eggs"]);
});

test("a refused address is given up at once; a refused login is tried five times, never naming the password", async () => {
  mira();
  event("Dentist", 12, "15");
  server.manners.onRecipient = "550 nobody here";
  await run();
  expect(deliveries()[0]).toMatchObject({ status: "failed", last_error: "smtp_recipient_refused 550" });

  server.reset();
  server.manners.onLogin = "535 familie:geheim is wrong";
  event("Haircut", 12, "15");
  for (let i = 0; i < 7; i++) { await run(); retryNow(); }
  expect(server.heard.filter((h) => h.line.startsWith("AUTH"))).toHaveLength(5);
  expect(deliveries()[1]).toMatchObject({ status: "failed", attempt_count: 5, last_error: "smtp_login_refused 535" });
  expect(logged.join("\n")).not.toContain("geheim");
  expect(logged.join("\n")).not.toContain("mira@");
});

test("when the mail server is down, the family's other mails do not each wait for it", async () => {
  mira();
  person(db, PAUL, "Paul", { email: "paul@example.com" });
  event("Dentist", 12, "15");
  server.manners.onLogin = "535 no";
  expect((await run()).body).toMatchObject({ failed: 1 });
  expect(states()).toEqual(["pending", "pending"]);
  expect(deliveries().map((d) => d.attempt_count).sort()).toEqual([0, 1]);
});

test.describe("what counts is how things are when the mail goes out", () => {
  const changes: Array<[string, () => void, string]> = [
    ["the event was moved", () => void (db.rows("events")[0].start_at = new Date(Date.now() + 90 * MINUTE).toISOString()), "outdated"],
    ["the event was deleted", () => void db.rows("events").pop(), "outdated"],
    ["the event has begun", () => {
      const start_at = ago(1);
      db.rows("events")[0].start_at = start_at;
      (db.rows("scheduled_notifications")[0].data as Row).start_at = start_at;
    }, "outdated"],
    ["the person was deleted", () => void (db.rows("people")[0].deleted_at = ago(1)), "not_wanted"],
    ["the person wants no mails now", () => void (db.rows("person_email_settings")[0].email_notifications_enabled = false), "not_wanted"],
    ["the person wants none about events now", () => void (db.rows("person_email_settings")[0].email_calendar_reminders = false), "not_wanted"],
    ["the mail server was removed", () => void db.rows("integration_secrets").pop(), "no_mail_server"],
  ];
  /** Queued, and its first try failed. */
  async function waiting(): Promise<void> {
    mira();
    event("Dentist", 12, "15");
    server.manners.onLogin = "454 not now";
    await run();
    expect(states()).toEqual(["pending"]);
    server.reset();
    retryNow();
  }

  for (const [what, change, reason] of changes) {
    test(`${what}: nothing is sent`, async () => {
      await waiting();
      change();
      expect((await run()).body).toMatchObject({ sent: 0, skipped: 1 });
      expect(server.mails).toEqual([]);
      expect(deliveries()[0]).toMatchObject({ status: "skipped", last_error: reason });
    });
  }

  test("a new address gets it, not the old one", async () => {
    await waiting();
    db.rows("person_email_settings")[0].email = "new@example.com";
    await run();
    expect(server.mails.map((m) => m.to)).toEqual(["new@example.com"]);
  });
});

test.describe("nothing old is sent", () => {
  test("a mail server set up later does not send what came before it", async () => {
    person(db, MIRA, "Mira", { email: "mira@example.com" });
    item("Milk", 6);
    expect((await run()).body).toMatchObject({ queued: 0, sent: 0 });
    expect(deliveries()).toEqual([]);
    mailServerOf(db, server.port);
    await run();
    expect(server.mails).toEqual([]);
  });

  test("nor does a person who turns mails on later get it", async () => {
    mira({ email_notifications_enabled: false });
    item("Milk", 6);
    await run();
    db.rows("person_email_settings")[0].email_notifications_enabled = true;
    await run();
    expect(server.mails).toEqual([]);
  });

  test("nor what lay in the queue while the server was off; the push's own mark is left alone", async () => {
    mira();
    item("Milk", 61);
    const pushed = item("Eggs", 20, { processed: true });
    await run();
    expect(server.mails.map((m) => m.text.split("\n")[0])).toEqual(["Eggs"]);
    expect(db.rows("scheduled_notifications").map((n) => n.processed)).toEqual([false, true]);
    expect(pushed.mail_checked).toBe(true);
  });
});

test("another family's people, and its mail server, stay out of it", async () => {
  mira();
  person(db, PAUL, "Paul", { email: "neighbour@example.com" }, { family_id: OTHER_FAMILY });
  event("Dentist", 12, "15");
  // The neighbours have no mail server: theirs must not go through this family's.
  queued("meal_prep_reminder", 1, { titles_json: '["Soup"]' }, { family_id: OTHER_FAMILY });
  await run();
  expect(server.mails.map((m) => m.to)).toEqual(["mira@example.com"]);
});

test("two families with a mail server each get only their own notifications", async () => {
  mira();
  person(db, PAUL, "Paul", { email: "neighbour@example.com" }, { family_id: OTHER_FAMILY });
  mailServerOf(db, server.port, OTHER_FAMILY);
  event("Dentist", 12, "15");
  queued("meal_prep_reminder", 1, { titles_json: '["Soup"]' }, { family_id: OTHER_FAMILY });
  expect((await run()).body).toMatchObject({ queued: 2, sent: 2 });
  const got = Object.fromEntries(server.mails.map((m) => [m.to, `${m.subject}\n${m.text}`]));
  expect(got["mira@example.com"]).toContain("Dentist");
  expect(got["mira@example.com"]).not.toContain("Soup");
  expect(got["neighbour@example.com"]).toContain("Soup");
  expect(got["neighbour@example.com"]).not.toContain("Dentist");
});

test("a database that does not answer is a failed run, and the notification waits", async () => {
  mira();
  event("Dentist", 12, "15");
  db.refuse = (_method, table) => (table === "person_email_settings" ? { status: 500, code: "57014" } : null);
  expect((await run()).status).toBe(500);
  expect(db.rows("scheduled_notifications")[0].mail_checked).toBe(false);
  db.refuse = () => null;
  expect((await run()).body).toMatchObject({ sent: 1 });
});
