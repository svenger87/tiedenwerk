import { test, expect } from "@playwright/test";
import { POST as recognize } from "../src/app/api/session/recognize/route";
import { POST as resume } from "../src/app/api/session/resume/route";
import { DEVICE, FAMILY, routeRequest, withTableDb } from "./helpers/table-db";

/**
 * Signing a known device back in: what /api/session/resume answers is what
 * that device keeps (session-resume-payload.spec.ts has the history), and only
 * the random id saved in the browser is taken for the device itself.
 */

const db = withTableDb();

test("resume answers with the whole family and device row, and none of the device's identifiers", async () => {
  Object.assign(db.rows("devices")[0], { fingerprint: "fp", fingerprint_history: ["fp"], user_agent: "old", some_new_column: 1 });
  const res = await resume(routeRequest("POST", "/api/session/resume", { device_id: DEVICE, hardware_id: "hw-1" }, { anonymous: true }));
  expect(res.status).toBe(200);
  const body = await res.json();
  expect(body.family, "useRestoreSession stores exactly this, and nothing refetches it").toEqual(db.rows("families")[0]);
  expect(body.family.join_code).toBe("ABC123");
  expect(body.device).toMatchObject({ id: DEVICE, family_id: FAMILY, name: "Küche", is_kiosk: true });
  for (const secret of ["hardware_id", "fingerprint", "fingerprint_history"]) expect(body.device, secret).not.toHaveProperty(secret);
});

test("a browser fingerprint cannot authorize a resumed session", async () => {
  db.rows("devices")[0].fingerprint = "fp-1";
  for (const body of [
    { device_id: DEVICE, fingerprint: "fp-1" },
    { device_id: DEVICE, hardware_id: "fp-1", fingerprint: "fp-1" },
    { device_id: DEVICE, hardware_id: "hw-2" },
    { device_id: "c1a0de00-7ab1-4000-8000-00000000dead", hardware_id: "hw-1", fingerprint: "fp-1" },
  ]) {
    const res = await resume(routeRequest("POST", "/api/session/resume", body, { anonymous: true }));
    expect([400, 401], JSON.stringify(body)).toContain(res.status);
    expect(res.headers.get("set-cookie")).toBeNull();
  }
  expect(db.writes).toEqual([]);

  // Nor is a device recognised by it.
  const seen = await recognize(routeRequest("POST", "/api/session/recognize", { hardware_id: "hw-2", fingerprint: "fp-1" }, { anonymous: true }));
  expect(JSON.stringify(await seen.json())).not.toContain(DEVICE);
});
