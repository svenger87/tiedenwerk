import net from "node:net";
import tls from "node:tls";

export interface SmtpConfig {
  host: string;
  port: number;
  username: string;
  password: string;
  fromAddress: string;
  fromName?: string;
}

type Socket = net.Socket | tls.TLSSocket;

function header(value: string): string {
  if (/[\r\n]/.test(value)) throw new Error("Invalid mail header");
  return value;
}

class SmtpConnection {
  private buffer = "";
  private queued: string[] = [];
  private waiting: Array<{ resolve: (line: string) => void; reject: (error: Error) => void }> = [];
  private dataHandler = (chunk: Buffer) => {
    this.buffer += chunk.toString("utf8");
    for (;;) {
      const end = this.buffer.indexOf("\r\n");
      if (end < 0) break;
      const line = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end + 2);
      const waiter = this.waiting.shift();
      if (waiter) waiter.resolve(line); else this.queued.push(line);
    }
  };
  private errorHandler = (error: Error) => this.fail(error);
  private closeHandler = () => this.fail(new Error("SMTP connection closed"));

  constructor(private socket: Socket) {
    this.attach(socket);
  }
  private attach(socket: Socket) {
    socket.setTimeout(20_000, () => socket.destroy(new Error("SMTP timeout")));
    socket.on("data", this.dataHandler);
    socket.on("error", this.errorHandler);
    socket.on("close", this.closeHandler);
  }
  private fail(error: Error) { for (const waiter of this.waiting.splice(0)) waiter.reject(error); }
  private line() {
    const line = this.queued.shift();
    if (line !== undefined) return Promise.resolve(line);
    return new Promise<string>((resolve, reject) => this.waiting.push({ resolve, reject }));
  }
  async response() {
    const lines: string[] = [];
    let line = await this.line();
    lines.push(line);
    const match = /^(\d{3})([ -])/.exec(line);
    if (!match) throw new Error("Invalid SMTP response");
    const code = Number(match[1]);
    while (line.startsWith(String(code)) && line[3] === "-") {
      line = await this.line();
      lines.push(line);
    }
    return { code, lines };
  }
  async command(command: string, accepted: number[]) {
    this.socket.write(`${command}\r\n`);
    const response = await this.response();
    if (!accepted.includes(response.code)) throw new Error(`SMTP rejected command (${response.code})`);
    return response;
  }
  write(value: string) { this.socket.write(value); }
  replace(socket: Socket) {
    this.socket.off("data", this.dataHandler);
    this.socket.off("error", this.errorHandler);
    this.socket.off("close", this.closeHandler);
    this.socket = socket;
    this.buffer = "";
    this.queued = [];
    this.attach(socket);
  }
  close() { this.socket.destroy(); }
}

function connect<T extends Socket>(socket: T, event: "connect" | "secureConnect"): Promise<T> {
  socket.setTimeout(20_000, () => socket.destroy(new Error("SMTP connection timeout")));
  return new Promise((resolve, reject) => {
    socket.once(event, () => resolve(socket));
    socket.once("error", reject);
  });
}

function encodedWord(value: string) {
  return `=?UTF-8?B?${Buffer.from(header(value), "utf8").toString("base64")}?=`;
}

/** Dependency-free SMTP transport. Uses implicit TLS on 465 and STARTTLS otherwise. */
export async function sendSmtpEmail(config: SmtpConfig, recipient: string, subject: string, body: string): Promise<void> {
  const host = header(config.host.trim());
  const from = header(config.fromAddress.trim());
  const to = header(recipient.trim());
  const port = Number(config.port);
  if (!host || !config.username || !config.password || !from || !to) throw new Error("SMTP configuration incomplete");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid SMTP port");
  for (const address of [from, to]) if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(address)) throw new Error("Invalid email address");

  let socket: Socket = port === 465
    ? await connect(tls.connect({ host, port, servername: host, minVersion: "TLSv1.2" }), "secureConnect")
    : await connect(net.connect({ host, port }), "connect");
  const smtp = new SmtpConnection(socket);
  try {
    const greeting = await smtp.response();
    if (greeting.code !== 220) throw new Error("SMTP greeting rejected");
    await smtp.command("EHLO tiedenwerk.local", [250]);
    if (port !== 465) {
      await smtp.command("STARTTLS", [220]);
      const upgraded = await connect(tls.connect({ socket: socket as net.Socket, servername: host, minVersion: "TLSv1.2" }), "secureConnect");
      socket = upgraded;
      smtp.replace(upgraded);
      await smtp.command("EHLO tiedenwerk.local", [250]);
    }
    await smtp.command("AUTH LOGIN", [334]);
    await smtp.command(Buffer.from(config.username, "utf8").toString("base64"), [334]);
    await smtp.command(Buffer.from(config.password, "utf8").toString("base64"), [235]);
    await smtp.command(`MAIL FROM:<${from}>`, [250]);
    await smtp.command(`RCPT TO:<${to}>`, [250, 251]);
    await smtp.command("DATA", [354]);
    const display = config.fromName?.trim() ? `${encodedWord(config.fromName.trim())} ` : "";
    const content = Buffer.from(body.replace(/\r?\n/g, "\r\n"), "utf8").toString("base64").match(/.{1,76}/g)?.join("\r\n") ?? "";
    const message = [
      `From: ${display}<${from}>`, `To: <${to}>`, `Subject: ${encodedWord(subject)}`,
      `Date: ${new Date().toUTCString()}`, "MIME-Version: 1.0", "Content-Type: text/plain; charset=UTF-8",
      "Content-Transfer-Encoding: base64", "", content, ".", "",
    ].join("\r\n");
    smtp.write(message);
    const accepted = await smtp.response();
    if (accepted.code !== 250) throw new Error("SMTP did not accept message");
    await smtp.command("QUIT", [221]);
  } finally {
    smtp.close();
  }
}
