import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TLSSocket, createSecureContext, getCACertificates, setDefaultCACertificates } from "node:tls";

/**
 * A mail server on this machine that behaves as a test asks: it takes a mail
 * over STARTTLS like a real one, or hangs up, falls silent or says no at the
 * point named. Nothing it takes goes anywhere.
 */
export interface Manners {
  /** The first thing it says. */
  greeting: string;
  /** What it offers after EHLO. */
  login: string;
  encryption: boolean;
  /** Its answer to the password, to the recipient, and to the mail itself. */
  onLogin: string;
  onRecipient: string;
  onMail: string;
  /** What it does once it has the mail: as it should; hang up right after the answer; not answer QUIT; hang up instead of answering; never answer. */
  afterMail: "proper" | "close" | "no-goodbye" | "lost-answer" | "silence";
}

export interface ReceivedMail { to: string; headers: Record<string, string>; subject: string; text: string; raw: string }

const PROPER: Manners = {
  greeting: "220 mail.invalid", login: "PLAIN LOGIN", encryption: true, onLogin: "235 ok", onRecipient: "250 ok", onMail: "250 queued", afterMail: "proper",
};

const decodeWords = (value: string) =>
  value.replace(/\r\n /g, " ").replace(/\?= =\?/g, "?==?").replace(/=\?UTF-8\?B\?([^?]*)\?=/g, (_, b64: string) => Buffer.from(b64, "base64").toString("utf8"));

function parseMail(to: string, raw: string): ReceivedMail {
  const split = raw.indexOf("\r\n\r\n");
  const headers = Object.fromEntries(
    raw.slice(0, split).split(/\r\n(?! )/).map((line) => [line.slice(0, line.indexOf(":")).toLowerCase(), line.slice(line.indexOf(":") + 2)]),
  );
  return { to, headers, raw, subject: decodeWords(headers.subject), text: Buffer.from(raw.slice(split + 4), "base64").toString("utf8").replace(/\r\n/g, "\n") };
}

export class MailServer {
  manners: Manners = { ...PROPER };
  mails: ReceivedMail[] = [];
  /** Every line it was sent, with whether the connection was encrypted by then. */
  heard: Array<{ line: string; encrypted: boolean }> = [];
  port = 0;
  private server!: Server;
  private sockets = new Set<Socket>();
  private dir = mkdtempSync(join(tmpdir(), "mail-server-"));
  private trusted = getCACertificates("default");

  async start(): Promise<void> {
    const [key, cert] = [join(this.dir, "key.pem"), join(this.dir, "cert.pem")];
    execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "1",
      "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", key, "-out", cert], { stdio: "ignore" });
    const secureContext = createSecureContext({ key: readFileSync(key), cert: readFileSync(cert) });
    this.trust(true);
    this.server = createServer((socket) => this.talk(socket, secureContext));
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    this.port = (this.server.address() as AddressInfo).port;
  }

  /** Whether this process trusts its certificate. */
  trust(yes: boolean): void {
    setDefaultCACertificates(yes ? [...this.trusted, readFileSync(join(this.dir, "cert.pem"), "utf8")] : this.trusted);
  }

  reset(): void {
    this.manners = { ...PROPER };
    this.mails = [];
    this.heard = [];
  }

  /** Ends every connection there is. */
  hangUp(): void {
    for (const socket of this.sockets) socket.destroy();
  }

  async stop(): Promise<void> {
    this.hangUp();
    await new Promise((resolve) => this.server.close(resolve));
    this.trust(false);
    rmSync(this.dir, { recursive: true, force: true });
  }

  /** The login as it was typed, from AUTH PLAIN or AUTH LOGIN. */
  get login(): string[] {
    const at = this.heard.findIndex((h) => h.line.startsWith("AUTH "));
    if (at < 0) return [];
    const plain = /^AUTH PLAIN (.+)$/.exec(this.heard[at].line);
    const decode = (b64: string) => Buffer.from(b64, "base64").toString("utf8");
    return plain ? decode(plain[1]).split("\0").slice(1) : this.heard.slice(at + 1, at + 3).map((h) => decode(h.line));
  }

  private talk(plain: Socket, secureContext: ReturnType<typeof createSecureContext>): void {
    this.sockets.add(plain);
    plain.on("error", () => {});
    let socket: Socket = plain;
    let buffer = "";
    let to = "";
    let loginStep = 0;
    let inMail = false;
    const say = (line: string) => void socket.write(`${line}\r\n`);
    const onLine = (line: string) => {
      this.heard.push({ line, encrypted: socket !== plain });
      if (loginStep > 0) {
        loginStep = loginStep === 1 ? 2 : 0;
        return say(loginStep === 2 ? "334 UGFzc3dvcmQ6" : this.manners.onLogin);
      }
      const command = line.split(/[ :]/)[0].toUpperCase();
      if (command === "EHLO") {
        say("250-mail.invalid");
        if (this.manners.encryption && socket === plain) say("250-STARTTLS");
        return say(`250 AUTH ${this.manners.login}`);
      }
      if (command === "STARTTLS") {
        if (!this.manners.encryption) return say("502 not here");
        say("220 go on");
        plain.removeAllListeners("data");
        socket = new TLSSocket(plain, { isServer: true, secureContext });
        socket.on("error", () => {});
        return void socket.on("data", onData);
      }
      if (command === "AUTH") {
        if (line.startsWith("AUTH PLAIN")) return say(this.manners.onLogin);
        loginStep = 1;
        return say("334 VXNlcm5hbWU6");
      }
      if (command === "RCPT") {
        to = /<(.*)>/.exec(line)![1];
        return say(this.manners.onRecipient);
      }
      if (command === "DATA") {
        inMail = true;
        return say("354 go on");
      }
      if (command === "QUIT") return this.manners.afterMail === "no-goodbye" ? undefined : void socket.end("221 bye\r\n");
      say("250 ok");
    };
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      for (;;) {
        const end = buffer.indexOf(inMail ? "\r\n.\r\n" : "\r\n");
        if (end < 0) return;
        const piece = buffer.slice(0, end);
        buffer = buffer.slice(end + (inMail ? 5 : 2));
        if (!inMail) { onLine(piece); continue; }
        inMail = false;
        this.mails.push(parseMail(to, piece));
        if (this.manners.afterMail === "lost-answer") socket.destroy();
        else if (this.manners.afterMail === "close") socket.end(`${this.manners.onMail}\r\n`);
        else if (this.manners.afterMail !== "silence") say(this.manners.onMail);
      }
    };
    plain.on("data", onData);
    say(this.manners.greeting);
  }
}
