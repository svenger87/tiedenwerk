import WebSocket from "ws";
import { randomUUID } from "node:crypto";

export type Connection = { url: string; token: string };
type Pending = {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  parts: unknown[];
  timer: NodeJS.Timeout;
};
const failure = () => new Error("Music Assistant unavailable");

// A socket belongs to one family and one credential pair. Never replay a
// write on reconnect: the first attempt might have reached the speaker.
export class MusicSocket {
  serverId?: string;
  private ws?: WebSocket;
  private pending = new Map<string, Pending>();
  private ready?: Promise<void>;
  private retry?: NodeJS.Timeout;
  private idle?: NodeJS.Timeout;
  private delay = 500;
  private closed = false;
  private snapshots = new Map<string, { at: number; value: Promise<unknown> }>();
  constructor(readonly config: Connection) {}
  private connect() {
    if (this.closed) throw failure();
    if (this.ready) return this.ready;
    clearTimeout(this.retry);
    const endpoint = new URL("/ws", this.config.url);
    endpoint.protocol = endpoint.protocol === "https:" ? "wss:" : "ws:";
    const ws = (this.ws = new WebSocket(endpoint, {
      handshakeTimeout: 3000,
      maxPayload: 8 * 1024 * 1024,
      followRedirects: false,
    }));
    this.ready = new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => ws.terminate(), 4000);
      let greeting = true;
      ws.on("error", () => ws.terminate());
      ws.on("close", () => {
        clearTimeout(timeout);
        reject(failure());
        for (const entry of this.pending.values()) {
          clearTimeout(entry.timer);
          entry.reject(failure());
        }
        this.pending.clear();
        this.ready = undefined;
        this.snapshots.clear();
        if (!this.closed) {
          this.retry = setTimeout(() => {
            void this.connect().catch(() => {});
          }, this.delay);
          this.delay = Math.min(this.delay * 2, 30000);
        }
      });
      ws.on("message", (raw) => {
        try {
          const data = JSON.parse(raw.toString());
          if (greeting) {
            greeting = false;
            if (typeof data.server_id !== "string" || !data.server_id || !data.schema_version)
              throw failure();
            this.serverId = data.server_id;
            void this.send("auth", { token: this.config.token })
              .then((ok) => {
                if (!ok || ws.readyState !== WebSocket.OPEN) throw failure();
                clearTimeout(timeout);
                this.delay = 500;
                resolve();
                if (!this.snapshots.has("players/all")) {
                  void this.players().catch(() => ws.terminate());
                  void this.queues().catch(() => {});
                }
              })
              .catch(() => ws.terminate());
            return;
          }
          // MA sends both full objects and partial updates. Invalidate on
          // changes and coalesce the next read into a single authoritative sync.
          if (data.event) {
            if (/^(player|queue)/.test(data.event)) this.snapshots.clear();
            return;
          }
          const entry = this.pending.get(data.message_id);
          if (!entry) return;
          if (data.partial) {
            entry.parts.push(...data.result);
            return;
          }
          clearTimeout(entry.timer);
          this.pending.delete(data.message_id);
          if (data.error_code != null) entry.reject(failure());
          else entry.resolve(entry.parts.length ? entry.parts.concat(data.result ?? []) : data.result);
        } catch {
          ws.terminate();
        }
      });
    });
    return this.ready;
  }
  private send(command: string, args: object) {
    return new Promise<unknown>((resolve, reject) => {
      const ws = this.ws;
      if (ws?.readyState !== WebSocket.OPEN) return reject(failure());
      const message_id = randomUUID();
      const timer = setTimeout(
        () => {
          ws.terminate();
          reject(failure());
        },
        command === "music/search" ? 10000 : 3500,
      );
      this.pending.set(message_id, { resolve, reject, parts: [], timer });
      ws.send(JSON.stringify({ message_id, command, args }));
    });
  }
  async call(command: string, args: object = {}) {
    await this.connect();
    const result = await this.send(command, args);
    if (
      command.startsWith("players/cmd/") ||
      (command.startsWith("player_queues/") &&
        command !== "player_queues/all" &&
        command !== "player_queues/items")
    )
      this.snapshots.clear();
    return result;
  }
  private snapshot(command: string, refresh: boolean) {
    const cached = this.snapshots.get(command);
    if (!refresh && cached && Date.now() - cached.at <= 15000) return cached.value;
    const value = this.call(command);
    this.snapshots.set(command, { at: Date.now(), value });
    void value.catch(() => {
      if (this.snapshots.get(command)?.value === value) this.snapshots.delete(command);
    });
    return value;
  }
  players(refresh = false) {
    return this.snapshot("players/all", refresh);
  }
  queues(refresh = false) {
    return this.snapshot("player_queues/all", refresh);
  }
  touch(onIdle: () => void) {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => {
      this.close();
      onIdle();
    }, 120000);
    this.idle.unref();
  }
  close() {
    this.closed = true;
    clearTimeout(this.retry);
    clearTimeout(this.idle);
    this.ws?.terminate();
  }
}
// App Router may bundle the same module separately for different routes.
const shared = globalThis as typeof globalThis & { musicSockets?: Map<string, MusicSocket> };
const sockets = (shared.musicSockets ??= new Map<string, MusicSocket>());
export function disconnect(family: string) {
  sockets.get(family)?.close();
  sockets.delete(family);
}
export function connection(family: string, config: Connection) {
  let socket = sockets.get(family);
  if (!socket || socket.config.url !== config.url || socket.config.token !== config.token) {
    disconnect(family);
    socket = new MusicSocket(config);
    sockets.set(family, socket);
  }
  socket.touch(() => sockets.delete(family));
  return socket;
}
