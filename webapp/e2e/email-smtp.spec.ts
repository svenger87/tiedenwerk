import { expect, test } from "@playwright/test";
import { createServer, type AddressInfo } from "node:net";
import tls from "node:tls";
import { SmtpError, encodedHeader, mailMessage, sendSmtpEmail, type SendOptions, type SmtpConfig } from "../src/lib/email/smtp";
import { MailServer } from "./helpers/mail-server";

/**
 * Sending one mail (lib/email/smtp.ts) against a mail server that is real
 * down to its certificate, on this machine.
 */
const server = new MailServer();
test.beforeAll(() => server.start());
test.afterAll(() => server.stop());
test.beforeEach(() => server.reset());

const config = (more: Partial<SmtpConfig> = {}): SmtpConfig => ({
  host: "127.0.0.1", port: server.port, username: "familie", password: "geheim ü", fromAddress: "board@example.com", fromName: "Familie Köhler", ...more,
});
const MAIL = { to: "mira@example.com", subject: "Zahnarzt", body: "Beginnt um 15:00", messageId: "one-mail" };
const send = (options?: SendOptions, more?: Partial<SmtpConfig>) => sendSmtpEmail(config(more), MAIL, options);
/** What sending ended with. */
const failure = async (sending: Promise<void>) => {
  const error = await sending.then(() => null, (e: unknown) => e);
  expect(error).toBeInstanceOf(SmtpError);
  return error as SmtpError;
};

test("a mail arrives as it was written, and the password goes out encrypted only", async () => {
  await send();
  expect(server.mails).toHaveLength(1);
  expect(server.mails[0]).toMatchObject({ to: "mira@example.com", subject: "Zahnarzt", text: "Beginnt um 15:00" });
  expect(server.mails[0].headers["message-id"]).toBe("<one-mail@example.com>");
  expect(server.login).toEqual(["familie", "geheim ü"]);
  expect(server.heard.filter((h) => !h.encrypted).map((h) => h.line)).toEqual(["EHLO tiedenwerk.local", "STARTTLS"]);
});

test("port 465 is encrypted from the first word", async () => {
  // Nobody may listen on 465 here: the connection is led to a port of our own.
  const received: string[] = [];
  const real = tls.connect;
  const plain = createServer((socket) => void socket.on("error", () => {}).on("data", (d) => received.push(d.toString("latin1"))));
  await new Promise<void>((resolve) => plain.listen(0, "127.0.0.1", resolve));
  tls.connect = ((options: tls.ConnectionOptions) => real({ ...options, port: (plain.address() as AddressInfo).port })) as typeof tls.connect;
  try {
    expect((await failure(send({ timeoutMs: 500 }, { port: 465 }))).code).toBe("smtp_timeout");
  } finally {
    tls.connect = real;
    plain.close();
  }
  // A TLS handshake, not an EHLO.
  expect(received.join("").charCodeAt(0)).toBe(0x16);
});

test("AUTH LOGIN is used where PLAIN is not offered", async () => {
  server.manners.login = "LOGIN CRAM-MD5";
  await send();
  expect(server.heard.some((h) => h.line === "AUTH LOGIN")).toBe(true);
  expect(server.login).toEqual(["familie", "geheim ü"]);
});

for (const afterMail of ["close", "no-goodbye"] as const) {
  test(`an accepted mail is sent, whatever the server does then: ${afterMail}`, async () => {
    server.manners.afterMail = afterMail;
    await send();
    expect(server.mails).toHaveLength(1);
  });
}

test("a server that never answers is given up on after the whole send's time", async () => {
  server.manners.afterMail = "silence";
  const began = Date.now();
  expect((await failure(send({ timeoutMs: 700 }))).code).toBe("smtp_timeout");
  expect(Date.now() - began).toBeLessThan(5_000);
});

test("a connection that ends while nobody is reading is noticed at the next read", async () => {
  // It hangs up while the send is busy with something else, before DATA.
  const sending = failure(send({
    timeoutMs: 10_000,
    beforeData: async () => {
      server.hangUp();
      await new Promise((resolve) => setTimeout(resolve, 300));
    },
  }));
  const began = Date.now();
  expect((await sending).code).toBe("smtp_unreachable");
  expect(Date.now() - began).toBeLessThan(3_000);
  expect(server.mails).toEqual([]);
});

test("nothing is handed over when the step before it fails", async () => {
  await expect(send({ beforeData: async () => { throw new Error("database"); } })).rejects.toThrow("database");
  expect(server.heard.some((h) => h.line === "DATA")).toBe(false);
});

test("without encryption the password is not sent", async () => {
  server.manners.encryption = false;
  expect((await failure(send())).code).toBe("smtp_no_encryption");
  expect(server.login).toEqual([]);
});

test("each refusal has its name, and says whether trying again can help", async () => {
  server.manners.onLogin = "535 5.7.8 user familie, password geheim: no";
  const login = await failure(send());
  expect(login).toMatchObject({ code: "smtp_login_refused", reply: 535, permanent: false, concernsServer: true });
  expect(String(login)).not.toContain("geheim");

  server.reset();
  server.manners.onRecipient = "550 nobody here";
  expect(await failure(send())).toMatchObject({ code: "smtp_recipient_refused", permanent: true, concernsServer: false });
  server.manners.onRecipient = "451 later";
  expect(await failure(send())).toMatchObject({ code: "smtp_recipient_refused", permanent: false });

  server.reset();
  server.manners.onMail = "554 spam";
  expect(await failure(send())).toMatchObject({ code: "smtp_rejected", permanent: true });

  server.reset();
  server.trust(false);
  try {
    expect((await failure(send())).code).toBe("smtp_certificate");
  } finally {
    server.trust(true);
  }
  expect(server.login).toEqual([]);

  expect((await failure(send({}, { port: 1 }))).code).toBe("smtp_unreachable");
  expect((await failure(sendSmtpEmail(config(), { ...MAIL, to: "a@b.example>\r\nRCPT TO:<c@d.example" }))).code).toBe("smtp_invalid");
});

for (const greeting of ["* OK IMAP4rev1 ready", "+OK POP3 ready", "HTTP/1.1 400 Bad Request"]) {
  test(`another service on that port is not a mail server that refused the mail: ${greeting}`, async () => {
    server.manners.greeting = greeting;
    expect(await failure(send())).toMatchObject({ code: "smtp_not_understood", reply: undefined, permanent: false, concernsServer: true });
    expect(server.heard, "it is told nothing").toEqual([]);
  });
}

test("a server that talks without end is cut off", async () => {
  server.manners.greeting = "x".repeat(200_000);
  expect((await failure(send({ timeoutMs: 10_000 }))).code).toBe("smtp_not_understood");
});

test("a long subject is cut into words of at most 75 characters, never inside a character", () => {
  const subject = "🎂 Geburtstag von Großtante Änne-Marie, ".repeat(8).trim();
  const raw = mailMessage("board@example.com", "Familie Köhler", { ...MAIL, subject }, new Date("2027-01-01T12:00:00Z"));
  const head = raw.slice(0, raw.indexOf("\r\n\r\n")).split("\r\n");
  for (const line of head) expect(line.length, line).toBeLessThanOrEqual(76);
  const words = encodedHeader(subject).split("\r\n ");
  expect(words.length).toBeGreaterThan(4);
  for (const word of words) {
    expect(word.length).toBeLessThanOrEqual(75);
    expect(Buffer.from(word.slice(10, -2), "base64").toString("utf8")).not.toContain("\uFFFD");
  }
  expect(words.map((w) => Buffer.from(w.slice(10, -2), "base64").toString("utf8")).join("")).toBe(subject);
  expect(head).toContain("Date: Fri, 01 Jan 2027 12:00:00 +0000");
});

test("a line break in a title does not begin a header", () => {
  const raw = mailMessage("board@example.com", "A\r\nBcc: x@example.com", { ...MAIL, subject: "Arzt\r\nBcc: x@example.com" });
  expect(raw).not.toMatch(/^Bcc:/m);
});
