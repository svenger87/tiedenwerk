import net from "node:net";
import tls from "node:tls";
import { isMailAddress } from "./preferences";

export interface SmtpConfig {
  host: string;
  port: number;
  username: string;
  password: string;
  fromAddress: string;
  fromName?: string;
}

/** Why a mail did not go out. Shown in Settings by these names, never in the server's own words. */
export type SmtpErrorCode =
  /** No connection, or it broke off. */
  | "smtp_unreachable"
  | "smtp_timeout"
  /** The certificate is not trusted, has run out or is for another name. */
  | "smtp_certificate"
  /** The server offers no encryption on this port; the password is not sent in clear text. */
  | "smtp_no_encryption"
  | "smtp_login_refused"
  | "smtp_sender_refused"
  | "smtp_recipient_refused"
  /** What answers there does not speak SMTP: another service's port, as a rule. */
  | "smtp_not_understood"
  /** Anything else the server said no to. */
  | "smtp_rejected"
  /** The settings are incomplete or hold an address no mail can go to. */
  | "smtp_invalid";

export class SmtpError extends Error {
  constructor(
    readonly code: SmtpErrorCode,
    /** The server's three digits, when it answered. */
    readonly reply?: number,
  ) {
    super(reply ? `${code} ${reply}` : code);
    this.name = "SmtpError";
  }
  /** Refused for good (5xx): the same mail would be refused again. */
  get permanent(): boolean {
    return this.code === "smtp_invalid"
      || (["smtp_sender_refused", "smtp_recipient_refused", "smtp_rejected"].includes(this.code) && (this.reply ?? 0) >= 500);
  }
  /** About the server or its login rather than this one mail: the next mail would fare the same. */
  get concernsServer(): boolean {
    return ["smtp_unreachable", "smtp_timeout", "smtp_certificate", "smtp_no_encryption", "smtp_login_refused", "smtp_not_understood"].includes(this.code);
  }
}

export interface Mail {
  to: string;
  subject: string;
  body: string;
  /** Stays the same when a mail is tried again, so that a second copy can be recognised as one. */
  messageId: string;
}

export interface SendOptions {
  /** For the whole send, from connecting to the server's "accepted". */
  timeoutMs?: number;
  /** Runs right before the mail is handed over. If it throws, nothing was sent. */
  beforeData?: () => Promise<void>;
}

const SEND_TIMEOUT_MS = 60_000;
/** How long the goodbye may take; the mail is out by then. */
const QUIT_TIMEOUT_MS = 1_000;
/** More than any server says; one that talks without end is cut off. */
const MAX_UNREAD = 64 * 1024;

type Socket = net.Socket | tls.TLSSocket;

const CERTIFICATE_ERRORS = /CERT|SELF_SIGNED|ERR_TLS_CERT|UNABLE_TO_(GET_ISSUER|VERIFY)/;

function asSmtpError(error: unknown): SmtpError {
  if (error instanceof SmtpError) return error;
  const code = String((error as { code?: unknown } | null)?.code ?? "");
  if (CERTIFICATE_ERRORS.test(code)) return new SmtpError("smtp_certificate");
  // An answer, but no encryption both sides know: often the wrong port.
  if (code.startsWith("ERR_SSL_")) return new SmtpError("smtp_no_encryption");
  return new SmtpError("smtp_unreachable");
}

class SmtpConnection {
  private buffer = "";
  private queued: string[] = [];
  private waiting: Array<{ resolve: (line: string) => void; reject: (error: Error) => void }> = [];
  /** Why the connection ended. Kept, as it can end while nobody is reading. */
  private failed: SmtpError | null = null;
  private dataHandler = (chunk: Buffer) => {
    this.buffer += chunk.toString("utf8");
    for (;;) {
      const end = this.buffer.indexOf("\n");
      if (end < 0) break;
      const line = this.buffer.slice(0, end).replace(/\r$/, "");
      this.buffer = this.buffer.slice(end + 1);
      const waiter = this.waiting.shift();
      if (waiter) waiter.resolve(line); else this.queued.push(line);
    }
    if (this.buffer.length > MAX_UNREAD || this.queued.length > 1_000) this.end(new SmtpError("smtp_not_understood"));
  };
  private errorHandler = (error: Error) => this.fail(asSmtpError(error));
  private closeHandler = () => this.fail(new SmtpError("smtp_unreachable"));

  constructor(private socket: Socket) {
    this.attach(socket);
  }
  private attach(socket: Socket) {
    socket.on("data", this.dataHandler);
    socket.on("error", this.errorHandler);
    socket.on("close", this.closeHandler);
  }
  private fail(error: SmtpError) {
    this.failed ??= error;
    for (const waiter of this.waiting.splice(0)) waiter.reject(this.failed);
  }
  private line() {
    const line = this.queued.shift();
    if (line !== undefined) return Promise.resolve(line);
    if (this.failed) return Promise.reject(this.failed);
    return new Promise<string>((resolve, reject) => this.waiting.push({ resolve, reject }));
  }
  async response() {
    const lines: string[] = [];
    let line = await this.line();
    lines.push(line);
    const match = /^(\d{3})([ -]|$)/.exec(line);
    if (!match) throw new SmtpError("smtp_not_understood");
    const code = Number(match[1]);
    while (line.startsWith(String(code)) && line[3] === "-") {
      line = await this.line();
      lines.push(line);
    }
    return { code, lines };
  }
  async command(command: string, accepted: number[], refused: SmtpErrorCode = "smtp_rejected") {
    this.socket.write(`${command}\r\n`);
    const response = await this.response();
    if (!accepted.includes(response.code)) throw new SmtpError(refused, response.code);
    return response;
  }
  write(value: string) { this.socket.write(value); }
  /**
   * The same connection, encrypted. Whatever was said before in the clear is
   * forgotten: somebody on the way could have added to it.
   */
  async upgrade(host: string) {
    const plain = this.socket as net.Socket;
    plain.off("data", this.dataHandler);
    plain.off("error", this.errorHandler);
    plain.off("close", this.closeHandler);
    // The encrypted socket reports what goes wrong; this one only must not throw.
    plain.on("error", () => {});
    this.buffer = "";
    this.queued = [];
    this.socket = tls.connect({ socket: plain, ...tlsOptions(host) });
    const secured = opened(this.socket, "secureConnect");
    if (this.failed) this.socket.destroy(this.failed);
    await secured;
    this.attach(this.socket);
  }
  /** Ends the connection for this reason, also while it is being encrypted. */
  end(error: SmtpError) {
    this.fail(error);
    this.socket.destroy(error);
  }
  close() { this.socket.destroy(); }
}

const tlsOptions = (host: string) => ({
  host,
  // A name to ask for; an IP address is checked against the certificate all the same.
  ...(net.isIP(host) ? {} : { servername: host }),
  minVersion: "TLSv1.2" as const,
});

/** Waits until the socket is usable. Ends with the error that closed it otherwise. */
function opened(socket: Socket, event: "connect" | "secureConnect"): Promise<void> {
  return new Promise((resolve, reject) => {
    const settle = (done: () => void) => {
      socket.off(event, onOpen);
      socket.off("error", onError);
      socket.off("close", onClose);
      done();
    };
    const onOpen = () => settle(resolve);
    // An error after this one has nobody left to tell, and must not end the process.
    const onError = (error: Error) => settle(() => { socket.on("error", () => {}); reject(asSmtpError(error)); });
    const onClose = () => settle(() => reject(new SmtpError("smtp_unreachable")));
    socket.on(event, onOpen);
    socket.on("error", onError);
    socket.on("close", onClose);
  });
}

/** Bytes per encoded word, so that "Subject: " and one still fit the 76 characters of a line (RFC 2047). */
const WORD_BYTES = 39;

/** Text for a header: folded into encoded words, never cutting a character in two. */
export function encodedHeader(value: string): string {
  const words: string[] = [];
  let word = "";
  // A line break would begin a header of its own; a title may well have one.
  for (const character of value.replace(/[\s\p{Cc}]+/gu, " ").trim()) {
    if (Buffer.byteLength(word + character) > WORD_BYTES) { words.push(word); word = ""; }
    word += character;
  }
  if (word) words.push(word);
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w, "utf8").toString("base64")}?=`).join("\r\n ");
}

/** The whole message, as it follows DATA, with the dot that ends it. */
export function mailMessage(from: string, fromName: string, mail: Mail, now: Date = new Date()): string {
  const display = encodedHeader(fromName);
  const content = Buffer.from(mail.body.replace(/\r?\n/g, "\r\n"), "utf8").toString("base64").match(/.{1,76}/g)?.join("\r\n") ?? "";
  return [
    `From: ${display ? `${display}\r\n ` : ""}<${from}>`,
    `To: <${mail.to}>`,
    `Subject: ${encodedHeader(mail.subject)}`,
    `Date: ${now.toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: <${mail.messageId}@${from.slice(from.lastIndexOf("@") + 1)}>`,
    // No out-of-office answers to these.
    "Auto-Submitted: auto-generated",
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    content,
    ".",
    "",
  ].join("\r\n");
}

/** The ways to sign in the server names in its answer to EHLO. */
function loginMethods(ehlo: string[]): string[] {
  const line = ehlo.map((l) => l.slice(4).toUpperCase()).find((l) => /^AUTH[ =]/.test(l));
  return line ? line.slice(5).split(/[\s=]+/) : [];
}

const base64 = (value: string) => Buffer.from(value, "utf8").toString("base64");

async function signIn(smtp: SmtpConnection, config: SmtpConfig, ehlo: string[]) {
  const offered = loginMethods(ehlo);
  const refused = "smtp_login_refused";
  if (offered.includes("PLAIN")) {
    await smtp.command(`AUTH PLAIN ${base64(`\0${config.username}\0${config.password}`)}`, [235], refused);
  } else if (offered.includes("LOGIN")) {
    await smtp.command("AUTH LOGIN", [334], refused);
    await smtp.command(base64(config.username), [334], refused);
    await smtp.command(base64(config.password), [235], refused);
  } else {
    throw new SmtpError(refused);
  }
}

/**
 * Dependency-free SMTP transport. Uses implicit TLS on 465 and STARTTLS
 * otherwise; without either the password is not sent.
 *
 * Returns once the server has accepted the mail. Nothing after that counts
 * as an error, neither a goodbye that goes unanswered nor a connection that
 * closes: the mail is on its way, and sending it again would deliver it twice.
 * Throws SmtpError.
 */
export async function sendSmtpEmail(config: SmtpConfig, mail: Mail, { timeoutMs = SEND_TIMEOUT_MS, beforeData }: SendOptions = {}): Promise<void> {
  const host = config.host.trim();
  const from = config.fromAddress.trim();
  const to = mail.to.trim();
  const port = Number(config.port);
  if (!/^[^\s]+$/.test(host) || !config.username || !config.password || !isMailAddress(from) || !isMailAddress(to)
    || !Number.isInteger(port) || port < 1 || port > 65535) throw new SmtpError("smtp_invalid");

  const implicit = port === 465;
  const socket: Socket = implicit ? tls.connect({ port, ...tlsOptions(host) }) : net.connect({ host, port });
  let smtp: SmtpConnection | null = null;
  const timer = setTimeout(() => {
    const error = new SmtpError("smtp_timeout");
    if (smtp) smtp.end(error); else socket.destroy(error);
  }, timeoutMs);
  try {
    await opened(socket, implicit ? "secureConnect" : "connect");
    smtp = new SmtpConnection(socket);
    const greeting = await smtp.response();
    if (greeting.code !== 220) throw new SmtpError("smtp_rejected", greeting.code);
    let ehlo = await smtp.command("EHLO tiedenwerk.local", [250]);
    if (!implicit) {
      await smtp.command("STARTTLS", [220], "smtp_no_encryption");
      await smtp.upgrade(host);
      ehlo = await smtp.command("EHLO tiedenwerk.local", [250]);
    }
    await signIn(smtp, config, ehlo.lines);
    await smtp.command(`MAIL FROM:<${from}>`, [250], "smtp_sender_refused");
    await smtp.command(`RCPT TO:<${to}>`, [250, 251, 252], "smtp_recipient_refused");
    await beforeData?.();
    await smtp.command("DATA", [354]);
    smtp.write(mailMessage(from, config.fromName ?? "", { ...mail, to }));
    const accepted = await smtp.response();
    if (accepted.code !== 250) throw new SmtpError("smtp_rejected", accepted.code);
    clearTimeout(timer);
    await Promise.race([
      smtp.command("QUIT", [221]).catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, QUIT_TIMEOUT_MS)),
    ]);
  } finally {
    clearTimeout(timer);
    if (smtp) smtp.close(); else socket.destroy();
  }
}
