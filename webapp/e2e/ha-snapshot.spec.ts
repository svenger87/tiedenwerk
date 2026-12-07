import { test, expect } from "@playwright/test";
import { getSnapshot, invalidateSnapshot, SNAPSHOT_MAX_AGE_MS } from "../src/lib/ha/snapshot";
import { HomeUnavailable, HomeUpstreamError } from "../src/lib/home/errors";

/**
 * One short-lived `GET /api/states` per family: every reader on the server
 * shares it. `fetch`, the clock and the settings loader are injected, so
 * each rule is checked by counting what Home Assistant was asked.
 */

const STATES = [
  { entity_id: "light.kitchen", state: "on", attributes: { brightness: 200 }, last_updated: "2026-12-07T10:00:00+00:00" },
  { entity_id: "sensor.outside", state: "4.5", attributes: { unit_of_measurement: "°C" } },
];

let familySeq = 0;
/** A fresh family per test, so no test sees another's cache entry. */
function family(): string {
  familySeq += 1;
  return `00000000-0000-0000-0000-${String(familySeq).padStart(12, "0")}`;
}

function rig(opts: { status?: number; body?: unknown } = {}) {
  let clock = 1_000_000;
  let calls = 0;
  let current = { url: "http://ha.local:8123", token: "token-a" };
  const io = {
    now: () => clock,
    settings: async () => current,
    fetch: (async () => {
      calls += 1;
      return new Response(JSON.stringify(opts.body ?? STATES), {
        status: opts.status ?? 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch,
  };
  return {
    io,
    calls: () => calls,
    advance: (ms: number) => { clock += ms; },
    setToken: (token: string) => { current = { ...current, token }; },
  };
}

test.describe("Home Assistant snapshot", () => {
  test("the age limit is five seconds", () => {
    expect(SNAPSHOT_MAX_AGE_MS).toBe(5_000);
  });

  test("two calls within 5 s ask Home Assistant once", async () => {
    const fam = family();
    const r = rig();
    const first = await getSnapshot(fam, r.io);
    r.advance(4_900);
    const second = await getSnapshot(fam, r.io);
    expect(r.calls()).toBe(1);
    expect(second).toBe(first);
    expect(first.tokenRejected).toBe(false);
    expect(first.states.map((s) => s.entity_id)).toEqual(["light.kitchen", "sensor.outside"]);
    expect(first.states[0]).toEqual(STATES[0]);
  });

  test("a call after 5.1 s asks again", async () => {
    const fam = family();
    const r = rig();
    await getSnapshot(fam, r.io);
    r.advance(5_100);
    await getSnapshot(fam, r.io);
    expect(r.calls()).toBe(2);
  });

  test("three concurrent calls share one request and one snapshot", async () => {
    const fam = family();
    const r = rig();
    const [a, b, c] = await Promise.all([getSnapshot(fam, r.io), getSnapshot(fam, r.io), getSnapshot(fam, r.io)]);
    expect(r.calls()).toBe(1);
    expect(b).toBe(a);
    expect(c).toBe(a);
  });

  test("a network error rejects every waiter, is not cached, and the next call asks again", async () => {
    const fam = family();
    let calls = 0;
    let fail = true;
    const io = {
      now: () => 1_000,
      settings: async () => ({ url: "http://ha.local:8123", token: "t" }),
      fetch: (async () => {
        calls += 1;
        if (fail) throw new TypeError("fetch failed");
        return new Response(JSON.stringify(STATES), { status: 200 });
      }) as typeof fetch,
    };
    const results = await Promise.allSettled([getSnapshot(fam, io), getSnapshot(fam, io), getSnapshot(fam, io)]);
    expect(calls).toBe(1);
    for (const r of results) {
      expect(r.status).toBe("rejected");
      expect((r as PromiseRejectedResult).reason).toBeInstanceOf(HomeUpstreamError);
    }
    fail = false;
    const next = await getSnapshot(fam, io);
    expect(calls).toBe(2);
    expect(next.states).toHaveLength(2);
  });

  test("a 5xx is an upstream error and is not cached", async () => {
    const fam = family();
    const r = rig({ status: 502, body: { message: "bad gateway" } });
    await expect(getSnapshot(fam, r.io)).rejects.toBeInstanceOf(HomeUpstreamError);
    await expect(getSnapshot(fam, r.io)).rejects.toBeInstanceOf(HomeUpstreamError);
    expect(r.calls()).toBe(2);
  });

  test("an answer that is not a list is an upstream error", async () => {
    const r = rig({ body: { not: "a list" } });
    await expect(getSnapshot(family(), r.io)).rejects.toBeInstanceOf(HomeUpstreamError);
  });

  for (const status of [401, 403]) {
    test(`${status} resolves as a refused token, and is cached like a success`, async () => {
      const fam = family();
      const r = rig({ status, body: { message: "unauthorized" } });
      const snap = await getSnapshot(fam, r.io);
      expect(snap.tokenRejected).toBe(true);
      expect(snap.states).toEqual([]);
      r.advance(1_000);
      expect(await getSnapshot(fam, r.io)).toBe(snap);
      expect(r.calls()).toBe(1);
    });
  }

  test("a changed token asks again although the snapshot is under 5 s old", async () => {
    const fam = family();
    const r = rig();
    await getSnapshot(fam, r.io);
    r.advance(1_000);
    r.setToken("token-b");
    await getSnapshot(fam, r.io);
    expect(r.calls()).toBe(2);
  });

  test("invalidateSnapshot makes the next call ask again", async () => {
    const fam = family();
    const r = rig();
    await getSnapshot(fam, r.io);
    invalidateSnapshot(fam);
    await getSnapshot(fam, r.io);
    expect(r.calls()).toBe(2);
  });

  test("invalidating one family leaves another's snapshot alone", async () => {
    const famA = family();
    const famB = family();
    const r = rig();
    await getSnapshot(famA, r.io);
    await getSnapshot(famB, r.io);
    invalidateSnapshot(famA);
    await getSnapshot(famB, r.io);
    expect(r.calls()).toBe(2);
  });

  test("not configured, or an unusable address, is HomeUnavailable without a request", async () => {
    const r = rig();
    await expect(getSnapshot(family(), { ...r.io, settings: async () => null })).rejects.toBeInstanceOf(HomeUnavailable);
    await expect(
      getSnapshot(family(), { ...r.io, settings: async () => ({ url: "ftp://ha.local", token: "t" }) }),
    ).rejects.toBeInstanceOf(HomeUnavailable);
    await expect(
      getSnapshot(family(), { ...r.io, settings: async () => ({ url: "http://ha.local", token: "" }) }),
    ).rejects.toBeInstanceOf(HomeUnavailable);
    expect(r.calls()).toBe(0);
  });

  test("settings that cannot be read are HomeUnavailable, not a request", async () => {
    const r = rig();
    const io = { ...r.io, settings: async () => { throw new Error("secrets unreadable"); } };
    await expect(getSnapshot(family(), io)).rejects.toBeInstanceOf(HomeUnavailable);
    expect(r.calls()).toBe(0);
  });

  test("the request is ha-client's: /api/states under the base, token in a header, no redirects", async () => {
    let seen: { url: string; init?: RequestInit } | undefined;
    const io = {
      now: () => 1_000,
      settings: async () => ({ url: "http://ha.local:8123/proxy/", token: "secret-token" }),
      fetch: (async (url: URL | RequestInfo, init?: RequestInit) => {
        seen = { url: String(url), init };
        return new Response(JSON.stringify(STATES), { status: 200 });
      }) as typeof fetch,
    };
    await getSnapshot(family(), io);
    expect(seen?.url).toBe("http://ha.local:8123/proxy/api/states");
    expect(seen?.init?.redirect).toBe("error");
    expect(seen?.init?.cache).toBe("no-store");
    expect(seen?.init?.signal).toBeInstanceOf(AbortSignal);
    expect((seen?.init?.headers as Record<string, string>).Authorization).toBe("Bearer secret-token");
  });
});
