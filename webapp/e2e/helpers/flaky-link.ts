import { connect, createServer, type Socket } from "node:net";
import type { AddressInfo } from "node:net";

/**
 * A network link to the server under test that a spec can break.
 *
 * `page.route` cannot stand in for a bad connection here: the service worker
 * answers before it does, and a stub never leaves a socket open without an
 * answer. This is a plain TCP relay on localhost instead, so the browser, its
 * service worker and the app all meet the same dead line. On localhost the
 * page is also a secure context, which the service worker needs.
 *
 *  - `pass`: everything goes through.
 *  - `hang`: connections open and nobody ever answers — a phone on mobile
 *    data asking for a server that is only on the home network.
 *  - `swallow`: requests arrive, answers are lost.
 *  - `cut`: connections are refused.
 *
 * `next dev`'s own channel (/_next/hmr) is always let through: a page of the
 * dev server does not finish loading without it. A production build has none.
 * (A page opened from the service worker's cache never finishes on a dev
 * server either, unless next.config has `experimental.reactDebugChannel:
 * false`: it waits for debug data the server handed out once.)
 */
export type LinkMode = "pass" | "hang" | "swallow" | "cut";

export interface FlakyLink {
  url: string;
  set(mode: LinkMode): void;
  close(): Promise<void>;
}

export async function flakyLink(target: string): Promise<FlakyLink> {
  const { hostname, port } = new URL(target);
  let mode: LinkMode = "pass";
  const open = new Set<Socket>();

  const track = (socket: Socket) => {
    open.add(socket);
    socket.on("error", () => socket.destroy());
    socket.on("close", () => open.delete(socket));
  };

  const server = createServer((client) => {
    track(client);
    client.once("data", (first) => {
      const dev = first.toString("latin1").startsWith("GET /_next/hmr");
      if (dev) open.delete(client);
      else if (mode === "cut") return void client.destroy();
      const upstream = connect(Number(port || 80), hostname);
      if (dev) upstream.on("error", () => upstream.destroy());
      else track(upstream);
      const send = (chunk: Buffer) => {
        if (dev || mode === "pass" || mode === "swallow") upstream.write(chunk);
      };
      send(first);
      client.on("data", send);
      upstream.on("data", (chunk) => {
        if (dev || mode === "pass") client.write(chunk);
      });
      client.on("close", () => upstream.destroy());
      upstream.on("close", () => {
        if (dev || mode === "pass") client.end();
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "localhost", resolve));

  const dropAll = () => {
    for (const socket of open) socket.destroy();
  };
  return {
    url: `http://localhost:${(server.address() as AddressInfo).port}`,
    set(next) {
      // A line that hung does not deliver late; a cut one is gone.
      if (next === "cut" || (next === "pass" && mode !== "pass")) dropAll();
      mode = next;
    },
    async close() {
      dropAll();
      server.close();
    },
  };
}
