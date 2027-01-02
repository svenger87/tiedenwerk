import net from "node:net";
import tls from "node:tls";

export interface SmtpConfig {
  host: string;
  port: number;
  username: string;
  password: string;
  fromAddress: string;
  fromName?: string;
  secure?: boolean;
}

type SocketLike = net.Socket | tls.TLSSocket;

class SmtpChannel {
  private buffer = "";
  private lines: string[] = [];
  private waiters: Array<{ resolve: (line: string) => void; reject: (error: Error) => void }> = [];
  private attachedSocket: SocketLike | null = null;
  private dataHandler: ((chunk: Buffer) => void) | null = null;
  private errorHandler: ((error: Error) => void) | null = null;
  private closeHandler: (() => void) | null = null;

  private socket: SocketLike;

  constructor(socket: SocketLike) {
    this.socket = socket;
    this.attach(socket);
  }

  private attach(socket: SocketLike) {
    this.attachedSocket = socket;
    socket.setTimeout(20_000, () => socket.destroy(new Error("SMTP timeout")));
    this.dataHandler = (chunk: Buffer) => {
      this.buffer += chunk.toString("utf8");
      let index: number;
      while ((index = this.buffer.indexOf("\r\n")) >= 0) {
        const line = this.buffer.slice(0, index);
        this.buffer = this.buffer.slice(index + 2);
        const waiter = this.waiters.shift();
        if (waiter) waiter.resolve(line); else this.lines.push(line);
      }
    };
    this.errorHandler = (error: Error) => {
      for (const waiter of this.waiters.splice(0)) waiter.reject(error);
    };
    this.closeHandler = () => {
      for (const waiter of this.waiters.splice(0)) waiter.reject(new Error("SMTP connection closed"));
    };
    socket.on("data", this.dataHandler);
    socket.on("error", this.errorHandler);
    socket.on("close", this.closeHandler);
  }

  replaceSocket(socket: SocketLike) {
    if (this.attachedSocket) {
      if (this.dataHandler) this.attachedSocket.off("data", this.dataHandler);
      if (this.errorHandler) this.attachedSocket.off("error", this.errorHandler);
      if (this.closeHandler) this.attachedSocket.off("close", this.closeHandler);
    }
    this.socket = socket;
    this.buffer = "";
    this.lines = [];
    this.attach(socket);
  }

  line(): Promise<string> {
    const existing = this.lines.shift();
    if (existing !== undefined) return Promise.resolve(existing);
    return new Promise((resolve, reject) => this.waiters.push({ resolve, reject }));
  }

  async response(): Promise<{ code: number; lines: string[] }> {
    const lines: string[] = [];
    let line = await this.line();
    lines.push(line);
    const match = /^(\d{3})([ -])/.exec(line);
    if (!match) throw new Error(`Invalid SMTP response: ${line}`);
    const code = Number(match[1]);
    while (line.slice(0, 3) === String(code) && line[3] === "-") {
      line = await this.line();
      lines.push(line);
    }
    return { code, lines };
  }

  async command(command: string, accepted: number[]) {
    this.socket.write(`${command}\r\n`);
    const result = await this.response();
    if (!accepted.includes(result.code)) throw new Error(`SMTP ${result.code}: ${result.lines.join(" ")}`);
    return result;
  }

  write(value: string) { this.socket.write(value); }
  destroy() { this.socket.destroy(); }
}

function cleanHeader(value: string): string {
  if (/[\r\n]/.test(value)) throw new Error("Invalid SMTP header value");
  return value;
}

function encodeSubject(value: string): string {
  return `=?UTF-8?B?${Buffer.from(cleanHeader(value), "utf8").toString("base64")}?=`;
}

/** Small dependency-free SMTP client for the supported common modes:
 * implicit TLS (465) and STARTTLS (587). Credentials are only ever read on
 * the server and are never returned by the settings API.
 */
export async function sendSmtpEmail(config: SmtpConfig, to: string, subject: string, text: string) {
  const host = cleanHeader(config.host.trim());
  const from = cleanHeader(config.fromAddress.trim());
  const recipient = cleanHeader(to.trim());
  if (!host || !from || !recipient || !config.username || !config.password) throw new Error("SMTP configuration incomplete");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(from)) throw new Error("Invalid email address");

  const port = Number(config.port) || 587;
  let socket: SocketLike;
  if (port === 465) {
    socket = tls.connect({ host, port, servername: host, minVersion: "TLSv1.2" });
    await new Promise<void>((resolve, reject) => { socket.once("secureConnect", resolve); socket.once("error", reject); });
  } else {
    socket = net.connect({ host, port });
    await new Promise<void>((resolve, reject) => { socket.once("connect", resolve); socket.once("error", reject); });
  }

  const channel = new SmtpChannel(socket);
  try {
    const greeting = await channel.response();
    if (greeting.code !== 220) throw new Error(`SMTP ${greeting.code}: ${greeting.lines.join(" ")}`);
    await channel.command("EHLO tiedenwerk.local", [250]);

    if (port !== 465) {
      await channel.command("STARTTLS", [220]);
      const upgraded = tls.connect({ socket: socket as net.Socket, servername: host, minVersion: "TLSv1.2" });
      await new Promise<void>((resolve, reject) => { upgraded.once("secureConnect", resolve); upgraded.once("error", reject); });
      socket = upgraded;
      channel.replaceSocket(upgraded);
      await channel.command("EHLO tiedenwerk.local", [250]);
    }

    await channel.command("AUTH LOGIN", [334]);
    await channel.command(Buffer.from(config.username, "utf8").toString("base64"), [334]);
    await channel.command(Buffer.from(config.password, "utf8").toString("base64"), [235]);
    await channel.command(`MAIL FROM:<${from}>`, [250]);
    await channel.command(`RCPT TO:<${recipient}>`, [250, 251]);
    await channel.command("DATA", [354]);

    const displayName = config.fromName ? `=?UTF-8?B?${Buffer.from(cleanHeader(config.fromName), "utf8").toString("base64")}?= ` : "";
    const body = Buffer.from(text.replace(/\r?\n/g, "\r\n"), "utf8").toString("base64").match(/.{1,76}/g)?.join("\r\n") ?? "";
    const message = [
      `From: ${displayName}<${from}>`, `To: <${recipient}>`, `Subject: ${encodeSubject(subject)}`,
      `Date: ${new Date().toUTCString()}`, "MIME-Version: 1.0", "Content-Type: text/plain; charset=UTF-8",
      "Content-Transfer-Encoding: base64", "", body.replace(/^\./gm, ".."), ".", "",
    ].join("\r\n");
    channel.write(message);
    const accepted = await channel.response();
    if (accepted.code !== 250) throw new Error(`SMTP ${accepted.code}: ${accepted.lines.join(" ")}`);
    await channel.command("QUIT", [221]);
  } finally {
    channel.destroy();
  }
}
